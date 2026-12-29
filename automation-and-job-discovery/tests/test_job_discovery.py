from unittest.mock import MagicMock, patch

import requests

from src import config
from src.db.supabase_client import SupabaseHandler
from src.job_discovery.aggregator import JobAggregator
from src.job_discovery.greenhouse import GreenhouseFetcher
from src.job_discovery.jsearch_client import JSearchClient, JSearchFetchResult
from src.job_discovery.lever import LeverFetcher


def test_no_linkedin_sources():
    aggregator = JobAggregator()
    # Check that no greenhouse, lever or RSS URLs target linkedin.com
    for board in aggregator.greenhouse.boards:
        assert "linkedin" not in board.lower()
    for company in aggregator.lever.companies:
        assert "linkedin" not in company.lower()
    for feed in aggregator.rss.feeds:
        assert "linkedin.com" not in feed["url"].lower()


@patch("requests.get")
def test_greenhouse_fixture_parsing(mock_get):
    mock_response = MagicMock()
    mock_response.status_code = 200
    mock_response.json.return_value = {
        "jobs": [
            {
                "id": 999888,
                "title": "Frontend Software Engineer Intern",
                "location": {"name": "Remote"},
                "absolute_url": "https://boards.greenhouse.io/figma/jobs/999888",
                "content": "<p>Requirements: React, TypeScript, Next.js</p>",
                "updated_at": "2026-10-01T00:00:00Z",
            }
        ]
    }
    mock_get.return_value = mock_response

    fetcher = GreenhouseFetcher(boards=["figma"])
    jobs = fetcher.fetch_jobs_for_board("figma")
    assert len(jobs) == 1
    assert jobs[0]["id"] == "gh_figma_999888"
    assert jobs[0]["title"] == "Frontend Software Engineer Intern"
    assert jobs[0]["source"] == "greenhouse_ats"
    assert "React" in jobs[0]["description"]


@patch("requests.get")
def test_lever_fixture_parsing(mock_get):
    mock_response = MagicMock()
    mock_response.status_code = 200
    mock_response.json.return_value = [
        {
            "id": "lever-1234",
            "text": "Software Engineering Intern",
            "categories": {"location": "Bangalore", "workplaceType": "hybrid"},
            "hostedUrl": "https://jobs.lever.co/postman/lever-1234",
            "descriptionPlain": "Build APIs with Node.js and Python",
            "createdAt": 1791800000000,
        }
    ]
    mock_get.return_value = mock_response

    fetcher = LeverFetcher(companies=["postman"])
    jobs = fetcher.fetch_jobs_for_company("postman")
    assert len(jobs) == 1
    assert jobs[0]["id"] == "lever_postman_lever-1234"
    assert jobs[0]["title"] == "Software Engineering Intern"
    assert jobs[0]["source"] == "lever_ats"


def test_stable_deduplication():
    aggregator = JobAggregator()
    duplicate_jobs = [
        {
            "id": "job_1",
            "title": "React Intern",
            "company": "Acme",
            "url": "https://acme.com/jobs/1?utm_source=rss",
            "source": "rss",
        },
        {
            "id": "job_2",
            "title": "React Intern",
            "company": "Acme",
            "url": "https://acme.com/jobs/1",
            "source": "lever",
        },
        {
            "id": "job_3",
            "title": "Python Intern",
            "company": "Beta",
            "url": "https://beta.com/jobs/2",
            "source": "greenhouse",
        },
    ]
    deduped = aggregator._deduplicate_jobs(duplicate_jobs)
    assert len(deduped) == 2
    assert deduped[0]["id"] == "job_1"
    assert deduped[1]["id"] == "job_3"


def test_aggregator_rejects_unapproved_and_linkedin_jobs(monkeypatch):
    aggregator = JobAggregator()
    permitted_job = {
        "id": "gh_1",
        "title": "React Software Engineer Intern",
        "company": "Example",
        "location": "Remote",
        "url": "https://boards.greenhouse.io/example/jobs/1",
        "source": "greenhouse_ats",
        "description": "React TypeScript internship",
        "is_remote": True,
    }
    linkedin_job = {
        **permitted_job,
        "id": "blocked_linkedin",
        "url": "https://www.linkedin.com/jobs/view/123",
    }
    unknown_source_job = {
        **permitted_job,
        "id": "blocked_unknown",
        "source": "html_scraper",
        "url": "https://example.com/jobs/2",
    }

    monkeypatch.setattr(
        aggregator.greenhouse,
        "fetch_all",
        lambda max_per_board: [permitted_job, linkedin_job, unknown_source_job],
    )
    monkeypatch.setattr(aggregator.lever, "fetch_all", lambda max_per_company: [])
    monkeypatch.setattr(aggregator.rss, "fetch_all", lambda max_per_feed: [])
    monkeypatch.setattr(aggregator.jsearch, "api_key", "")

    jobs = aggregator.discover_jobs(
        student_skills=["React", "TypeScript"],
        save_to_db=False,
    )

    assert [job["id"] for job in jobs] == ["gh_1"]
    assert all("linkedin.com" not in job["url"] for job in jobs)


def test_e2e_mode_returns_five_permitted_matches(monkeypatch):
    monkeypatch.setattr(config, "AUTOMATION_E2E_MODE", True)

    jobs = JobAggregator().discover_jobs(
        student_skills=["Python", "FastAPI", "PostgreSQL"],
        target_role="Software Engineer Intern",
        max_results=5,
        save_to_db=False,
    )

    assert len(jobs) == 5
    assert all(job["source"] in {"greenhouse_ats", "lever_ats", "jobicy_rss"} for job in jobs)


def test_cold_start_fallback_skills_when_skills_empty(monkeypatch):
    from src.api.server import get_fallback_skills_for_role

    sde_skills = get_fallback_skills_for_role("SDE")
    assert "Python" in sde_skills
    assert "React" in sde_skills

    frontend_skills = get_fallback_skills_for_role("Frontend Engineer")
    assert "React" in frontend_skills
    assert "TypeScript" in frontend_skills

    monkeypatch.setattr(config, "AUTOMATION_E2E_MODE", True)
    jobs = JobAggregator().discover_jobs(
        student_skills=[],
        target_role="Full-Stack Software Engineer",
        max_results=5,
        save_to_db=False,
    )
    assert len(jobs) > 0

    from src.api.server import JobSearchRequest, discover_jobs
    req = JobSearchRequest(skills=[], target_role="Software Engineer Intern")
    res = discover_jobs(req, _auth=True)
    assert res["count"] > 0
    assert len(res["jobs"]) > 0


def _configured_jsearch_client() -> JSearchClient:
    client = JSearchClient()
    client.api_key = "test-rapidapi-key"
    client.headers["X-RapidAPI-Key"] = "test-rapidapi-key"
    client._throttle = lambda: None  # type: ignore[method-assign]
    return client


def test_jsearch_client_distinguishes_rate_limit_errors_timeouts_and_empty_results():
    client = _configured_jsearch_client()

    with patch("requests.get") as mock_get:
        # 1. HTTP 429 rate limit
        mock_get.return_value = MagicMock(status_code=429)
        rate_limited = client.search_jobs("Frontend Intern")
        assert isinstance(rate_limited, JSearchFetchResult)
        assert rate_limited.status == "rate_limited"
        assert rate_limited.http_status == 429
        assert rate_limited.is_error is True
        assert rate_limited.succeeded is False
        assert rate_limited.jobs == []
        assert rate_limited.checked_at is None

        # 2. Non-200 HTTP error
        mock_get.return_value = MagicMock(status_code=503)
        http_err = client.search_jobs("Frontend Intern")
        assert http_err.status == "error"
        assert http_err.http_status == 503
        assert http_err.is_error is True
        assert http_err.checked_at is None

        # 3. Non-OK JSON status payload
        mock_get.return_value = MagicMock(
            status_code=200,
            json=lambda: {"status": "ERROR", "data": {}},
        )
        bad_payload = client.search_jobs("Frontend Intern")
        assert bad_payload.status == "error"
        assert bad_payload.is_error is True
        assert bad_payload.checked_at is None

        # 4. Request timeout
        mock_get.side_effect = requests.exceptions.Timeout("read timed out")
        timed_out = client.search_jobs("Frontend Intern")
        assert timed_out.status == "timeout"
        assert timed_out.is_error is True
        assert timed_out.succeeded is False
        assert timed_out.checked_at is None

        # 5. Network / connection exception
        mock_get.side_effect = requests.exceptions.ConnectionError("dns failure")
        net_err = client.search_jobs("Frontend Intern")
        assert net_err.status == "error"
        assert net_err.is_error is True
        assert net_err.checked_at is None

        # 6. Genuine empty response (HTTP 200, status OK, zero jobs)
        mock_get.side_effect = None
        mock_get.return_value = MagicMock(
            status_code=200,
            json=lambda: {"status": "OK", "data": {"jobs": []}},
        )
        empty = client.search_jobs("Frontend Intern")
        assert empty.status == "empty"
        assert empty.http_status == 200
        assert empty.succeeded is True
        assert empty.is_error is False
        assert empty.jobs == []
        assert empty.checked_at is not None

        # 7. Live job with missing posted date stays None (never fabricated as now)
        mock_get.return_value = MagicMock(
            status_code=200,
            json=lambda: {
                "status": "OK",
                "data": {
                    "jobs": [
                        {
                            "job_id": "abc-1",
                            "job_title": "Backend Intern",
                            "employer_name": "Acme",
                            "job_apply_link": "https://acme.example/jobs/1",
                            "job_employment_types": ["INTERN"],
                            "job_posted_at_datetime_utc": None,
                        }
                    ]
                },
            },
        )
        live = client.search_jobs("Backend Intern")
        assert live.status == "ok"
        assert live.succeeded is True
        assert len(live.jobs) == 1
        assert live.jobs[0]["posted_at"] is None
        assert live.jobs[0]["last_checked_at"] == live.checked_at
        assert live.jobs[0]["is_sample"] is False
        assert live.jobs[0]["closed_at"] is None


def test_jsearch_discover_for_profile_stops_on_429_and_preserves_primary_error():
    client = _configured_jsearch_client()

    with patch("requests.get") as mock_get:
        mock_get.return_value = MagicMock(status_code=429)
        res = client.discover_for_profile(
            target_role="Frontend Intern",
            skills=["React"],
            locations=["India", "Remote"],
        )
        assert res.status == "rate_limited"
        # Must not issue a second remote call after hitting 429 on primary
        assert mock_get.call_count == 1

    with patch("requests.get") as mock_get:
        # Primary times out, secondary remote search returns empty -> do not mask timeout as empty
        mock_get.side_effect = [
            requests.exceptions.Timeout("primary timeout"),
            MagicMock(status_code=200, json=lambda: {"status": "OK", "data": {"jobs": []}}),
        ]
        res = client.discover_for_profile(
            target_role="Frontend Intern",
            skills=["React"],
            locations=["India", "Remote"],
        )
        assert res.status == "timeout"
        assert res.is_error is True
        assert res.checked_at is None


def test_regression_zero_score_unknown_date_across_timeout_and_empty_search(tmp_path, monkeypatch):
    """
    Regression test for Issue #19:
    Start with a real persisted job scored 0 with no posted date, then replay:
      1) a provider timeout
      2) a successful empty filtered search
    Verify throughout:
      - relevance_score stays 0 and posted_at stays None (unknown)
      - provider timeout does not advance last_checked_at
      - an empty filtered search alone does not set closed_at or close the job
    """
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "SUPABASE_URL", "")
    monkeypatch.setattr(config, "SUPABASE_KEY", "")
    monkeypatch.setattr(config, "AUTOMATION_E2E_MODE", False)

    local_db = SupabaseHandler()
    monkeypatch.setattr("src.job_discovery.aggregator.db_client", local_db)

    student_id = "00000000-0000-0000-0000-000000000019"
    initial_checked_at = "2026-10-20T08:00:00+00:00"
    initial_job = {
        "id": "jsearch_real_zero",
        "student_id": student_id,
        "title": "Software Engineer Intern",
        "company": "Real Co",
        "location": "Remote",
        "url": "https://real.example/jobs/zero",
        "source": "jsearch_api",
        "description": "Real listing with 0 score and unknown posted date.",
        "required_skills": ["Python"],
        "matched_skills": [],
        "relevance_score": 0,
        "match_reason": "",
        "is_remote": True,
        "job_type": "internship/entry-level",
        "employment_type": "internship",
        "publication_status": "published",
        "is_msot_post": False,
        "is_sample": False,
        "posted_at": None,
        "last_checked_at": initial_checked_at,
        "closed_at": None,
        "expires_at": None,
    }
    save_res = local_db.save_discovered_jobs([initial_job])
    assert save_res["success"] is True
    assert save_res["count"] == 1

    aggregator = JobAggregator()
    aggregator.jsearch = _configured_jsearch_client()

    # Step 1: Replay provider timeout
    with patch("requests.get", side_effect=requests.exceptions.Timeout("provider timed out")):
        timeout_jobs = aggregator.discover_jobs(
            student_skills=["Python"],
            target_role="Software Engineer Intern",
            locations=["Remote"],
            save_to_db=True,
            force_refresh=True,
            student_id=student_id,
        )

    assert timeout_jobs == []
    timeout_freshness = aggregator.get_source_freshness()
    assert timeout_freshness["jsearch_outcome"]["status"] == "timeout"
    assert timeout_freshness["jsearch_outcome"]["checked_at"] is None
    assert timeout_freshness["cached_at"] is None

    after_timeout = local_db.get_cached_jobs_for_student(student_id=student_id, max_age_hours=24)
    assert len(after_timeout) == 1
    assert after_timeout[0]["relevance_score"] == 0
    assert after_timeout[0]["posted_at"] is None
    assert after_timeout[0]["last_checked_at"] == initial_checked_at
    assert after_timeout[0]["closed_at"] is None
    assert after_timeout[0]["is_sample"] is False
    assert after_timeout[0]["publication_status"] == "published"

    # Step 2: Replay successful empty filtered search
    with patch(
        "requests.get",
        return_value=MagicMock(status_code=200, json=lambda: {"status": "OK", "data": {"jobs": []}}),
    ):
        empty_jobs = aggregator.discover_jobs(
            student_skills=["Rust"],
            target_role="Rust Kernel Intern",
            locations=["Remote"],
            save_to_db=True,
            force_refresh=True,
            student_id=student_id,
        )

    assert empty_jobs == []
    empty_freshness = aggregator.get_source_freshness()
    assert empty_freshness["jsearch_outcome"]["status"] == "empty"
    assert empty_freshness["jsearch_outcome"]["checked_at"] is not None

    after_empty = local_db.get_cached_jobs_for_student(student_id=student_id, max_age_hours=24)
    assert len(after_empty) == 1
    assert after_empty[0]["relevance_score"] == 0
    assert after_empty[0]["posted_at"] is None
    assert after_empty[0]["last_checked_at"] == initial_checked_at
    assert after_empty[0]["closed_at"] is None
    assert after_empty[0]["publication_status"] == "published"


def test_legacy_boolean_filter_matches_required_skills_special_chars_and_contract_type(monkeypatch):
    import pytest

    aggregator = JobAggregator()
    accounts_job = {
        "id": "J01",
        "title": "Accounts Intern",
        "company": "Ledger Co",
        "location": "Jaipur",
        "url": "https://boards.greenhouse.io/ledger/jobs/1",
        "source": "greenhouse_ats",
        "description": "Support monthly reconciliation.",
        "required_skills": ["Excel", "Tally"],
        "is_remote": False,
    }
    contract_cpp_job = {
        "id": "J15",
        "title": "Systems Programmer",
        "company": "Native Labs",
        "location": "Remote",
        "url": "https://jobs.lever.co/native/15",
        "source": "lever_ats",
        "description": "Low-latency engine work.",
        "required_skills": ["C++", "C#", ".NET"],
        "job_type": "contractor",
        "is_remote": True,
    }
    unrelated_eng = {
        "id": "J14",
        "title": "Frontend Engineer",
        "company": "Web Co",
        "location": "Bengaluru",
        "url": "https://boards.greenhouse.io/web/jobs/14",
        "source": "greenhouse_ats",
        "description": "React Engineer role.",
        "required_skills": ["React"],
        "is_remote": True,
    }

    monkeypatch.setattr(aggregator.greenhouse, "fetch_all", lambda max_per_board: [accounts_job, contract_cpp_job, unrelated_eng])
    monkeypatch.setattr(aggregator.lever, "fetch_all", lambda max_per_company: [])
    monkeypatch.setattr(aggregator.rss, "fetch_all", lambda max_per_feed: [])
    monkeypatch.setattr(aggregator.jsearch, "api_key", "")

    # BQP-Q01: matches via required_skills (Excel, Tally)
    acct_results = aggregator.discover_jobs(
        student_skills=["Excel", "Tally"],
        target_role="Accounts Intern",
        boolean_query='("Excel" OR "Tally") AND ("Accounts" OR "Intern")',
        save_to_db=False,
        force_refresh=True,
    )
    assert [j["id"] for j in acct_results] == ["J01"]
    assert acct_results[0]["matched_skills"] == ["Excel", "Tally"]

    # Special-char skills & contract type preserved
    cpp_results = aggregator.discover_jobs(
        student_skills=["C++", "C#", ".NET"],
        target_role="Systems Programmer",
        boolean_query='("C++" AND "C#" AND ".NET")',
        save_to_db=False,
        force_refresh=True,
    )
    assert [j["id"] for j in cpp_results] == ["J15"]
    assert cpp_results[0]["employment_type"] == "contract"
    assert cpp_results[0]["matched_skills"] == ["C++", "C#", ".NET"]

    # AG-Q22b: impossible query with no skills returns [] instead of J14 Frontend Engineer
    zero_results = aggregator.discover_jobs(
        student_skills=[],
        target_role="Aerospace Engineer",
        boolean_query="Aerospace AND Jaipur",
        save_to_db=False,
        force_refresh=True,
    )
    assert zero_results == []

    # Malformed boolean query surfaces ValueError rather than silently returning []
    with pytest.raises(ValueError):
        aggregator.discover_jobs(
            student_skills=["Python"],
            target_role="Backend Engineer",
            boolean_query="Python AND (Unclosed",
            save_to_db=False,
            force_refresh=True,
        )
