import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import MagicMock

import requests

from src.db.supabase_client import SupabaseHandler
from src.link_checker import checker as checker_module
from src.link_checker.checker import (
    CHECK_STATUS_BLOCKED,
    CHECK_STATUS_CLOSED,
    CHECK_STATUS_DEAD,
    CHECK_STATUS_ERROR,
    CHECK_STATUS_LIVE,
    CHECK_STATUS_RATE_LIMITED,
    CHECK_STATUS_TIMEOUT,
    LiveLinkChecker,
    classify_http_status,
    detect_closed_role_banner,
    is_soft_closed_redirect,
)
from src.link_checker.job_verifier import verify_discovered_jobs


def test_classify_http_status_distinguishes_dead_transient_and_unresolved_redirects():
    assert classify_http_status(200)[0] == CHECK_STATUS_LIVE
    assert classify_http_status(404)[0] == CHECK_STATUS_DEAD
    assert classify_http_status(410)[0] == CHECK_STATUS_DEAD
    assert classify_http_status(429)[0] == CHECK_STATUS_RATE_LIMITED
    assert classify_http_status(408)[0] == CHECK_STATUS_TIMEOUT
    assert classify_http_status(504)[0] == CHECK_STATUS_TIMEOUT
    assert classify_http_status(301)[0] == CHECK_STATUS_ERROR
    assert classify_http_status(302)[0] == CHECK_STATUS_ERROR
    assert classify_http_status(403)[0] == CHECK_STATUS_ERROR
    assert classify_http_status(503)[0] == CHECK_STATUS_ERROR
    assert classify_http_status(None)[0] == CHECK_STATUS_ERROR


def test_detect_closed_role_banner_and_soft_closed_redirect():
    assert detect_closed_role_banner("Software Engineer", "We are no longer accepting applications.") is not None
    assert detect_closed_role_banner("Role Closed", "This position has been filled.") is not None
    assert detect_closed_role_banner("Software Engineer", "Join our team to build distributed APIs.") is None

    assert is_soft_closed_redirect(
        "https://boards.example.com/acme/jobs/12345",
        "https://boards.example.com/acme/jobs",
    )[0] is True
    assert is_soft_closed_redirect(
        "https://jobs.example.com/engineering/backend-123",
        "https://jobs.example.com/",
    )[0] is True
    assert is_soft_closed_redirect(
        "https://jobs.example.com/engineering/backend-123",
        "https://jobs.example.com/careers?error=true",
    )[0] is True
    assert is_soft_closed_redirect(
        "http://example.com/acme/jobs/12345",
        "https://www.example.com/acme/jobs/12345/",
    )[0] is False
    assert is_soft_closed_redirect(
        "https://boards.example.com/acme/jobs/12345",
        "https://boards.example.com/acme/jobs?gh_jid=12345",
    )[0] is False


def test_check_project_url_distinguishes_blocked_rate_limited_and_dns_errors(monkeypatch):
    checker = LiveLinkChecker(headless=True, timeout_ms=2000)

    blocked = checker.check_project_url("http://127.0.0.1:8000", save_to_db=False)
    assert blocked["check_status"] == CHECK_STATUS_BLOCKED
    assert blocked["is_live"] is False
    assert blocked["is_confirmed_offline"] is False
    assert blocked["status_code"] == 403

    dns_err = checker.check_project_url("https://non-existent-domain-12345678.invalid", save_to_db=False)
    assert dns_err["check_status"] == CHECK_STATUS_BLOCKED
    assert dns_err["is_live"] is False
    assert dns_err["is_confirmed_offline"] is False

    # Simulate browser concurrency semaphore exhaustion (429)
    fake_sem = MagicMock()
    fake_sem.acquire.return_value = False
    monkeypatch.setattr(checker_module, "_BROWSER_SEMAPHORE", fake_sem)
    monkeypatch.setattr(
        LiveLinkChecker,
        "is_safe_public_url",
        staticmethod(lambda url: (True, "Allowed for unit test")),
    )
    busy = checker.check_project_url("https://example.com", save_to_db=False)
    assert busy["check_status"] == CHECK_STATUS_RATE_LIMITED
    assert busy["status_code"] == 429
    assert busy["is_confirmed_offline"] is False
    assert any("retry" in rec.lower() for rec in busy["recommendations"])

    # Recommendations for timeout/error should not claim the site needs redeployment
    timeout_tips = checker._generate_recommendations(
        is_live=False,
        status_code=504,
        is_blank=True,
        console_errors=[],
        page_errors=["timeout"],
        mobile_friendly=False,
        load_time_ms=0,
        horizontal_overflow=False,
        check_status=CHECK_STATUS_TIMEOUT,
        failure_reason="Timed out after 5s",
    )
    assert "retry" in timeout_tips[0].lower()
    assert "vercel" not in timeout_tips[0].lower()


def test_check_job_url_handles_live_dead_soft_closed_ssrf_and_transient_errors(monkeypatch):
    class FixtureHandler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path == "/acme/jobs/live":
                body = b"<html><title>Backend Engineer</title><body>Build scalable Python APIs with our team.</body></html>"
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if self.path == "/acme/jobs/banner":
                body = b"<html><title>Expired</title><body>Sorry, this role is no longer accepting applications.</body></html>"
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if self.path == "/acme/jobs/dead404":
                self.send_response(404)
                self.end_headers()
                return
            if self.path == "/acme/jobs/dead410":
                self.send_response(410)
                self.end_headers()
                return
            if self.path == "/acme/jobs/soft-redirect":
                self.send_response(302)
                self.send_header("Location", "/acme/jobs")
                self.end_headers()
                return
            if self.path == "/acme/jobs":
                body = b"<html><title>Careers</title><body>Open positions index</body></html>"
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if self.path == "/acme/jobs/ssrf-redirect":
                self.send_response(302)
                self.send_header("Location", "http://169.254.169.254/latest/meta-data/")
                self.end_headers()
                return
            if self.path == "/acme/jobs/loop":
                self.send_response(302)
                self.send_header("Location", "/acme/jobs/loop")
                self.end_headers()
                return
            if self.path == "/acme/jobs/rate-limited":
                self.send_response(429)
                self.end_headers()
                return
            if self.path == "/acme/jobs/timeout":
                time.sleep(0.35)
                self.send_response(200)
                self.end_headers()
                return
            if self.path == "/acme/jobs/gateway-timeout":
                self.send_response(504)
                self.end_headers()
                return
            if self.path == "/acme/jobs/forbidden":
                self.send_response(403)
                self.end_headers()
                return
            if self.path == "/acme/jobs/unavailable":
                self.send_response(503)
                self.end_headers()
                return
            self.send_response(404)
            self.end_headers()

        def log_message(self, format: str, *args: object) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), FixtureHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_port}"

    def fake_safe(url: str):
        if "169.254.169.254" in url:
            return False, "Prohibited metadata destination"
        return True, "Allowed local test fixture"

    monkeypatch.setattr(LiveLinkChecker, "is_safe_public_url", staticmethod(fake_safe))
    checker = LiveLinkChecker(headless=True)

    try:
        live = checker.check_job_url(f"{base}/acme/jobs/live", timeout_s=2.0)
        assert live["check_status"] == CHECK_STATUS_LIVE
        assert live["is_live"] is True
        assert live["is_confirmed_offline"] is False

        banner = checker.check_job_url(f"{base}/acme/jobs/banner", timeout_s=2.0)
        assert banner["check_status"] == CHECK_STATUS_CLOSED
        assert banner["is_confirmed_offline"] is True
        assert "no longer accepting applications" in (banner["closed_reason"] or "").lower()

        dead404 = checker.check_job_url(f"{base}/acme/jobs/dead404", timeout_s=2.0)
        assert dead404["check_status"] == CHECK_STATUS_DEAD
        assert dead404["is_confirmed_offline"] is True

        dead410 = checker.check_job_url(f"{base}/acme/jobs/dead410", timeout_s=2.0)
        assert dead410["check_status"] == CHECK_STATUS_DEAD
        assert dead410["is_confirmed_offline"] is True

        soft = checker.check_job_url(f"{base}/acme/jobs/soft-redirect", timeout_s=2.0)
        assert soft["check_status"] == CHECK_STATUS_CLOSED
        assert soft["redirected"] is True
        assert soft["is_confirmed_offline"] is True

        ssrf = checker.check_job_url(f"{base}/acme/jobs/ssrf-redirect", timeout_s=2.0)
        assert ssrf["check_status"] == CHECK_STATUS_BLOCKED
        assert ssrf["is_confirmed_offline"] is False

        loop = checker.check_job_url(f"{base}/acme/jobs/loop", timeout_s=2.0, max_redirects=2)
        assert loop["check_status"] == CHECK_STATUS_ERROR
        assert loop["is_confirmed_offline"] is False

        rate = checker.check_job_url(f"{base}/acme/jobs/rate-limited", timeout_s=2.0)
        assert rate["check_status"] == CHECK_STATUS_RATE_LIMITED
        assert rate["is_confirmed_offline"] is False

        timed_out = checker.check_job_url(f"{base}/acme/jobs/timeout", timeout_s=0.1)
        assert timed_out["check_status"] == CHECK_STATUS_TIMEOUT
        assert timed_out["is_confirmed_offline"] is False

        gw = checker.check_job_url(f"{base}/acme/jobs/gateway-timeout", timeout_s=2.0)
        assert gw["check_status"] == CHECK_STATUS_TIMEOUT
        assert gw["is_confirmed_offline"] is False

        forbidden = checker.check_job_url(f"{base}/acme/jobs/forbidden", timeout_s=2.0)
        assert forbidden["check_status"] == CHECK_STATUS_ERROR
        assert forbidden["is_confirmed_offline"] is False

        unavail = checker.check_job_url(f"{base}/acme/jobs/unavailable", timeout_s=2.0)
        assert unavail["check_status"] == CHECK_STATUS_ERROR
        assert unavail["is_confirmed_offline"] is False
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_verify_discovered_jobs_expires_and_preserves_jobs_on_transient_errors(tmp_path, monkeypatch):
    handler = SupabaseHandler.__new__(SupabaseHandler)
    handler.supabase = None
    handler.is_live = False
    monkeypatch.setattr("src.db.supabase_client.config.DATA_DIR", tmp_path)
    handler._init_local_fallback()

    now = datetime(2026, 12, 29, 12, 0, 0, tzinfo=timezone.utc)
    old_checked = (now - timedelta(hours=12)).isoformat()
    recent_checked = (now - timedelta(hours=1)).isoformat()
    past_expiry = (now - timedelta(hours=2)).isoformat()

    seed_jobs = [
        {"id": "job-live", "url": "https://example.com/jobs/live", "last_checked_at": old_checked, "expires_at": None, "is_msot_post": False, "is_sample": False},
        {"id": "job-dead", "url": "https://example.com/jobs/dead", "last_checked_at": old_checked, "expires_at": None, "is_msot_post": False, "is_sample": False},
        {"id": "job-closed", "url": "https://example.com/jobs/closed", "last_checked_at": old_checked, "expires_at": None, "is_msot_post": False, "is_sample": False},
        {"id": "job-timeout", "url": "https://example.com/jobs/timeout", "last_checked_at": old_checked, "expires_at": None, "is_msot_post": False, "is_sample": False},
        {"id": "job-429", "url": "https://example.com/jobs/429", "last_checked_at": old_checked, "expires_at": None, "is_msot_post": False, "is_sample": False},
        {"id": "job-expired-msot", "url": "https://example.com/msot/expired", "last_checked_at": recent_checked, "expires_at": past_expiry, "is_msot_post": True, "is_sample": False},
        {"id": "job-msot-live", "url": "https://example.com/msot/live", "last_checked_at": old_checked, "expires_at": None, "is_msot_post": True, "is_sample": False},
        {"id": "job-recent", "url": "https://example.com/jobs/recent", "last_checked_at": recent_checked, "expires_at": None, "is_msot_post": False, "is_sample": False},
        {"id": "job-sample", "url": "https://example.com/jobs/sample", "last_checked_at": None, "expires_at": None, "is_msot_post": False, "is_sample": True},
    ]

    conn = sqlite3.connect(handler.local_db_path)
    for job in seed_jobs:
        conn.execute(
            """
            INSERT INTO discovered_jobs (
                id, title, company, location, url, source, publication_status,
                is_msot_post, is_sample, last_checked_at, closed_at, expires_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, NULL, ?, ?)
            """,
            (
                job["id"],
                job["id"],
                "Acme",
                "Remote",
                job["url"],
                "greenhouse",
                int(job["is_msot_post"]),
                int(job["is_sample"]),
                job["last_checked_at"],
                job["expires_at"],
                old_checked,
            ),
        )
    conn.commit()
    conn.close()

    class StubChecker:
        def check_job_url(self, url: str):
            if url.endswith("/live"):
                return {"check_status": CHECK_STATUS_LIVE, "is_live": True, "is_confirmed_offline": False}
            if url.endswith("/dead"):
                return {"check_status": CHECK_STATUS_DEAD, "is_live": False, "is_confirmed_offline": True, "closed_reason": "HTTP 404"}
            if url.endswith("/closed"):
                return {"check_status": CHECK_STATUS_CLOSED, "is_live": False, "is_confirmed_offline": True, "closed_reason": "Redirected"}
            if url.endswith("/timeout"):
                return {"check_status": CHECK_STATUS_TIMEOUT, "is_live": False, "is_confirmed_offline": False, "failure_reason": "timed out"}
            if url.endswith("/429"):
                return {"check_status": CHECK_STATUS_RATE_LIMITED, "is_live": False, "is_confirmed_offline": False, "failure_reason": "429"}
            raise AssertionError(f"Unexpected URL check: {url}")

    dry = verify_discovered_jobs(handler, StubChecker(), limit=50, recheck_after_hours=6, now=now, dry_run=True)
    assert dry["expired"] == 1
    assert dry["dead"] == 1
    assert dry["closed"] == 1
    assert dry["live"] == 1
    assert dry["skipped_recent"] == 1
    assert dry["skipped_msot"] == 1
    assert dry["skipped_sample"] == 1
    assert dry["failed_checks"] == {"timeout": 1, "rate_limited": 1, "blocked": 0, "error": 0}

    # Dry run must not mutate SQLite
    conn = sqlite3.connect(handler.local_db_path)
    statuses_after_dry = dict(conn.execute("SELECT id, publication_status FROM discovered_jobs").fetchall())
    conn.close()
    assert all(st == "published" for st in statuses_after_dry.values())

    live_run = verify_discovered_jobs(handler, StubChecker(), limit=50, recheck_after_hours=6, now=now, dry_run=False)
    assert live_run["expired"] == 1

    conn = sqlite3.connect(handler.local_db_path)
    rows = {
        row[0]: {"status": row[1], "last_checked_at": row[2], "closed_at": row[3]}
        for row in conn.execute("SELECT id, publication_status, last_checked_at, closed_at FROM discovered_jobs").fetchall()
    }
    conn.close()

    assert rows["job-live"]["status"] == "published"
    assert rows["job-live"]["last_checked_at"] == now.isoformat()
    assert rows["job-dead"]["status"] == "closed"
    assert rows["job-dead"]["closed_at"] == now.isoformat()
    assert rows["job-closed"]["status"] == "closed"
    assert rows["job-expired-msot"]["status"] == "closed"
    # Transient errors must keep job published AND avoid advancing last_checked_at
    assert rows["job-timeout"]["status"] == "published"
    assert rows["job-timeout"]["last_checked_at"] == old_checked
    assert rows["job-429"]["status"] == "published"
    assert rows["job-429"]["last_checked_at"] == old_checked
    assert rows["job-msot-live"]["status"] == "published"
    assert rows["job-recent"]["status"] == "published"
    assert rows["job-sample"]["status"] == "published"
    # No rows deleted
    assert len(rows) == len(seed_jobs)


def test_automation_worker_workflow_runs_verify_jobs_step():
    workflow = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "automation-worker.yml"
    content = workflow.read_text(encoding="utf-8")
    assert "verify-jobs" in content


def test_check_job_url_handles_request_exception(monkeypatch):
    monkeypatch.setattr(
        LiveLinkChecker,
        "is_safe_public_url",
        staticmethod(lambda url: (True, "Allowed for unit test")),
    )
    monkeypatch.setattr(
        requests.Session,
        "get",
        lambda *args, **kwargs: (_ for _ in ()).throw(requests.ConnectionError("connection reset")),
    )
    res = LiveLinkChecker().check_job_url("https://example.com/jobs/1")
    assert res["check_status"] == CHECK_STATUS_ERROR
    assert res["is_confirmed_offline"] is False
    assert "connection reset" in (res["failure_reason"] or "")
