"""
JSearch API client — replaces the custom Greenhouse/Lever/RSS scrapers.
Uses the JSearch v5 search-v2 endpoint on RapidAPI.
Free tier: 200 requests/month. Each request returns up to 10 jobs.
"""
import hashlib
import logging
import re
import time
import urllib.parse
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional

import requests

from src import config

logger = logging.getLogger("jsearch_client")

JSEARCH_BASE_URL = "https://jsearch.p.rapidapi.com/search-v2"
JSEARCH_HOST = "jsearch.p.rapidapi.com"
FORBIDDEN_JOB_HOSTS = frozenset({"linkedin.com", "www.linkedin.com"})

JSearchOutcomeStatus = Literal[
    "ok",
    "empty",
    "rate_limited",
    "timeout",
    "error",
    "unconfigured",
]


@dataclass(frozen=True)
class JSearchFetchResult:
    """Typed fetch outcome distinguishing live jobs, genuine empty results, and failures."""

    status: JSearchOutcomeStatus
    jobs: List[Dict[str, Any]] = field(default_factory=list)
    http_status: Optional[int] = None
    error: Optional[str] = None
    checked_at: Optional[str] = None

    @property
    def is_error(self) -> bool:
        return self.status in {"rate_limited", "timeout", "error"}

    @property
    def succeeded(self) -> bool:
        return self.status in {"ok", "empty"}

    def to_dict(self) -> Dict[str, Any]:
        return {
            "status": self.status,
            "count": len(self.jobs),
            "http_status": self.http_status,
            "error": self.error,
            "checked_at": self.checked_at,
        }


class JSearchClient:
    """
    Fetches live job postings from JSearch (RapidAPI).
    Aggregates results across Google Jobs, Indeed, LinkedIn, Glassdoor, and more.
    Falls back gracefully when the API key is not configured.
    """

    REQUEST_TIMEOUT = 15  # seconds

    def __init__(self):
        self.api_key = config.JSEARCH_API_KEY
        self.headers = {
            "X-RapidAPI-Key": self.api_key,
            "X-RapidAPI-Host": JSEARCH_HOST,
        }
        self._last_request_time: float = 0.0

    @property
    def is_configured(self) -> bool:
        return bool(self.api_key and self.api_key != "YOUR_RAPIDAPI_KEY_HERE")

    def _throttle(self) -> None:
        """Ensure at least 0.5s between requests to stay within rate limits."""
        elapsed = time.time() - self._last_request_time
        if elapsed < 0.5:
            time.sleep(0.5 - elapsed)

    def search_jobs(
        self,
        query: str,
        num_pages: int = 1,
        date_posted: str = "month",
        employment_types: Optional[str] = None,
        remote_only: bool = False,
    ) -> JSearchFetchResult:
        """
        Search for jobs using JSearch API.

        Args:
            query: Free-form search query, e.g. "Frontend Engineer internship in Bangalore"
            num_pages: Number of result pages (each page ~10 jobs). Keep low for free tier.
            date_posted: "all", "today", "3days", "week", "month"
            employment_types: Comma-separated JSearch types e.g. "INTERN,FULLTIME"
            remote_only: If True, only return remote positions

        Returns:
            JSearchFetchResult distinguishing ok, empty, rate_limited, timeout, error, and unconfigured
        """
        if not self.is_configured:
            logger.warning("JSearch API key not configured. Skipping JSearch fetch.")
            return JSearchFetchResult(
                status="unconfigured",
                error="JSearch API key not configured.",
            )

        self._throttle()
        params: Dict[str, Any] = {
            "query": query,
            "num_pages": num_pages,
            "date_posted": date_posted,
        }
        if employment_types:
            params["employment_types"] = employment_types
        if remote_only:
            params["work_from_home"] = "true"

        try:
            self._last_request_time = time.time()
            resp = requests.get(
                JSEARCH_BASE_URL,
                headers=self.headers,
                params=params,
                timeout=self.REQUEST_TIMEOUT,
            )

            if resp.status_code == 429:
                logger.warning(
                    "JSearch API rate limit hit (429). Monthly quota may be exhausted."
                )
                return JSearchFetchResult(
                    status="rate_limited",
                    http_status=429,
                    error="JSearch API rate limit hit (429).",
                )
            if resp.status_code != 200:
                logger.warning(
                    "JSearch returned HTTP %d for query '%s'", resp.status_code, query
                )
                return JSearchFetchResult(
                    status="error",
                    http_status=resp.status_code,
                    error=f"JSearch returned HTTP {resp.status_code}.",
                )

            data = resp.json()
            if not isinstance(data, dict) or data.get("status") != "OK":
                bad_status = data.get("status") if isinstance(data, dict) else type(data).__name__
                logger.warning("JSearch response status not OK: %s", bad_status)
                return JSearchFetchResult(
                    status="error",
                    http_status=resp.status_code,
                    error=f"JSearch response status not OK: {bad_status}",
                )

            checked_at = datetime.now(timezone.utc).isoformat()
            raw_data = data.get("data")
            raw_jobs = raw_data.get("jobs", []) if isinstance(raw_data, dict) else []
            normalized_jobs: List[Dict[str, Any]] = []
            for job in (raw_jobs or []):
                if not job:
                    continue
                normalized = self._normalize_job(job, checked_at=checked_at)
                if normalized is not None:
                    normalized_jobs.append(normalized)
            if not normalized_jobs:
                return JSearchFetchResult(
                    status="empty",
                    jobs=[],
                    http_status=200,
                    checked_at=checked_at,
                )
            return JSearchFetchResult(
                status="ok",
                jobs=normalized_jobs,
                http_status=200,
                checked_at=checked_at,
            )

        except requests.exceptions.Timeout:
            logger.error("JSearch request timed out for query: '%s'", query)
            return JSearchFetchResult(
                status="timeout",
                error=f"JSearch request timed out for query: '{query}'",
            )
        except Exception as exc:
            logger.error("JSearch fetch error for query '%s': %s", query, exc)
            return JSearchFetchResult(
                status="error",
                error=str(exc),
            )

    def discover_for_profile(
        self,
        target_role: str,
        skills: List[str],
        locations: Optional[List[str]] = None,
        max_results: int = 20,
    ) -> JSearchFetchResult:
        """
        High-level method: builds a smart search query from a student profile and
        fetches matching jobs. This is the primary entry point called by the aggregator.

        Automatically detects internship vs full-time from the role string so that
        a Frontend Engineer intern query does NOT return senior backend roles.

        Args:
            target_role: e.g. "Frontend Engineer" or "Python Backend Intern"
            skills: e.g. ["React", "TypeScript", "CSS"]
            locations: e.g. ["India", "Bangalore", "Remote"]
            max_results: cap on results returned

        Returns:
            JSearchFetchResult containing normalized jobs and explicit fetch status
        """
        if not self.is_configured:
            return JSearchFetchResult(
                status="unconfigured",
                error="JSearch API key not configured.",
            )

        effective_locations = locations or ["India", "Remote"]

        # Infer employment type from the role string
        role_lower = target_role.lower()
        if any(k in role_lower for k in ("intern", "internship", "trainee")):
            emp_types = "INTERN"
        else:
            emp_types = "FULLTIME,CONTRACTOR"

        # Primary query: role + primary location
        primary_location = effective_locations[0] if effective_locations else "India"
        primary_query = f"{target_role} in {primary_location}"
        primary_result = self.search_jobs(
            query=primary_query,
            num_pages=1,
            date_posted="month",
            employment_types=emp_types,
        )
        if primary_result.status == "rate_limited":
            return primary_result

        all_jobs: List[Dict[str, Any]] = list(primary_result.jobs)

        # Secondary query: remote jobs if locations include remote and we need more
        has_remote = any("remote" in loc.lower() for loc in effective_locations)
        if has_remote and len(all_jobs) < max_results:
            remote_result = self.search_jobs(
                query=f"{target_role} remote",
                num_pages=1,
                date_posted="month",
                employment_types=emp_types,
                remote_only=True,
            )
            existing_ids = {j["id"] for j in all_jobs}
            for job in remote_result.jobs:
                if job["id"] not in existing_ids:
                    all_jobs.append(job)
                    existing_ids.add(job["id"])

            if all_jobs:
                return JSearchFetchResult(
                    status="ok",
                    jobs=all_jobs[:max_results],
                    http_status=200,
                    error=remote_result.error or primary_result.error,
                    checked_at=remote_result.checked_at or primary_result.checked_at,
                )
            if remote_result.status == "rate_limited":
                return remote_result
            if primary_result.is_error:
                return primary_result
            if remote_result.is_error:
                return remote_result
            return JSearchFetchResult(
                status="empty",
                jobs=[],
                http_status=200,
                checked_at=remote_result.checked_at or primary_result.checked_at,
            )

        return JSearchFetchResult(
            status=primary_result.status,
            jobs=all_jobs[:max_results],
            http_status=primary_result.http_status,
            error=primary_result.error,
            checked_at=primary_result.checked_at,
        )

    @staticmethod
    def _parse_employment_type(raw: Dict[str, Any], title: str) -> str:
        emp_types_raw: list = raw.get("job_employment_types", []) or []
        if emp_types_raw:
            first = str(emp_types_raw[0] or "").strip().upper()
            if first == "INTERN":
                return "internship"
            if first in ("PARTTIME", "PART_TIME"):
                return "part_time"
            if first in ("CONTRACTOR", "CONTRACT"):
                return "contract"
            if first in ("FULLTIME", "FULL_TIME"):
                return "full_time"
        if re.search(r"\b(contract|contractor|freelance)\b", title, re.IGNORECASE):
            return "contract"
        if re.search(r"\bpart[\s-]?time\b", title, re.IGNORECASE):
            return "part_time"
        if re.search(r"\b(intern|internship|co-op|trainee)\b", title, re.IGNORECASE):
            return "internship"
        return "full_time"

    @staticmethod
    def _parse_compensation(raw: Dict[str, Any], text: str) -> Dict[str, Any]:
        period = str(raw.get("job_salary_period") or "").strip().upper()
        raw_min = raw.get("job_min_salary")
        raw_max = raw.get("job_max_salary")
        currency = str(raw.get("job_salary_currency") or "").strip().upper() or None

        min_val = float(raw_min) if isinstance(raw_min, (int, float)) and raw_min >= 0 else None
        max_val = float(raw_max) if isinstance(raw_max, (int, float)) and raw_max >= 0 else None

        comp_type = "undisclosed"
        if period in ("MONTH", "MONTHLY"):
            comp_type = "monthly_stipend"
        elif period in ("YEAR", "YEARLY", "ANNUAL"):
            comp_type = "annual_salary"
        elif period == "UNPAID" or re.search(r"\bunpaid\b", text, re.IGNORECASE):
            comp_type = "unpaid"
        elif re.search(r"\b(?:per\s+month|/\s*mo(?:nth)?|monthly\s+stipend|stipend)\b", text, re.IGNORECASE):
            comp_type = "monthly_stipend"
        elif re.search(r"\b(?:per\s+annum|per\s+year|/\s*yr|/\s*year|lpa|p\.a\.|annual\s+salary)\b", text, re.IGNORECASE):
            comp_type = "annual_salary"

        if comp_type in ("unpaid", "undisclosed"):
            return {
                "compensation_type": comp_type,
                "compensation_currency": None,
                "compensation_min": None,
                "compensation_max": None,
            }
        return {
            "compensation_type": comp_type,
            "compensation_currency": currency,
            "compensation_min": min_val,
            "compensation_max": max_val,
        }

    @staticmethod
    def _parse_experience_level(raw: Dict[str, Any], title: str) -> Optional[str]:
        if re.search(r"\b(intern|internship|co-op|trainee)\b", title, re.IGNORECASE):
            return "internship"
        if re.search(r"\b(staff|principal|lead|manager|director)\b", title, re.IGNORECASE):
            return "lead"
        if re.search(r"\b(senior|sr\.?)\b", title, re.IGNORECASE):
            return "senior"
        if re.search(r"\b(junior|jr\.?|entry[\s-]?level|graduate|fresher)\b", title, re.IGNORECASE):
            return "entry_level"
        req_exp = raw.get("job_required_experience")
        if isinstance(req_exp, dict):
            if req_exp.get("no_experience_required") is True:
                return "entry_level"
            months = req_exp.get("required_experience_in_months")
            if isinstance(months, (int, float)) and months >= 0:
                if months <= 12:
                    return "entry_level"
                if months <= 48:
                    return "mid_level"
                return "senior"
        return None

    @staticmethod
    def _parse_field(title: str) -> Optional[str]:
        if re.search(r"\b(technical\s+writer|documentation|tech\s+docs)\b", title, re.IGNORECASE):
            return "documentation"
        if re.search(r"\b(biology|biotech|wet\s+lab|laboratory|bioinformatics)\b", title, re.IGNORECASE):
            return "biology"
        if re.search(r"\b(data\s+(?:scientist|analyst|engineer)|analytics|machine\s+learning|\bml\b)\b", title, re.IGNORECASE):
            return "data"
        if re.search(r"\b(designer|ux|ui/ux|graphic|product\s+design)\b", title, re.IGNORECASE):
            return "design"
        if re.search(r"\b(product\s+manager|product\s+analyst|pm)\b", title, re.IGNORECASE):
            return "product"
        if re.search(r"\b(marketing|seo|content\s+strategist)\b", title, re.IGNORECASE):
            return "marketing"
        if re.search(r"\b(sales|account\s+executive|business\s+development)\b", title, re.IGNORECASE):
            return "sales"
        if re.search(r"\b(finance|accountant|audit)\b", title, re.IGNORECASE):
            return "finance"
        if re.search(r"\b(operations|supply\s+chain|logistics)\b", title, re.IGNORECASE):
            return "operations"
        if re.search(r"\b(hr|human\s+resources|recruiter|talent)\b", title, re.IGNORECASE):
            return "hr"
        if re.search(r"\b(software|engineer|developer|frontend|backend|fullstack|devops|sre|qa|sde|cloud)\b", title, re.IGNORECASE):
            return "engineering"
        return None

    @staticmethod
    def _parse_work_mode_and_eligibility(
        raw: Dict[str, Any],
        is_remote: bool,
        location: str,
        title: str,
        description: str,
    ) -> tuple[Optional[str], Optional[str]]:
        if re.search(r"\bhybrid\b", f"{location} {title}", re.IGNORECASE):
            work_mode: Optional[str] = "hybrid"
        elif is_remote:
            work_mode = "remote"
        elif re.search(r"\b(?:on[\s-]?site|in[\s-]?office)\b", f"{location} {title}", re.IGNORECASE):
            work_mode = "onsite"
        else:
            work_mode = None

        if work_mode not in ("remote", "hybrid"):
            return work_mode, None

        combined = f"{location}\n{description}"
        if re.search(r"\b(?:us|u\.s\.|united\s+states)\s+only\b|\bmust\s+(?:reside|be\s+located|live)\s+in\s+(?:the\s+)?(?:us|u\.s\.|united\s+states)\b", combined, re.IGNORECASE):
            return work_mode, "US-only"
        if re.search(r"\bindia\s+only\b|\bmust\s+(?:reside|be\s+located|live)\s+in\s+india\b", combined, re.IGNORECASE):
            return work_mode, "India-only"
        if re.search(r"\b(?:eu|europe)\s+only\b", combined, re.IGNORECASE):
            return work_mode, "EU-only"
        if re.search(r"\b(?:uk|united\s+kingdom)\s+only\b", combined, re.IGNORECASE):
            return work_mode, "UK-only"
        if re.search(r"\b(?:global|worldwide|anywhere|work\s+from\s+anywhere)\b", combined, re.IGNORECASE):
            return work_mode, "Global"

        country = str(raw.get("job_country") or "").strip()
        if country:
            upper = country.upper()
            if upper in ("US", "USA"):
                return work_mode, "US"
            if upper in ("IN", "INDIA"):
                return work_mode, "India"
            return work_mode, country
        return work_mode, None

    @staticmethod
    def _is_valid_permitted_url(raw_url: str) -> bool:
        cleaned = raw_url.strip()
        if not cleaned:
            return False
        parsed = urllib.parse.urlparse(cleaned)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            return False
        hostname = parsed.hostname.lower()
        return hostname not in FORBIDDEN_JOB_HOSTS and not hostname.endswith(".linkedin.com")

    @staticmethod
    def _normalize_job(
        raw: Dict[str, Any],
        checked_at: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """Convert a raw JSearch job object to our internal schema."""
        raw_apply_link = str(raw.get("job_apply_link") or "").strip()
        raw_google_link = str(raw.get("job_google_link") or "").strip()

        if raw_apply_link:
            if not JSearchClient._is_valid_permitted_url(raw_apply_link):
                logger.warning("Rejected disallowed or invalid JSearch apply URL host")
                return None
            apply_link = raw_apply_link
        elif raw_google_link:
            if not JSearchClient._is_valid_permitted_url(raw_google_link):
                logger.warning("Rejected disallowed or invalid JSearch google URL host")
                return None
            apply_link = raw_google_link
        else:
            logger.warning("Skipped JSearch job missing apply and attribution links")
            return None

        source_publisher = str(raw.get("job_publisher") or "").strip() or None
        source_attribution_url = (
            raw_google_link
            if raw_google_link and JSearchClient._is_valid_permitted_url(raw_google_link)
            else None
        )

        job_id = raw.get("job_id", "")
        uid = (
            hashlib.md5(job_id.encode("utf-8")).hexdigest()[:16]
            if job_id
            else hashlib.md5(str(raw).encode("utf-8")).hexdigest()[:16]
        )

        title = raw.get("job_title", "") or ""
        company = raw.get("employer_name", "") or "Unknown"
        description = raw.get("job_description", "") or ""

        # Build a clean location string
        city = raw.get("job_city", "") or ""
        state = raw.get("job_state", "") or ""
        country = raw.get("job_country", "") or ""
        location_parts = [p for p in [city, state, country] if p]
        location = ", ".join(location_parts) if location_parts else "Remote / Various"

        is_remote = bool(raw.get("job_is_remote", False))
        if is_remote and "remote" not in location.lower():
            location = "Remote" + (f" ({location})" if location_parts else "")

        emp_type = JSearchClient._parse_employment_type(raw, title)
        compensation = JSearchClient._parse_compensation(raw, f"{title}\n{description}")
        work_mode, remote_eligibility = JSearchClient._parse_work_mode_and_eligibility(
            raw, is_remote, location, title, description
        )
        experience_level = JSearchClient._parse_experience_level(raw, title)
        field = JSearchClient._parse_field(title)
        deadline_raw = raw.get("job_offer_expiration_datetime_utc")
        application_deadline = (
            deadline_raw.strip()
            if isinstance(deadline_raw, str) and deadline_raw.strip()
            else None
        )

        # Extract required skills from job highlights
        required_skills: List[str] = []
        highlights = raw.get("job_highlights", {}) or {}
        qualifications = highlights.get("Qualifications", []) or []
        for qual in qualifications[:5]:
            if qual and len(qual) < 80:
                required_skills.append(qual.strip())

        posted_at = raw.get("job_posted_at_datetime_utc") or None
        expires_at = raw.get("job_offer_expiration_datetime_utc") or None

        return {
            "id": f"jsearch_{uid}",
            "title": title,
            "company": company,
            "location": location,
            "url": apply_link,
            "source": "jsearch_api",
            "source_publisher": source_publisher,
            "source_attribution_url": source_attribution_url,
            "description": description[:2000],
            "required_skills": required_skills,
            "is_remote": is_remote,
            "posted_at": posted_at,
            "last_checked_at": checked_at,
            "is_sample": False,
            "closed_at": None,
            "expires_at": expires_at,
            "employment_type": emp_type,
            "job_type": "internship/entry-level" if emp_type == "internship" else emp_type,
            **compensation,
            "application_deadline": application_deadline,
            "experience_level": experience_level,
            "field": field,
            "work_mode": work_mode,
            "remote_eligibility": remote_eligibility,
            "publication_status": "published",
            "is_msot_post": False,
        }
