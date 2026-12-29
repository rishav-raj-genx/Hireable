import asyncio
import copy
import hashlib
import hmac
import json
import logging
import os
import threading
import time
from collections import OrderedDict
from collections.abc import AsyncIterator
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated

import pymupdf
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile, status
from fastapi.responses import StreamingResponse
from github import GithubException
from pydantic import BaseModel, Field

from ai_reviewer import (
    GithubReview,
    LinkedInReviewResult,
    ReviewFinding,
    ReviewResult,
    evaluate_github,
    evaluate_linkedin_text,
    evaluate_text,
    extract_docx_data,
    extract_docx_text,
    extract_projects_from_resume_text,
    get_backend_status,
)
from github_service import (
    GithubRepoFetchError,
    extract_github_username,
    fetch_github_data,
    fetch_github_repo,
    parse_github_repo_url,
)
from leetcode_service import extract_leetcode_username, fetch_leetcode_stats

logger = logging.getLogger("profile_review_api")
logging.basicConfig(level=logging.INFO)

MAX_PDF_SIZE_BYTES = 10 * 1024 * 1024
MAX_PASTED_TEXT_CHARS = 100_000
MIN_PASTED_RESUME_CHARS = 20


def _detect_document_source(filename: str) -> str:
    return "docx" if filename.lower().endswith(".docx") else "pdf"


def _normalize_pasted_text(raw: str | None) -> str:
    if not isinstance(raw, str):
        return ""
    return raw.strip()


def _normalize_github_target(url_or_username: str | None) -> str:
    raw = (url_or_username or "").strip()
    if not raw:
        return ""
    if parse_github_repo_url(raw) is not None:
        return raw
    return extract_github_username(raw)


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        return min(maximum, max(minimum, int(raw)))
    except ValueError:
        return default


_PDF_CACHE_LOCK = threading.RLock()
_PDF_CACHE_MAX_SIZE = _env_int("PDF_EXTRACT_CACHE_MAX_SIZE", 128, minimum=1, maximum=10000)
_PDF_EXTRACT_CACHE: OrderedDict[str, tuple[str, int, bool, dict[str, object], str]] = OrderedDict()


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def clear_pdf_extract_cache() -> None:
    with _PDF_CACHE_LOCK:
        _PDF_EXTRACT_CACHE.clear()


def _is_docx_payload(pdf_bytes: bytes, filename: str = "", filetype: str | None = None) -> bool:
    return (
        filetype == "docx"
        or filename.lower().endswith(".docx")
        or (pdf_bytes.startswith(b"PK\x03\x04") and not pdf_bytes.startswith(b"%PDF"))
    )


def _extract_document_cached(
    pdf_bytes: bytes, filename: str = "", filetype: str | None = None
) -> tuple[str, int, bool, dict[str, object], str, bool]:
    kind = "docx" if _is_docx_payload(pdf_bytes, filename, filetype) else "pdf"
    cache_key = f"{kind}:{hashlib.sha256(pdf_bytes).hexdigest()}"
    with _PDF_CACHE_LOCK:
        cached = _PDF_EXTRACT_CACHE.get(cache_key)
        if cached is not None:
            _PDF_EXTRACT_CACHE.move_to_end(cache_key)
            text, page_count, is_truncated, layout_geometry, fetched_at = cached
            return text, page_count, is_truncated, copy.deepcopy(layout_geometry), fetched_at, True

    text, page_count, is_truncated, layout_geometry = _parse_pdf_bytes_sync(pdf_bytes, filename, filetype)
    fetched_at = _utc_now_iso()
    limit = max(1, _PDF_CACHE_MAX_SIZE)
    with _PDF_CACHE_LOCK:
        _PDF_EXTRACT_CACHE[cache_key] = (
            text,
            page_count,
            is_truncated,
            copy.deepcopy(layout_geometry),
            fetched_at,
        )
        _PDF_EXTRACT_CACHE.move_to_end(cache_key)
        while len(_PDF_EXTRACT_CACHE) > limit:
            _PDF_EXTRACT_CACHE.popitem(last=False)
    return text, page_count, is_truncated, layout_geometry, fetched_at, False

app = FastAPI(
    title="MSOT Profile Review Engine",
    version="1.0.0",
)


class ExtractedPdf(BaseModel):
    text: str
    page_count: int = Field(ge=1)
    is_truncated: bool = False
    layout_geometry: dict[str, object] = Field(default_factory=dict)
    fetched_at: str | None = None
    cache_hit: bool = False


class LeetCodeReview(BaseModel):
    username: str
    exists: bool = False
    total_solved: int = 0
    easy_solved: int = 0
    medium_solved: int = 0
    hard_solved: int = 0
    contest_rating: float | None = None
    global_ranking: int | None = None
    score: int = Field(default=0, ge=0, le=100)
    error: str | None = None


class AnalyzeProfileResponse(BaseModel):
    resume_review: ReviewResult
    github_review: GithubReview | None = None
    linkedin_review: LinkedInReviewResult | None = None
    leetcode_review: LeetCodeReview | None = None
    extracted_projects: list[dict[str, object]] = Field(default_factory=list)
    document_review_subtotal: float = Field(ge=0, le=100)
    total_readiness_score: float = Field(ge=0, le=100)
    resume_error: str | None = None
    github_error: str | None = None
    linkedin_error: str | None = None
    leetcode_error: str | None = None
    fetched_at: str | None = None
    cache_hit: bool = False


@app.get("/health")
def health() -> dict[str, object]:
    """Liveness probe: verifies process is responsive."""
    return {"status": "ok", "service": "profile-review-api"}


@app.get("/ready")
def ready() -> dict[str, object]:
    """Readiness probe: verifies backend provider configuration."""
    backend_status = get_backend_status()
    is_ready = bool(backend_status.get("configured_provider"))
    return {
        "status": "ok" if is_ready else "degraded",
        "ready": is_ready,
        "llm": backend_status,
    }


def _validate_pdf_headers(file: UploadFile) -> None:
    filename = (file.filename or "").lower()
    is_pdf_type = file.content_type in {"application/pdf", "application/octet-stream"}
    is_docx_type = file.content_type in {
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/octet-stream",
        "application/msword",
        "application/zip",
    }
    is_pdf = filename.endswith(".pdf") and is_pdf_type
    is_docx = filename.endswith(".docx") and is_docx_type
    if not (is_pdf or is_docx):
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Upload a PDF or DOCX file with a supported content type.",
        )


def is_e2e_mode() -> bool:
    val = os.getenv("E2E_MODE", "").lower().strip()
    return val in {"1", "true", "yes"}


def verify_service_token(authorization: Annotated[str | None, Header()] = None) -> str:
    """Verify service-to-service Bearer authentication. Fails closed when secret is unconfigured."""
    if is_e2e_mode():
        return "authorized"

    service_secret = os.getenv("INTERNAL_SERVICE_SECRET", "").strip()
    service_key = os.getenv("INTERNAL_SERVICE_KEY", "").strip()
    service_token = os.getenv("PROFILE_REVIEW_SERVICE_TOKEN", "").strip()

    valid_keys = [k for k in (service_secret, service_key, service_token) if k]
    if not valid_keys:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Service authentication secret is not configured on the server. Please define INTERNAL_SERVICE_KEY or INTERNAL_SERVICE_SECRET in your server environment variables.",
        )

    if not authorization or not authorization.strip().startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid Authorization header.",
        )

    token = authorization.strip().split("Bearer ", 1)[1].strip()
    if not token or not any(hmac.compare_digest(token, expected) for expected in valid_keys):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid service token.",
        )

    return token


CHUNK_SIZE_BYTES = 64 * 1024


def _parse_pdf_bytes_sync(
    pdf_bytes: bytes, filename: str = "", filetype: str | None = None
) -> tuple[str, int, bool, dict[str, object]]:
    """CPU-bound PDF or DOCX text extraction run inside a thread pool with layout inspection."""
    is_docx = _is_docx_payload(pdf_bytes, filename, filetype)

    if is_docx:
        try:
            extracted_text, layout_geometry = extract_docx_data(pdf_bytes)
        except Exception as exc:
            raise HTTPException(status_code=400, detail="The uploaded file is not a valid DOCX document.") from exc

        page_count = max(1, (len(extracted_text) + 2500) // 2500)
        is_truncated = False
        if len(extracted_text) > 100_000:
            extracted_text = extracted_text[:100_000]
            is_truncated = True

        return extracted_text, page_count, is_truncated, layout_geometry

    try:
        document = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    except (pymupdf.FileDataError, pymupdf.EmptyFileError, RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="The uploaded file is not a valid PDF.") from exc

    try:
        if document.needs_pass:
            raise HTTPException(
                status_code=400,
                detail="Password-protected PDFs are not supported.",
            )
        if document.page_count > 15:
            raise HTTPException(
                status_code=400,
                detail=f"The uploaded PDF has {document.page_count} pages; maximum allowed is 15 pages.",
            )

        extracted_text_pages: list[str] = []
        page_geometries: list[dict[str, object]] = []
        has_narrow_margins = False
        is_multi_column = False

        for page in document:
            page_text = page.get_text("text")
            extracted_text_pages.append(page_text)

            rect = page.rect
            blocks = page.get_text("blocks")
            text_blocks = [b for b in blocks if len(b) >= 5 and str(b[4]).strip()]

            if text_blocks:
                min_left = min(b[0] for b in text_blocks)
                min_top = min(b[1] for b in text_blocks)
                min_right = min(rect.width - b[2] for b in text_blocks)
                min_bottom = min(rect.height - b[3] for b in text_blocks)

                if min_left < 18 or min_right < 18:
                    has_narrow_margins = True

                mid_x = rect.width / 2.0
                left_col_blocks = [b for b in text_blocks if b[2] <= mid_x + 20 and len(str(b[4]).strip()) > 10]
                right_col_blocks = [b for b in text_blocks if b[0] >= mid_x - 20 and len(str(b[4]).strip()) > 10]

                col_overlap_count = 0
                for lb in left_col_blocks:
                    for rb in right_col_blocks:
                        if max(lb[1], rb[1]) < min(lb[3], rb[3]):
                            col_overlap_count += 1
                if col_overlap_count >= 2:
                    is_multi_column = True

                page_geometries.append({
                    "width": round(rect.width, 2),
                    "height": round(rect.height, 2),
                    "margin_left": round(min_left, 2),
                    "margin_right": round(min_right, 2),
                    "margin_top": round(min_top, 2),
                    "margin_bottom": round(min_bottom, 2),
                    "block_count": len(text_blocks),
                })
            else:
                page_geometries.append({
                    "width": round(rect.width, 2),
                    "height": round(rect.height, 2),
                    "margin_left": 72.0,
                    "margin_right": 72.0,
                    "margin_top": 72.0,
                    "margin_bottom": 72.0,
                    "block_count": 0,
                })

        extracted_text = "\n".join(extracted_text_pages)
        is_truncated = False
        if len(extracted_text) > 100_000:
            extracted_text = extracted_text[:100_000]
            is_truncated = True

        layout_geometry = {
            "format": "pdf",
            "page_count": document.page_count,
            "has_narrow_margins": has_narrow_margins,
            "is_multi_column": is_multi_column,
            "pages": page_geometries,
        }

        return extracted_text, document.page_count, is_truncated, layout_geometry
    finally:
        document.close()


async def _read_upload_bytes(file: UploadFile) -> tuple[bytes, str]:
    _validate_pdf_headers(file)

    if file.size and file.size > MAX_PDF_SIZE_BYTES:
        raise HTTPException(status_code=413, detail="The uploaded file exceeds the 10 MB limit.")

    chunks: list[bytes] = []
    total_bytes = 0
    while chunk := await file.read(CHUNK_SIZE_BYTES):
        total_bytes += len(chunk)
        if total_bytes > MAX_PDF_SIZE_BYTES:
            raise HTTPException(status_code=413, detail="The uploaded file exceeds the 10 MB limit.")
        chunks.append(chunk)

    if not total_bytes:
        raise HTTPException(status_code=400, detail="The uploaded file is empty.")

    return b"".join(chunks), (file.filename or "").lower()


async def extract_pdf_text(file: UploadFile) -> ExtractedPdf:
    file_bytes, filename = await _read_upload_bytes(file)
    filetype = "docx" if filename.endswith(".docx") else "pdf"

    extracted_text, page_count, is_truncated, layout_geometry, fetched_at, cache_hit = await asyncio.to_thread(
        _extract_document_cached, file_bytes, filename, filetype
    )

    return ExtractedPdf(
        text=extracted_text,
        page_count=page_count,
        is_truncated=is_truncated,
        layout_geometry=layout_geometry,
        fetched_at=fetched_at,
        cache_hit=cache_hit,
    )


@app.post("/extract-pdf", response_model=ExtractedPdf)
async def extract_pdf(
    file: Annotated[UploadFile, File()],
    _auth: Annotated[str, Depends(verify_service_token)] = "authorized",
) -> ExtractedPdf:
    return await extract_pdf_text(file)


def _uninspected_finding(reason: str, target_role: str | None, retest: str) -> ReviewFinding:
    role_label = target_role.strip() if isinstance(target_role, str) and target_role.strip() else "target role"
    return ReviewFinding(
        path="uninspected",
        evidence=reason,
        why_it_matters=f"Because inspection did not complete, this pillar cannot be verified for {role_label} screening.",
        fix=f"Resolve the inspection issue ({reason}) and retry.",
        retest=retest,
    )


@app.post("/review-resume", response_model=ReviewResult, include_in_schema=False)
@app.post("/review/resume", response_model=ReviewResult)
async def review_resume(
    file: Annotated[UploadFile | None, File()] = None,
    resume_text: Annotated[str | None, Form()] = None,
    target_role: Annotated[str | None, Form()] = None,
    _auth: Annotated[str, Depends(verify_service_token)] = "authorized",
) -> ReviewResult:
    cleaned_text = _normalize_pasted_text(resume_text)
    if file is not None and getattr(file, "filename", None):
        try:
            extracted = await extract_pdf_text(file)
            if extracted.text.strip():
                review = evaluate_text(
                    extracted.text,
                    extracted.page_count,
                    layout_geometry=extracted.layout_geometry,
                    target_role=target_role,
                )
                review.source = "docx" if (file.filename or "").lower().endswith(".docx") else "pdf"
                review.fetched_at = extracted.fetched_at
                review.cache_hit = extracted.cache_hit
                return review
            if not cleaned_text:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Resume document is empty or unreadable. Upload a text-based PDF/DOCX or paste resume text.",
                )
        except HTTPException:
            if not cleaned_text:
                raise

    if not cleaned_text:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide a resume PDF/DOCX file or pasted resume text.",
        )
    if len(cleaned_text) > MAX_PASTED_TEXT_CHARS:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Pasted resume text exceeds the {MAX_PASTED_TEXT_CHARS:,} character limit.",
        )
    if len(cleaned_text) < MIN_PASTED_RESUME_CHARS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Pasted resume text is too short to evaluate (minimum {MIN_PASTED_RESUME_CHARS} characters).",
        )
    review = evaluate_text(
        cleaned_text,
        0,
        layout_geometry=None,
        target_role=target_role,
        is_pasted_text=True,
    )
    review.source = "pasted_text"
    review.fetched_at = _utc_now_iso()
    review.cache_hit = False
    return review


@app.post("/review/linkedin", response_model=LinkedInReviewResult)
async def review_linkedin(
    file: Annotated[UploadFile | None, File()] = None,
    linkedin_text: Annotated[str | None, Form()] = None,
    target_role: Annotated[str | None, Form()] = None,
    _auth: Annotated[str, Depends(verify_service_token)] = "authorized",
) -> LinkedInReviewResult:
    cleaned_text = _normalize_pasted_text(linkedin_text)
    if file is not None and getattr(file, "filename", None):
        try:
            extracted = await extract_pdf_text(file)
            if extracted.text.strip():
                review = evaluate_linkedin_text(extracted.text, target_role=target_role)
                review.source = "docx" if (file.filename or "").lower().endswith(".docx") else "pdf"
                review.fetched_at = extracted.fetched_at
                review.cache_hit = extracted.cache_hit
                return review
            if not cleaned_text:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="LinkedIn document is empty or unreadable. Upload a text-based PDF or paste LinkedIn text.",
                )
        except HTTPException:
            if not cleaned_text:
                raise

    if not cleaned_text:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide a LinkedIn PDF file or pasted LinkedIn text.",
        )
    if len(cleaned_text) > MAX_PASTED_TEXT_CHARS:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"Pasted LinkedIn text exceeds the {MAX_PASTED_TEXT_CHARS:,} character limit.",
        )
    review = evaluate_linkedin_text(cleaned_text, target_role=target_role)
    review.source = "pasted_text"
    review.fetched_at = _utc_now_iso()
    review.cache_hit = False
    return review


class GithubRepoImportRequest(BaseModel):
    url: str = Field(min_length=1, max_length=500)
    force_refresh: bool = False


class GithubRepoMetadata(BaseModel):
    owner: str
    name: str
    full_name: str
    html_url: str
    description: str | None = None
    default_branch: str | None = None
    language: str | None = None
    languages: list[str] = Field(default_factory=list)
    language_bytes: dict[str, int] = Field(default_factory=dict)
    topics: list[str] = Field(default_factory=list)
    stars: int = Field(default=0, ge=0)
    forks: int = Field(default=0, ge=0)
    is_fork: bool = False
    homepage: str | None = None
    pushed_at: str | None = None
    days_since_push: int | None = None
    has_recent_activity: bool = False
    has_readme: bool = False
    readme_preview: str | None = None
    readme_length: int = Field(default=0, ge=0)
    fetched_at: str
    source: str = "github_api"
    cache_hit: bool = False
    unavailable_checks: list[str] = Field(default_factory=list)


@app.post("/github/repo", response_model=GithubRepoMetadata)
def import_github_repo(
    payload: GithubRepoImportRequest,
    _auth: Annotated[str, Depends(verify_service_token)] = "authorized",
) -> GithubRepoMetadata:
    try:
        data = fetch_github_repo(payload.url, force_refresh=payload.force_refresh)
        return GithubRepoMetadata.model_validate(data)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except GithubRepoFetchError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    except Exception as exc:
        logger.error("Unexpected GitHub repo import error for %s: %s", payload.url, exc, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to fetch GitHub repository metadata.",
        ) from exc


@app.post("/review/github", response_model=GithubReview)
@app.get("/review/github/{username}", response_model=GithubReview)
def review_github(
    username: str,
    target_role: str | None = None,
    _auth: Annotated[str, Depends(verify_service_token)] = "authorized",
) -> GithubReview:
    try:
        data = fetch_github_data(username)
        if data.get("rate_limited") and not data.get("repositories"):
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=str(data.get("reason") or "GitHub API rate limit exceeded."),
            )
        if "reason" in data and data.get("score") in (0, None) and not data.get("repositories"):
            reason_str = str(data.get("reason", "Link invalid or service unreachable"))
            raw_fetched_at = data.get("fetched_at")
            return GithubReview(
                score=0,
                has_pinned_repos=False,
                has_recent_commit_activity=False,
                has_committed_secrets=False,
                has_unit_tests=False,
                has_ci_cd=False,
                has_architecture_diagrams=False,
                code_quality_score=0,
                specific_fixes=[reason_str],
                findings=[
                    _uninspected_finding(
                        reason_str,
                        target_role,
                        f"Fix the GitHub handle or connectivity issue and re-run GET /review/github/{username}.",
                    )
                ],
                fetched_at=raw_fetched_at if isinstance(raw_fetched_at, str) and raw_fetched_at else None,
                cache_hit=bool(data.get("cache_hit", False)),
            )
        return evaluate_github(data, target_role=target_role)
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except GithubException as exc:
        logger.error("GitHub service exception for user %s: %s", username, exc, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"GitHub service error: {exc}",
        ) from exc
    except Exception as exc:
        logger.error("Unexpected GitHub evaluation error for user %s: %s", username, exc, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"GitHub evaluation failed: {exc}",
        ) from exc


@app.post("/review/leetcode", response_model=LeetCodeReview)
@app.get("/review/leetcode/{username}", response_model=LeetCodeReview)
def review_leetcode(
    username: str,
    _auth: Annotated[str, Depends(verify_service_token)] = "authorized",
) -> LeetCodeReview:
    """Fetch LeetCode solved counts and contest rating. Defaults to 0 score without throwing 500."""
    try:
        stats = fetch_leetcode_stats(username)
        return LeetCodeReview(**stats)
    except Exception as exc:
        logger.warning("Error in review_leetcode endpoint for '%s': %s", username, exc)
        return LeetCodeReview(username=username, exists=False, score=0, error="Link invalid or service unreachable")


async def _evaluate_resume_pillar(
    resume: UploadFile | None,
) -> tuple[ReviewResult, str | None, str]:
    """Evaluates resume pillar with graceful degradation.
    Returns (ReviewResult, error_message, extracted_text).
    """
    if resume is None or not getattr(resume, "filename", None):
        logger.warning("No resume file supplied or resume path is missing. Returning 0 score for resume pillar.")
        return (
            ReviewResult(
                score=0,
                page_count=0,
                is_one_page=False,
                is_ats_friendly=False,
                uses_action_verbs=False,
                has_spelling_or_grammar_issues=False,
                has_clean_visual_layout=False,
                specific_fixes=["No resume document uploaded. Upload a PDF or DOCX resume, or paste plain resume text (free to re-check anytime)."],
            ),
            "No resume document provided.",
            "",
        )

    try:
        extracted = await extract_pdf_text(resume)
        text = extracted.text
        if not text.strip():
            logger.warning("Resume file is empty. Assigning score 0 for resume pillar.")
            return (
                ReviewResult(
                    score=0,
                    page_count=extracted.page_count,
                    is_one_page=extracted.page_count == 1,
                    is_ats_friendly=False,
                    uses_action_verbs=False,
                    has_spelling_or_grammar_issues=False,
                    has_clean_visual_layout=False,
                    specific_fixes=["Resume document is empty or unreadable. Upload a valid text-based PDF/DOCX or paste resume text."],
                    fetched_at=extracted.fetched_at,
                    cache_hit=extracted.cache_hit,
                ),
                "Resume document is empty or unreadable.",
                "",
            )

        review = await asyncio.to_thread(
            evaluate_text,
            extracted.text,
            extracted.page_count,
            layout_geometry=extracted.layout_geometry,
        )
        review.source = "docx" if _detect_document_source(resume.filename or "") == "docx" else "pdf"
        review.fetched_at = extracted.fetched_at
        review.cache_hit = extracted.cache_hit
        return review, None, extracted.text

    except HTTPException as exc:
        err = str(exc.detail)
        logger.warning("Resume document extraction failed: %s", err)
        return (
            ReviewResult(
                score=0,
                page_count=1,
                is_one_page=True,
                is_ats_friendly=False,
                uses_action_verbs=False,
                has_spelling_or_grammar_issues=False,
                has_clean_visual_layout=False,
                specific_fixes=[f"Resume could not be fully parsed: {err}"],
            ),
            err,
            "",
        )
    except Exception as exc:
        logger.error("Unexpected resume analysis error: %s", exc, exc_info=True)
        err = f"Link invalid or service unreachable: {exc}"
        return (
            ReviewResult(
                score=0,
                page_count=1,
                is_one_page=True,
                is_ats_friendly=False,
                uses_action_verbs=False,
                has_spelling_or_grammar_issues=False,
                has_clean_visual_layout=False,
                specific_fixes=["Link invalid or service unreachable: Resume analysis encountered an issue."],
            ),
            err,
            "",
        )


async def _evaluate_github_pillar(
    github_username: str,
    force_refresh: bool,
    target_role: str | None = None,
) -> tuple[GithubReview | None, str | None]:
    """Evaluates GitHub pillar concurrently with graceful degradation."""
    clean_username = _normalize_github_target(github_username)
    if not clean_username:
        return None, None

    try:
        github_data = await asyncio.to_thread(fetch_github_data, clean_username, force_refresh=force_refresh)
        if github_data.get("rate_limited") and not github_data.get("repositories"):
            return None, str(github_data.get("reason") or "GitHub API rate limit exceeded.")
        if "reason" in github_data and github_data.get("score") in (0, None) and not github_data.get("repositories"):
            reason_msg = str(github_data.get("reason", "Link invalid or service unreachable"))
            raw_fetched_at = github_data.get("fetched_at")
            return (
                GithubReview(
                    score=0,
                    has_pinned_repos=False,
                    has_recent_commit_activity=False,
                    has_committed_secrets=False,
                    has_unit_tests=False,
                    has_ci_cd=False,
                    has_architecture_diagrams=False,
                    code_quality_score=0,
                    specific_fixes=[reason_msg],
                    findings=[
                        _uninspected_finding(
                            reason_msg,
                            target_role,
                            f"Verify github.com/{clean_username} and re-run profile analysis.",
                        )
                    ],
                    fetched_at=raw_fetched_at if isinstance(raw_fetched_at, str) and raw_fetched_at else None,
                    cache_hit=bool(github_data.get("cache_hit", False)),
                ),
                reason_msg,
            )
        review = await asyncio.to_thread(evaluate_github, github_data, target_role=target_role)
        return review, None
    except Exception as exc:
        logger.warning("GitHub evaluation error for user %s: %s", clean_username, exc)
        err_msg = "Link invalid or service unreachable: GitHub profile not found or could not be verified."
        return (
            GithubReview(
                score=0,
                has_pinned_repos=False,
                has_recent_commit_activity=False,
                has_committed_secrets=False,
                has_unit_tests=False,
                has_ci_cd=False,
                has_architecture_diagrams=False,
                code_quality_score=0,
                specific_fixes=[err_msg],
                findings=[
                    _uninspected_finding(
                        err_msg,
                        target_role,
                        f"Verify github.com/{clean_username} and re-run profile analysis.",
                    )
                ],
            ),
            "Link invalid or service unreachable",
        )


async def _evaluate_leetcode_pillar(
    leetcode_url: str | None,
) -> tuple[LeetCodeReview | None, str | None]:
    """Evaluates LeetCode pillar concurrently with graceful degradation."""
    clean_url = (leetcode_url or "").strip()
    if not clean_url:
        return None, None

    clean_username = extract_leetcode_username(clean_url)
    if not clean_username:
        return (
            LeetCodeReview(
                username=clean_url,
                exists=False,
                score=0,
                error="Link invalid or service unreachable",
            ),
            "Link invalid or service unreachable",
        )

    try:
        stats = await asyncio.to_thread(fetch_leetcode_stats, clean_username)
        review = LeetCodeReview(**stats)
        error = None
        if not stats.get("exists") or stats.get("error"):
            error = stats.get("error") or "Link invalid or service unreachable"
        return review, error
    except Exception as exc:
        logger.warning("LeetCode fetch error for %s: %s", clean_url, exc)
        return (
            LeetCodeReview(
                username=clean_url,
                exists=False,
                score=0,
                error="Link invalid or service unreachable",
            ),
            "Link invalid or service unreachable",
        )


async def _evaluate_linkedin_pillar(
    linkedin_pdf: UploadFile | None,
    resume_context: str = "",
    linkedin_text: str | None = None,
    target_role: str | None = None,
) -> tuple[LinkedInReviewResult | None, str | None]:
    """Evaluates LinkedIn PDF or pasted linkedin_text concurrently with graceful degradation."""
    cleaned_text = _normalize_pasted_text(linkedin_text)
    has_file = linkedin_pdf is not None and bool(getattr(linkedin_pdf, "filename", None))
    if not has_file and not cleaned_text:
        return None, None

    if has_file and linkedin_pdf is not None:
        try:
            extracted = await extract_pdf_text(linkedin_pdf)
            if extracted.text.strip():
                review = await asyncio.to_thread(
                    evaluate_linkedin_text,
                    extracted.text,
                    resume_context=resume_context,
                    target_role=target_role,
                )
                review.source = "docx" if _detect_document_source(linkedin_pdf.filename or "") == "docx" else "pdf"
                review.fetched_at = extracted.fetched_at
                review.cache_hit = extracted.cache_hit
                return review, None
            if not cleaned_text:
                return None, "LinkedIn document is empty or unreadable."
        except HTTPException as exc:
            err = str(exc.detail)
            logger.warning("LinkedIn document analysis failed: %s", err)
            if not cleaned_text:
                return None, err
        except Exception as exc:
            logger.error("Unexpected LinkedIn analysis error: %s", exc, exc_info=True)
            if not cleaned_text:
                return None, "Link invalid or service unreachable"

    if len(cleaned_text) > MAX_PASTED_TEXT_CHARS:
        return None, f"Pasted LinkedIn text exceeds the {MAX_PASTED_TEXT_CHARS:,} character limit."
    try:
        review = await asyncio.to_thread(
            evaluate_linkedin_text,
            cleaned_text,
            resume_context=resume_context,
            target_role=target_role,
        )
        review.source = "pasted_text"
        review.fetched_at = _utc_now_iso()
        review.cache_hit = False
        return review, None
    except Exception as exc:
        logger.error("Unexpected LinkedIn text analysis error: %s", exc, exc_info=True)
        return None, "Link invalid or service unreachable"


async def _evaluate_linkedin_bytes_pillar(
    linkedin_bytes: bytes | None,
    linkedin_filename: str,
    linkedin_pre_error: str | None,
    resume_context: str = "",
    linkedin_text: str | None = None,
    target_role: str | None = None,
) -> tuple[LinkedInReviewResult | None, str | None]:
    """Evaluates pre-read LinkedIn bytes or pasted linkedin_text inside a background task."""
    cleaned_text = _normalize_pasted_text(linkedin_text)
    if linkedin_pre_error is not None and not cleaned_text:
        logger.warning("LinkedIn document validation failed: %s", linkedin_pre_error)
        return None, linkedin_pre_error
    if linkedin_bytes is not None:
        try:
            filetype = "docx" if linkedin_filename.endswith(".docx") else "pdf"
            extracted_text, _, _, _, fetched_at, cache_hit = await asyncio.to_thread(
                _extract_document_cached, linkedin_bytes, linkedin_filename, filetype
            )
            if extracted_text.strip():
                review = await asyncio.to_thread(
                    evaluate_linkedin_text,
                    extracted_text,
                    resume_context=resume_context,
                    target_role=target_role,
                )
                review.source = "docx" if filetype == "docx" else "pdf"
                review.fetched_at = fetched_at
                review.cache_hit = cache_hit
                return review, None
            if not cleaned_text:
                return None, "LinkedIn document is empty or unreadable."
        except HTTPException as exc:
            err = str(exc.detail)
            logger.warning("LinkedIn document analysis failed: %s", err)
            if not cleaned_text:
                return None, err
        except Exception as exc:
            logger.error("Unexpected LinkedIn analysis error: %s", exc, exc_info=True)
            if not cleaned_text:
                return None, "Link invalid or service unreachable"

    if not cleaned_text:
        return None, None
    if len(cleaned_text) > MAX_PASTED_TEXT_CHARS:
        return None, f"Pasted LinkedIn text exceeds the {MAX_PASTED_TEXT_CHARS:,} character limit."
    try:
        review = await asyncio.to_thread(
            evaluate_linkedin_text,
            cleaned_text,
            resume_context=resume_context,
            target_role=target_role,
        )
        review.source = "pasted_text"
        review.fetched_at = _utc_now_iso()
        review.cache_hit = False
        return review, None
    except Exception as exc:
        logger.error("Unexpected LinkedIn text analysis error: %s", exc, exc_info=True)
        return None, "Link invalid or service unreachable"


def _failed_resume_review(message: str, target_role: str | None = None) -> ReviewResult:
    return ReviewResult(
        score=0,
        page_count=1,
        is_one_page=True,
        is_ats_friendly=False,
        uses_action_verbs=False,
        has_spelling_or_grammar_issues=False,
        has_clean_visual_layout=False,
        specific_fixes=[message],
        findings=[
            _uninspected_finding(
                message,
                target_role,
                "Upload a valid PDF or DOCX resume and re-run profile analysis.",
            )
        ],
    )


def _failed_github_review(message: str, target_role: str | None = None) -> GithubReview:
    return GithubReview(
        score=0,
        has_pinned_repos=False,
        has_recent_commit_activity=False,
        has_committed_secrets=False,
        has_unit_tests=False,
        has_ci_cd=False,
        has_architecture_diagrams=False,
        code_quality_score=0,
        specific_fixes=[message],
        findings=[
            _uninspected_finding(
                message,
                target_role,
                "Verify the GitHub profile handle and re-run profile analysis.",
            )
        ],
    )


async def _prepare_resume_context(
    resume: UploadFile | None,
) -> tuple[ExtractedPdf | None, str | None, str]:
    if resume is None or not getattr(resume, "filename", None):
        return None, None, ""
    try:
        extracted = await extract_pdf_text(resume)
        return extracted, None, extracted.text
    except HTTPException as exc:
        return None, str(exc.detail), ""
    except Exception as exc:
        return None, f"Link invalid or service unreachable: {exc}", ""


async def _run_resume_evaluation(
    resume: UploadFile | None,
    pre_extracted_resume: ExtractedPdf | None,
    pre_resume_error: str | None,
    *,
    resume_text: str | None = None,
    resume_filename: str = "",
    target_role: str | None = None,
) -> tuple[ReviewResult, str | None, str]:
    cleaned_text = _normalize_pasted_text(resume_text)
    if pre_extracted_resume is not None and pre_extracted_resume.text.strip():
        try:
            review = await asyncio.to_thread(
                evaluate_text,
                pre_extracted_resume.text,
                pre_extracted_resume.page_count,
                layout_geometry=pre_extracted_resume.layout_geometry,
                target_role=target_role,
            )
            review.source = "docx" if _detect_document_source(resume_filename) == "docx" else "pdf"
            review.fetched_at = pre_extracted_resume.fetched_at
            review.cache_hit = pre_extracted_resume.cache_hit
            return review, None, pre_extracted_resume.text
        except Exception as exc:
            logger.warning("Resume evaluation encountered an issue: %s", exc)
            return (
                ReviewResult(
                    score=0,
                    page_count=pre_extracted_resume.page_count,
                    is_one_page=pre_extracted_resume.page_count == 1,
                    is_ats_friendly=False,
                    uses_action_verbs=False,
                    has_spelling_or_grammar_issues=False,
                    has_clean_visual_layout=False,
                    specific_fixes=[f"Resume evaluation encountered an issue: {exc}"],
                    fetched_at=pre_extracted_resume.fetched_at,
                    cache_hit=pre_extracted_resume.cache_hit,
                ),
                str(exc),
                pre_extracted_resume.text,
            )

    if cleaned_text:
        if len(cleaned_text) > MAX_PASTED_TEXT_CHARS:
            err = f"Pasted resume text exceeds the {MAX_PASTED_TEXT_CHARS:,} character limit."
            return _failed_resume_review(err, target_role=target_role), err, ""
        if len(cleaned_text) < MIN_PASTED_RESUME_CHARS:
            err = f"Pasted resume text is too short to evaluate (minimum {MIN_PASTED_RESUME_CHARS} characters)."
            failed = _failed_resume_review(err, target_role=target_role)
            failed.source = "pasted_text"
            return failed, err, ""
        try:
            review = await asyncio.to_thread(
                evaluate_text,
                cleaned_text,
                0,
                layout_geometry=None,
                target_role=target_role,
                is_pasted_text=True,
            )
            review.source = "pasted_text"
            review.fetched_at = _utc_now_iso()
            review.cache_hit = False
            return review, None, cleaned_text
        except Exception as exc:
            logger.warning("Pasted resume evaluation encountered an issue: %s", exc)
            err = f"Resume evaluation encountered an issue: {exc}"
            failed = _failed_resume_review(err, target_role=target_role)
            failed.source = "pasted_text"
            return failed, err, ""

    if pre_resume_error is not None:
        return (
            _failed_resume_review(f"Resume could not be fully parsed: {pre_resume_error}", target_role=target_role),
            pre_resume_error,
            "",
        )
    if pre_extracted_resume is not None:
        return (
            ReviewResult(
                score=0,
                page_count=pre_extracted_resume.page_count,
                is_one_page=pre_extracted_resume.page_count == 1,
                is_ats_friendly=False,
                uses_action_verbs=False,
                has_spelling_or_grammar_issues=False,
                has_clean_visual_layout=False,
                specific_fixes=[
                    "Resume document is empty or unreadable. Upload a valid text-based PDF/DOCX or paste resume text."
                ],
                fetched_at=pre_extracted_resume.fetched_at,
                cache_hit=pre_extracted_resume.cache_hit,
            ),
            "Resume document is empty or unreadable.",
            "",
        )
    return await _evaluate_resume_pillar(resume)


def _unpack_resume_result(raw: object) -> tuple[ReviewResult, str | None]:
    if isinstance(raw, BaseException):
        logger.error("Resume analysis crashed with exception: %s", raw, exc_info=True)
        err = f"Link invalid or service unreachable: {raw}"
        return _failed_resume_review(err), err
    review, error, _ = raw  # type: ignore[misc]
    return review, error


def _unpack_github_result(raw: object) -> tuple[GithubReview | None, str | None]:
    if isinstance(raw, BaseException):
        logger.error("GitHub analysis crashed with exception: %s", raw, exc_info=True)
        return (
            _failed_github_review(
                "Link invalid or service unreachable: GitHub profile not found or could not be verified."
            ),
            "Link invalid or service unreachable",
        )
    return raw  # type: ignore[return-value]


def _unpack_leetcode_result(raw: object, clean_leetcode: str) -> tuple[LeetCodeReview | None, str | None]:
    if isinstance(raw, BaseException):
        logger.error("LeetCode analysis crashed with exception: %s", raw, exc_info=True)
        return (
            LeetCodeReview(
                username=clean_leetcode,
                exists=False,
                score=0,
                error="Link invalid or service unreachable",
            ),
            "Link invalid or service unreachable",
        )
    return raw  # type: ignore[return-value]


def _unpack_linkedin_result(raw: object) -> tuple[LinkedInReviewResult | None, str | None]:
    if isinstance(raw, BaseException):
        logger.error("LinkedIn analysis crashed with exception: %s", raw, exc_info=True)
        return None, "Link invalid or service unreachable"
    return raw  # type: ignore[return-value]


_CANONICAL_READINESS_WEIGHTS: dict[str, Decimal] = {
    "resume": Decimal("0.25"),
    "projects": Decimal("0.25"),
    "mock_interview": Decimal("0.20"),
    "github": Decimal("0.10"),
    "coding_practice": Decimal("0.10"),
    "linkedin": Decimal("0.05"),
    "co_curricular": Decimal("0.05"),
}


def _compute_canonical_readiness_score(
    *,
    resume: float = 0.0,
    projects: float = 0.0,
    mock_interview: float = 0.0,
    github: float = 0.0,
    coding_practice: float = 0.0,
    linkedin: float = 0.0,
    co_curricular: float = 0.0,
) -> float:
    """Compute canonical v2.1.0 7-pillar readiness score with exact Decimal ROUND_HALF_UP."""
    def _clamp(value: float) -> Decimal:
        try:
            d = Decimal(str(value))
        except Exception:
            return Decimal("0")
        if not d.is_finite():
            return Decimal("0")
        return max(Decimal("0"), min(Decimal("100"), d))

    total = (
        _clamp(resume) * _CANONICAL_READINESS_WEIGHTS["resume"]
        + _clamp(projects) * _CANONICAL_READINESS_WEIGHTS["projects"]
        + _clamp(mock_interview) * _CANONICAL_READINESS_WEIGHTS["mock_interview"]
        + _clamp(github) * _CANONICAL_READINESS_WEIGHTS["github"]
        + _clamp(coding_practice) * _CANONICAL_READINESS_WEIGHTS["coding_practice"]
        + _clamp(linkedin) * _CANONICAL_READINESS_WEIGHTS["linkedin"]
        + _clamp(co_curricular) * _CANONICAL_READINESS_WEIGHTS["co_curricular"]
    )
    return float(total.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def _build_analyze_response(
    resume_review: ReviewResult,
    github_review: GithubReview | None,
    linkedin_review: LinkedInReviewResult | None,
    leetcode_review: LeetCodeReview | None,
    resume_context: str,
    resume_error: str | None,
    github_error: str | None,
    linkedin_error: str | None,
    leetcode_error: str | None,
) -> AnalyzeProfileResponse:
    scores = [resume_review.score]
    if github_review is not None:
        scores.append(github_review.score)
    if linkedin_review is not None:
        scores.append(linkedin_review.score)
    if leetcode_review is not None:
        scores.append(leetcode_review.score)

    subtotal_score = (
        float(
            (sum(Decimal(str(s)) for s in scores) / Decimal(len(scores))).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
        )
        if scores
        else 0.0
    )
    canonical_total_score = _compute_canonical_readiness_score(
        resume=0.0 if resume_error else resume_review.score,
        github=0.0 if (github_review is None or github_error) else github_review.score,
        linkedin=0.0 if (linkedin_review is None or linkedin_error) else linkedin_review.score,
        coding_practice=(
            0.0
            if (leetcode_review is None or leetcode_error or not leetcode_review.exists)
            else leetcode_review.score
        ),
    )
    extracted_projects = extract_projects_from_resume_text(resume_context)

    pillar_freshness: list[tuple[str, bool]] = []
    if resume_review.fetched_at is not None:
        pillar_freshness.append((resume_review.fetched_at, resume_review.cache_hit))
    if github_review is not None and github_review.fetched_at is not None:
        pillar_freshness.append((github_review.fetched_at, github_review.cache_hit))
    if linkedin_review is not None and linkedin_review.fetched_at is not None:
        pillar_freshness.append((linkedin_review.fetched_at, linkedin_review.cache_hit))

    if pillar_freshness:
        overall_cache_hit = all(hit for _, hit in pillar_freshness)
        overall_fetched_at = min(ts for ts, _ in pillar_freshness) if overall_cache_hit else _utc_now_iso()
    else:
        overall_cache_hit = False
        overall_fetched_at = _utc_now_iso()

    return AnalyzeProfileResponse(
        resume_review=resume_review,
        github_review=github_review,
        linkedin_review=linkedin_review,
        leetcode_review=leetcode_review,
        extracted_projects=extracted_projects,
        document_review_subtotal=subtotal_score,
        total_readiness_score=canonical_total_score,
        resume_error=resume_error,
        github_error=github_error,
        linkedin_error=linkedin_error,
        leetcode_error=leetcode_error,
        fetched_at=overall_fetched_at,
        cache_hit=overall_cache_hit,
    )


def _ndjson_line(payload: dict[str, object]) -> bytes:
    return (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")


@app.post("/analyze", response_model=AnalyzeProfileResponse, include_in_schema=False)
@app.post("/analyze-profile", response_model=AnalyzeProfileResponse)
async def analyze_profile(
    resume: Annotated[UploadFile | None, File()] = None,
    resume_path: Annotated[str | None, Form()] = None,
    resume_text: Annotated[str | None, Form()] = None,
    github_username: Annotated[str | None, Form()] = "",
    linkedin_pdf: Annotated[UploadFile | None, File()] = None,
    linkedin_text: Annotated[str | None, Form()] = None,
    leetcode_url: Annotated[str | None, Form()] = None,
    force_refresh: Annotated[bool, Form()] = False,
    target_role: Annotated[str | None, Form()] = None,
    _auth: Annotated[str, Depends(verify_service_token)] = "authorized",
) -> AnalyzeProfileResponse:
    """Bulletproof combined profile analyzer executing all pillars concurrently."""
    if force_refresh:
        logger.info("Forced profile refresh requested; bypassing all persisted analysis results.")

    try:
        clean_github = _normalize_github_target(github_username)
        clean_leetcode = extract_leetcode_username(leetcode_url) or (leetcode_url or "").strip()
        cleaned_resume_text = _normalize_pasted_text(resume_text)
        cleaned_linkedin_text = _normalize_pasted_text(linkedin_text)

        pre_extracted_resume, pre_resume_error, resume_context = await _prepare_resume_context(resume)
        if not resume_context.strip() and len(cleaned_resume_text) >= MIN_PASTED_RESUME_CHARS:
            resume_context = cleaned_resume_text

        # Run independent pillars in parallel
        github_coro = (
            _evaluate_github_pillar(clean_github, force_refresh, target_role=target_role)
            if target_role
            else _evaluate_github_pillar(clean_github, force_refresh)
        )
        results = await asyncio.gather(
            _run_resume_evaluation(
                resume,
                pre_extracted_resume,
                pre_resume_error,
                resume_text=cleaned_resume_text or None,
                resume_filename=(resume.filename or "") if resume is not None else "",
                target_role=target_role,
            ),
            github_coro,
            _evaluate_leetcode_pillar(clean_leetcode),
            _evaluate_linkedin_pillar(
                linkedin_pdf,
                resume_context=resume_context,
                linkedin_text=cleaned_linkedin_text or None,
                target_role=target_role,
            ),
            return_exceptions=True,
        )

        resume_review, resume_error = _unpack_resume_result(results[0])
        github_review, github_error = _unpack_github_result(results[1])
        leetcode_review, leetcode_error = _unpack_leetcode_result(results[2], clean_leetcode)
        linkedin_review, linkedin_error = _unpack_linkedin_result(results[3])

        return _build_analyze_response(
            resume_review=resume_review,
            github_review=github_review,
            linkedin_review=linkedin_review,
            leetcode_review=leetcode_review,
            resume_context=resume_context,
            resume_error=resume_error,
            github_error=github_error,
            linkedin_error=linkedin_error,
            leetcode_error=leetcode_error,
        )

    except Exception as fatal_exc:
        logger.error("Fatal error in analyze_profile: %s", fatal_exc, exc_info=True)
        return AnalyzeProfileResponse(
            resume_review=_failed_resume_review(f"Analysis degraded gracefully: {fatal_exc}"),
            github_review=None,
            linkedin_review=None,
            leetcode_review=None,
            document_review_subtotal=0.0,
            total_readiness_score=0.0,
            resume_error=str(fatal_exc),
            github_error=None,
            linkedin_error=None,
            leetcode_error=None,
        )


@app.post("/analyze-profile/stream")
async def analyze_profile_stream(
    request: Request,
    resume: Annotated[UploadFile | None, File()] = None,
    resume_path: Annotated[str | None, Form()] = None,
    resume_text: Annotated[str | None, Form()] = None,
    github_username: Annotated[str | None, Form()] = "",
    linkedin_pdf: Annotated[UploadFile | None, File()] = None,
    linkedin_text: Annotated[str | None, Form()] = None,
    leetcode_url: Annotated[str | None, Form()] = None,
    force_refresh: Annotated[bool, Form()] = False,
    target_role: Annotated[str | None, Form()] = None,
    _auth: Annotated[str, Depends(verify_service_token)] = "authorized",
) -> StreamingResponse:
    """Progressive NDJSON profile analyzer streaming each pillar as soon as it finishes."""
    _ = resume_path
    if force_refresh:
        logger.info("Forced streaming profile refresh requested; bypassing persisted analysis results.")

    clean_github = _normalize_github_target(github_username)
    clean_leetcode = extract_leetcode_username(leetcode_url) or (leetcode_url or "").strip()
    cleaned_resume_text = _normalize_pasted_text(resume_text)
    cleaned_linkedin_text = _normalize_pasted_text(linkedin_text)

    # Read uploaded files before entering StreamingResponse so Starlette never closes them mid-stream.
    pre_extracted_resume, pre_resume_error, resume_context = await _prepare_resume_context(resume)
    if not resume_context.strip() and len(cleaned_resume_text) >= MIN_PASTED_RESUME_CHARS:
        resume_context = cleaned_resume_text
    has_resume_upload = resume is not None and bool(getattr(resume, "filename", None))
    has_resume_text = bool(cleaned_resume_text)

    linkedin_bytes: bytes | None = None
    linkedin_filename = ""
    linkedin_pre_error: str | None = None
    has_linkedin_upload = linkedin_pdf is not None and bool(getattr(linkedin_pdf, "filename", None))
    has_linkedin_text = bool(cleaned_linkedin_text)
    if has_linkedin_upload and linkedin_pdf is not None:
        try:
            linkedin_bytes, linkedin_filename = await _read_upload_bytes(linkedin_pdf)
        except HTTPException as exc:
            linkedin_pre_error = str(exc.detail)
        except Exception as exc:
            linkedin_pre_error = f"Link invalid or service unreachable: {exc}"

    async def event_stream() -> AsyncIterator[bytes]:
        pillar_statuses: dict[str, str] = {
            "resume": "running",
            "github": "running" if clean_github else "skipped",
            "leetcode": "running" if clean_leetcode else "skipped",
            "linkedin": "running" if (has_linkedin_upload or has_linkedin_text) else "skipped",
        }
        yield _ndjson_line({
            "type": "started",
            "pillars": pillar_statuses,
        })

        resume_review = _failed_resume_review("No resume document provided.")
        resume_error: str | None = None if (has_resume_upload or has_resume_text) else "No resume document provided."
        github_review: GithubReview | None = None
        github_error: str | None = None
        leetcode_review: LeetCodeReview | None = None
        leetcode_error: str | None = None
        linkedin_review: LinkedInReviewResult | None = None
        linkedin_error: str | None = None

        started_at: dict[str, float] = {}
        task_to_pillar: dict[asyncio.Task[object], str] = {}
        pending: set[asyncio.Task[object]] = set()

        def _launch(pillar: str, coro: object) -> None:
            started_at[pillar] = time.monotonic()
            task: asyncio.Task[object] = asyncio.create_task(coro)  # type: ignore[arg-type]
            task_to_pillar[task] = pillar
            pending.add(task)

        try:
            _launch(
                "resume",
                _run_resume_evaluation(
                    resume if not has_resume_upload else None,
                    pre_extracted_resume,
                    pre_resume_error,
                    resume_text=cleaned_resume_text or None,
                    resume_filename=(resume.filename or "") if resume is not None else "",
                    target_role=target_role,
                ),
            )
            if clean_github:
                _launch(
                    "github",
                    _evaluate_github_pillar(clean_github, force_refresh, target_role=target_role)
                    if target_role
                    else _evaluate_github_pillar(clean_github, force_refresh),
                )
            if clean_leetcode:
                _launch("leetcode", _evaluate_leetcode_pillar(clean_leetcode))
            if has_linkedin_upload or has_linkedin_text:
                _launch(
                    "linkedin",
                    _evaluate_linkedin_bytes_pillar(
                        linkedin_bytes,
                        linkedin_filename,
                        linkedin_pre_error,
                        resume_context=resume_context,
                        linkedin_text=cleaned_linkedin_text or None,
                        target_role=target_role,
                    ),
                )

            while pending:
                if await request.is_disconnected():
                    logger.info("Streaming profile analysis cancelled by disconnected client.")
                    return

                done, pending = await asyncio.wait(
                    pending,
                    timeout=0.2,
                    return_when=asyncio.FIRST_COMPLETED,
                )
                if not done:
                    continue

                for task in done:
                    pillar = task_to_pillar[task]
                    duration_ms = round((time.monotonic() - started_at[pillar]) * 1000)
                    try:
                        raw: object = task.result()
                    except BaseException as exc:
                        raw = exc

                    if pillar == "resume":
                        resume_review, resume_error = _unpack_resume_result(raw)
                        yield _ndjson_line({
                            "type": "pillar",
                            "pillar": "resume",
                            "status": "error" if resume_error else "completed",
                            "data": resume_review.model_dump(),
                            "error": resume_error,
                            "duration_ms": duration_ms,
                        })
                    elif pillar == "github":
                        github_review, github_error = _unpack_github_result(raw)
                        gh_status = "error" if github_error else ("skipped" if github_review is None else "completed")
                        yield _ndjson_line({
                            "type": "pillar",
                            "pillar": "github",
                            "status": gh_status,
                            "data": github_review.model_dump() if github_review is not None else None,
                            "error": github_error,
                            "duration_ms": duration_ms,
                        })
                    elif pillar == "leetcode":
                        leetcode_review, leetcode_error = _unpack_leetcode_result(raw, clean_leetcode)
                        lc_status = "error" if leetcode_error else ("skipped" if leetcode_review is None else "completed")
                        yield _ndjson_line({
                            "type": "pillar",
                            "pillar": "leetcode",
                            "status": lc_status,
                            "data": leetcode_review.model_dump() if leetcode_review is not None else None,
                            "error": leetcode_error,
                            "duration_ms": duration_ms,
                        })
                    elif pillar == "linkedin":
                        linkedin_review, linkedin_error = _unpack_linkedin_result(raw)
                        li_status = "error" if linkedin_error else ("skipped" if linkedin_review is None else "completed")
                        yield _ndjson_line({
                            "type": "pillar",
                            "pillar": "linkedin",
                            "status": li_status,
                            "data": linkedin_review.model_dump() if linkedin_review is not None else None,
                            "error": linkedin_error,
                            "duration_ms": duration_ms,
                        })

            if await request.is_disconnected():
                logger.info("Streaming profile analysis cancelled before emitting final result.")
                return

            response_model = _build_analyze_response(
                resume_review=resume_review,
                github_review=github_review,
                linkedin_review=linkedin_review,
                leetcode_review=leetcode_review,
                resume_context=resume_context,
                resume_error=resume_error,
                github_error=github_error,
                linkedin_error=linkedin_error,
                leetcode_error=leetcode_error,
            )
            yield _ndjson_line({
                "type": "complete",
                "result": response_model.model_dump(),
            })
        except asyncio.CancelledError:
            logger.info("Streaming profile analysis task cancelled.")
            raise
        except Exception as fatal_exc:
            logger.error("Fatal error in analyze_profile_stream: %s", fatal_exc, exc_info=True)
            yield _ndjson_line({
                "type": "error",
                "error": str(fatal_exc),
            })
        finally:
            if pending:
                for task in pending:
                    task.cancel()
                try:
                    await asyncio.wait(pending, timeout=0.05)
                except asyncio.CancelledError:
                    pass

    return StreamingResponse(
        event_stream(),
        media_type="application/x-ndjson",
        headers={
            "Cache-Control": "no-store, no-transform",
            "X-Accel-Buffering": "no",
        },
    )
