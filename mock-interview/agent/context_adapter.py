"""Translate fixture/external resume payloads into the internal context model.

Only this module knows the currently provisional resume shape.
"""

from __future__ import annotations

import contextlib
import io
import re
from collections.abc import Mapping
from urllib import error, request

from typing import Literal

from pypdf import PdfReader

from scoring.schemas import CONTRACT_VERSION, InterviewContext

_PLACEHOLDER_RESUME_PATTERNS = (
    re.compile(r"^\s*resume\s+reference\s*:", re.IGNORECASE),
    re.compile(r"^\s*\[(?:provisional|unknown|placeholder|unparsed|missing|todo|n/?a)\b[^\]]*\]\s*$", re.IGNORECASE),
    re.compile(r"\bcandidate\s+resume\s+pdf\s+not\s+uploaded\b", re.IGNORECASE),
)


def is_placeholder_resume_text(value: str | None) -> bool:
    """Return True when text is blank or an internal unparsed-resume placeholder."""
    if not isinstance(value, str):
        return True
    cleaned = value.strip()
    if not cleaned:
        return True
    return any(pattern.search(cleaned) for pattern in _PLACEHOLDER_RESUME_PATTERNS)

SECTION_HEADINGS = {
    "education",
    "experience",
    "projects",
    "skills",
    "summary",
}


MAX_PDF_BYTES = 10 * 1024 * 1024  # 10 MB limit
MAX_PDF_PAGES = 5  # Standard resume limit
MAX_EXTRACTED_TEXT_CHARS = 25000


def extract_pdf_text(pdf_source: str | bytes) -> str:
    """Safely extract plain text from a PDF signed URL or binary bytes with strict size & page limits."""
    pdf_bytes: bytes | None = None
    if isinstance(pdf_source, bytes):
        pdf_bytes = pdf_source[:MAX_PDF_BYTES]
    elif isinstance(pdf_source, str) and pdf_source.startswith(("http://", "https://")):
        with contextlib.suppress(error.URLError, TimeoutError, ValueError, OSError):
            req = request.Request(pdf_source, headers={"User-Agent": "Placement-Readiness-Copilot/1.0"})
            with request.urlopen(req, timeout=10) as resp:
                if resp.status == 200:
                    pdf_bytes = resp.read(MAX_PDF_BYTES + 1)
                    if len(pdf_bytes) > MAX_PDF_BYTES:
                        pdf_bytes = pdf_bytes[:MAX_PDF_BYTES]

    if not pdf_bytes:
        return ""

    with contextlib.suppress(Exception):
        reader = PdfReader(io.BytesIO(pdf_bytes))
        pages_text = [page.extract_text() or "" for page in reader.pages[:MAX_PDF_PAGES]]
        joined = "\n".join(pages_text).strip()
        return joined[:MAX_EXTRACTED_TEXT_CHARS]

    return ""


def adapt_resume(resume: object | None) -> InterviewContext:
    """Return safe normalized context for an incomplete or malformed resume."""

    source = _mapping(resume)
    student = _mapping(source.get("student"))
    config = _mapping(source.get("config"))
    nested_resume = _mapping(source.get("resume"))
    resume_data = nested_resume or source
    job = _mapping(source.get("job"))
    parsed_text = _text(
        resume_data.get("parsedText")
        or resume_data.get("parsed_text")
        or resume_data.get("text")
        or resume_data.get("summary")
    )

    pdf_url = _text(
        resume_data.get("pdfUrl")
        or resume_data.get("pdf_url")
        or source.get("pdfUrl")
        or source.get("pdf_url")
    )
    if pdf_url and (not parsed_text or parsed_text.startswith("Resume reference:") or len(parsed_text) < 30):
        extracted = extract_pdf_text(pdf_url)
        if extracted:
            parsed_text = extracted

    skills = (
        _texts(resume_data.get("keySkills") or resume_data.get("skills"))
        or _texts(student.get("skills"))
        or _skills_from_text(parsed_text)
    )
    projects = (
        _project_texts(resume_data.get("structuredProjects"))
        or _project_texts(source.get("structuredProjects"))
        or _project_texts(resume_data.get("projects"))
        or _section_lines(parsed_text, "projects")
    )
    experience = _texts(resume_data.get("experience")) or _section_lines(parsed_text, "experience")
    education = _texts(resume_data.get("education")) or _section_lines(parsed_text, "education")

    resume_status: Literal["parsed", "unknown"] = "parsed"
    if is_placeholder_resume_text(parsed_text):
        parsed_text = ""
        resume_status = "unknown"

    return InterviewContext(
        contract_version=CONTRACT_VERSION,
        candidate_name=_text(student.get("name") or source.get("name") or source.get("full_name")),
        target_role=_text(
            student.get("targetRole")
            or student.get("target_role")
            or config.get("targetRole")
            or config.get("target_role")
            or source.get("targetRole")
            or source.get("target_role")
            or source.get("role")
            or resume_data.get("targetRole")
            or resume_data.get("target_role")
            or job.get("title")
        ),
        summary=parsed_text,
        resume_status=resume_status,
        skills=skills,
        projects=projects,
        experience=experience,
        education=education,
        job_id=_text(
            job.get("id")
            or source.get("jobId")
            or source.get("job_id")
            or config.get("jobId")
            or config.get("job_id")
            or resume_data.get("jobId")
            or resume_data.get("job_id")
        )[:200],
        target_company=_text(
            source.get("targetCompany")
            or source.get("target_company")
            or config.get("targetCompany")
            or config.get("target_company")
            or resume_data.get("targetCompany")
            or resume_data.get("target_company")
            or job.get("company")
        )[:120],
        company_type=_text(
            config.get("companyType")
            or config.get("company_type")
            or source.get("companyType")
            or source.get("company_type")
            or resume_data.get("companyType")
            or resume_data.get("company_type")
            or job.get("companyType")
            or job.get("company_type")
        )[:40],
        custom_instructions=_text(
            config.get("customInstructions")
            or config.get("custom_instructions")
            or source.get("customInstructions")
            or source.get("custom_instructions")
            or resume_data.get("customInstructions")
            or resume_data.get("custom_instructions")
        )[:2000],
        job_location=_text(
            job.get("location")
            or source.get("location")
            or source.get("jobLocation")
            or source.get("job_location")
            or config.get("location")
            or config.get("jobLocation")
            or config.get("job_location")
        )[:160],
        job_description=_text(
            source.get("jobDescription")
            or source.get("job_description")
            or config.get("jobDescription")
            or config.get("job_description")
            or resume_data.get("jobDescription")
            or resume_data.get("job_description")
            or job.get("description")
        )[:8000],
        responsibilities=(
            _texts(job.get("responsibilities"))
            or _texts(source.get("responsibilities"))
            or _texts(config.get("responsibilities"))
        )[:12],
        preferred_skills=(
            _texts(job.get("preferredSkills") or job.get("preferred_skills"))
            or _texts(source.get("preferredSkills") or source.get("preferred_skills"))
            or _texts(config.get("preferredSkills") or config.get("preferred_skills"))
        )[:12],
    )


def _mapping(value: object | None) -> Mapping[str, object]:
    if not isinstance(value, Mapping):
        return {}
    return {key: item for key, item in value.items() if isinstance(key, str)}


def _text(value: object | None) -> str:
    return value.strip() if isinstance(value, str) else ""


def _texts(value: object | None) -> list[str]:
    if not isinstance(value, list):
        return []
    return [_text(item) for item in value if isinstance(item, str) and item.strip()]


def _project_texts(value: object | None) -> list[str]:
    if not isinstance(value, list):
        return []
    projects: list[str] = []
    for project in value:
        if isinstance(project, str) and project.strip():
            projects.append(project.strip())
        elif isinstance(project, Mapping):
            normalized = _mapping(project)
            name = _text(normalized.get("name") or normalized.get("title"))
            description = _text(normalized.get("description"))
            text = " - ".join(part for part in (name, description) if part)
            if text:
                projects.append(text)
    return projects


def _section_lines(text: str, heading: str) -> list[str]:
    if not text:
        return []

    collected: list[str] = []
    in_section = False
    for raw_line in text.splitlines():
        line = raw_line.strip()
        normalized = line.lower().rstrip(":")
        if normalized in SECTION_HEADINGS:
            in_section = normalized == heading
            continue
        if in_section and line:
            collected.append(line)
    return collected[:5]


def _skills_from_text(text: str) -> list[str]:
    lines = _section_lines(text, "skills")
    if not lines:
        return []
    candidates = re.split(r"[,|;/\s]+", " ".join(lines))
    return [candidate for candidate in candidates if candidate][:12]
