from pathlib import Path

from src.db.supabase_client import SupabaseHandler
from src.job_discovery.aggregator import JobAggregator
from src.job_discovery.jsearch_client import JSearchClient


def test_jsearch_normalize_preserves_compensation_deadline_work_mode_eligibility_and_contract() -> None:
    stipend = JSearchClient._normalize_job({
        "job_id": "j01",
        "job_title": "Frontend Developer Intern",
        "employer_name": "Acme India",
        "job_description": "Remote internship in India offering INR 12,000 per month stipend.",
        "job_apply_link": "https://example.com/j01",
        "job_is_remote": True,
        "job_country": "IN",
        "job_employment_types": ["INTERN"],
        "job_salary_period": "MONTH",
        "job_salary_currency": "INR",
        "job_min_salary": 12000,
        "job_max_salary": 15000,
        "job_offer_expiration_datetime_utc": "2026-11-30T23:59:59Z",
    })
    assert stipend["employment_type"] == "internship"
    assert stipend["compensation_type"] == "monthly_stipend"
    assert stipend["compensation_currency"] == "INR"
    assert stipend["compensation_min"] == 12000.0
    assert stipend["compensation_max"] == 15000.0
    assert stipend["application_deadline"] == "2026-11-30T23:59:59Z"
    assert stipend["experience_level"] == "internship"
    assert stipend["field"] == "engineering"
    assert stipend["work_mode"] == "remote"
    assert stipend["remote_eligibility"] == "India"

    us_remote_expired = JSearchClient._normalize_job({
        "job_id": "j04",
        "job_title": "Technical Writer",
        "employer_name": "US Docs",
        "job_description": "Remote US only position.",
        "job_apply_link": "https://example.com/j04",
        "job_is_remote": True,
        "job_country": "US",
        "job_salary_period": "YEAR",
        "job_salary_currency": "INR",
        "job_min_salary": 360000,
        "job_offer_expiration_datetime_utc": "2025-01-01T00:00:00Z",
    })
    assert us_remote_expired["compensation_type"] == "annual_salary"
    assert us_remote_expired["compensation_min"] == 360000.0
    assert us_remote_expired["remote_eligibility"] == "US-only"
    assert us_remote_expired["application_deadline"] == "2025-01-01T00:00:00Z"
    assert us_remote_expired["field"] == "documentation"

    contract_undisclosed = JSearchClient._normalize_job({
        "job_id": "j15",
        "job_title": "Backend Contractor",
        "employer_name": "Beta",
        "job_description": "Short-term backend API build.",
        "job_apply_link": "https://example.com/j15",
        "job_employment_types": ["CONTRACTOR"],
        "job_min_salary": 50000,
    })
    assert contract_undisclosed["employment_type"] == "contract"
    assert contract_undisclosed["job_type"] == "contract"
    assert contract_undisclosed["compensation_type"] == "undisclosed"
    assert contract_undisclosed["compensation_min"] is None

    unpaid = JSearchClient._normalize_job({
        "job_id": "j16",
        "job_title": "Biology Research Intern",
        "employer_name": "BioLab",
        "job_description": "Unpaid lab internship.",
        "job_apply_link": "https://example.com/j16",
        "job_min_salary": 0,
    })
    assert unpaid["compensation_type"] == "unpaid"
    assert unpaid["compensation_min"] is None
    assert unpaid["field"] == "biology"


def test_aggregator_preserves_contract_and_structured_fields() -> None:
    aggregator = JobAggregator()
    contract_job = {
        "id": "j15",
        "title": "Python Backend Developer",
        "company": "Acme",
        "location": "Remote",
        "url": "https://boards.greenhouse.io/acme/jobs/15",
        "source": "greenhouse_ats",
        "description": "Python FastAPI contract engagement.",
        "employment_type": "contract",
        "compensation_type": "monthly_stipend",
        "compensation_currency": "INR",
        "compensation_min": 12000,
        "compensation_max": 12000,
        "application_deadline": "2026-12-31T00:00:00Z",
        "experience_level": "entry_level",
        "field": "engineering",
        "work_mode": "remote",
        "remote_eligibility": "India",
        "is_remote": True,
    }

    scored = aggregator._score_jsearch_jobs([contract_job], ["Python"], "Backend Developer")
    assert len(scored) == 1
    assert scored[0]["employment_type"] == "contract"
    assert scored[0]["job_type"] == "contract"
    assert scored[0]["compensation_type"] == "monthly_stipend"
    assert scored[0]["compensation_min"] == 12000
    assert scored[0]["remote_eligibility"] == "India"
    assert scored[0]["application_deadline"] == "2026-12-31T00:00:00Z"

    legacy = aggregator._legacy_boolean_filter(
        [contract_job],
        "Python",
        ["Python"],
        "Backend Developer",
        True,
    )
    assert len(legacy) == 1
    assert legacy[0]["employment_type"] == "contract"
    assert legacy[0]["job_type"] == "contract"
    assert legacy[0]["compensation_type"] == "monthly_stipend"
    assert legacy[0]["work_mode"] == "remote"


def test_sqlite_round_trip_preserves_structured_job_metadata(tmp_path: Path, monkeypatch) -> None:
    from src import config

    monkeypatch.setenv("ENVIRONMENT", "development")
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    handler = SupabaseHandler.__new__(SupabaseHandler)
    handler.is_live = False
    handler.supabase = None
    handler._init_local_fallback()

    res = handler.save_discovered_jobs([
        {
            "id": "j15-sqlite",
            "student_id": "00000000-0000-0000-0000-000000000002",
            "title": "Contract Frontend Engineer",
            "company": "Acme",
            "location": "Remote",
            "url": "https://example.com/jobs/15",
            "source": "jsearch_api",
            "matched_skills": ["React"],
            "relevance_score": 82.0,
            "match_reason": "Matches React",
            "is_remote": True,
            "job_type": "contract",
            "employment_type": "contract",
            "compensation_type": "monthly_stipend",
            "compensation_currency": "INR",
            "compensation_min": 12000.0,
            "compensation_max": 18000.0,
            "application_deadline": "2026-11-30T00:00:00Z",
            "experience_level": "entry_level",
            "field": "engineering",
            "work_mode": "remote",
            "remote_eligibility": "US-only",
        }
    ])
    assert res["success"] is True

    cached = handler._get_cached_jobs_sqlite("00000000-0000-0000-0000-000000000002")
    assert len(cached) == 1
    assert cached[0]["employment_type"] == "contract"
    assert cached[0]["compensation_type"] == "monthly_stipend"
    assert cached[0]["compensation_currency"] == "INR"
    assert cached[0]["compensation_min"] == 12000.0
    assert cached[0]["compensation_max"] == 18000.0
    assert cached[0]["application_deadline"] == "2026-11-30T00:00:00Z"
    assert cached[0]["experience_level"] == "entry_level"
    assert cached[0]["field"] == "engineering"
    assert cached[0]["work_mode"] == "remote"
    assert cached[0]["remote_eligibility"] == "US-only"
