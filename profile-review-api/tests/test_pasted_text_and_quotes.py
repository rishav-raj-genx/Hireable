import json
from fastapi.testclient import TestClient
from pytest import MonkeyPatch

from ai_reviewer import (
    ReviewFinding,
    _sanitize_quoted_passages,
    evaluate_linkedin_text,
    evaluate_text,
)
import main

client = TestClient(main.app)
AUTH_HEADERS = {"Authorization": "Bearer test-secret-89"}


def test_review_resume_accepts_pasted_text_with_verbatim_quotes_and_free_recheck(
    monkeypatch: MonkeyPatch,
) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    monkeypatch.setenv("INTERNAL_SERVICE_KEY", "test-secret-89")

    resume_text = (
        "JANE DOE\n"
        "Summary: Seeking an entry-level software engineering role as a quick learner.\n"
        "Experience\n"
        "Was responsible of backend endpoints and worked on internal dashboards.\n"
        "Projects\n"
        "Notes App - built basic note storage with no links yet.\n"
        "Education\n"
        "BS Computer Science\n"
    )

    res = client.post(
        "/review/resume",
        data={"resume_text": resume_text, "target_role": "Backend Engineer"},
        headers=AUTH_HEADERS,
    )
    assert res.status_code == 200
    payload = res.json()
    assert payload["source"] == "pasted_text"
    assert payload["page_count"] == 0
    assert payload["is_one_page"] is True
    assert payload["score"] <= 60
    assert len(payload["quoted_advice"]) > 0

    normalized_src = " ".join(resume_text.split()).lower()
    quoted_findings = [f for f in payload["findings"] if f.get("quoted_passage")]
    assert len(quoted_findings) >= 2
    for finding in quoted_findings:
        assert " ".join(finding["quoted_passage"].split()).lower() in normalized_src
        assert "free" in finding["retest"].lower()

    assert any(f["path"] == "uninspected" and "pasted plain text" in f["evidence"] for f in payload["findings"])
    assert not any(f["path"] == "resume:pages" for f in payload["findings"])


def test_review_resume_pasted_text_validation_errors(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    monkeypatch.setenv("INTERNAL_SERVICE_KEY", "test-secret-89")

    empty_res = client.post("/review/resume", data={}, headers=AUTH_HEADERS)
    assert empty_res.status_code == 400

    short_res = client.post("/review/resume", data={"resume_text": "Too short"}, headers=AUTH_HEADERS)
    assert short_res.status_code == 400

    huge_res = client.post(
        "/review/resume",
        data={"resume_text": "a" * (main.MAX_PASTED_TEXT_CHARS + 1)},
        headers=AUTH_HEADERS,
    )
    assert huge_res.status_code == 413


def test_sanitize_quoted_passages_clears_hallucinated_excerpts() -> None:
    findings = [
        ReviewFinding(
            path="resume:experience",
            quoted_passage="Built payment retries for checkout API",
            evidence="No metric.",
            why_it_matters="Matters.",
            fix="Add your real metric.",
            retest="Re-run for free.",
        ),
        ReviewFinding(
            path="resume:summary",
            quoted_passage="Invented line that does not exist",
            evidence="Generic.",
            why_it_matters="Matters.",
            fix="Replace.",
            retest="Re-run for free.",
        ),
    ]
    _sanitize_quoted_passages(findings, "Experience\nBuilt payment retries for checkout API using Python.")
    assert findings[0].quoted_passage == "Built payment retries for checkout API"
    assert findings[1].quoted_passage is None


def test_linkedin_text_endpoint_and_truthful_rewrites(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    monkeypatch.setenv("INTERNAL_SERVICE_KEY", "test-secret-89")

    linkedin_text = (
        "Alex Morgan\n"
        "linkedin.com/in/alex-123456789abc\n"
        "Headline: Backend Engineer | Python, FastAPI, PostgreSQL\n"
        "About: Backend engineer focused on reliable APIs, database migrations, and automated testing.\n"
        "Skills: Python, FastAPI, PostgreSQL, Docker, Git\n"
    )
    review = evaluate_linkedin_text(linkedin_text, target_role="Backend Engineer")
    assert any(f.quoted_passage and "linkedin.com/in/alex-123456789abc" in f.quoted_passage for f in review.findings)
    assert all("free" in f.retest.lower() for f in review.findings)
    joined_rewrites = " ".join(review.suggested_rewrites)
    assert "35%" not in joined_rewrites
    assert "10,000" not in joined_rewrites
    assert "[your real metric" in joined_rewrites.lower()

    res = client.post(
        "/review/linkedin",
        data={"linkedin_text": linkedin_text, "target_role": "Backend Engineer"},
        headers=AUTH_HEADERS,
    )
    assert res.status_code == 200
    body = res.json()
    assert body["source"] == "pasted_text"
    assert body["score"] > 0


def test_analyze_profile_and_stream_evaluate_pasted_resume_and_linkedin_text(
    monkeypatch: MonkeyPatch,
) -> None:
    monkeypatch.setenv("LLM_PROVIDER", "static")
    monkeypatch.setenv("INTERNAL_SERVICE_KEY", "test-secret-89")

    resume_text = (
        "SAM LEE\n"
        "github.com/samlee\n"
        "Experience\n"
        "Built REST APIs with Python, FastAPI, Docker, and PostgreSQL.\n"
        "Projects\n"
        "Job Tracker - Built API reducing lookup latency by 25% across 200 users.\n"
        "Education\n"
        "BS Computer Science\n"
        "Skills\n"
        "Python, FastAPI, PostgreSQL, Docker, Git, Redis\n"
    )
    linkedin_text = (
        "Sam Lee\n"
        "linkedin.com/in/sam-lee\n"
        "Headline: Backend Software Engineer | Python, FastAPI, PostgreSQL\n"
        "About: Backend engineer building REST APIs and automated test suites with Docker and PostgreSQL.\n"
        "Skills: Python, FastAPI, PostgreSQL, Docker, Git, Redis\n"
        "Recommendations: Endorsed by engineering mentor for reliable API delivery.\n"
    )

    res = client.post(
        "/analyze-profile",
        data={"resume_text": resume_text, "linkedin_text": linkedin_text},
        headers=AUTH_HEADERS,
    )
    assert res.status_code == 200
    body = res.json()
    assert body["resume_error"] is None
    assert body["resume_review"]["source"] == "pasted_text"
    assert body["resume_review"]["score"] > 0
    assert body["linkedin_error"] is None
    assert body["linkedin_review"]["source"] == "pasted_text"
    assert body["linkedin_review"]["score"] > 0

    stream_res = client.post(
        "/analyze-profile/stream",
        data={"resume_text": resume_text, "linkedin_text": linkedin_text},
        headers=AUTH_HEADERS,
    )
    assert stream_res.status_code == 200
    events = [json.loads(line) for line in stream_res.text.splitlines() if line.strip()]
    started = events[0]
    assert started["pillars"]["linkedin"] == "running"
    li_event = next(e for e in events if e.get("type") == "pillar" and e.get("pillar") == "linkedin")
    assert li_event["status"] == "completed"
    assert li_event["data"]["source"] == "pasted_text"
    complete = next(e for e in events if e.get("type") == "complete")
    assert complete["result"]["resume_review"]["source"] == "pasted_text"
    assert complete["result"]["linkedin_review"]["source"] == "pasted_text"

    # Empty uploaded file falls back to pasted resume_text cleanly.
    fallback_review = evaluate_text(resume_text, 0, target_role="Backend Engineer", is_pasted_text=True)
    assert fallback_review.source == "pasted_text"
    assert fallback_review.page_count == 0
