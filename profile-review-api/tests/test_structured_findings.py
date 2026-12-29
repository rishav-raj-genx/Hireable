from pytest import MonkeyPatch

from ai_reviewer import (
    ReviewFinding,
    evaluate_github,
    evaluate_linkedin_text,
    evaluate_text,
)


def _assert_valid_findings(findings: list[ReviewFinding]) -> None:
    assert len(findings) > 0
    for finding in findings:
        assert finding.path.strip()
        assert finding.evidence.strip()
        assert finding.why_it_matters.strip()
        assert finding.fix.strip()
        assert finding.retest.strip()


def test_github_findings_cite_inspected_paths_and_drop_crud_boilerplate(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    github_data = {
        "username": "dev-student",
        "has_pinned_repos": False,
        "has_recent_commit_activity": False,
        "has_committed_secrets": False,
        "repositories": [
            {
                "name": "task-api",
                "has_readme": True,
                "readme_length": 120,
                "has_setup_instructions": False,
                "days_since_push": 140,
                "is_fork": False,
                "structure": {
                    "top_level_files": ["app.py", "requirements.txt"],
                    "top_level_directories": ["src"],
                    "has_source_directory": True,
                    "has_dependency_manifest": True,
                    "has_tests": False,
                    "has_ci_workflow": False,
                    "has_architecture_diagram": False,
                },
                "has_unit_tests": False,
                "has_ci_cd": False,
                "has_architecture_diagram": False,
                "inspection_errors": [],
            }
        ],
    }

    review = evaluate_github(github_data, target_role="Backend Engineer")
    assert review.score <= 50
    _assert_valid_findings(review.findings)

    all_text = " ".join(
        f"{f.evidence} {f.why_it_matters} {f.fix} {f.retest}" for f in review.findings
    ) + " ".join(review.specific_fixes)
    assert "basic crud app" not in all_text.lower()

    paths = {f.path for f in review.findings}
    assert "task-api/" in paths
    assert "task-api/.github/workflows" in paths
    assert "task-api/README.md" in paths
    assert "github.com/dev-student" in paths
    assert any("Backend Engineer" in f.why_it_matters for f in review.findings)


def test_github_non_code_portfolio_avoids_swe_boilerplate(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    portfolio_data = {
        "username": "ux-alice",
        "has_pinned_repos": False,
        "has_recent_commit_activity": True,
        "has_committed_secrets": False,
        "repositories": [
            {
                "name": "design-case-studies",
                "has_readme": True,
                "readme_length": 400,
                "has_setup_instructions": False,
                "days_since_push": 5,
                "source_files_analyzed": 0,
                "is_fork": False,
                "structure": {
                    "top_level_files": ["README.md", "case-study.pdf"],
                    "top_level_directories": ["assets"],
                    "has_source_directory": False,
                    "has_dependency_manifest": False,
                    "has_tests": False,
                    "has_ci_workflow": False,
                    "has_architecture_diagram": False,
                },
                "inspection_errors": [],
            }
        ],
    }

    review = evaluate_github(portfolio_data, target_role="Product Designer")
    _assert_valid_findings(review.findings)
    combined = " ".join(
        f"{f.fix} {f.why_it_matters}" for f in review.findings
    ).lower() + " " + " ".join(review.specific_fixes).lower()
    assert "pytest" not in combined
    assert "jest" not in combined
    assert "vitest" not in combined
    assert "basic crud" not in combined
    assert ".github/workflows" not in combined
    assert any("Product Designer" in f.why_it_matters for f in review.findings)


def test_github_inspection_errors_emit_uninspected_findings(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    github_data = {
        "username": "flaky-user",
        "has_pinned_repos": False,
        "has_recent_commit_activity": False,
        "repositories": [
            {
                "name": "broken-repo",
                "has_readme": False,
                "readme_length": 0,
                "days_since_push": None,
                "structure": {
                    "top_level_files": [],
                    "top_level_directories": [],
                    "has_source_directory": False,
                    "has_dependency_manifest": False,
                    "has_tests": False,
                    "has_ci_workflow": False,
                    "has_architecture_diagram": False,
                },
                "inspection_errors": [
                    "README check failed: 500",
                    "Structure check failed: 403",
                ],
            }
        ],
    }

    review = evaluate_github(github_data, target_role="Full Stack Developer")
    _assert_valid_findings(review.findings)
    uninspected = [f for f in review.findings if f.path == "uninspected"]
    assert len(uninspected) >= 2
    assert any("500" in f.evidence for f in uninspected)
    assert any("403" in f.evidence for f in uninspected)


def test_resume_and_linkedin_emit_structured_findings_with_uninspected_when_missing(
    monkeypatch: MonkeyPatch,
) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    resume = evaluate_text(
        "EXPERIENCE\nWorked on backend tasks.\nSKILLS\nCommunication",
        page_count=2,
        layout_geometry=None,
        target_role="Product Manager",
    )
    _assert_valid_findings(resume.findings)
    assert any(f.path == "resume:pages" for f in resume.findings)
    assert any(f.path == "resume:experience" for f in resume.findings)
    assert any(f.path == "uninspected" and "layout_geometry" in f.evidence for f in resume.findings)
    assert any("Product Manager" in f.why_it_matters for f in resume.findings)

    sparse_li = evaluate_linkedin_text("Too short", target_role="Data Analyst")
    _assert_valid_findings(sparse_li.findings)
    assert sparse_li.findings[0].path == "uninspected"
    assert "Data Analyst" in sparse_li.findings[0].why_it_matters


def test_review_github_endpoint_error_includes_uninspected_finding(monkeypatch: MonkeyPatch) -> None:
    from fastapi.testclient import TestClient
    from unittest.mock import patch

    import main

    monkeypatch.setenv("INTERNAL_SERVICE_KEY", "test-secret-key-95")
    client = TestClient(main.app)

    with patch(
        "main.fetch_github_data",
        return_value={"username": "missing-95", "score": 0, "repositories": [], "reason": "GitHub profile not found"},
    ):
        res = client.get(
            "/review/github/missing-95?target_role=Frontend%20Engineer",
            headers={"Authorization": "Bearer test-secret-key-95"},
        )

    assert res.status_code == 200
    payload = res.json()
    assert len(payload["findings"]) == 1
    assert payload["findings"][0]["path"] == "uninspected"
    assert "Frontend Engineer" in payload["findings"][0]["why_it_matters"]
    assert payload["findings"][0]["retest"]
