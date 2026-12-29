import sqlite3
from pathlib import Path
from unittest.mock import MagicMock

from run import build_seed_upsert_sql
from src.db.supabase_client import SupabaseHandler


def test_supabase_save_skips_suppressed_rows_and_strips_incoming_moderation_fields():
    handler = SupabaseHandler.__new__(SupabaseHandler)
    handler.is_live = True

    table_mock = MagicMock()
    select_chain = MagicMock()
    in_chain = MagicMock()
    upsert_calls = []

    in_chain.execute.return_value = MagicMock(
        data=[
            {
                "id": "susp-1",
                "url": "https://bad.example/jobs/susp-1",
                "student_id": None,
                "publication_status": "unpublished",
                "is_msot_post": False,
                "hidden_reason": "Suspicious phishing apply form",
                "hidden_by": "admin-uuid-1",
                "hidden_at": "2026-12-28T10:00:00Z",
                "suppressed_from_refresh": True,
            },
            {
                "id": "msot-1",
                "url": "https://msot.example/jobs/1",
                "student_id": None,
                "publication_status": "published",
                "is_msot_post": True,
                "hidden_reason": None,
                "hidden_by": None,
                "hidden_at": None,
                "suppressed_from_refresh": False,
            },
        ]
    )
    select_chain.in_.return_value = in_chain
    table_mock.select.return_value = select_chain

    def fake_upsert(rows, **kwargs):
        upsert_calls.append((rows, kwargs))
        return MagicMock(execute=lambda: MagicMock(data=rows))

    table_mock.upsert.side_effect = fake_upsert
    supabase_mock = MagicMock()
    supabase_mock.table.return_value = table_mock
    handler.supabase = supabase_mock

    result = handler.save_discovered_jobs([
        {
            "id": "susp-resurrect",
            "title": "Suspicious Role",
            "company": "BadCo",
            "url": "https://bad.example/jobs/susp-1",
            "source": "greenhouse_ats",
            "publication_status": "published",
            "is_msot_post": False,
            "hidden_reason": None,
            "suppressed_from_refresh": False,
        },
        {
            "id": "msot-overwrite",
            "title": "Official MSOT Role",
            "company": "Partner",
            "url": "https://msot.example/jobs/1",
            "source": "greenhouse_ats",
            "publication_status": "published",
            "is_msot_post": False,
            "hidden_reason": "tamper attempt",
            "suppressed_from_refresh": True,
        },
    ])

    assert result["success"] is True
    assert result["skipped_suppressed"] == 1
    assert len(upsert_calls) == 1
    updated_rows, kwargs = upsert_calls[0]
    assert kwargs == {"on_conflict": "url"}
    assert len(updated_rows) == 1
    assert updated_rows[0]["id"] == "msot-1"
    assert updated_rows[0]["is_msot_post"] is True
    assert updated_rows[0]["hidden_reason"] is None
    assert updated_rows[0]["suppressed_from_refresh"] is False


def test_sqlite_save_and_cache_skip_hidden_suppressed_rows(tmp_path: Path, monkeypatch):
    from src import config

    monkeypatch.setenv("ENVIRONMENT", "development")
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    handler = SupabaseHandler.__new__(SupabaseHandler)
    handler.is_live = False
    handler.supabase = None
    handler._init_local_fallback()

    conn = sqlite3.connect(handler.local_db_path)
    conn.execute(
        """
        INSERT INTO discovered_jobs (
            id, student_id, title, company, location, url, source,
            publication_status, is_msot_post, hidden_reason, hidden_by,
            hidden_at, suppressed_from_refresh, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "susp-1",
            "student-1",
            "Bad Listing",
            "BadCo",
            "Remote",
            "https://bad.example/jobs/susp-1",
            "greenhouse_ats",
            "unpublished",
            0,
            "Suspicious link",
            "admin-1",
            "2026-12-28T10:00:00Z",
            1,
            "2026-12-29T00:00:00Z",
        ),
    )
    conn.commit()
    conn.close()

    handler.save_discovered_jobs([
        {
            "id": "susp-new",
            "student_id": "student-1",
            "title": "Bad Listing Resurrected",
            "company": "BadCo",
            "location": "Remote",
            "url": "https://bad.example/jobs/susp-1?utm_source=test",
            "source": "greenhouse_ats",
            "publication_status": "published",
            "is_msot_post": False,
        }
    ])

    conn = sqlite3.connect(handler.local_db_path)
    row = conn.execute(
        "SELECT title, publication_status, hidden_reason, suppressed_from_refresh "
        "FROM discovered_jobs WHERE id = ?",
        ("susp-1",),
    ).fetchone()
    conn.close()
    assert row == ("Bad Listing", "unpublished", "Suspicious link", 1)
    assert handler.get_cached_jobs_for_student("student-1", max_age_hours=24) == []


def test_seed_upsert_sql_never_republishes_or_overwrites_suppressed_or_msot_jobs():
    sql = build_seed_upsert_sql({
        "id": "seed-1",
        "title": "Backend Engineer",
        "company": "Acme",
        "location": "Remote",
        "url": "https://acme.example/jobs/1",
        "source": "greenhouse_ats",
        "description": "Build APIs",
        "required_skills": ["Python"],
        "matched_skills": ["Python"],
        "relevance_score": 88,
        "match_reason": "Role match",
        "is_remote": True,
        "job_type": "full_time",
        "employment_type": "full_time",
        "posted_at": "2026-12-20T00:00:00Z",
    })

    do_update_section = sql.split("DO UPDATE SET", 1)[1]
    assert "publication_status = 'published'" not in do_update_section
    assert "is_msot_post = false" in do_update_section
    assert "COALESCE(public.discovered_jobs.suppressed_from_refresh, false) = false" in do_update_section
    assert "hidden_at IS NULL" in do_update_section
    assert "publication_status NOT IN ('unpublished', 'closed', 'retired')" in do_update_section
