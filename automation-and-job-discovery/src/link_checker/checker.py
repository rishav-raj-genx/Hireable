import html as html_lib
import ipaddress
import os
import re
import threading
import time
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import requests
from playwright.sync_api import (
    Error as PlaywrightError,
)
from playwright.sync_api import (
    Page,
    sync_playwright,
)
from playwright.sync_api import (
    TimeoutError as PlaywrightTimeoutError,
)

from src import config
from src.db.supabase_client import db_client

# Bounded global concurrency pool for Chromium browser instances
MAX_CONCURRENT_BROWSERS = int(os.environ.get("MAX_CONCURRENT_BROWSERS", "3"))
_BROWSER_SEMAPHORE = threading.Semaphore(MAX_CONCURRENT_BROWSERS)

CHECK_STATUS_LIVE = "live"
CHECK_STATUS_DEAD = "dead"
CHECK_STATUS_CLOSED = "closed"
CHECK_STATUS_BLOCKED = "blocked"
CHECK_STATUS_RATE_LIMITED = "rate_limited"
CHECK_STATUS_TIMEOUT = "timeout"
CHECK_STATUS_ERROR = "error"

CONFIRMED_OFFLINE_STATUSES = frozenset({CHECK_STATUS_DEAD, CHECK_STATUS_CLOSED})
TRANSIENT_FAILURE_STATUSES = frozenset({
    CHECK_STATUS_BLOCKED,
    CHECK_STATUS_RATE_LIMITED,
    CHECK_STATUS_TIMEOUT,
    CHECK_STATUS_ERROR,
})

_CLOSED_ROLE_PATTERNS: Tuple[re.Pattern[str], ...] = (
    re.compile(r"\bno longer accepting applications\b", re.IGNORECASE),
    re.compile(
        r"\bthis (?:job|position|role|posting|opening|listing) (?:is|has been) "
        r"(?:no longer available|closed|filled|expired|removed|archived)\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(?:job|position|role|posting|opening|listing) "
        r"(?:has been filled|is closed|has expired|is no longer open|is no longer available|not found)\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\bapplications? (?:for this (?:role|position|job) )?(?:are|is) (?:now )?closed\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(?:page|job) you (?:are|'re) looking for "
        r"(?:does not exist|could not be found|is no longer available|has been removed)\b",
        re.IGNORECASE,
    ),
    re.compile(r"\b(?:sorry,\s*)?(?:this )?role (?:has already been filled|is filled)\b", re.IGNORECASE),
    re.compile(r"\bjob posting has been removed\b", re.IGNORECASE),
)

_GENERIC_LISTING_SEGMENTS = frozenset({
    "jobs",
    "careers",
    "openings",
    "positions",
    "opportunities",
    "vacancies",
    "join-us",
    "work-with-us",
    "404",
    "not-found",
    "expired",
    "closed",
})

_JOB_ID_QUERY_KEYS = frozenset({"gh_jid", "job_id", "jobid", "jk", "req", "requisition", "id"})
_SOFT_CLOSED_QUERY_TOKENS = ("error=true", "closed=true", "expired=true", "not_found", "job_closed")
_TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.IGNORECASE | re.DOTALL)
_SCRIPT_STYLE_RE = re.compile(r"<(?:script|style|noscript)[^>]*>.*?</(?:script|style|noscript)>", re.IGNORECASE | re.DOTALL)
_TAG_RE = re.compile(r"<[^>]+>")


def detect_closed_role_banner(title: str, body_text: str) -> Optional[str]:
    """Returns the matched closed-role phrase if title/body indicates a closed posting."""
    corpus = f"{title or ''}\n{(body_text or '')[:8000]}"
    if not corpus.strip():
        return None
    for pattern in _CLOSED_ROLE_PATTERNS:
        match = pattern.search(corpus)
        if match:
            return match.group(0).strip()
    return None


def _normalize_url_parts(raw_url: str) -> Tuple[str, str, Dict[str, List[str]]]:
    parsed = urllib.parse.urlparse((raw_url or "").strip())
    host = (parsed.hostname or "").lower()
    if host.startswith("www."):
        host = host[4:]
    path = re.sub(r"/+", "/", parsed.path or "/").rstrip("/") or "/"
    query = urllib.parse.parse_qs(parsed.query.lower())
    return host, path, query


def is_soft_closed_redirect(original_url: str, final_url: str) -> Tuple[bool, Optional[str]]:
    """Detects redirects from a specific job posting URL to a generic listing/root/error page."""
    if not original_url or not final_url:
        return False, None

    orig_host, orig_path, orig_query = _normalize_url_parts(original_url)
    final_host, final_path, final_query = _normalize_url_parts(final_url)

    if orig_host == final_host and orig_path == final_path:
        # Check whether query mutated into an explicit error/closed marker
        final_query_str = urllib.parse.urlparse(final_url).query.lower()
        orig_query_str = urllib.parse.urlparse(original_url).query.lower()
        if final_query_str != orig_query_str:
            for token in _SOFT_CLOSED_QUERY_TOKENS:
                if token in final_query_str and token not in orig_query_str:
                    return True, f"Redirected with closed/error query ({token})"
        return False, None

    final_query_str = urllib.parse.urlparse(final_url).query.lower()
    for token in _SOFT_CLOSED_QUERY_TOKENS:
        if token in final_query_str:
            return True, f"Redirected to closed/error URL ({token})"

    orig_segments = [seg for seg in orig_path.split("/") if seg]
    final_segments = [seg for seg in final_path.split("/") if seg]
    final_has_job_id = any(key in final_query for key in _JOB_ID_QUERY_KEYS)
    orig_looks_specific = len(orig_segments) >= 2 or any(key in orig_query for key in _JOB_ID_QUERY_KEYS)

    if orig_looks_specific and not final_has_job_id:
        if final_path == "/":
            return True, f"Redirected from job URL '{orig_path}' to site root"
        last_segment = final_segments[-1].lower() if final_segments else ""
        if last_segment in _GENERIC_LISTING_SEGMENTS and len(final_segments) <= len(orig_segments):
            if final_path != orig_path and (
                len(final_segments) < len(orig_segments)
                or last_segment in {"404", "not-found", "expired", "closed"}
            ):
                return True, f"Redirected from job URL '{orig_path}' to generic page '{final_path}'"

    return False, None


def classify_http_status(status_code: Optional[int]) -> Tuple[str, Optional[str]]:
    """Maps an HTTP status code to an explicit check_status and failure/closed reason."""
    if status_code is None:
        return CHECK_STATUS_ERROR, "No HTTP response received"
    if 200 <= status_code < 300:
        return CHECK_STATUS_LIVE, None
    if status_code in (404, 410):
        return CHECK_STATUS_DEAD, f"HTTP {status_code}"
    if status_code == 429:
        return CHECK_STATUS_RATE_LIMITED, "HTTP 429 rate limited"
    if status_code in (408, 504):
        return CHECK_STATUS_TIMEOUT, f"HTTP {status_code} timeout"
    if 300 <= status_code < 400:
        return CHECK_STATUS_ERROR, f"Unresolved redirect (HTTP {status_code})"
    return CHECK_STATUS_ERROR, f"HTTP {status_code}"


def _extract_title_and_text(raw_html: str) -> Tuple[str, str]:
    title_match = _TITLE_RE.search(raw_html)
    title = html_lib.unescape(title_match.group(1)).strip() if title_match else ""
    cleaned = _SCRIPT_STYLE_RE.sub(" ", raw_html)
    text = html_lib.unescape(_TAG_RE.sub(" ", cleaned))
    text = re.sub(r"\s+", " ", text).strip()
    return title, text


class LiveLinkChecker:
    """
    Automated Headless Browser Link Checker using Playwright.
    Emulates mobile devices, captures screenshots, tracks console/network errors,
    and validates if the web application renders cleanly without white-screens.
    """

    def __init__(
        self, headless: bool = config.HEADLESS_BROWSER, timeout_ms: int = config.BROWSER_TIMEOUT_MS
    ):
        self.headless = headless
        self.timeout_ms = timeout_ms
        self.screenshot_dir = config.SCREENSHOT_DIR
        self.screenshot_dir.mkdir(parents=True, exist_ok=True)

    def _sanitize_filename(self, url: str) -> str:
        clean = re.sub(r"https?://", "", url)
        clean = re.sub(r"[^a-zA-Z0-9_\-\.]", "_", clean)
        return clean[:60]

    @staticmethod
    def is_safe_public_url(url_str: str) -> Tuple[bool, str]:
        """
        SSRF Protection: Validates URL scheme and ensures host does not resolve
        to private, loopback, or cloud-metadata IP ranges.
        """
        import socket

        try:
            parsed = urllib.parse.urlparse(url_str)
            if parsed.scheme not in ("http", "https"):
                return (
                    False,
                    f"Prohibited scheme: '{parsed.scheme}'. Only HTTP and HTTPS are allowed.",
                )

            hostname = parsed.hostname
            if not hostname:
                return False, "Invalid URL: missing hostname."

            # Block common loopback hostnames
            if hostname.lower() in ("localhost", "127.0.0.1", "::1", "metadata.google.internal"):
                return False, f"Prohibited host: '{hostname}' is not a public routable address."

            # Resolve DNS
            try:
                addr_info = socket.getaddrinfo(hostname, None)
                for entry in addr_info:
                    ip_str = entry[4][0]
                    ip = ipaddress.ip_address(ip_str)
                    if (
                        ip.is_private
                        or ip.is_loopback
                        or ip.is_link_local
                        or ip.is_reserved
                        or ip.is_multicast
                    ):
                        return (
                            False,
                            f"Prohibited destination: '{hostname}' resolves to private/internal IP {ip_str}.",
                        )
            except socket.gaierror:
                return False, f"DNS resolution failed for hostname '{hostname}'."

            return True, "URL is safe."
        except Exception as e:
            return False, f"URL validation error: {str(e)}"

    def check_project_url(
        self,
        url: str,
        student_id: str = "student_demo",
        project_name: str = "Student Project",
        claimed_keywords: Optional[List[str]] = None,
        save_to_db: bool = True,
    ) -> Dict[str, Any]:
        """
        Runs full verification of a student's deployed live link with SSRF protection.
        """
        if not url.startswith("http://") and not url.startswith("https://"):
            url = "https://" + url

        # 1. SSRF Protection check
        is_safe, ssrf_reason = self.is_safe_public_url(url)
        if not is_safe:
            return {
                "id": f"chk_blocked_{int(time.time())}",
                "student_id": student_id,
                "project_name": project_name,
                "project_url": url,
                "final_url": url,
                "redirected": False,
                "is_live": False,
                "is_confirmed_offline": False,
                "check_status": CHECK_STATUS_BLOCKED,
                "closed_reason": None,
                "failure_reason": ssrf_reason,
                "status_code": 403,
                "load_time_ms": 0,
                "mobile_friendly": False,
                "screenshot_url": "",
                "screenshot_local_path": "",
                "console_errors": [],
                "console_warnings": [],
                "network_errors": [],
                "page_errors": [f"Security Violation: {ssrf_reason}"],
                "content_evaluation": {"is_blank_page": True, "check_status": CHECK_STATUS_BLOCKED},
                "quality_score": 0.0,
                "recommendations": [f"Deploy to a public internet URL. {ssrf_reason}"],
                "passed": False,
            }

        start_time = time.time()
        console_errors: List[str] = []
        console_warnings: List[str] = []
        network_errors: List[Dict[str, str]] = []
        page_errors: List[str] = []

        is_live = False
        status_code = None
        final_url = url
        redirected = False
        check_status = CHECK_STATUS_ERROR
        failure_reason: Optional[str] = None
        closed_reason: Optional[str] = None
        screenshot_local_path: Optional[Path] = None
        mobile_friendly = False
        has_viewport_meta = False
        has_complex_state = False
        is_blank_page = True
        page_title = ""
        body_text_length = 0
        horizontal_overflow = False
        matched_keywords: List[str] = []

        # Playwright mobile device emulation (iPhone 13 style)
        mobile_device = {
            "viewport": {
                "width": config.DEFAULT_VIEWPORT_WIDTH,
                "height": config.DEFAULT_VIEWPORT_HEIGHT,
            },
            "user_agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1",
            "is_mobile": True,
            "has_touch": True,
            "device_scale_factor": 2,
        }

        acquired = _BROWSER_SEMAPHORE.acquire(timeout=25.0)
        if not acquired:
            return {
                "id": f"chk_busy_{int(time.time())}",
                "student_id": student_id,
                "project_name": project_name,
                "project_url": url,
                "final_url": url,
                "redirected": False,
                "status_code": 429,
                "is_live": False,
                "is_confirmed_offline": False,
                "check_status": CHECK_STATUS_RATE_LIMITED,
                "closed_reason": None,
                "failure_reason": "Browser capacity reached. Concurrency limit enforced.",
                "load_time_ms": 0,
                "mobile_friendly": False,
                "screenshot_url": "",
                "console_errors": [],
                "network_errors": [{"url": url, "error": "Browser capacity reached. Concurrency limit enforced."}],
                "content_evaluation": {"is_blank_page": True, "error": "CONCURRENCY_LIMIT", "check_status": CHECK_STATUS_RATE_LIMITED},
                "quality_score": 0.0,
                "recommendations": ["Server browser capacity busy. Please retry in a few moments."],
                "passed": False,
            }

        try:
            with sync_playwright() as p:
                browser = None
                context = None
                try:
                    launch_args = ["--disable-dev-shm-usage"]
                    if os.environ.get("PLAYWRIGHT_NO_SANDBOX", "0") == "1":
                        launch_args.extend(["--no-sandbox", "--disable-setuid-sandbox"])

                    browser = p.chromium.launch(
                        headless=self.headless,
                        args=launch_args,
                    )
                    context = browser.new_context(**mobile_device, ignore_https_errors=False)
                    page: Page = context.new_page()
                    safe_destination_cache: Dict[str, Tuple[bool, str]] = {}

                    # Revalidate every redirect and subresource to prevent DNS rebinding
                    # or a public page from pivoting the browser into an internal network.
                    def route_public_requests(route):
                        request_url = route.request.url
                        parsed_request = urllib.parse.urlparse(request_url)
                        cache_key = f"{parsed_request.scheme}://{parsed_request.hostname}"
                        safety = safe_destination_cache.get(cache_key)
                        if safety is None:
                            safety = self.is_safe_public_url(request_url)
                            safe_destination_cache[cache_key] = safety

                        if safety[0]:
                            route.continue_()
                            return

                        network_errors.append(
                            {
                                "url": request_url,
                                "error": f"Blocked unsafe destination: {safety[1]}",
                            }
                        )
                        route.abort("blockedbyclient")

                    context.route("**/*", route_public_requests)

                    # Event listeners for error tracking
                    def on_console(msg):
                        if msg.type == "error":
                            console_errors.append(msg.text)
                        elif msg.type == "warning":
                            console_warnings.append(msg.text)

                    def on_page_error(exc):
                        page_errors.append(str(exc))

                    def on_request_failed(request):
                        failure = request.failure
                        error_text = failure if failure else "Failed to load resource"
                        if not any(
                            track in request.url
                            for track in ["google-analytics", "doubleclick", "hotjar"]
                        ):
                            network_errors.append({"url": request.url, "error": str(error_text)})

                    def on_response(response):
                        # DNS Rebinding check: verify the server IP that was actually connected to
                        try:
                            server_addr = response.server_addr()
                            if server_addr and "ipAddress" in server_addr:
                                ip_safe, ip_reason = self.is_safe_public_url(f"http://{server_addr['ipAddress']}")
                                if not ip_safe:
                                    network_errors.append(
                                        {
                                            "url": response.url,
                                            "error": f"DNS rebinding blocked: connected to unsafe destination ({ip_reason})",
                                        }
                                    )
                                    page.close()
                                    return
                        except Exception:
                            pass

                        if response.status >= 400 and not any(
                            track in response.url
                            for track in ["google-analytics", "doubleclick", "hotjar"]
                        ):
                            network_errors.append(
                                {
                                    "url": response.url,
                                    "error": f"HTTP {response.status}",
                                }
                            )

                    page.on("console", on_console)
                    page.on("pageerror", on_page_error)
                    page.on("requestfailed", on_request_failed)
                    page.on("response", on_response)

                    # Navigate to the target live link
                    response = page.goto(
                        url, wait_until="domcontentloaded", timeout=self.timeout_ms
                    )

                    # Wait briefly for client-side single-page apps (React/Vue/Next) to mount.
                    try:
                        page.wait_for_load_state("networkidle", timeout=6000)
                    except PlaywrightTimeoutError:
                        page_errors.append("Network did not become idle within 6000ms")

                    if response:
                        status_code = response.status
                        final_url = page.url or url
                        redirected = _normalize_url_parts(final_url)[:2] != _normalize_url_parts(url)[:2]
                        check_status, failure_reason = classify_http_status(status_code)
                        if check_status == CHECK_STATUS_DEAD:
                            closed_reason = failure_reason
                        is_live = check_status == CHECK_STATUS_LIVE
                    else:
                        is_live = False
                        check_status = CHECK_STATUS_ERROR
                        failure_reason = "Navigation returned no HTTP response"

                    page_title = page.title() or ""

                    # Check DOM text & white-screen / blank-app detection
                    body_text = page.evaluate("() => document.body ? document.body.innerText : ''")
                    body_text_length = len(body_text.strip()) if body_text else 0
                    is_blank_page = body_text_length < 25

                    if check_status == CHECK_STATUS_LIVE:
                        banner_match = detect_closed_role_banner(page_title, body_text or "")
                        if banner_match:
                            closed_reason = f"Closed-role notice detected: {banner_match}"

                    # Check mobile horizontal overflow & responsiveness
                    horizontal_overflow = page.evaluate("""
                        () => {
                            const doc = document.documentElement;
                            return doc.scrollWidth > (window.innerWidth + 2);
                        }
                    """)

                    has_viewport_meta = page.evaluate("""
                        () => !!document.querySelector('meta[name="viewport"]')
                    """)
                    mobile_friendly = has_viewport_meta and not horizontal_overflow

                    # Check complex interactive state management
                    has_complex_state = page.evaluate("""
                        () => {
                            const interactive = document.querySelectorAll('button, input, select, textarea, form, [role="button"], [data-state], [aria-expanded]');
                            const hasInputs = interactive.length >= 3;
                            const hasStorage = !!(window.localStorage && window.localStorage.length > 0) || !!(window.sessionStorage && window.sessionStorage.length > 0);
                            const hasFrameworkState = !!window.__NEXT_DATA__ || !!window.__REACT_QUERY_STATE__ || !!document.querySelector('#__next, #root, [data-reactroot]');
                            return hasInputs || hasStorage || hasFrameworkState;
                        }
                    """)

                    # Keyword verification for specific project claims
                    if claimed_keywords:
                        page_html = ""
                        try:
                            page_html = page.content() or ""
                        except Exception:
                            pass
                        searchable_corpus = (
                            (body_text or "") + " " + (page_title or "") + " " + page_html
                        ).lower()
                        matched_keywords = [
                            kw.strip()
                            for kw in claimed_keywords
                            if kw.strip() and kw.strip().lower() in searchable_corpus
                        ]

                    # Capture mobile screenshot
                    timestamp = int(time.time())
                    sanitized_name = self._sanitize_filename(url)
                    screenshot_filename = f"{sanitized_name}_{timestamp}.png"
                    screenshot_local_path = self.screenshot_dir / screenshot_filename

                    page.screenshot(
                        path=str(screenshot_local_path),
                        full_page=False,  # Captures mobile above-the-fold viewport
                    )
                finally:
                    if context is not None:
                        context.close()
                    if browser is not None:
                        browser.close()

        except PlaywrightTimeoutError as te:
            is_live = False
            status_code = status_code or 504
            check_status = CHECK_STATUS_TIMEOUT
            failure_reason = f"Playwright navigation timed out: {str(te)}"
            page_errors.append(failure_reason)
        except PlaywrightError as pe:
            is_live = False
            check_status = CHECK_STATUS_ERROR
            failure_reason = f"Playwright navigation failed: {str(pe)}"
            page_errors.append(failure_reason)
        except Exception as e:
            is_live = False
            check_status = CHECK_STATUS_ERROR
            failure_reason = f"Unexpected error checking URL: {str(e)}"
            page_errors.append(failure_reason)
        finally:
            _BROWSER_SEMAPHORE.release()

        is_confirmed_offline = check_status in CONFIRMED_OFFLINE_STATUSES

        load_time_ms = int((time.time() - start_time) * 1000)

        # Calculate link quality score (0 - 100)
        quality_score = self._compute_quality_score(
            is_live=is_live,
            status_code=status_code,
            is_blank=is_blank_page,
            page_errors=page_errors,
            console_errors=console_errors,
            mobile_friendly=mobile_friendly,
            load_time_ms=load_time_ms,
            has_complex_state=has_complex_state,
        )

        # Upload screenshot to Supabase Storage if available
        remote_screenshot_url = ""
        if screenshot_local_path and screenshot_local_path.exists():
            remote_screenshot_url = db_client.upload_screenshot(screenshot_local_path)

        # Generate actionable advice
        recommendations = self._generate_recommendations(
            is_live=is_live,
            status_code=status_code,
            is_blank=is_blank_page,
            console_errors=console_errors,
            page_errors=page_errors,
            mobile_friendly=mobile_friendly,
            load_time_ms=load_time_ms,
            horizontal_overflow=horizontal_overflow,
            has_complex_state=has_complex_state,
            check_status=check_status,
            failure_reason=failure_reason,
        )

        claims_matched = True
        if claimed_keywords and len(claimed_keywords) > 0:
            claims_matched = len(matched_keywords) > 0
            if not claims_matched:
                recommendations.insert(
                    0,
                    f"Project claims mismatch: The live deployment did not match any of the stated project claims ({', '.join(claimed_keywords)})."
                )
                quality_score = min(quality_score, 45.0)

        result_payload = {
            "id": f"chk_{int(time.time())}_{self._sanitize_filename(url)[:15]}",
            "student_id": student_id,
            "project_name": project_name,
            "project_url": url,
            "final_url": final_url,
            "redirected": redirected,
            "is_live": is_live,
            "is_confirmed_offline": is_confirmed_offline,
            "check_status": check_status,
            "closed_reason": closed_reason,
            "failure_reason": failure_reason,
            "status_code": status_code,
            "load_time_ms": load_time_ms,
            "mobile_friendly": mobile_friendly,
            "has_complex_state": has_complex_state,
            "screenshot_url": remote_screenshot_url
            or (str(screenshot_local_path) if screenshot_local_path else ""),
            "screenshot_local_path": str(screenshot_local_path) if screenshot_local_path else "",
            "console_errors": console_errors,
            "console_warnings": console_warnings[:5],
            "network_errors": network_errors[:5],
            "page_errors": page_errors,
            "content_evaluation": {
                "page_title": page_title,
                "body_characters": body_text_length,
                "is_blank_page": is_blank_page,
                "horizontal_overflow": horizontal_overflow,
                "viewport_width": config.DEFAULT_VIEWPORT_WIDTH,
                "viewport_height": config.DEFAULT_VIEWPORT_HEIGHT,
                "claimed_keywords_checked": claimed_keywords or [],
                "matched_keywords": matched_keywords,
                "claims_matched": claims_matched,
                "check_status": check_status,
                "closed_reason": closed_reason,
                "redirected": redirected,
                "final_url": final_url,
            },
            "quality_score": quality_score,
            "recommendations": recommendations,
            "passed": is_live and not is_blank_page and quality_score >= 60.0 and claims_matched,
        }

        # Sync to Supabase / Local DB
        if save_to_db:
            db_client.save_live_link_check(result_payload)

        return result_payload

    def check_job_url(
        self,
        url: str,
        timeout_s: float = 10.0,
        max_redirects: int = 5,
    ) -> Dict[str, Any]:
        """Lightweight HTTP check for job postings with SSRF-safe redirects and closed-role detection."""
        checked_at = datetime.now(timezone.utc).isoformat()
        target_url = (url or "").strip()
        if not target_url:
            return {
                "url": url,
                "final_url": "",
                "redirected": False,
                "status_code": None,
                "check_status": CHECK_STATUS_ERROR,
                "is_live": False,
                "is_confirmed_offline": False,
                "closed_reason": None,
                "failure_reason": "Missing job URL",
                "checked_at": checked_at,
            }

        if not target_url.startswith(("http://", "https://")):
            target_url = "https://" + target_url

        is_safe, ssrf_reason = self.is_safe_public_url(target_url)
        if not is_safe:
            return {
                "url": target_url,
                "final_url": target_url,
                "redirected": False,
                "status_code": 403,
                "check_status": CHECK_STATUS_BLOCKED,
                "is_live": False,
                "is_confirmed_offline": False,
                "closed_reason": None,
                "failure_reason": ssrf_reason,
                "checked_at": checked_at,
            }

        current_url = target_url
        redirected = False
        session = requests.Session()
        headers = {
            "User-Agent": "Mozilla/5.0 (compatible; HireableJobVerifier/1.0)",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        }
        try:
            for hop in range(max_redirects + 1):
                response = session.get(
                    current_url,
                    headers=headers,
                    timeout=timeout_s,
                    allow_redirects=False,
                    stream=True,
                )
                try:
                    status_code = response.status_code
                    if 300 <= status_code < 400:
                        location = response.headers.get("Location", "").strip()
                        if not location:
                            return {
                                "url": target_url,
                                "final_url": current_url,
                                "redirected": redirected,
                                "status_code": status_code,
                                "check_status": CHECK_STATUS_ERROR,
                                "is_live": False,
                                "is_confirmed_offline": False,
                                "closed_reason": None,
                                "failure_reason": f"Redirect (HTTP {status_code}) missing Location header",
                                "checked_at": checked_at,
                            }
                        if hop >= max_redirects:
                            return {
                                "url": target_url,
                                "final_url": current_url,
                                "redirected": redirected,
                                "status_code": status_code,
                                "check_status": CHECK_STATUS_ERROR,
                                "is_live": False,
                                "is_confirmed_offline": False,
                                "closed_reason": None,
                                "failure_reason": f"Exceeded maximum redirect hops ({max_redirects})",
                                "checked_at": checked_at,
                            }
                        next_url = urllib.parse.urljoin(current_url, location)
                        hop_safe, hop_reason = self.is_safe_public_url(next_url)
                        if not hop_safe:
                            return {
                                "url": target_url,
                                "final_url": next_url,
                                "redirected": True,
                                "status_code": 403,
                                "check_status": CHECK_STATUS_BLOCKED,
                                "is_live": False,
                                "is_confirmed_offline": False,
                                "closed_reason": None,
                                "failure_reason": f"Unsafe redirect blocked: {hop_reason}",
                                "checked_at": checked_at,
                            }
                        redirected = True
                        current_url = next_url
                        continue

                    soft_closed, soft_closed_reason = is_soft_closed_redirect(target_url, current_url)
                    if soft_closed and 200 <= status_code < 300:
                        return {
                            "url": target_url,
                            "final_url": current_url,
                            "redirected": True,
                            "status_code": status_code,
                            "check_status": CHECK_STATUS_CLOSED,
                            "is_live": False,
                            "is_confirmed_offline": True,
                            "closed_reason": soft_closed_reason,
                            "failure_reason": None,
                            "checked_at": checked_at,
                        }

                    check_status, failure_reason = classify_http_status(status_code)
                    if check_status == CHECK_STATUS_DEAD:
                        return {
                            "url": target_url,
                            "final_url": current_url,
                            "redirected": redirected,
                            "status_code": status_code,
                            "check_status": CHECK_STATUS_DEAD,
                            "is_live": False,
                            "is_confirmed_offline": True,
                            "closed_reason": failure_reason,
                            "failure_reason": None,
                            "checked_at": checked_at,
                        }
                    if check_status != CHECK_STATUS_LIVE:
                        return {
                            "url": target_url,
                            "final_url": current_url,
                            "redirected": redirected,
                            "status_code": status_code,
                            "check_status": check_status,
                            "is_live": False,
                            "is_confirmed_offline": False,
                            "closed_reason": None,
                            "failure_reason": failure_reason,
                            "checked_at": checked_at,
                        }

                    content_type = (response.headers.get("Content-Type") or "").lower()
                    banner_reason: Optional[str] = None
                    if not content_type or "html" in content_type or "text" in content_type:
                        chunks: List[bytes] = []
                        total_bytes = 0
                        for chunk in response.iter_content(chunk_size=8192):
                            if not chunk:
                                break
                            chunks.append(chunk)
                            total_bytes += len(chunk)
                            if total_bytes >= 65536:
                                break
                        raw_html = b"".join(chunks).decode(response.encoding or "utf-8", errors="replace")
                        title, body_text = _extract_title_and_text(raw_html)
                        banner_reason = detect_closed_role_banner(title, body_text)

                    if banner_reason:
                        return {
                            "url": target_url,
                            "final_url": current_url,
                            "redirected": redirected,
                            "status_code": status_code,
                            "check_status": CHECK_STATUS_CLOSED,
                            "is_live": False,
                            "is_confirmed_offline": True,
                            "closed_reason": f"Closed-role notice detected: {banner_reason}",
                            "failure_reason": None,
                            "checked_at": checked_at,
                        }

                    return {
                        "url": target_url,
                        "final_url": current_url,
                        "redirected": redirected,
                        "status_code": status_code,
                        "check_status": CHECK_STATUS_LIVE,
                        "is_live": True,
                        "is_confirmed_offline": False,
                        "closed_reason": None,
                        "failure_reason": None,
                        "checked_at": checked_at,
                    }
                finally:
                    response.close()
        except requests.Timeout as te:
            return {
                "url": target_url,
                "final_url": current_url,
                "redirected": redirected,
                "status_code": 504,
                "check_status": CHECK_STATUS_TIMEOUT,
                "is_live": False,
                "is_confirmed_offline": False,
                "closed_reason": None,
                "failure_reason": f"Request timed out: {te}",
                "checked_at": checked_at,
            }
        except requests.RequestException as re_err:
            return {
                "url": target_url,
                "final_url": current_url,
                "redirected": redirected,
                "status_code": None,
                "check_status": CHECK_STATUS_ERROR,
                "is_live": False,
                "is_confirmed_offline": False,
                "closed_reason": None,
                "failure_reason": f"Network error: {re_err}",
                "checked_at": checked_at,
            }
        finally:
            session.close()

        return {
            "url": target_url,
            "final_url": current_url,
            "redirected": redirected,
            "status_code": None,
            "check_status": CHECK_STATUS_ERROR,
            "is_live": False,
            "is_confirmed_offline": False,
            "closed_reason": None,
            "failure_reason": "Verification loop exited unexpectedly",
            "checked_at": checked_at,
        }

    def _compute_quality_score(
        self,
        is_live: bool,
        status_code: Optional[int],
        is_blank: bool,
        page_errors: List[str],
        console_errors: List[str],
        mobile_friendly: bool,
        load_time_ms: int,
        has_complex_state: bool = True,
    ) -> float:
        if not is_live:
            return 0.0

        score = 0.0

        # HTTP status ok (30 pts)
        if status_code == 200:
            score += 30.0
        elif status_code and 200 <= status_code < 400:
            score += 20.0

        # Content rendered without white screen (25 pts)
        if not is_blank:
            score += 25.0

        # JavaScript execution integrity (20 pts)
        if len(page_errors) == 0:
            score += 15.0
        if len(console_errors) == 0:
            score += 5.0
        elif len(console_errors) <= 2:
            score += 2.0

        # Mobile responsiveness (15 pts)
        if mobile_friendly:
            score += 15.0

        # Performance / Fast load (10 pts)
        if load_time_ms < 2000:
            score += 10.0
        elif load_time_ms < 4500:
            score += 6.0
        elif load_time_ms < 8000:
            score += 3.0

        # RUTHLESS DEDUCTIONS:
        # Deduct heavily if console errors exist
        if len(console_errors) > 0:
            score -= min(30.0, 15.0 + len(console_errors) * 5.0)

        # Deduct heavily if mobile responsiveness fails
        if not mobile_friendly:
            score -= 25.0

        # Deduct heavily if fails to implement complex state management
        if not has_complex_state:
            score -= 20.0

        return round(max(0.0, min(100.0, score)), 1)

    def _generate_recommendations(
        self,
        is_live: bool,
        status_code: Optional[int],
        is_blank: bool,
        console_errors: List[str],
        page_errors: List[str],
        mobile_friendly: bool,
        load_time_ms: int,
        horizontal_overflow: bool,
        has_complex_state: bool = True,
        check_status: str = CHECK_STATUS_ERROR,
        failure_reason: Optional[str] = None,
    ) -> List[str]:
        tips = []
        if not is_live:
            if check_status == CHECK_STATUS_TIMEOUT:
                tips.append(
                    f"Verification timed out ({failure_reason or f'HTTP {status_code or 504}'}). Retry later before assuming the link is offline."
                )
            elif check_status == CHECK_STATUS_RATE_LIMITED:
                tips.append(
                    f"Verification was rate limited ({failure_reason or 'HTTP 429'}). Retry shortly."
                )
            elif check_status == CHECK_STATUS_BLOCKED:
                tips.append(
                    f"Verification blocked for security ({failure_reason or 'non-public destination'})."
                )
            elif check_status == CHECK_STATUS_DEAD:
                tips.append(
                    f"Deploy the project on Vercel, Netlify, or Render. Link returned dead status HTTP {status_code}."
                )
            elif check_status == CHECK_STATUS_ERROR:
                tips.append(
                    f"Link check encountered an error ({failure_reason or f'HTTP {status_code or "network error"}'}). Verify the URL and retry."
                )
            else:
                tips.append(
                    f"Deploy the project on Vercel, Netlify, or Render. Link failed with HTTP {status_code or 'Timeout'}."
                )
            return tips

        if is_blank:
            tips.append(
                "Detected a blank page / white-screen. Check client-side bundle hydration and console errors."
            )

        if page_errors:
            tips.append(f"Fix uncaught JavaScript exceptions: {page_errors[0][:100]}")

        if len(console_errors) > 0:
            tips.append(
                f"Deducted heavily for {len(console_errors)} browser console error(s). Recruiter DevTools will immediately flag errors. Resolve all console exceptions."
            )

        if horizontal_overflow:
            tips.append(
                "Mobile layout has horizontal overflow (content spills past width). Fix CSS container padding and max-width: 100%."
            )

        if not mobile_friendly and not horizontal_overflow:
            tips.append(
                "Deducted heavily for failing mobile responsiveness. Over 50% of hiring managers review submissions on mobile screens. Add viewport meta and optimize mobile CSS."
            )

        if not has_complex_state:
            tips.append(
                "Deducted heavily: Project lacks complex interactive state management. Implement dynamic state (forms, filters, state stores, client caches, or user interaction state) rather than a static presentation page."
            )

        if load_time_ms > 4500:
            tips.append(
                f"Load time was {load_time_ms / 1000:.1f}s. Optimize large images and bundle sizes for faster initial paint."
            )

        if not tips:
            tips.append(
                "Excellent deployment! Site loads swiftly, passes mobile checks, and runs without console errors."
            )

        return tips
