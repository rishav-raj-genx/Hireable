import sqlite3
from pathlib import Path

from src.db.supabase_client import SupabaseHandler


def _make_sqlite_handler(tmp_path: Path, monkeypatch) -> SupabaseHandler:
    from src import config

    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    handler = SupabaseHandler.__new__(SupabaseHandler)
    handler.is_live = False
    handler.supabase = None
    handler._init_local_fallback()
    return handler


def test_sqlite_save_and_read_round_trip_with_student_id(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ENVIRONMENT", "development")
    handler = _make_sqlite_handler(tmp_path, monkeypatch)

    jobs = [
        {
            "id": "job-owned-1",
            "student_id": "00000000-0000-0000-0000-000000000001",
            "title": "Backend Engineer",
            "company": "Acme",
            "location": "Remote",
            "url": "https://example.com/jobs/1",
            "source": "jsearch",
            "matched_skills": ["Python", "SQL"],
            "relevance_score": 88.5,
            "match_reason": "Strong match",
            "is_remote": True,
            "job_type": "full_time",
        },
        {
            "id": "job-global-1",
            "student_id": None,
            "title": "Frontend Intern",
            "company": "Globex",
            "location": "Bengaluru",
            "url": "https://example.com/jobs/2",
            "source": "msot",
            "matched_skills": ["TypeScript"],
            "relevance_score": 76.0,
            "match_reason": "Global post",
            "is_remote": False,
            "job_type": "internship",
        },
    ]

    result = handler.save_discovered_jobs(jobs)
    assert result == {"success": True, "source": "local_sqlite", "count": 2}

    conn = sqlite3.connect(handler.local_db_path)
    rows = conn.execute(
        "SELECT id, student_id, title, company FROM discovered_jobs ORDER BY id"
    ).fetchall()
    conn.close()
    assert rows == [
        ("job-global-1", None, "Frontend Intern", "Globex"),
        ("job-owned-1", "00000000-0000-0000-0000-000000000001", "Backend Engineer", "Acme"),
    ]

    cached = handler._get_cached_jobs_sqlite("00000000-0000-0000-0000-000000000001")
    assert len(cached) == 1
    assert cached[0]["id"] == "job-owned-1"
    assert cached[0]["student_id"] == "00000000-0000-0000-0000-000000000001"
    assert cached[0]["matched_skills"] == ["Python", "SQL"]


def test_sqlite_save_surfaces_errors_instead_of_swallowing(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ENVIRONMENT", "development")
    handler = _make_sqlite_handler(tmp_path, monkeypatch)

    # Drop discovered_jobs so INSERT fails honestly with OperationalError.
    conn = sqlite3.connect(handler.local_db_path)
    conn.execute("DROP TABLE discovered_jobs")
    conn.commit()
    conn.close()

    result = handler.save_discovered_jobs([
        {
            "id": "job-fail-1",
            "student_id": "00000000-0000-0000-0000-000000000001",
            "title": "SWE",
            "company": "Acme",
            "location": "Remote",
            "url": "https://example.com/jobs/fail",
            "source": "jsearch",
        }
    ])

    assert result["success"] is False
    assert result["source"] == "local_sqlite"
    assert result["count"] == 0
    assert result["failed_count"] == 1
    assert len(result["errors"]) == 1
    assert "no such table" in result["errors"][0].lower()
