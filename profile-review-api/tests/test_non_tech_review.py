import json
from unittest.mock import patch

from fastapi.testclient import TestClient
from pytest import MonkeyPatch

from ai_reviewer import (
    LinkedInReviewResult,
    ReviewResult,
    _classify_role_domain,
    evaluate_linkedin_text,
    evaluate_text,
)
import main

BCOM_RESUME = (
    "PRIYA SHARMA\n"
    "priya.sharma@example.com | linkedin.com/in/priya-sharma\n\n"
    "EDUCATION\n"
    "B.Com (Honours), Delhi University, 2022 - 2025\n\n"
    "EXPERIENCE\n"
    "Accounts Intern, Sharma & Associates\n"
    "- Reconciled 450 invoices monthly using Tally Prime and Excel.\n"
    "- Reduced outstanding receivables by Rs. 1,20,000 through weekly follow-ups.\n"
    "- Shortened month-end closing from 7 days to 3 days.\n\n"
    "SKILLS\n"
    "Tally Prime, GST Filing, TDS, Excel, Bookkeeping, Bank Reconciliation\n"
)

HR_RESUME = (
    "ANANYA VERMA\n"
    "ananya.verma@example.com | linkedin.com/in/ananya-verma\n\n"
    "EDUCATION\n"
    "BBA in Human Resources, 2022 - 2025\n\n"
    "INTERNSHIP\n"
    "HR Intern, Horizon Retail\n"
    "- Screened 25 candidates weekly and coordinated onboarding workflows in Zoho People.\n"
    "- Saved ₹2,50,000 in agency fees by sourcing directly within 5 days.\n"
    "- Maintained payroll and employee relations records for 120 staff members.\n\n"
    "SKILLS\n"
    "Recruitment, Onboarding, HRIS, Payroll, Employee Relations, Screening\n"
)

BCOM_LINKEDIN = (
    "Priya Sharma\n"
    "Headline: B.Com Accounts Executive | Tally Prime, GST & Financial Reporting\n"
    "linkedin.com/in/priya-sharma\n"
    "About: Commerce graduate focused on bookkeeping, GST returns, and accurate financial reporting.\n"
    "Experience: Accounts Intern at Sharma & Associates. Reconciled 450 invoices monthly and reduced receivables by Rs. 1,20,000.\n"
    "Skills: Tally Prime, GST Filing, TDS, Excel, Bank Reconciliation\n"
)

SWE_FORBIDDEN_PHRASES = (
    "github and leetcode",
    "leetcode",
    "software engineering",
    "full-stack software engineer",
    "35% latency",
    "10,000 active sessions",
    "repository/live demo",
    "typescript",
    "next.js",
)


def test_role_domain_classification_handles_non_tech_and_engineering_roles() -> None:
    assert _classify_role_domain("B.Com Accounts Executive") == "accounting_finance"
    assert _classify_role_domain("HR Coordinator") == "hr"
    assert _classify_role_domain("Product Designer") == "creative_product"
    assert _classify_role_domain("Associate Software Engineer") == "engineering"
    assert _classify_role_domain("Fintech Backend Engineer") == "engineering"
    assert _classify_role_domain(None, BCOM_RESUME) == "accounting_finance"
    assert _classify_role_domain(None, HR_RESUME) == "hr"
    assert _classify_role_domain(None, "GENERAL SUMMARY\nOrganized files and assisted team.") == "unspecified"


def test_bcom_and_hr_resumes_detect_metrics_keywords_and_avoid_swe_penalties(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")

    for target_role in ("B.Com Accounts Executive", None):
        result = evaluate_text(BCOM_RESUME, 1, target_role=target_role)
        assert result.has_quantifiable_metrics is True
        assert result.has_ats_keywords is True
        assert result.has_coding_profile_links is True
        assert result.has_project_stack_and_impact is True
        assert result.uses_action_verbs is True
        assert result.score > 60
        combined = " ".join(result.specific_fixes + [f.fix for f in result.findings]).lower()
        for phrase in SWE_FORBIDDEN_PHRASES:
            assert phrase not in combined

    hr_result = evaluate_text(HR_RESUME, 1, target_role="HR Coordinator")
    assert hr_result.has_quantifiable_metrics is True
    assert hr_result.has_ats_keywords is True
    assert hr_result.has_coding_profile_links is True
    assert hr_result.has_project_stack_and_impact is True
    assert hr_result.score > 60
    hr_combined = " ".join(hr_result.specific_fixes + [f.fix for f in hr_result.findings]).lower()
    for phrase in SWE_FORBIDDEN_PHRASES:
        assert phrase not in hr_combined


def test_vague_bcom_resume_caps_at_60_without_swe_advice_or_year_false_positives(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    vague_bcom = (
        "RAVI KUMAR\n"
        "ravi@example.com | linkedin.com/in/ravi-kumar\n\n"
        "EDUCATION\n"
        "B.Com, Mumbai University, 2022 - 2025\n\n"
        "EXPERIENCE\n"
        "Accounts Assistant, ABC Traders\n"
        "- Handled daily accounts work and helped with filing documents.\n"
        "- Assisted senior staff during monthly closing for 2 years.\n\n"
        "SKILLS\n"
        "Tally Prime, GST, Excel, Bookkeeping\n"
    )
    result = evaluate_text(vague_bcom, 1, target_role="Accounts Assistant")
    assert result.has_quantifiable_metrics is False
    assert result.score <= 60
    combined = " ".join(result.specific_fixes + [f.fix for f in result.findings]).lower()
    assert "score capped at 60/100" in combined
    assert "latency" not in combined
    assert "user count" not in combined
    assert "github" not in combined
    assert "leetcode" not in combined


def test_unspecified_blank_role_does_not_default_to_swe(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    generic_resume = (
        "MEERA NAIR\n"
        "meera@example.com\n\n"
        "EXPERIENCE\n"
        "Coordinated schedules, maintained documentation, and prepared status reports for 12 teams.\n\n"
        "EDUCATION\n"
        "B.A. Economics, 2021 - 2024\n\n"
        "SKILLS\n"
        "Communication, Scheduling, Documentation, Coordination\n"
    )
    result = evaluate_text(generic_resume, 1, target_role=None)
    assert result.has_quantifiable_metrics is True
    combined = " ".join(result.specific_fixes + [f.fix for f in result.findings]).lower()
    assert "target role missing" in combined
    for phrase in SWE_FORBIDDEN_PHRASES:
        assert phrase not in combined


def test_linkedin_fallback_is_role_aware_and_never_invents_swe_claims(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")

    for target_role in ("B.Com Accounts Executive", None):
        review = evaluate_linkedin_text(BCOM_LINKEDIN, target_role=target_role)
        assert review.has_complete_profile is True
        combined = " ".join(review.suggested_rewrites + review.specific_fixes).lower()
        assert "software engineer" not in combined
        assert "full-stack" not in combined
        assert "typescript" not in combined
        assert "tech stack" not in combined
        assert "system or feature you actually built" not in combined
        assert "35% latency" not in combined
        assert "10,000 active sessions" not in combined

    sparse = evaluate_linkedin_text("Too short", target_role=None)
    sparse_combined = " ".join(sparse.suggested_rewrites).lower()
    assert "software engineer" not in sparse_combined
    assert "[your target role]" in sparse_combined


def test_llm_prompts_receive_target_role_and_preserve_non_tech_metrics(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "openai")
    captured_resume: dict[str, object] = {}
    captured_linkedin: dict[str, object] = {}

    def fake_invoke(prompt: object, schema: type[object], payload: dict[str, object]) -> object:
        rendered = str(prompt.format_messages(**payload))  # type: ignore[attr-defined]
        if schema is ReviewResult:
            captured_resume["rendered"] = rendered
            captured_resume["payload"] = payload
            return ReviewResult(
                score=82,
                page_count=1,
                is_one_page=True,
                is_ats_friendly=True,
                uses_action_verbs=True,
                has_spelling_or_grammar_issues=False,
                has_coding_profile_links=True,
                has_project_stack_and_impact=True,
                has_clean_visual_layout=True,
                has_quantifiable_metrics=False,
                has_ats_keywords=True,
                specific_fixes=[],
                findings=[],
            )
        assert schema is LinkedInReviewResult
        captured_linkedin["rendered"] = rendered
        captured_linkedin["payload"] = payload
        return LinkedInReviewResult(
            score=76,
            has_complete_profile=True,
            skills_relevant=True,
            has_photo=False,
            has_custom_url=True,
            has_engagement_markers=False,
            is_copy_paste_of_resume=False,
            aligned_with_resume=True,
            suggested_rewrites=["Ready-to-Paste Headline: B.Com Accounts Executive | Tally Prime, GST"],
            specific_fixes=[],
            findings=[],
        )

    with patch("ai_reviewer._invoke_structured", side_effect=fake_invoke):
        resume_review = evaluate_text(BCOM_RESUME, 1, target_role="B.Com Accounts Executive")
        li_review = evaluate_linkedin_text(BCOM_LINKEDIN, target_role="B.Com Accounts Executive")

    assert resume_review.has_quantifiable_metrics is True
    assert resume_review.score == 82
    assert "B.Com Accounts Executive" in str(captured_resume["rendered"])
    assert "450 invoices" in str(captured_resume["rendered"])
    assert "faang" not in str(captured_resume["rendered"]).lower()

    assert "B.Com Accounts Executive" in str(captured_linkedin["rendered"])
    assert "share role-relevant posts" in " ".join(li_review.specific_fixes).lower()
    assert "share technical posts" not in " ".join(li_review.specific_fixes).lower()
    assert li_review.score == 70


def test_analyze_endpoints_forward_target_role_to_resume_and_linkedin(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("INTERNAL_SERVICE_KEY", "test-secret-key-47")
    monkeypatch.setenv("LLM_PROVIDER", "static")
    client = TestClient(main.app)
    headers = {"Authorization": "Bearer test-secret-key-47"}

    sync_res = client.post(
        "/analyze-profile",
        headers=headers,
        data={
            "target_role": "B.Com Accounts Executive",
            "resume_text": BCOM_RESUME,
            "linkedin_text": BCOM_LINKEDIN,
        },
    )
    assert sync_res.status_code == 200
    sync_body = sync_res.json()
    assert sync_body["resume_review"]["has_quantifiable_metrics"] is True
    assert sync_body["resume_review"]["score"] > 60
    assert any(
        "B.Com Accounts Executive" in item
        for item in sync_body["linkedin_review"]["suggested_rewrites"]
    )

    stream_res = client.post(
        "/analyze-profile/stream",
        headers=headers,
        data={
            "target_role": "B.Com Accounts Executive",
            "resume_text": BCOM_RESUME,
            "linkedin_text": BCOM_LINKEDIN,
        },
    )
    assert stream_res.status_code == 200
    events = [json.loads(line) for line in stream_res.text.splitlines() if line.strip()]
    complete = next(ev for ev in events if ev["type"] == "complete")
    assert complete["result"]["resume_review"]["has_quantifiable_metrics"] is True
    assert complete["result"]["resume_review"]["score"] > 60
    assert any(
        "B.Com Accounts Executive" in item
        for item in complete["result"]["linkedin_review"]["suggested_rewrites"]
    )
