import sqlite3
from pathlib import Path
from unittest.mock import MagicMock

from src.db.supabase_client import SupabaseHandler
from src.job_discovery.aggregator import JobAggregator, canonicalize_job_url


def test_canonicalize_job_url_preserves_req_ids_and_strips_tracking():
    assert (
        canonicalize_job_url("http://BOARDS.GREENHOUSE.IO/Acme/?utm_source=rss&ref=abc&gh_jid=111#apply")
        == "https://boards.greenhouse.io/Acme?gh_jid=111"
    )
    assert (
        canonicalize_job_url("https://boards.greenhouse.io/acme/jobs?req=42&utm_medium=email&jid=AbC&fbclid=9")
        == "https://boards.greenhouse.io/acme/jobs?jid=AbC&req=42"
    )
    assert (
        canonicalize_job_url("https://acme.com/jobs?jid=AbC&req=42")
        == canonicalize_job_url("http://ACME.com:80/jobs/?req=42&jid=AbC&utm_campaign=fall#top")
    )


def test_dedup_preserves_distinct_greenhouse_gh_jid_urls():
    aggregator = JobAggregator()
    jobs = [
        {
            "id": "gh_111",
            "title": "Software Engineer",
            "company": "Acme",
            "location": "Remote",
            "url": "https://boards.greenhouse.io/acme?gh_jid=111",
            "source": "greenhouse_ats",
        },
        {
            "id": "gh_222",
            "title": "Software Engineer",
            "company": "Acme",
            "location": "Remote",
            "url": "https://boards.greenhouse.io/acme?gh_jid=222",
            "source": "greenhouse_ats",
        },
    ]

    deduped = aggregator._deduplicate_jobs(jobs)
    assert len(deduped) == 2
    assert {job["id"] for job in deduped} == {"gh_111", "gh_222"}


def test_dedup_preserves_distinct_requisition_paths_with_same_company_and_title():
    aggregator = JobAggregator()
    jobs = [
        {
            "id": "req_101",
            "title": "Backend Engineer",
            "company": "Acme Corp",
            "location": "Pune, India",
            "url": "https://acme.com/jobs/101",
            "source": "greenhouse_ats",
        },
        {
            "id": "req_202",
            "title": "Backend Engineer",
            "company": "Acme Corp",
            "location": "Mumbai, India",
            "url": "https://acme.com/jobs/202",
            "source": "greenhouse_ats",
        },
    ]

    deduped = aggregator._deduplicate_jobs(jobs)
    assert len(deduped) == 2
    assert {job["location"] for job in deduped} == {"Pune, India", "Mumbai, India"}


def test_dedup_collapses_scheme_host_fragment_and_tracking_variants():
    aggregator = JobAggregator()
    jobs = [
        {
            "id": "job_http",
            "title": "Platform Engineer",
            "company": "Acme",
            "location": "Bengaluru",
            "url": "http://ACME.COM/jobs/55/?utm_source=digest&utm_medium=email#section",
            "source": "greenhouse_ats",
        },
        {
            "id": "job_https",
            "title": "Platform Engineer",
            "company": "Acme",
            "location": "Bengaluru",
            "url": "https://acme.com/jobs/55?ref=board&fbclid=xyz",
            "source": "lever_ats",
        },
    ]

    deduped = aggregator._deduplicate_jobs(jobs)
    assert len(deduped) == 1
    assert deduped[0]["url"] == "https://acme.com/jobs/55"


def test_dedup_keeps_freshest_posted_at_and_updated_location():
    aggregator = JobAggregator()
    older = {
        "id": "req_1",
        "title": "Backend Engineer",
        "company": "Acme",
        "location": "Pune, India",
        "url": "https://acme.com/jobs/55?utm_source=old",
        "source": "greenhouse_ats",
        "posted_at": "2026-10-01T00:00:00Z",
    }
    newer = {
        "id": "req_1_repost",
        "title": "Backend Engineer",
        "company": "Acme",
        "location": "Mumbai, India",
        "url": "http://ACME.com/jobs/55/",
        "source": "greenhouse_ats",
        "posted_at": "2026-12-20T00:00:00Z",
    }

    # Older seen first, newer second
    deduped_forward = aggregator._deduplicate_jobs([older, newer])
    assert len(deduped_forward) == 1
    assert deduped_forward[0]["posted_at"] == "2026-12-20T00:00:00Z"
    assert deduped_forward[0]["location"] == "Mumbai, India"

    # Newer seen first, older second
    deduped_reverse = aggregator._deduplicate_jobs([newer, older])
    assert len(deduped_reverse) == 1
    assert deduped_reverse[0]["posted_at"] == "2026-12-20T00:00:00Z"
    assert deduped_reverse[0]["location"] == "Mumbai, India"


def test_supabase_upsert_preserves_unpublished_msot_and_student_id():
    handler = SupabaseHandler.__new__(SupabaseHandler)
    handler.is_live = True

    table_mock = MagicMock()
    select_chain = MagicMock()
    in_chain = MagicMock()
    upsert_calls = []

    in_chain.execute.return_value = MagicMock(
        data=[
            {
                "id": "existing-hidden-1",
                "url": "https://acme.com/jobs/77",
                "student_id": "00000000-0000-0000-0000-000000000001",
                "publication_status": "unpublished",
                "is_msot_post": True,
            },
            {
                "id": "existing-global-msot",
                "url": "https://msot.example/jobs/88",
                "student_id": None,
                "publication_status": "published",
                "is_msot_post": True,
            },
        ]
    )
    select_chain.in_.return_value = in_chain
    table_mock.select.return_value = select_chain

    def fake_upsert(rows, **kwargs):
        upsert_calls.append((rows, kwargs))
        exec_mock = MagicMock()
        exec_mock.execute.return_value = MagicMock(data=rows)
        return exec_mock

    table_mock.upsert.side_effect = fake_upsert
    supabase_mock = MagicMock()
    supabase_mock.table.return_value = table_mock
    handler.supabase = supabase_mock

    result = handler.save_discovered_jobs([
        {
            "id": "incoming-overwrite",
            "student_id": "00000000-0000-0000-0000-000000000002",
            "title": "Software Engineer",
            "company": "Acme",
            "location": "Remote",
            "url": "http://ACME.com/jobs/77?utm_source=digest",
            "source": "greenhouse_ats",
            "publication_status": "published",
            "is_msot_post": False,
        },
        {
            "id": "incoming-claim-msot",
            "student_id": "00000000-0000-0000-0000-000000000002",
            "title": "MSOT Campus Role",
            "company": "MSOT Partner",
            "location": "Bengaluru",
            "url": "https://msot.example/jobs/88",
            "source": "greenhouse_ats",
            "publication_status": "published",
            "is_msot_post": False,
        },
        {
            "id": "incoming-brand-new",
            "student_id": "00000000-0000-0000-0000-000000000002",
            "title": "Fresh Role",
            "company": "Beta",
            "location": "Remote",
            "url": "https://beta.com/jobs/99?gh_jid=99",
            "source": "greenhouse_ats",
            "publication_status": "published",
            "is_msot_post": False,
        },
    ])

    assert result == {"success": True, "source": "supabase", "count": 3}
    assert len(upsert_calls) == 2

    new_rows, new_kwargs = upsert_calls[0]
    assert new_kwargs == {"on_conflict": "url", "ignore_duplicates": True}
    assert [row["url"] for row in new_rows] == ["https://beta.com/jobs/99?gh_jid=99"]

    updated_rows, updated_kwargs = upsert_calls[1]
    assert updated_kwargs == {"on_conflict": "url"}
    by_id = {row["id"]: row for row in updated_rows}
    assert by_id["existing-hidden-1"]["student_id"] == "00000000-0000-0000-0000-000000000001"
    assert by_id["existing-hidden-1"]["publication_status"] == "unpublished"
    assert by_id["existing-hidden-1"]["is_msot_post"] is True

    # Global MSOT post must not be claimed by a student discovery run
    assert by_id["existing-global-msot"]["student_id"] is None
    assert by_id["existing-global-msot"]["is_msot_post"] is True


def test_sqlite_save_preserves_existing_student_id_on_url_conflict(tmp_path: Path, monkeypatch):
    from src import config

    monkeypatch.setenv("ENVIRONMENT", "development")
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    handler = SupabaseHandler.__new__(SupabaseHandler)
    handler.is_live = False
    handler.supabase = None
    handler._init_local_fallback()

    handler.save_discovered_jobs([
        {
            "id": "job-owner-a",
            "student_id": "00000000-0000-0000-0000-000000000001",
            "title": "SWE",
            "company": "Acme",
            "location": "Pune",
            "url": "https://acme.com/jobs/101",
            "source": "greenhouse_ats",
        }
    ])
    handler.save_discovered_jobs([
        {
            "id": "job-owner-b",
            "student_id": "00000000-0000-0000-0000-000000000002",
            "title": "SWE Updated",
            "company": "Acme",
            "location": "Mumbai",
            "url": "http://ACME.com/jobs/101?utm_source=x",
            "source": "greenhouse_ats",
        }
    ])

    conn = sqlite3.connect(handler.local_db_path)
    rows = conn.execute("SELECT id, student_id, location, url FROM discovered_jobs").fetchall()
    conn.close()
    assert rows == [
        ("job-owner-a", "00000000-0000-0000-0000-000000000001", "Mumbai", "https://acme.com/jobs/101")
    ]
