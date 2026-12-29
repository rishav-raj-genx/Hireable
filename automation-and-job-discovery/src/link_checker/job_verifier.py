from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from src.link_checker.checker import (
    CHECK_STATUS_CLOSED,
    CHECK_STATUS_DEAD,
    CHECK_STATUS_LIVE,
    TRANSIENT_FAILURE_STATUSES,
)


def _parse_iso_timestamp(value: Any) -> Optional[datetime]:
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            return parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)
    except ValueError:
        return None


def verify_discovered_jobs(
    db: Any,
    checker: Any,
    *,
    limit: int = 100,
    recheck_after_hours: int = 6,
    now: Optional[datetime] = None,
    dry_run: bool = False,
) -> Dict[str, Any]:
    """Expires past-deadline postings and verifies published job URLs.

    - Past `expires_at` postings are marked `closed` with `closed_at` and `last_checked_at`.
    - Confirmed `dead` (404/410) or `closed` (soft-closed redirect / closed-role banner)
      listings are marked `closed` with `closed_at` and `last_checked_at`.
    - Confirmed `live` listings advance `last_checked_at` only.
    - Transient failures (timeout/429/blocked/error) leave `publication_status` and
      `last_checked_at` untouched so healthy jobs are never falsely closed.
    """
    current_time = now.astimezone(timezone.utc) if now else datetime.now(timezone.utc)
    now_iso = current_time.isoformat()
    recheck_cutoff = current_time - timedelta(hours=max(0, recheck_after_hours))

    summary: Dict[str, Any] = {
        "total_candidates": 0,
        "checked": 0,
        "live": 0,
        "expired": 0,
        "dead": 0,
        "closed": 0,
        "skipped_recent": 0,
        "skipped_msot": 0,
        "skipped_sample": 0,
        "failed_checks": {
            "timeout": 0,
            "rate_limited": 0,
            "blocked": 0,
            "error": 0,
        },
        "errors": [],
        "dry_run": dry_run,
    }

    rows: List[Dict[str, Any]] = db.list_published_jobs(limit=limit)
    summary["total_candidates"] = len(rows)

    for row in rows:
        job_id = str(row.get("id") or "").strip()
        if not job_id:
            continue

        if bool(row.get("is_sample")):
            summary["skipped_sample"] += 1
            continue

        expires_at = _parse_iso_timestamp(row.get("expires_at"))
        existing_closed_at = row.get("closed_at")
        if expires_at is not None and expires_at <= current_time:
            updates = {
                "publication_status": "closed",
                "closed_at": existing_closed_at or now_iso,
                "last_checked_at": now_iso,
            }
            if not dry_run:
                db.update_job_verification(job_id, updates)
            summary["expired"] += 1
            continue

        if bool(row.get("is_msot_post")):
            summary["skipped_msot"] += 1
            continue

        last_checked = _parse_iso_timestamp(row.get("last_checked_at"))
        if last_checked is not None and last_checked > recheck_cutoff:
            summary["skipped_recent"] += 1
            continue

        url = str(row.get("url") or "").strip()
        if not url:
            summary["failed_checks"]["error"] += 1
            summary["errors"].append(f"{job_id}: missing URL")
            continue

        summary["checked"] += 1
        result = checker.check_job_url(url)
        status = str(result.get("check_status") or "error")

        if status == CHECK_STATUS_LIVE:
            if not dry_run:
                db.update_job_verification(job_id, {"last_checked_at": now_iso})
            summary["live"] += 1
        elif status in (CHECK_STATUS_DEAD, CHECK_STATUS_CLOSED) and bool(
            result.get("is_confirmed_offline")
        ):
            updates = {
                "publication_status": "closed",
                "closed_at": existing_closed_at or now_iso,
                "last_checked_at": now_iso,
            }
            if not dry_run:
                db.update_job_verification(job_id, updates)
            summary[status] += 1
        elif status in TRANSIENT_FAILURE_STATUSES:
            summary["failed_checks"][status] += 1
            reason = result.get("failure_reason") or status
            summary["errors"].append(f"{job_id} ({status}): {reason}")
        else:
            summary["failed_checks"]["error"] += 1
            summary["errors"].append(f"{job_id} (error): unexpected status '{status}'")

    return summary
