import json
import logging
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from src import config

logger = logging.getLogger("supabase_client")


class SupabaseHandler:
    """
    Handles pushing data to Member 1's Supabase database and Storage bucket.
    Includes automatic fallback to local SQLite when credentials are not configured yet.
    """

    def __init__(self):
        self.supabase = None
        self.is_live = False
        self._init_client()
        self._init_local_fallback()

    def _init_client(self):
        if config.SUPABASE_URL and config.SUPABASE_KEY:
            try:
                from supabase import Client, create_client

                self.supabase: Client = create_client(config.SUPABASE_URL, config.SUPABASE_KEY)
                self.is_live = True
                logger.info(f"Connected successfully to Supabase at: {config.SUPABASE_URL}")
            except Exception as e:
                logger.warning(
                    f"Failed to initialize Supabase client: {e}. Falling back to local storage."
                )
                self.is_live = False
        else:
            logger.info(
                "Supabase credentials not configured. Running in Local Storage Fallback mode."
            )
            self.is_live = False

    def check_operational(self) -> bool:
        """Verifies that Supabase is not merely configured, but verified operational with active query permissions."""
        if not self.is_live or not self.supabase:
            return False
        try:
            self.supabase.table("readiness_scores").select("student_id").limit(1).execute()
            return True
        except Exception as e:
            logger.warning(f"Supabase operational check failed: {e}")
            return False

    def _init_local_fallback(self):
        """Initializes a local SQLite fallback database inside data/local_cache.db."""
        self.local_db_path = config.DATA_DIR / "local_cache.db"
        conn = sqlite3.connect(self.local_db_path)
        cursor = conn.cursor()

        cursor.execute("""
        CREATE TABLE IF NOT EXISTS project_live_checks (
            id TEXT PRIMARY KEY,
            student_id TEXT,
            project_name TEXT,
            project_url TEXT,
            status_code INTEGER,
            is_live INTEGER,
            load_time_ms INTEGER,
            mobile_friendly INTEGER,
            screenshot_url TEXT,
            console_errors TEXT,
            network_errors TEXT,
            content_evaluation TEXT,
            quality_score REAL,
            created_at TEXT
        )
        """)

        cursor.execute("""
        CREATE TABLE IF NOT EXISTS discovered_jobs (
            id TEXT PRIMARY KEY,
            student_id TEXT,
            title TEXT,
            company TEXT,
            location TEXT,
            url TEXT UNIQUE,
            source TEXT,
            description TEXT,
            required_skills TEXT,
            matched_skills TEXT,
            relevance_score REAL,
            match_reason TEXT,
            is_remote INTEGER,
            job_type TEXT,
            employment_type TEXT DEFAULT 'full_time',
            compensation_type TEXT DEFAULT 'undisclosed',
            compensation_currency TEXT,
            compensation_min REAL,
            compensation_max REAL,
            application_deadline TEXT,
            experience_level TEXT,
            field TEXT,
            work_mode TEXT,
            remote_eligibility TEXT,
            source_publisher TEXT,
            source_attribution_url TEXT,
            publication_status TEXT DEFAULT 'unpublished',
            is_msot_post INTEGER DEFAULT 0,
            is_sample INTEGER DEFAULT 0,
            posted_at TEXT,
            last_checked_at TEXT,
            closed_at TEXT,
            expires_at TEXT,
            hidden_reason TEXT,
            hidden_by TEXT,
            hidden_at TEXT,
            suppressed_from_refresh INTEGER DEFAULT 0,
            created_at TEXT
        )
        """)

        cursor.execute("""
        CREATE TABLE IF NOT EXISTS readiness_scores (
            id TEXT PRIMARY KEY,
            student_id TEXT UNIQUE,
            total_score REAL,
            readiness_level TEXT,
            breakdown TEXT,
            top_actions TEXT,
            raw_inputs TEXT,
            algorithm_version TEXT DEFAULT 'v1.0.0',
            updated_at TEXT
        )
        """)
        readiness_columns = {
            str(row[1]) for row in cursor.execute("PRAGMA table_info(readiness_scores)").fetchall()
        }
        if "algorithm_version" not in readiness_columns:
            cursor.execute(
                "ALTER TABLE readiness_scores ADD COLUMN algorithm_version TEXT DEFAULT 'v1.0.0'"
            )
        # Migrate discovered_jobs: add any columns missing in older local SQLite caches
        job_columns = {
            str(row[1]) for row in cursor.execute("PRAGMA table_info(discovered_jobs)").fetchall()
        }
        for col_name, col_def in (
            ("student_id", "TEXT"),
            ("description", "TEXT"),
            ("required_skills", "TEXT"),
            ("employment_type", "TEXT DEFAULT 'full_time'"),
            ("compensation_type", "TEXT DEFAULT 'undisclosed'"),
            ("compensation_currency", "TEXT"),
            ("compensation_min", "REAL"),
            ("compensation_max", "REAL"),
            ("application_deadline", "TEXT"),
            ("experience_level", "TEXT"),
            ("field", "TEXT"),
            ("work_mode", "TEXT"),
            ("remote_eligibility", "TEXT"),
            ("source_publisher", "TEXT"),
            ("source_attribution_url", "TEXT"),
            ("publication_status", "TEXT DEFAULT 'unpublished'"),
            ("is_msot_post", "INTEGER DEFAULT 0"),
            ("is_sample", "INTEGER DEFAULT 0"),
            ("last_checked_at", "TEXT"),
            ("closed_at", "TEXT"),
            ("expires_at", "TEXT"),
            ("hidden_reason", "TEXT"),
            ("hidden_by", "TEXT"),
            ("hidden_at", "TEXT"),
            ("suppressed_from_refresh", "INTEGER DEFAULT 0"),
        ):
            if col_name not in job_columns:
                cursor.execute(f"ALTER TABLE discovered_jobs ADD COLUMN {col_name} {col_def}")
        conn.commit()
        conn.close()

    def upload_screenshot(
        self, local_image_path: Path, remote_filename: Optional[str] = None
    ) -> str:
        """
        Uploads screenshot to Supabase Storage bucket 'project-screenshots'.
        If Supabase is not connected, returns the local file path as file:// URI.
        """
        if not local_image_path.exists():
            return ""

        filename = remote_filename or local_image_path.name

        if self.is_live and self.supabase:
            try:
                bucket = config.SUPABASE_STORAGE_BUCKET
                with open(local_image_path, "rb") as f:
                    file_bytes = f.read()

                # Upload to Supabase Storage
                self.supabase.storage.from_(bucket).upload(
                    path=filename,
                    file=file_bytes,
                    file_options={"content-type": "image/png", "upsert": "true"},
                )
                public_url = self.supabase.storage.from_(bucket).get_public_url(filename)
                logger.info(f"Uploaded screenshot to Supabase: {public_url}")
                return public_url
            except Exception as e:
                logger.warning(
                    f"Could not upload screenshot to Supabase storage ({e}). Using local path."
                )

        return str(local_image_path.resolve())

    def save_live_link_check(self, data: Dict[str, Any]) -> Dict[str, Any]:
        """Pushes project link check result to Supabase or local SQLite."""
        import uuid

        raw_id = data.get("id")
        # Ensure valid UUID
        try:
            if raw_id:
                record_id = str(uuid.UUID(str(raw_id)))
            else:
                record_id = str(uuid.uuid4())
        except Exception:
            record_id = str(uuid.uuid4())

        payload = {
            "id": record_id,
            "student_id": data.get("student_id", "default_student"),
            "project_name": data.get("project_name", "Untitled Project"),
            "project_url": data.get("project_url", ""),
            "status_code": data.get("status_code"),
            "is_live": data.get("is_live", False),
            "load_time_ms": data.get("load_time_ms", 0),
            "mobile_friendly": data.get("mobile_friendly", False),
            "screenshot_url": data.get("screenshot_url", ""),
            "console_errors": data.get("console_errors", []),
            "network_errors": data.get("network_errors", []),
            "content_evaluation": data.get("content_evaluation", {}),
            "quality_score": data.get("quality_score", 0.0),
            "created_at": datetime.now(timezone.utc).isoformat(),
        }

        if self.is_live and self.supabase:
            try:
                res = self.supabase.table("project_live_checks").insert(payload).execute()
                return {"success": True, "source": "supabase", "data": res.data}
            except Exception as e:
                logger.error(f"Error inserting into Supabase: {e}")
                if config.is_production():
                    raise RuntimeError(f"Database write to Supabase failed in production: {e}") from e
        elif config.is_production():
            raise RuntimeError("Supabase database not connected in production; local SQLite fallback is disabled.")

        # Local SQLite storage fallback (development / testing only)
        conn = sqlite3.connect(self.local_db_path)
        cur = conn.cursor()
        cur.execute(
            """
            INSERT OR REPLACE INTO project_live_checks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        """,
            (
                payload["id"],
                payload["student_id"],
                payload["project_name"],
                payload["project_url"],
                payload["status_code"],
                int(payload["is_live"]),
                payload["load_time_ms"],
                int(payload["mobile_friendly"]),
                payload["screenshot_url"],
                json.dumps(payload["console_errors"]),
                json.dumps(payload["network_errors"]),
                json.dumps(payload["content_evaluation"]),
                payload["quality_score"],
                payload["created_at"],
            ),
        )
        conn.commit()
        conn.close()

        return {"success": True, "source": "local_sqlite", "id": record_id}

    def get_cached_jobs_for_student(
        self,
        student_id: str,
        max_age_hours: int = 24,
    ) -> List[Dict[str, Any]]:
        """
        Reads previously discovered jobs from Supabase (or local SQLite) for a student.

        Returns a non-empty list when fresh cached results exist so the caller
        can skip calling JSearch entirely — protecting the 200 calls/month free-tier quota.
        Returns [] when:
          - Supabase is not reachable (falls through to SQLite, then [] if that is also empty)
          - No rows exist for this student yet
          - All rows are older than `max_age_hours`
        """
        if not self.is_live or not self.supabase:
            return self._get_cached_jobs_sqlite(student_id, max_age_hours)

        try:
            from datetime import timedelta
            cutoff = (datetime.now(timezone.utc) - timedelta(hours=max_age_hours)).isoformat()
            res = (
                self.supabase.table("discovered_jobs")
                .select(
                    "id,title,company,location,url,source,description,"
                    "required_skills,matched_skills,relevance_score,match_reason,"
                    "is_remote,job_type,employment_type,publication_status,"
                    "is_msot_post,is_sample,posted_at,last_checked_at,closed_at,"
                    "expires_at,student_id,boolean_matched"
                )
                .eq("student_id", student_id)
                .gte("created_at", cutoff)
                .order("relevance_score", desc=True)
                .limit(50)
                .execute()
            )
            rows = res.data or []
            if rows:
                logger.info(
                    "Cache HIT — returning %d cached jobs for student '%s' from Supabase",
                    len(rows), student_id,
                )
            return rows
        except Exception as e:
            logger.warning(
                "Could not query Supabase cache for student '%s': %s — will call JSearch",
                student_id, e,
            )
            # Try SQLite fallback before giving up
            return self._get_cached_jobs_sqlite(student_id, max_age_hours)

    def _get_cached_jobs_sqlite(
        self, student_id: str, max_age_hours: int = 24
    ) -> List[Dict[str, Any]]:
        """SQLite fallback for get_cached_jobs_for_student (development / offline only)."""
        try:
            from datetime import timedelta
            cutoff = (datetime.now(timezone.utc) - timedelta(hours=max_age_hours)).isoformat()
            conn = sqlite3.connect(self.local_db_path)
            cur = conn.cursor()
            # Gracefully handle tables that predate the student_id column
            cols = {row[1] for row in cur.execute("PRAGMA table_info(discovered_jobs)").fetchall()}
            if "student_id" not in cols:
                conn.close()
                return []
            select_cols = [
                "id", "title", "company", "location", "url", "source",
                "matched_skills", "relevance_score", "match_reason",
                "is_remote", "job_type", "posted_at",
            ]
            optional_cols = [
                "description",
                "required_skills",
                "employment_type",
                "compensation_type",
                "compensation_currency",
                "compensation_min",
                "compensation_max",
                "application_deadline",
                "experience_level",
                "field",
                "work_mode",
                "remote_eligibility",
                "source_publisher",
                "source_attribution_url",
                "publication_status",
                "is_msot_post",
                "is_sample",
                "last_checked_at",
                "closed_at",
                "expires_at",
            ]
            present_optional = [c for c in optional_cols if c in cols]
            all_select_cols = select_cols + present_optional
            suppression_clauses = []
            if "suppressed_from_refresh" in cols:
                suppression_clauses.append("COALESCE(suppressed_from_refresh, 0) = 0")
            if "hidden_at" in cols:
                suppression_clauses.append("hidden_at IS NULL")
            suppression_sql = f" AND {' AND '.join(suppression_clauses)}" if suppression_clauses else ""
            cur.execute(
                f"""
                SELECT {", ".join(all_select_cols)}
                FROM discovered_jobs
                WHERE student_id = ? AND created_at >= ?{suppression_sql}
                ORDER BY relevance_score DESC
                LIMIT 50
                """,
                (student_id, cutoff),
            )
            rows = cur.fetchall()
            conn.close()
            if not rows:
                return []
            logger.info(
                "Cache HIT — returning %d cached jobs for student '%s' from SQLite",
                len(rows), student_id,
            )
            results: List[Dict[str, Any]] = []
            for r in rows:
                record: Dict[str, Any] = {
                    "id": r[0], "title": r[1], "company": r[2], "location": r[3],
                    "url": r[4], "source": r[5],
                    "matched_skills": json.loads(r[6]) if r[6] else [],
                    "relevance_score": r[7], "match_reason": r[8],
                    "is_remote": bool(r[9]), "job_type": r[10],
                    "posted_at": r[11], "student_id": student_id,
                    "publication_status": "unpublished",
                }
                for offset, col_name in enumerate(present_optional):
                    raw_val = r[len(select_cols) + offset]
                    if col_name == "required_skills":
                        record[col_name] = json.loads(raw_val) if raw_val else []
                    elif col_name in ("is_msot_post", "is_sample"):
                        record[col_name] = bool(raw_val)
                    elif col_name == "publication_status":
                        record[col_name] = raw_val or "unpublished"
                    elif col_name == "description":
                        record[col_name] = raw_val or ""
                    else:
                        record[col_name] = raw_val
                results.append(record)
            return results
        except Exception as e:
            logger.warning("SQLite cache read failed for student '%s': %s", student_id, e)
            return []

    def save_discovered_jobs(self, jobs: List[Dict[str, Any]]) -> Dict[str, Any]:
        """Pushes list of discovered jobs to Supabase or local SQLite."""
        if not jobs:
            return {"success": True, "count": 0}

        # Filter strictly to schema columns
        allowed_columns = {
            "id",
            "student_id",
            "title",
            "company",
            "location",
            "url",
            "source",
            "description",
            "required_skills",
            "matched_skills",
            "relevance_score",
            "match_reason",
            "is_remote",
            "job_type",
            "employment_type",
            "compensation_type",
            "compensation_currency",
            "compensation_min",
            "compensation_max",
            "application_deadline",
            "experience_level",
            "field",
            "work_mode",
            "remote_eligibility",
            "source_publisher",
            "source_attribution_url",
            "publication_status",
            "is_msot_post",
            "is_sample",
            "boolean_matched",
            "posted_at",
            "last_checked_at",
            "closed_at",
            "expires_at",
            "hidden_reason",
            "hidden_by",
            "hidden_at",
            "suppressed_from_refresh",
            "updated_at",
        }
        # Never let automated ingestion set or clear moderation suppression fields.
        ingestion_restricted_columns = {
            "hidden_reason",
            "hidden_by",
            "hidden_at",
            "suppressed_from_refresh",
        }
        import uuid as _uuid

        from src.job_discovery.aggregator import canonicalize_job_url

        cleaned_by_canonical: Dict[str, Dict[str, Any]] = {}
        lookup_urls: List[str] = []
        seen_lookup: set[str] = set()
        for job in jobs:
            item = {
                k: v
                for k, v in job.items()
                if k in allowed_columns and k not in ingestion_restricted_columns
            }
            raw_url = str(item.get("url") or "").strip()
            canonical_url = canonicalize_job_url(raw_url)
            if raw_url and raw_url not in seen_lookup:
                lookup_urls.append(raw_url)
                seen_lookup.add(raw_url)
            if canonical_url:
                item["url"] = canonical_url
                if canonical_url not in seen_lookup:
                    lookup_urls.append(canonical_url)
                    seen_lookup.add(canonical_url)
            # Ensure student_id is valid UUID string or None
            sid = item.get("student_id")
            if sid:
                try:
                    item["student_id"] = str(_uuid.UUID(str(sid)))
                except (ValueError, TypeError):
                    item["student_id"] = None
            dedup_key = canonical_url or str(item.get("id") or len(cleaned_by_canonical))
            cleaned_by_canonical[dedup_key] = item

        cleaned_jobs = list(cleaned_by_canonical.values())

        saved_count = 0
        if self.is_live and self.supabase:
            try:
                existing_by_canonical: Dict[str, Dict[str, Any]] = {}
                if lookup_urls:
                    existing_res = (
                        self.supabase.table("discovered_jobs")
                        .select(
                            "id, url, student_id, publication_status, is_msot_post, "
                            "hidden_reason, hidden_by, hidden_at, suppressed_from_refresh"
                        )
                        .in_("url", lookup_urls)
                        .execute()
                    )
                    for row in (existing_res.data or []):
                        if not isinstance(row, dict):
                            continue
                        row_canonical = canonicalize_job_url(str(row.get("url") or ""))
                        if row_canonical and row_canonical not in existing_by_canonical:
                            existing_by_canonical[row_canonical] = row

                new_rows: List[Dict[str, Any]] = []
                updated_rows: List[Dict[str, Any]] = []
                skipped_suppressed = 0
                for item in cleaned_jobs:
                    canonical_url = canonicalize_job_url(str(item.get("url") or ""))
                    existing = existing_by_canonical.get(canonical_url)
                    if not existing:
                        new_rows.append(item)
                        continue

                    # Never refresh or re-publish jobs explicitly hidden/suppressed by moderation.
                    if existing.get("suppressed_from_refresh") is True or existing.get("hidden_at"):
                        skipped_suppressed += 1
                        continue

                    preserved = dict(item)
                    if existing.get("id"):
                        preserved["id"] = existing["id"]
                    if existing.get("url"):
                        preserved["url"] = existing["url"]
                    # Never overwrite existing ownership or allow student ingestion to claim global MSOT posts.
                    if existing.get("student_id") is not None or existing.get("is_msot_post") is True:
                        preserved["student_id"] = existing.get("student_id")
                    if existing.get("is_msot_post") is True:
                        preserved["is_msot_post"] = True
                    existing_status = str(existing.get("publication_status") or "").strip().lower()
                    if existing_status in {"unpublished", "closed", "retired"}:
                        preserved["publication_status"] = existing_status
                    for meta_col in (
                        "hidden_reason",
                        "hidden_by",
                        "hidden_at",
                        "suppressed_from_refresh",
                    ):
                        if meta_col in existing:
                            preserved[meta_col] = existing.get(meta_col)
                    updated_rows.append(preserved)

                total_saved = 0
                if new_rows:
                    insert_res = (
                        self.supabase.table("discovered_jobs")
                        .upsert(new_rows, on_conflict="url", ignore_duplicates=True)
                        .execute()
                    )
                    total_saved += len(insert_res.data) if insert_res.data is not None else len(new_rows)
                if updated_rows:
                    update_res = (
                        self.supabase.table("discovered_jobs")
                        .upsert(updated_rows, on_conflict="url")
                        .execute()
                    )
                    total_saved += len(update_res.data) if update_res.data is not None else len(updated_rows)

                result_payload: Dict[str, Any] = {
                    "success": True,
                    "source": "supabase",
                    "count": total_saved,
                }
                if skipped_suppressed:
                    result_payload["skipped_suppressed"] = skipped_suppressed
                return result_payload
            except Exception as e:
                logger.error(f"Error upserting jobs into Supabase: {e}")
                if config.is_production():
                    raise RuntimeError(f"Database upsert to Supabase failed in production: {e}") from e
        elif config.is_production():
            raise RuntimeError("Supabase database not connected in production; local SQLite fallback is disabled.")

        # Local fallback (development / testing only)
        conn = sqlite3.connect(self.local_db_path)
        errors: List[str] = []
        now_iso = datetime.now(timezone.utc).isoformat()
        try:
            cur = conn.cursor()
            for job in jobs:
                raw_sid = job.get("student_id")
                sqlite_student_id = (
                    str(raw_sid).strip()
                    if raw_sid is not None and str(raw_sid).strip()
                    else None
                )
                canonical_url = canonicalize_job_url(str(job.get("url") or ""))
                sqlite_url = canonical_url or job.get("url")
                sqlite_id = job.get("id")
                sqlite_status = job.get("publication_status") or "unpublished"
                try:
                    existing_row = cur.execute(
                        "SELECT id, student_id, publication_status, is_msot_post, "
                        "hidden_reason, hidden_by, hidden_at, suppressed_from_refresh "
                        "FROM discovered_jobs WHERE url = ?",
                        (sqlite_url,),
                    ).fetchone()
                    sqlite_is_msot = int(bool(job.get("is_msot_post", False)))
                    sqlite_hidden_reason = None
                    sqlite_hidden_by = None
                    sqlite_hidden_at = None
                    sqlite_suppressed = 0
                    if existing_row:
                        if bool(existing_row[7]) or existing_row[6]:
                            continue
                        sqlite_id = existing_row[0]
                        if existing_row[1] is not None or bool(existing_row[3]):
                            sqlite_student_id = existing_row[1]
                        if bool(existing_row[3]):
                            sqlite_is_msot = 1
                        existing_status = str(existing_row[2] or "").strip().lower()
                        if existing_status in {"unpublished", "closed", "retired"}:
                            sqlite_status = existing_status
                        sqlite_hidden_reason = existing_row[4]
                        sqlite_hidden_by = existing_row[5]
                        sqlite_hidden_at = existing_row[6]
                        sqlite_suppressed = int(bool(existing_row[7]))
                    cur.execute(
                        """
                        INSERT OR REPLACE INTO discovered_jobs (
                            id, student_id, title, company, location, url,
                            source, description, required_skills, matched_skills,
                            relevance_score, match_reason, is_remote, job_type,
                            employment_type, compensation_type,
                            compensation_currency, compensation_min,
                            compensation_max, application_deadline,
                            experience_level, field, work_mode,
                            remote_eligibility, source_publisher,
                            source_attribution_url, publication_status,
                            is_msot_post, is_sample, posted_at,
                            last_checked_at, closed_at, expires_at,
                            hidden_reason, hidden_by, hidden_at,
                            suppressed_from_refresh, created_at
                        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                        """,
                        (
                            sqlite_id,
                            sqlite_student_id,
                            job.get("title"),
                            job.get("company"),
                            job.get("location"),
                            sqlite_url,
                            job.get("source"),
                            job.get("description", ""),
                            json.dumps(job.get("required_skills", [])),
                            json.dumps(job.get("matched_skills", [])),
                            job.get("relevance_score"),
                            job.get("match_reason", ""),
                            int(bool(job.get("is_remote", False))),
                            job.get("job_type", "internship/entry-level"),
                            job.get("employment_type", "full_time"),
                            job.get("compensation_type", "undisclosed"),
                            job.get("compensation_currency"),
                            job.get("compensation_min"),
                            job.get("compensation_max"),
                            job.get("application_deadline"),
                            job.get("experience_level"),
                            job.get("field"),
                            job.get("work_mode"),
                            job.get("remote_eligibility"),
                            job.get("source_publisher"),
                            job.get("source_attribution_url"),
                            sqlite_status,
                            sqlite_is_msot,
                            int(bool(job.get("is_sample", False))),
                            job.get("posted_at"),
                            job.get("last_checked_at"),
                            job.get("closed_at"),
                            job.get("expires_at"),
                            sqlite_hidden_reason,
                            sqlite_hidden_by,
                            sqlite_hidden_at,
                            sqlite_suppressed,
                            job.get("created_at") or now_iso,
                        ),
                    )
                    saved_count += 1
                except Exception as e:
                    err_msg = f"Job {job.get('id')}: {e}"
                    logger.error("Could not save discovered job to SQLite (%s)", err_msg)
                    errors.append(err_msg)
            conn.commit()
        finally:
            conn.close()

        result: Dict[str, Any] = {
            "success": len(errors) == 0,
            "source": "local_sqlite",
            "count": saved_count,
        }
        if errors:
            result["failed_count"] = len(errors)
            result["errors"] = errors
        return result

    def list_published_jobs(self, limit: int = 100) -> List[Dict[str, Any]]:
        """Lists published discovered_jobs rows for expiry and link verification."""
        if self.is_live and self.supabase:
            res = (
                self.supabase.table("discovered_jobs")
                .select(
                    "id,url,publication_status,is_msot_post,is_sample,"
                    "last_checked_at,closed_at,expires_at,posted_at"
                )
                .eq("publication_status", "published")
                .order("last_checked_at", desc=False, nullsfirst=True)
                .limit(limit)
                .execute()
            )
            return list(res.data or [])

        if config.is_production():
            raise RuntimeError(
                "Supabase database not connected in production; local SQLite fallback is disabled."
            )

        conn = sqlite3.connect(self.local_db_path)
        try:
            cur = conn.cursor()
            cur.execute(
                """
                SELECT id, url, publication_status, is_msot_post, is_sample,
                       last_checked_at, closed_at, expires_at, posted_at
                FROM discovered_jobs
                WHERE publication_status = 'published'
                ORDER BY CASE WHEN last_checked_at IS NULL THEN 0 ELSE 1 END,
                         last_checked_at ASC
                LIMIT ?
                """,
                (limit,),
            )
            rows = cur.fetchall()
            return [
                {
                    "id": r[0],
                    "url": r[1],
                    "publication_status": r[2],
                    "is_msot_post": bool(r[3]),
                    "is_sample": bool(r[4]),
                    "last_checked_at": r[5],
                    "closed_at": r[6],
                    "expires_at": r[7],
                    "posted_at": r[8],
                }
                for r in rows
            ]
        finally:
            conn.close()

    def update_job_verification(self, job_id: str, updates: Dict[str, Any]) -> bool:
        """Updates lifecycle fields on a single discovered_jobs row without deleting history."""
        allowed = {"publication_status", "last_checked_at", "closed_at", "expires_at"}
        payload = {k: v for k, v in updates.items() if k in allowed}
        if not payload:
            return False

        if self.is_live and self.supabase:
            supabase_payload = dict(payload)
            supabase_payload["updated_at"] = datetime.now(timezone.utc).isoformat()
            self.supabase.table("discovered_jobs").update(supabase_payload).eq("id", job_id).execute()
            return True

        if config.is_production():
            raise RuntimeError(
                "Supabase database not connected in production; local SQLite fallback is disabled."
            )

        assignments = ", ".join(f"{col} = ?" for col in payload.keys())
        values = list(payload.values()) + [job_id]
        conn = sqlite3.connect(self.local_db_path)
        try:
            cur = conn.cursor()
            cur.execute(f"UPDATE discovered_jobs SET {assignments} WHERE id = ?", values)
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()

    def save_readiness_score(self, score_data: Dict[str, Any]) -> Dict[str, Any]:
        """Pushes placement readiness score to Supabase or local SQLite."""
        student_id = score_data.get("student_id", "default_student")
        payload = {
            "student_id": student_id,
            "total_score": score_data.get("total_score", 0.0),
            "readiness_level": score_data.get("readiness_level", "Not ready"),
            "breakdown": score_data.get("breakdown", {}),
            "top_actions": score_data.get("top_actions", []),
            "raw_inputs": score_data.get("raw_inputs", {}),
            "algorithm_version": score_data.get("algorithm_version", "v1.0.0"),
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }

        if self.is_live and self.supabase:
            try:
                res = (
                    self.supabase.table("readiness_scores")
                    .upsert(payload, on_conflict="student_id")
                    .execute()
                )
                return {"success": True, "source": "supabase", "data": res.data}
            except Exception as e:
                logger.error(f"Error upserting readiness score to Supabase: {e}")
                if config.is_production():
                    raise RuntimeError(f"Database upsert to Supabase failed in production: {e}") from e
        elif config.is_production():
            raise RuntimeError("Supabase database not connected in production; local SQLite fallback is disabled.")

        # Local SQLite storage fallback (development / testing only)
        conn = sqlite3.connect(self.local_db_path)
        cur = conn.cursor()
        cur.execute(
            """
            INSERT OR REPLACE INTO readiness_scores (
                id, student_id, total_score, readiness_level, breakdown,
                top_actions, raw_inputs, algorithm_version, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?)
        """,
            (
                f"score_{student_id}",
                student_id,
                payload["total_score"],
                payload["readiness_level"],
                json.dumps(payload["breakdown"]),
                json.dumps(payload["top_actions"]),
                json.dumps(payload["raw_inputs"]),
                payload["algorithm_version"],
                payload["updated_at"],
            ),
        )
        conn.commit()
        conn.close()

        return {"success": True, "source": "local_sqlite", "student_id": student_id}

    def get_latest_mock_interview(self, student_id: str) -> Optional[Dict[str, Any]]:
        """
        Retrieves the latest mock interview attempt for a student.
        AUTHORITATIVE TABLE: `mock_interview_results` (ordered by created_at DESC).
        FALLBACK TABLE: `interview_sessions` (for legacy/alternative platform sessions).
        """
        if not self.is_live or not self.supabase:
            return None

        # 1. Authoritative: mock_interview_results
        try:
            res = (
                self.supabase.table("mock_interview_results")
                .select(
                    "interview_score, technical_score, communication_score, behavioral_score, feedback_notes, strengths, weak_areas, attempt_number, created_at"
                )
                .eq("student_id", student_id)
                .order("created_at", desc=True)
                .limit(1)
                .execute()
            )
            if res.data and len(res.data) > 0:
                record = res.data[0]
                return {
                    "source_table": "mock_interview_results",
                    "interview_score": float(record.get("interview_score", 0.0)),
                    "technical_score": float(record.get("technical_score", 0.0)),
                    "communication_score": float(record.get("communication_score", 0.0)),
                    "behavioral_score": float(record.get("behavioral_score", 0.0)),
                    "feedback_notes": record.get("feedback_notes", ""),
                    "strengths": record.get("strengths", []),
                    "weak_areas": record.get("weak_areas", []),
                    "attempt_number": record.get("attempt_number", 1),
                }
        except Exception as e:
            logger.warning(f"Could not query mock_interview_results for {student_id}: {e}")

        # 2. Resilient Fallback: interview_sessions.result
        try:
            res = (
                self.supabase.table("interview_sessions")
                .select("result, created_at")
                .eq("student_id", student_id)
                .order("created_at", desc=True)
                .limit(1)
                .execute()
            )
            if res.data and len(res.data) > 0:
                session = res.data[0]
                result_obj = session.get("result") or {}
                if isinstance(result_obj, dict):
                    score = result_obj.get("interview_score") or result_obj.get("score") or 0.0
                    return {
                        "source_table": "interview_sessions",
                        "interview_score": float(score),
                        "feedback_notes": result_obj.get("feedback_notes", ""),
                        "strengths": result_obj.get("strengths", []),
                        "weak_areas": result_obj.get("weak_areas", []),
                    }
        except Exception as e:
            logger.debug(f"Fallback check on interview_sessions returned: {e}")

        return None


# Singleton instance
db_client = SupabaseHandler()
