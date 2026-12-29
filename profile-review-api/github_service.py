import copy
import hashlib
import json
import os
import re
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Optional, TypeVar

from github import Auth, Github, GithubException, RateLimitExceededException, UnknownObjectException
from github.Repository import Repository

from tenacity import retry, retry_if_exception, stop_after_attempt, wait_exponential

SOURCE_DIRECTORIES = {"app", "apps", "backend", "frontend", "lib", "server", "src"}
TEST_DIRECTORIES = {"spec", "specs", "test", "tests", "__tests__"}
DEPENDENCY_MANIFESTS = {
    "cargo.toml",
    "go.mod",
    "package.json",
    "pom.xml",
    "pyproject.toml",
    "requirements.txt",
}
LINTER_CONFIGS = {
    ".eslintrc",
    ".eslintrc.json",
    ".eslintrc.js",
    ".eslintrc.cjs",
    "eslint.config.js",
    "eslint.config.mjs",
    ".prettierrc",
    ".prettierrc.json",
    ".prettierrc.js",
    "ruff.toml",
    ".ruff.toml",
    ".flake8",
    "setup.cfg",
    "tsconfig.json",
    "biome.json",
}
CI_CONFIG_FILES = {
    ".gitlab-ci.yml",
    ".travis.yml",
    "jenkinsfile",
    "azure-pipelines.yml",
    "bitbucket-pipelines.yml",
}
NESTED_SCAN_DIRECTORIES = SOURCE_DIRECTORIES | {
    "api",
    "client",
    "modules",
    "packages",
    "services",
    "web",
}
IGNORED_SCAN_DIRECTORIES = {
    ".git",
    ".github",
    ".circleci",
    "node_modules",
    "dist",
    "build",
    "out",
    "coverage",
    "venv",
    ".venv",
    "__pycache__",
    "target",
    "vendor",
    ".next",
    ".nuxt",
}
PLACEHOLDER_FILES = {".gitkeep", ".keep", ".ds_store", "readme.md"}
_MAX_TEST_SCAN_DIRS = 12
_MAX_TEST_SCAN_DEPTH = 2
_TEST_FILE_PATTERNS = (
    re.compile(r"^(?:test_.+|.+_test|tests)\.py$", re.IGNORECASE),
    re.compile(r"^.+[._-](?:test|spec)\.(?:js|jsx|ts|tsx|mjs|cjs)$", re.IGNORECASE),
    re.compile(r"^.+_test\.(?:go|rs|c|cc|cpp|cxx|rb)$", re.IGNORECASE),
    re.compile(r"^test_.+\.(?:c|cc|cpp|cxx|rb)$", re.IGNORECASE),
    re.compile(r"^.+_spec\.rb$", re.IGNORECASE),
    re.compile(r"^[A-Za-z0-9_]+(?:Test|Tests|Spec)\.(?:java|kt|php|cs)$"),
)
_FENCED_BLOCK_RE = re.compile(
    r"^(?P<fence>`{3,}|~{3,})[ \t]*(?P<info>[^\n]*)\n(?P<body>[\s\S]*?)^(?P=fence)[ \t]*$",
    re.MULTILINE,
)
_MERMAID_HEADER_RE = re.compile(
    r"^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|"
    r"journey|gantt|pie|gitGraph|mindmap|timeline|C4Context|C4Container|C4Component|"
    r"C4Dynamic|architecture-beta|quadrantChart|requirementDiagram|zenuml|sankey-beta|"
    r"xychart-beta|block-beta|packet-beta|kanban)\b"
)
_PLANTUML_BLOCK_RE = re.compile(
    r"(?m)^[ \t]*@start(?:uml|mindmap|wbs|gantt|json|yaml)\b(?P<body>[\s\S]*?)^[ \t]*@end(?:uml|mindmap|wbs|gantt|json|yaml)\b",
    re.IGNORECASE,
)
_ASCII_BOX_RE = re.compile(r"\+[-=]{2,}\+")
_ASCII_ARROW_RE = re.compile(r"-->|<--|==>|->|<-|│|▼|▲")
_DIAGRAM_IMAGE_PATTERNS = (
    re.compile(
        r"!\[[^\]]*(?:architecture|diagram|workflow|system[\s_-]*design|data[\s_-]*flow|topology)[^\]]*\]"
        r"\([^\)\s]+\.(?:png|jpg|jpeg|svg|webp)(?:\?[^\)\s]*)?\)",
        re.IGNORECASE,
    ),
    re.compile(
        r"!\[[^\]]*\]\([^\)\s]*(?:architecture|diagram|workflow|system[\s_-]*design|data[\s_-]*flow|topology)"
        r"[^\)\s]*\.(?:png|jpg|jpeg|svg|webp)(?:\?[^\)\s]*)?\)",
        re.IGNORECASE,
    ),
    re.compile(
        r"<img\s+[^>]*src=[\"'][^\"']*(?:architecture|diagram|data[-_]?flow|work[-_]?flow|system[-_]?design|topology)"
        r"[^\"']*[\"'][^>]*>",
        re.IGNORECASE,
    ),
)
SENSITIVE_FILES = {
    ".env",
    ".env.local",
    ".env.production",
    ".env.staging",
    "id_rsa",
    "id_ed25519",
    "credentials.json",
}

SECRET_PATTERNS = {
    "AWS Access Key": re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    "GitHub Personal Access Token": re.compile(
        r"\b(ghp_[0-9a-zA-Z]{36}|github_pat_[0-9a-zA-Z_]{82})\b"
    ),
    "OpenAI API Key": re.compile(r"\bsk-[a-zA-Z0-9_-]{32,}\b"),
    "Private Key": re.compile(r"-----BEGIN (?:RSA|EC|OPENSSH|DSA|PGP|PRIVATE) KEY-----"),
    "Generic API Secret Assignment": re.compile(
        r"(?i)\b(?:api[_-]?key|secret[_-]?key|auth[_-]?token|client[_-]?secret)\s*[:=]\s*['\"][a-zA-Z0-9_\-\.]{16,}['\"]"
    ),
}

def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        return min(maximum, max(minimum, int(raw)))
    except ValueError:
        return default


@dataclass
class _RepoCacheEntry:
    data: dict[str, object]
    fetched_at: str
    cached_at: float
    pushed_at: str | None
    updated_at: str | None
    default_branch: str | None
    etag: str | None
    commits_etag: str | None
    head_sha: str | None
    contents_digest: str | None
    has_pinned_topic: bool


_T = TypeVar("_T")
_CACHE_LOCK = threading.RLock()
_PROFILE_CACHE_MAX_SIZE = _env_int("GITHUB_PROFILE_CACHE_MAX_SIZE", 128, minimum=1, maximum=10000)
_REPO_CACHE_MAX_SIZE = _env_int("GITHUB_REPO_CACHE_MAX_SIZE", 512, minimum=1, maximum=50000)

# Bounded LRU caches for GitHub profiles and per-repo inspection results
_PROFILE_CACHE: OrderedDict[str, dict[str, object]] = OrderedDict()
_REPO_CACHE: OrderedDict[str, _RepoCacheEntry] = OrderedDict()
_SINGLE_REPO_CACHE_MAX_SIZE = _env_int("GITHUB_SINGLE_REPO_CACHE_MAX_SIZE", 256, minimum=1, maximum=10000)
_SINGLE_REPO_CACHE: OrderedDict[str, tuple[dict[str, object], str | None, str | None, str | None, str | None]] = OrderedDict()

_GITHUB_OWNER_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
_GITHUB_REPO_RE = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
_RESERVED_OWNER_PATHS = {
    "about",
    "collections",
    "enterprise",
    "events",
    "explore",
    "features",
    "login",
    "logout",
    "marketplace",
    "new",
    "notifications",
    "organizations",
    "orgs",
    "pricing",
    "search",
    "security",
    "settings",
    "signup",
    "site",
    "sponsors",
    "topics",
    "trending",
}
_README_PREVIEW_MAX_CHARS = 600


class GithubRepoFetchError(Exception):
    """Typed error raised when single-repo GitHub metadata fetch fails."""

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _lru_get(cache: OrderedDict[str, _T], key: str) -> _T | None:
    with _CACHE_LOCK:
        value = cache.get(key)
        if value is not None:
            cache.move_to_end(key)
        return value


def _lru_set(cache: OrderedDict[str, _T], key: str, value: _T, max_size: int) -> None:
    limit = max(1, max_size)
    with _CACHE_LOCK:
        cache[key] = value
        cache.move_to_end(key)
        while len(cache) > limit:
            cache.popitem(last=False)


def clear_github_caches() -> None:
    with _CACHE_LOCK:
        _PROFILE_CACHE.clear()
        _REPO_CACHE.clear()
        _SINGLE_REPO_CACHE.clear()


def _normalize_timestamp(value: object) -> str | None:
    if isinstance(value, datetime):
        dt = value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).isoformat()
    if isinstance(value, str) and value.strip():
        return value.strip()
    return None


def _parse_iso_datetime(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)


def _extract_etag_from_headers(headers: object) -> str | None:
    if not isinstance(headers, dict):
        return None
    for key, val in headers.items():
        if isinstance(key, str) and key.lower() == "etag" and isinstance(val, str) and val.strip():
            return val.strip()
    return None


def _extract_repo_etag(repository: object) -> str | None:
    direct = getattr(repository, "etag", None)
    if isinstance(direct, str) and direct.strip():
        return direct.strip()
    return _extract_etag_from_headers(getattr(repository, "raw_headers", None))


def _repo_cache_key(owner: str, repository: object) -> str:
    full_name = getattr(repository, "full_name", None)
    if isinstance(full_name, str) and full_name.strip():
        return full_name.strip().lower()
    repo_name = getattr(repository, "name", "")
    name_str = repo_name.strip() if isinstance(repo_name, str) else ""
    return f"{owner}/{name_str}".lower()


def _compute_contents_digest(items: list[object]) -> str:
    entries: list[tuple[str, str, str, int]] = []
    for item in items:
        item_name = getattr(item, "name", "")
        item_type = getattr(item, "type", "file")
        item_sha = getattr(item, "sha", "")
        item_size = getattr(item, "size", 0)
        entries.append((
            item_name if isinstance(item_name, str) else "",
            item_type if isinstance(item_type, str) else "file",
            item_sha if isinstance(item_sha, str) else "",
            item_size if isinstance(item_size, int) and not isinstance(item_size, bool) else 0,
        ))
    entries.sort()
    payload = json.dumps(entries, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _safe_int(value: object, default: int = 0) -> int:
    if isinstance(value, bool):
        return default
    if isinstance(value, int):
        return value
    return default


def _safe_str_or_none(value: object) -> str | None:
    return value if isinstance(value, str) else None


def _fetch_remote_commits_conditional(
    repository: object,
    branch: str | None,
    if_none_match: str | None,
) -> tuple[str, str | None, str | None, list[object] | None]:
    """Use PyGithub's requester for conditional ETag commit checks (304 consumes no quota).

    Returns (status_kind, head_sha, new_etag, raw_commit_dicts_or_none).
    status_kind in {"not_modified", "ok", "rate_limited", "empty", "unavailable"}.
    """
    full_name = getattr(repository, "full_name", None)
    requester = getattr(repository, "_requester", None)
    request_json = getattr(requester, "requestJson", None) if requester is not None else None
    if not (isinstance(full_name, str) and full_name.strip() and callable(request_json)):
        return "unavailable", None, None, None

    params: dict[str, object] = {"per_page": 10}
    if branch:
        params["sha"] = branch
    headers: dict[str, str] = {}
    if if_none_match:
        headers["If-None-Match"] = if_none_match

    try:
        response = request_json(
            "GET",
            f"/repos/{full_name.strip()}/commits",
            parameters=params,
            headers=headers or None,
        )
    except (RateLimitExceededException, GithubException) as exc:
        status_code = getattr(exc, "status", None)
        if status_code in (403, 429) or "rate limit" in str(exc).lower():
            return "rate_limited", None, None, None
        if status_code == 409:
            return "empty", None, None, None
        return "unavailable", None, None, None
    except Exception:
        return "unavailable", None, None, None

    if not isinstance(response, tuple) or len(response) != 3:
        return "unavailable", None, None, None
    status_code, resp_headers, raw_body = response
    if not isinstance(status_code, int) or not isinstance(resp_headers, dict):
        return "unavailable", None, None, None

    new_etag = _extract_etag_from_headers(resp_headers) or if_none_match
    if status_code == 304:
        return "not_modified", None, new_etag, None
    if status_code in (403, 429):
        return "rate_limited", None, None, None
    if status_code == 409:
        return "empty", None, new_etag, None
    if status_code != 200:
        return "unavailable", None, None, None

    parsed: object = None
    if isinstance(raw_body, str) and raw_body.strip():
        try:
            parsed = json.loads(raw_body)
        except json.JSONDecodeError:
            return "unavailable", None, None, None
    elif isinstance(raw_body, (list, dict)):
        parsed = raw_body

    raw_items: list[object] = []
    if isinstance(parsed, list):
        raw_items = parsed
    elif isinstance(parsed, dict):
        raw_items = [parsed]
    else:
        return "empty", None, new_etag, None

    if not raw_items:
        return "empty", None, new_etag, []

    first = raw_items[0]
    head_sha: str | None = None
    if isinstance(first, dict):
        sha_val = first.get("sha")
        if isinstance(sha_val, str) and sha_val.strip():
            head_sha = sha_val.strip()
    return "ok", head_sha, new_etag, raw_items


def _sanitize_http_url(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    from urllib.parse import urlparse

    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None
    return cleaned


def _is_test_filename(name: str) -> bool:
    basename = name.strip()
    if not basename:
        return False
    return any(pattern.match(basename) for pattern in _TEST_FILE_PATTERNS)


def _is_non_empty_test_dir(items: list[object]) -> bool:
    for item in items:
        item_type = getattr(item, "type", "file")
        item_name = getattr(item, "name", "")
        if not isinstance(item_name, str):
            continue
        cleaned = item_name.strip()
        if not cleaned:
            continue
        if item_type == "dir":
            return True
        if _is_test_filename(cleaned):
            return True
        if cleaned.lower() not in PLACEHOLDER_FILES and not cleaned.startswith("."):
            return True
    return False


def _has_architecture_diagram(readme_text: str) -> bool:
    if not readme_text or not readme_text.strip():
        return False
    normalized = readme_text.replace("\r\n", "\n").replace("\r", "\n")

    for match in _FENCED_BLOCK_RE.finditer(normalized):
        info = match.group("info").strip().split(None, 1)
        lang = info[0].lower() if info else ""
        body = match.group("body")

        if lang == "mermaid":
            non_comment_lines = [
                line.strip()
                for line in body.splitlines()
                if line.strip() and not line.strip().startswith("%%")
            ]
            if len(non_comment_lines) >= 2 and _MERMAID_HEADER_RE.match(non_comment_lines[0]):
                return True
        elif lang in ("plantuml", "puml"):
            puml_match = _PLANTUML_BLOCK_RE.search(body)
            if puml_match and any(
                line.strip() and not line.strip().startswith("'")
                for line in puml_match.group("body").splitlines()
            ):
                return True
        elif _ASCII_BOX_RE.search(body) and _ASCII_ARROW_RE.search(body):
            return True

    puml_outside = _PLANTUML_BLOCK_RE.search(normalized)
    if puml_outside and any(
        line.strip() and not line.strip().startswith("'")
        for line in puml_outside.group("body").splitlines()
    ):
        return True

    return any(pattern.search(normalized) for pattern in _DIAGRAM_IMAGE_PATTERNS)


def _evaluate_demo_url(repository: object) -> tuple[str | None, bool, str]:
    if not hasattr(repository, "homepage"):
        return None, False, "uninspected"
    raw_homepage = getattr(repository, "homepage", None)
    if raw_homepage is None:
        return None, False, "missing"
    if isinstance(raw_homepage, str) and not raw_homepage.strip():
        return None, False, "missing"
    sanitized = _sanitize_http_url(raw_homepage)
    if sanitized is None:
        return None, False, "invalid"
    return sanitized, True, "present"


def _is_rate_limit_exception(exc: BaseException) -> bool:
    if isinstance(exc, RateLimitExceededException):
        return True
    status_code = getattr(exc, "status", None)
    if status_code in (403, 429):
        return True
    return "rate limit" in str(exc).lower()


def _aggregate_check_status(
    repositories: list[dict[str, object]],
    status_key: str,
    bool_key: str,
    *,
    fallback_empty: str = "missing",
) -> str:
    if not repositories:
        return fallback_empty
    statuses: list[str] = []
    for repo in repositories:
        raw_status = repo.get(status_key)
        if isinstance(raw_status, str) and raw_status in ("present", "missing", "uninspected", "empty"):
            statuses.append(raw_status)
        else:
            statuses.append("present" if bool(repo.get(bool_key)) else "missing")
    if "present" in statuses:
        return "present"
    if "uninspected" in statuses:
        return "uninspected"
    if "missing" in statuses:
        return "missing"
    return "empty"


def _aggregate_demo_url_status(
    repositories: list[dict[str, object]],
    *,
    fallback_empty: str = "missing",
) -> str:
    if not repositories:
        return fallback_empty
    statuses: list[str] = []
    for repo in repositories:
        raw_status = repo.get("demo_url_status")
        if isinstance(raw_status, str) and raw_status in ("present", "missing", "invalid", "uninspected"):
            statuses.append(raw_status)
        else:
            statuses.append("present" if bool(repo.get("has_demo_url") or repo.get("homepage")) else "missing")
    if "present" in statuses:
        return "present"
    if "invalid" in statuses:
        return "invalid"
    if "uninspected" in statuses:
        return "uninspected"
    return "missing"


def _build_readme_preview(readme_text: str) -> str | None:
    stripped = readme_text.strip()
    if not stripped:
        return None
    if len(stripped) <= _README_PREVIEW_MAX_CHARS:
        return stripped
    return stripped[:_README_PREVIEW_MAX_CHARS].rstrip() + "…"


def _extract_repo_owner(repository: object, fallback_owner: str | None = None) -> str | None:
    owner_obj = getattr(repository, "owner", None)
    login = getattr(owner_obj, "login", None)
    if isinstance(login, str) and login.strip():
        return login.strip()
    full_name = getattr(repository, "full_name", None)
    if isinstance(full_name, str) and "/" in full_name:
        first = full_name.split("/", 1)[0].strip()
        if first:
            return first
    if fallback_owner and fallback_owner.strip():
        return fallback_owner.strip()
    return None


def _extract_repo_html_url(repository: object, full_name: str | None) -> str | None:
    sanitized = _sanitize_http_url(getattr(repository, "html_url", None))
    if sanitized:
        return sanitized
    if full_name:
        return f"https://github.com/{full_name}"
    return None


def parse_github_repo_url(url_or_slug: str) -> tuple[str, str] | None:
    """Parse a public GitHub repository URL into (owner, repo).

    Accepts only github.com/www.github.com URLs (with or without http(s) scheme).
    Rejects non-GitHub hosts, reserved non-repo paths, and traversal segments.
    """
    if not url_or_slug or not url_or_slug.strip():
        return None
    raw = url_or_slug.strip()
    from urllib.parse import urlparse

    candidate = raw
    if "://" not in candidate:
        lower = candidate.lower()
        if lower.startswith(("github.com/", "www.github.com/")):
            candidate = f"https://{candidate}"
        else:
            return None

    parsed = urlparse(candidate)
    if parsed.scheme not in ("http", "https"):
        return None
    host = (parsed.hostname or "").lower()
    if host not in ("github.com", "www.github.com"):
        return None
    if parsed.username or parsed.password:
        return None

    segments = [seg for seg in parsed.path.split("/") if seg]
    if len(segments) < 2:
        return None
    owner = segments[0].strip()
    repo = segments[1].strip()
    if repo.endswith(".git"):
        repo = repo[:-4]

    if owner.lower() in _RESERVED_OWNER_PATHS:
        return None
    if not _GITHUB_OWNER_RE.match(owner):
        return None
    if not _GITHUB_REPO_RE.match(repo) or repo in (".", ".."):
        return None
    return owner, repo


def _clone_repo_result(
    entry: _RepoCacheEntry,
    repository: object,
    pinned_names: Optional[set[str]],
    now_utc: datetime,
    cache_hit: bool,
) -> dict[str, object]:
    cloned = copy.deepcopy(entry.data)
    repo_name = cloned.get("name", "")
    repo_name_str = repo_name if isinstance(repo_name, str) else ""
    stars = _safe_int(getattr(repository, "stargazers_count", cloned.get("stars", 0)), _safe_int(cloned.get("stars", 0)))
    forks = _safe_int(getattr(repository, "forks_count", cloned.get("forks", 0)), _safe_int(cloned.get("forks", 0)))
    description = _safe_str_or_none(getattr(repository, "description", cloned.get("description")))
    language = _safe_str_or_none(getattr(repository, "language", cloned.get("language")))
    is_fork_raw = getattr(repository, "fork", cloned.get("is_fork", False))
    is_fork = bool(is_fork_raw) if isinstance(is_fork_raw, bool) else bool(cloned.get("is_fork", False))
    owner = _extract_repo_owner(repository, _safe_str_or_none(cloned.get("owner")))
    full_name = _safe_str_or_none(getattr(repository, "full_name", cloned.get("full_name"))) or (
        f"{owner}/{repo_name_str}" if owner and repo_name_str else None
    )
    default_branch = _safe_str_or_none(getattr(repository, "default_branch", cloned.get("default_branch")))
    if hasattr(repository, "homepage"):
        homepage, has_demo_url, demo_url_status = _evaluate_demo_url(repository)
    else:
        homepage = _sanitize_http_url(cloned.get("homepage"))
        has_demo_url = homepage is not None
        raw_demo_status = cloned.get("demo_url_status")
        demo_url_status = (
            raw_demo_status
            if isinstance(raw_demo_status, str) and raw_demo_status in ("present", "missing", "invalid", "uninspected")
            else ("present" if has_demo_url else "missing")
        )
    html_url = _extract_repo_html_url(repository, full_name)

    cloned["owner"] = owner
    cloned["full_name"] = full_name
    cloned["html_url"] = html_url
    cloned["default_branch"] = default_branch
    cloned["homepage"] = homepage
    cloned["has_demo_url"] = has_demo_url
    cloned["demo_url_status"] = demo_url_status
    cloned["pushed_at"] = entry.pushed_at
    cloned["stars"] = stars
    cloned["forks"] = forks
    cloned["description"] = description
    cloned["language"] = language
    cloned["is_fork"] = is_fork
    cloned["is_pinned"] = bool((pinned_names and repo_name_str in pinned_names) or entry.has_pinned_topic)

    pushed_dt = _parse_iso_datetime(entry.pushed_at)
    if pushed_dt is not None:
        days_since_push = (now_utc - pushed_dt).days
        cloned["days_since_push"] = days_since_push
        cloned["has_recent_activity"] = days_since_push <= 90

    cloned["fetched_at"] = entry.fetched_at
    cloned["cache_hit"] = cache_hit
    return cloned


def _repository_limit() -> int:
    raw_limit = os.getenv("GITHUB_REPO_LIMIT", "6")
    try:
        return min(15, max(1, int(raw_limit)))
    except ValueError:
        return 6


def _scan_text_for_secrets(content: str) -> list[str]:
    detected: list[str] = []
    for secret_type, pattern in SECRET_PATTERNS.items():
        if pattern.search(content):
            detected.append(secret_type)
    return detected


def _commit_fields(commit: object) -> tuple[str, str, list[object]]:
    if isinstance(commit, dict):
        commit_obj = commit.get("commit")
        msg = commit_obj.get("message", "") if isinstance(commit_obj, dict) else commit.get("message", "")
        sha = commit.get("sha", "commit")
        files = commit.get("files")
        return (
            msg if isinstance(msg, str) else "",
            sha if isinstance(sha, str) and sha else "commit",
            files if isinstance(files, list) else [],
        )
    msg = getattr(getattr(commit, "commit", None), "message", "") or getattr(commit, "message", "")
    sha = getattr(commit, "sha", "commit")
    files = getattr(commit, "files", None)
    return (
        msg if isinstance(msg, str) else "",
        sha if isinstance(sha, str) and sha else "commit",
        list(files) if files else [],
    )


def _commit_author_login(commit: object) -> str | None:
    if isinstance(commit, dict):
        author = commit.get("author")
        if isinstance(author, dict):
            login = author.get("login")
            if isinstance(login, str) and login.strip():
                return login.strip().lower()
        return None
    author = getattr(commit, "author", None)
    login = getattr(author, "login", None)
    if isinstance(login, str) and login.strip():
        return login.strip().lower()
    return None


def _file_fields(file_obj: object) -> tuple[str, str]:
    if isinstance(file_obj, dict):
        fname = file_obj.get("filename", "")
        patch = file_obj.get("patch", "")
        return (fname if isinstance(fname, str) else "", patch if isinstance(patch, str) else "")
    fname = getattr(file_obj, "filename", "")
    patch = getattr(file_obj, "patch", "")
    return (fname if isinstance(fname, str) else "", patch if isinstance(patch, str) else "")


def _inspect_repository_with_meta(
    repository: Repository,
    pinned_names: Optional[set[str]] = None,
    *,
    target_username: Optional[str] = None,
    prefetched_contents: Optional[list[object]] = None,
    prefetched_contents_available: bool = False,
    prefetched_commits: Optional[list[object]] = None,
    prefetched_commits_available: bool = False,
) -> tuple[dict[str, object], dict[str, object]]:
    has_readme = False
    readme_status = "missing"
    readme_length = 0
    inspection_errors: list[str] = []
    readme_text = ""
    had_fetch_error = False
    repo_rate_limited = False
    is_empty_repo = False
    contents_digest: str | None = None
    head_sha: str | None = None
    structure_failed = False

    try:
        readme = repository.get_readme()
        has_readme = True
        readme_status = "present"
        raw_content = getattr(readme, "decoded_content", b"")
        readme_text = raw_content.decode("utf-8", errors="replace") if isinstance(raw_content, bytes) else str(raw_content)
        readme_length = len(readme_text)
    except UnknownObjectException:
        readme_status = "missing"
    except (RateLimitExceededException, GithubException) as exc:
        status_code = getattr(exc, "status", None)
        if status_code == 409:
            is_empty_repo = True
            readme_status = "empty"
        else:
            if _is_rate_limit_exception(exc):
                repo_rate_limited = True
            readme_status = "uninspected"
            had_fetch_error = True
            inspection_errors.append(f"README check failed: {status_code or 'error'}")
    except Exception as exc:
        readme_status = "uninspected"
        had_fetch_error = True
        inspection_errors.append(f"README check failed: {type(exc).__name__}")

    top_level_files: list[str] = []
    top_level_directories: list[str] = []
    try:
        if prefetched_contents_available:
            content_items = prefetched_contents if prefetched_contents is not None else []
        else:
            contents = repository.get_contents("")
            content_items = list(contents) if isinstance(contents, list) else [contents]
        contents_digest = _compute_contents_digest(content_items)
        for item in content_items:
            item_type = getattr(item, "type", "file")
            item_name = getattr(item, "name", "")
            if item_type == "dir":
                top_level_directories.append(item_name)
            else:
                top_level_files.append(item_name)
    except (RateLimitExceededException, GithubException) as exc:
        status_code = getattr(exc, "status", None)
        if status_code == 409:
            is_empty_repo = True
            contents_digest = _compute_contents_digest([])
        else:
            if _is_rate_limit_exception(exc):
                repo_rate_limited = True
            structure_failed = True
            had_fetch_error = True
            inspection_errors.append(f"Structure check failed: {status_code or 'error'}")
    except Exception as exc:
        structure_failed = True
        had_fetch_error = True
        inspection_errors.append(f"Structure check failed: {type(exc).__name__}")

    if is_empty_repo and not has_readme and readme_status == "missing":
        readme_status = "empty"

    sub_contents_cache: dict[str, list[object]] = {}

    def _get_dir_contents(path: str) -> tuple[list[object] | None, str | None]:
        nonlocal repo_rate_limited
        if path in sub_contents_cache:
            return sub_contents_cache[path], None
        try:
            raw = repository.get_contents(path)
            items = list(raw) if isinstance(raw, list) else [raw]
            sub_contents_cache[path] = items
            return items, None
        except UnknownObjectException:
            sub_contents_cache[path] = []
            return [], None
        except (RateLimitExceededException, GithubException) as exc:
            status = getattr(exc, "status", None)
            if status == 409:
                sub_contents_cache[path] = []
                return [], None
            if _is_rate_limit_exception(exc):
                repo_rate_limited = True
            return None, str(status or "error")
        except Exception as exc:
            return None, type(exc).__name__

    normalized_files = {name.lower() for name in top_level_files}
    normalized_directories = {name.lower() for name in top_level_directories}
    lower_to_dir = {name.lower(): name for name in top_level_directories}

    has_tests = False
    if structure_failed:
        tests_status = "uninspected"
    elif is_empty_repo:
        tests_status = "empty"
    else:
        tests_status = "missing"
    if not structure_failed and not is_empty_repo:
        if (normalized_directories & TEST_DIRECTORIES) or any(
            _is_test_filename(name) for name in top_level_files
        ):
            has_tests = True
            tests_status = "present"
        else:
            test_scan_error: str | None = None
            scan_queue: list[tuple[str, int]] = [
                (lower_to_dir[d], 1)
                for d in sorted(normalized_directories & NESTED_SCAN_DIRECTORIES)
            ]
            visited_paths: set[str] = set()
            scan_calls = 0

            while scan_queue and scan_calls < _MAX_TEST_SCAN_DIRS and not has_tests:
                dir_path, depth = scan_queue.pop(0)
                if dir_path in visited_paths:
                    continue
                visited_paths.add(dir_path)
                scan_calls += 1

                items, err = _get_dir_contents(dir_path)
                if err is not None:
                    test_scan_error = f"Test check failed for {dir_path}: {err}"
                    had_fetch_error = True
                    inspection_errors.append(test_scan_error)
                    continue
                if not items:
                    continue

                nested_dirs: list[str] = []
                for item in items:
                    item_type = getattr(item, "type", "file")
                    item_name = getattr(item, "name", "")
                    if not isinstance(item_name, str) or not item_name.strip():
                        continue
                    item_lower = item_name.lower()
                    if item_type == "file" and _is_test_filename(item_name):
                        has_tests = True
                        tests_status = "present"
                        break
                    if item_type == "dir":
                        if item_lower in TEST_DIRECTORIES:
                            child_path = f"{dir_path}/{item_name}"
                            child_items, child_err = _get_dir_contents(child_path)
                            if child_err is not None:
                                test_scan_error = f"Test check failed for {child_path}: {child_err}"
                                had_fetch_error = True
                                inspection_errors.append(test_scan_error)
                            elif child_items and _is_non_empty_test_dir(child_items):
                                has_tests = True
                                tests_status = "present"
                                break
                        elif depth < _MAX_TEST_SCAN_DEPTH and item_lower not in IGNORED_SCAN_DIRECTORIES:
                            nested_dirs.append(f"{dir_path}/{item_name}")

                if not has_tests and depth < _MAX_TEST_SCAN_DEPTH:
                    for nested_dir in sorted(nested_dirs):
                        scan_queue.append((nested_dir, depth + 1))

            if not has_tests:
                if test_scan_error is not None or scan_queue:
                    tests_status = "uninspected"
                    if test_scan_error is None and scan_queue:
                        inspection_errors.append(
                            f"Test check incomplete: scan budget ({_MAX_TEST_SCAN_DIRS} directories) exceeded."
                        )

    # 1. Pinned Repository Check
    topics: list[str] = []
    try:
        if hasattr(repository, "get_topics"):
            raw_topics = repository.get_topics() or []
            if isinstance(raw_topics, list):
                topics = [t for t in raw_topics if isinstance(t, str)]
    except Exception:
        pass

    repo_name = getattr(repository, "name", "")
    has_pinned_topic = "pinned" in topics
    stars = _safe_int(getattr(repository, "stargazers_count", 0))
    is_pinned = bool(
        (pinned_names and repo_name in pinned_names)
        or has_pinned_topic
    )

    # 2. Recent Commit Activity Check (last 90 days)
    now_utc = datetime.now(timezone.utc)
    pushed_at = getattr(repository, "pushed_at", None)
    days_since_push: Optional[int] = None
    if pushed_at and isinstance(pushed_at, datetime):
        if pushed_at.tzinfo is None:
            pushed_at = pushed_at.replace(tzinfo=timezone.utc)
        days_since_push = (now_utc - pushed_at).days

    has_recent_activity = bool(days_since_push is not None and days_since_push <= 90)

    # 3. Committed Secrets & History-Aware Secret Scanner
    detected_secrets: list[str] = []
    committed_env_files = [f for f in top_level_files if f.lower() in SENSITIVE_FILES or f.lower().startswith(".env.")]
    if committed_env_files:
        detected_secrets.append(f"Committed sensitive file: {', '.join(committed_env_files)}")

    if readme_text:
        readme_secret_matches = _scan_text_for_secrets(readme_text)
        for s in readme_secret_matches:
            detected_secrets.append(f"Exposed {s} in README")

    # History-aware secret inspection and personal contribution check across recent commits
    history_secrets: list[str] = []
    expected_author = (
        target_username.strip().lower()
        if isinstance(target_username, str) and target_username.strip()
        else (_extract_repo_owner(repository) or "").strip().lower() or None
    )
    commits_inspected = 0
    user_authored_commits = 0
    commits_with_author_login = 0
    commits_checked = False
    commits_failed = False

    if prefetched_commits_available or hasattr(repository, "get_commits"):
        try:
            if prefetched_commits_available:
                commit_list = (prefetched_commits or [])[:10]
            else:
                commits = repository.get_commits()
                commit_list = []
                for i, c in enumerate(commits):
                    if i >= 10:
                        break
                    commit_list.append(c)

            commits_checked = True
            commits_inspected = len(commit_list)
            if commit_list:
                _, first_sha, _ = _commit_fields(commit_list[0])
                if first_sha and first_sha != "commit":
                    head_sha = first_sha

            for commit in commit_list:
                msg, sha_full, files = _commit_fields(commit)
                author_login = _commit_author_login(commit)
                if author_login is not None:
                    commits_with_author_login += 1
                    if expected_author is not None and author_login == expected_author:
                        user_authored_commits += 1

                sha_short = sha_full[:7]
                if msg and re.search(r"(?i)\b(secret|token|api[_-]?key|password|credentials?|\.env)\b", msg):
                    if re.search(r"(?i)\b(revert|remove|fix|leaked|accidental|deleted?|rotate)\b", msg):
                        history_secrets.append(
                            f"Commit '{sha_short}: {msg.strip().splitlines()[0]}' in git history indicates previously committed secrets."
                        )

                for f in files:
                    fname, patch = _file_fields(f)
                    fname_lower = fname.lower()
                    if fname_lower in SENSITIVE_FILES or fname_lower.endswith((".env", ".pem", ".key")):
                        history_secrets.append(f"Sensitive file '{fname}' in commit {sha_short} history.")
                    if patch:
                        additions = "\n".join(
                            l for l in patch.splitlines() if l.startswith("+") and not l.startswith("+++")
                        )
                        patch_secrets = _scan_text_for_secrets(additions)
                        for ps in patch_secrets:
                            history_secrets.append(f"Exposed {ps} in commit {sha_short} diff.")
        except (RateLimitExceededException, GithubException) as exc:
            status_code = getattr(exc, "status", None)
            if status_code == 409:
                commits_checked = True
                commits_inspected = 0
            else:
                if _is_rate_limit_exception(exc):
                    repo_rate_limited = True
                commits_failed = True
                had_fetch_error = True
                inspection_errors.append(f"Commit check failed: {status_code or 'error'}")
        except Exception as exc:
            commits_failed = True
            inspection_errors.append(f"Commit check failed: {type(exc).__name__}")

    has_personal_contribution = user_authored_commits > 0
    if commits_failed or not commits_checked or expected_author is None:
        personal_contribution_status = "uninspected"
    elif has_personal_contribution:
        personal_contribution_status = "present"
    elif is_empty_repo and commits_inspected == 0:
        personal_contribution_status = "empty"
    elif commits_inspected == 0 or commits_with_author_login == commits_inspected:
        personal_contribution_status = "missing"
    else:
        personal_contribution_status = "uninspected"

    if history_secrets:
        detected_secrets.extend(history_secrets)

    has_committed_secrets = len(detected_secrets) > 0

    # Architecture diagram detection in README
    if readme_status == "uninspected":
        has_architecture_diagram = False
        diagram_status = "uninspected"
    elif is_empty_repo and not has_readme:
        has_architecture_diagram = False
        diagram_status = "empty"
    else:
        has_architecture_diagram = _has_architecture_diagram(readme_text) if has_readme else False
        diagram_status = "present" if has_architecture_diagram else "missing"

    # Explicit README Setup & Run Instructions Check
    has_setup_instructions = False
    setup_commands_found: list[str] = []
    if readme_text:
        has_setup_heading = bool(
            re.search(
                r"(?im)^#{1,4}\s*(?:setup|installation|getting\s+started|quick\s*start|how\s+to\s+run|running\s+locally|development|prerequisites)",
                readme_text,
            )
        )
        cmd_matches = re.findall(
            r"(?i)\b(pnpm\s+(?:install|dev|build|start)|npm\s+(?:install|run\s+dev|start)|yarn\s+(?:install|dev)|pip\s+install|uv\s+pip|poetry\s+install|cargo\s+(?:build|run)|go\s+(?:run|build)|docker-compose\s+up|docker\s+compose\s+up|python\s+main\.py)\b",
            readme_text,
        )
        if cmd_matches:
            setup_commands_found = list(dict.fromkeys(cmd_matches))
        has_setup_instructions = has_setup_heading or len(setup_commands_found) > 0

    if has_readme and not has_setup_instructions:
        inspection_errors.append("README lacks explicit setup or installation instructions (e.g., 'pnpm install', 'docker compose up').")

    # 4. Source-level Code Fetching & Readability Assessment
    has_source_dir = bool(normalized_directories & SOURCE_DIRECTORIES)
    has_manifest = bool(normalized_files & DEPENDENCY_MANIFESTS)
    has_linter = bool(normalized_files & LINTER_CONFIGS)
    has_license = any("license" in f.lower() for f in top_level_files)

    has_ci = False
    if structure_failed:
        ci_status = "uninspected"
    elif is_empty_repo:
        ci_status = "empty"
    else:
        ci_status = "missing"
    if not structure_failed and not is_empty_repo:
        if normalized_files & CI_CONFIG_FILES:
            has_ci = True
            ci_status = "present"
        else:
            ci_scan_error: str | None = None
            if ".github" in lower_to_dir:
                gh_dir = lower_to_dir[".github"]
                gh_items, gh_err = _get_dir_contents(gh_dir)
                if gh_err is not None:
                    ci_scan_error = f"CI check failed for {gh_dir}: {gh_err}"
                    had_fetch_error = True
                    inspection_errors.append(ci_scan_error)
                elif gh_items:
                    workflows_dir = next(
                        (
                            getattr(item, "name", "")
                            for item in gh_items
                            if getattr(item, "type", "file") == "dir"
                            and str(getattr(item, "name", "")).lower() == "workflows"
                        ),
                        None,
                    )
                    if workflows_dir:
                        wf_path = f"{gh_dir}/{workflows_dir}"
                        wf_items, wf_err = _get_dir_contents(wf_path)
                        if wf_err is not None:
                            ci_scan_error = f"CI check failed for {wf_path}: {wf_err}"
                            had_fetch_error = True
                            inspection_errors.append(ci_scan_error)
                        elif wf_items and any(
                            getattr(wf, "type", "file") == "file"
                            and str(getattr(wf, "name", "")).lower().endswith((".yml", ".yaml"))
                            for wf in wf_items
                        ):
                            has_ci = True
                            ci_status = "present"

            if not has_ci and ".circleci" in lower_to_dir:
                cc_dir = lower_to_dir[".circleci"]
                cc_items, cc_err = _get_dir_contents(cc_dir)
                if cc_err is not None:
                    ci_scan_error = f"CI check failed for {cc_dir}: {cc_err}"
                    had_fetch_error = True
                    inspection_errors.append(ci_scan_error)
                elif cc_items and any(
                    getattr(item, "type", "file") == "file"
                    and str(getattr(item, "name", "")).lower() in ("config.yml", "config.yaml")
                    for item in cc_items
                ):
                    has_ci = True
                    ci_status = "present"

            if not has_ci and ci_scan_error is not None:
                ci_status = "uninspected"

    code_extensions = {".py", ".ts", ".tsx", ".js", ".jsx", ".go", ".rs", ".java", ".c", ".cpp"}
    candidate_paths: list[str] = [
        f for f in top_level_files if any(f.lower().endswith(ext) for ext in code_extensions)
    ]

    if len(candidate_paths) < 3 and (normalized_directories & SOURCE_DIRECTORIES):
        for sdir in sorted(normalized_directories & SOURCE_DIRECTORIES):
            actual_sdir = lower_to_dir.get(sdir, sdir)
            sub_items, _ = _get_dir_contents(actual_sdir)
            if sub_items:
                for sitem in sub_items:
                    sname = getattr(sitem, "name", "")
                    stype = getattr(sitem, "type", "file")
                    if stype == "file" and any(sname.lower().endswith(ext) for ext in code_extensions):
                        candidate_paths.append(f"{actual_sdir}/{sname}")
                    if len(candidate_paths) >= 4:
                        break
            if len(candidate_paths) >= 4:
                break

    source_files_analyzed: list[dict[str, object]] = []
    readability_scores: list[float] = []
    code_readability_comments: list[str] = []

    for cpath in candidate_paths[:4]:
        try:
            file_obj = repository.get_contents(cpath)
            if isinstance(file_obj, list):
                continue
            raw_data = getattr(file_obj, "decoded_content", b"")
            file_text = raw_data.decode("utf-8", errors="replace") if isinstance(raw_data, bytes) else str(raw_data)
            if not file_text.strip():
                continue

            lines = file_text.splitlines()
            loc = len(lines)
            if loc == 0:
                continue

            long_lines = sum(1 for l in lines if len(l) > 120)
            comment_lines = sum(
                1 for l in lines if l.strip().startswith(("#", "//", "/*", "*", "'''", '"""'))
            )
            comment_ratio = comment_lines / loc
            long_line_ratio = long_lines / loc

            file_readability = 75.0
            if comment_ratio >= 0.05:
                file_readability += 15.0
            elif comment_ratio < 0.02 and loc > 40:
                file_readability -= 10.0

            if long_line_ratio <= 0.05:
                file_readability += 10.0
            elif long_line_ratio > 0.20:
                file_readability -= 20.0

            if loc > 800:
                file_readability -= 10.0

            file_readability = max(10.0, min(100.0, file_readability))
            readability_scores.append(file_readability)

            source_files_analyzed.append({
                "path": cpath,
                "lines_of_code": loc,
                "comment_ratio": round(comment_ratio, 2),
                "long_lines_count": long_lines,
                "readability_score": round(file_readability),
            })
        except (GithubException, AssertionError, Exception):
            pass

    avg_readability = (
        round(sum(readability_scores) / len(readability_scores))
        if readability_scores
        else (75 if has_source_dir else 45)
    )

    if source_files_analyzed:
        if avg_readability >= 80:
            code_readability_comments.append("Clean source code readability: consistent formatting, descriptive structure, and adequate inline documentation.")
        elif avg_readability >= 60:
            code_readability_comments.append("Moderate code readability: keep line lengths under 120 chars and add function docstrings.")
        else:
            code_readability_comments.append("Low code readability: excessive line lengths and lack of code comments/docstrings.")
    else:
        if has_source_dir:
            code_readability_comments.append("Source directory detected; automated readability score inferred from modular project structure.")
        else:
            code_readability_comments.append("No source directory detected to evaluate code readability.")

    code_quality_score: int | None
    if structure_failed or repo_rate_limited:
        repo_status = "uninspected"
        code_quality_score = None
    elif is_empty_repo:
        repo_status = "empty"
        code_quality_score = None
    else:
        repo_status = "inspected"
        score_total = 0
        if has_source_dir:
            score_total += 20
        if has_manifest:
            score_total += 20
        if has_tests:
            score_total += 20
        if has_linter:
            score_total += 15
        if has_ci:
            score_total += 10
        if has_license:
            score_total += 5
        if avg_readability >= 70:
            score_total += 10
        code_quality_score = min(100, score_total)

    owner = _extract_repo_owner(repository)
    raw_full_name = getattr(repository, "full_name", None)
    full_name = (
        raw_full_name.strip()
        if isinstance(raw_full_name, str) and raw_full_name.strip()
        else (f"{owner}/{repo_name}" if owner and repo_name else None)
    )
    primary_language = _safe_str_or_none(getattr(repository, "language", None))
    raw_default_branch = getattr(repository, "default_branch", None)
    default_branch = raw_default_branch.strip() if isinstance(raw_default_branch, str) and raw_default_branch.strip() else None
    pushed_at_iso = _normalize_timestamp(pushed_at)
    homepage, has_demo_url, demo_url_status = _evaluate_demo_url(repository)
    html_url = _extract_repo_html_url(repository, full_name)
    readme_preview = _build_readme_preview(readme_text) if has_readme else None

    repo_data: dict[str, object] = {
        "owner": owner,
        "name": repo_name,
        "full_name": full_name,
        "html_url": html_url,
        "description": getattr(repository, "description", None),
        "default_branch": default_branch,
        "language": primary_language,
        "languages": [primary_language] if primary_language else [],
        "topics": topics,
        "homepage": homepage,
        "has_demo_url": has_demo_url,
        "demo_url_status": demo_url_status,
        "pushed_at": pushed_at_iso,
        "stars": stars,
        "forks": _safe_int(getattr(repository, "forks_count", 0)),
        "is_fork": getattr(repository, "fork", False),
        "is_pinned": is_pinned,
        "has_recent_activity": has_recent_activity,
        "days_since_push": days_since_push,
        "has_personal_contribution": has_personal_contribution,
        "personal_contribution_status": personal_contribution_status,
        "commits_inspected": commits_inspected,
        "user_authored_commits": user_authored_commits,
        "inspected_for_username": expected_author,
        "has_committed_secrets": has_committed_secrets,
        "detected_secrets": detected_secrets,
        "history_secrets": history_secrets,
        "has_unit_tests": has_tests,
        "tests_status": tests_status,
        "has_ci_cd": has_ci,
        "ci_status": ci_status,
        "has_architecture_diagram": has_architecture_diagram,
        "diagram_status": diagram_status,
        "has_setup_instructions": has_setup_instructions,
        "setup_commands_found": setup_commands_found,
        "code_readability_score": avg_readability,
        "code_readability_comments": code_readability_comments,
        "source_files_analyzed": len(source_files_analyzed),
        "code_quality_score": code_quality_score,
        "repo_status": repo_status,
        "is_empty": is_empty_repo,
        "rate_limited": repo_rate_limited,
        "has_readme": has_readme,
        "readme_status": readme_status,
        "readme_length": readme_length,
        "readme_preview": readme_preview,
        "structure": {
            "top_level_files": sorted(top_level_files),
            "top_level_directories": sorted(top_level_directories),
            "has_source_directory": has_source_dir,
            "has_tests": has_tests,
            "tests_status": tests_status,
            "has_dependency_manifest": has_manifest,
            "has_linter_or_formatter": has_linter,
            "has_ci_workflow": has_ci,
            "ci_status": ci_status,
            "has_license": has_license,
            "has_architecture_diagram": has_architecture_diagram,
            "diagram_status": diagram_status,
            "has_setup_instructions": has_setup_instructions,
            "code_readability_score": avg_readability,
        },
        "inspection_errors": inspection_errors,
    }
    meta: dict[str, object] = {
        "head_sha": head_sha,
        "contents_digest": contents_digest,
        "has_pinned_topic": has_pinned_topic,
        "had_fetch_error": had_fetch_error,
        "rate_limited": repo_rate_limited,
    }
    return repo_data, meta


def _inspect_repository(
    repository: Repository, pinned_names: Optional[set[str]] = None
) -> dict[str, object]:
    repo_data, _ = _inspect_repository_with_meta(repository, pinned_names=pinned_names)
    return repo_data


def _base_github_error_profile(
    username: str,
    reason: str = "GitHub profile not found or invalid username.",
    *,
    rate_limited: bool = False,
    score: int | None = 0,
    fetched_at: str | None = None,
    cache_hit: bool = False,
) -> dict[str, object]:
    effective_score: int | None = None if rate_limited else score
    return {
        "username": username,
        "name": None,
        "bio": None,
        "public_repos": 0,
        "followers": 0,
        "following": 0,
        "repositories": [],
        "repositories_inspected": 0,
        "rate_limited": rate_limited,
        "has_pinned_repos": False,
        "has_recent_commit_activity": False,
        "has_committed_secrets": False,
        "has_unit_tests": False,
        "tests_status": "uninspected",
        "has_ci_cd": False,
        "ci_status": "uninspected",
        "has_architecture_diagrams": False,
        "diagram_status": "uninspected",
        "has_personal_contributions": False,
        "personal_contribution_status": "uninspected",
        "has_demo_urls": False,
        "demo_url_status": "uninspected",
        "average_code_quality_score": effective_score,
        "score": effective_score,
        "reason": reason,
        "error": reason,
        "fetched_at": fetched_at or _utc_now_iso(),
        "cache_hit": cache_hit,
    }


def _is_transient_github_error(exc: BaseException) -> bool:
    if isinstance(exc, UnknownObjectException):
        return False
    if isinstance(exc, GithubException):
        status_code = getattr(exc, "status", None)
        if status_code in (400, 401, 404):
            return False
        if status_code in (500, 502, 503, 504):
            return True
    if isinstance(exc, (ConnectionError, TimeoutError, OSError)):
        return True
    err = str(exc).lower()
    return any(k in err for k in ("timeout", "timed out", "connection reset", "temporary failure"))


@retry(
    stop=stop_after_attempt(3),
    wait=wait_exponential(multiplier=0.2, min=0.2, max=1.5),
    retry=retry_if_exception(_is_transient_github_error),
    reraise=True,
)
def _get_user_with_retry(github: Github, username: str):
    return github.get_user(username)


@retry(
    stop=stop_after_attempt(3),
    wait=wait_exponential(multiplier=0.2, min=0.2, max=1.5),
    retry=retry_if_exception(_is_transient_github_error),
    reraise=True,
)
def _get_repo_with_retry(github: Github, full_name: str):
    return github.get_repo(full_name)


def _fetch_single_repo_languages(repository: object) -> tuple[list[str], dict[str, int], bool]:
    """Fetch repository languages sorted by byte count descending.

    Returns (language_names, language_bytes, ok).
    """
    primary = _safe_str_or_none(getattr(repository, "language", None))
    get_languages = getattr(repository, "get_languages", None)
    if not callable(get_languages):
        if primary:
            return [primary], {}, True
        return [], {}, True

    try:
        raw_languages = get_languages()
    except (RateLimitExceededException, GithubException):
        return ([primary] if primary else []), {}, False
    except Exception:
        return ([primary] if primary else []), {}, False

    if not isinstance(raw_languages, dict):
        return ([primary] if primary else []), {}, True

    cleaned: dict[str, int] = {}
    for lang, count in raw_languages.items():
        if isinstance(lang, str) and lang.strip():
            cleaned[lang.strip()] = _safe_int(count, 0)
    ordered = [lang for lang, _ in sorted(cleaned.items(), key=lambda item: (-item[1], item[0].lower()))]
    if not ordered and primary:
        ordered = [primary]
    return ordered, cleaned, True


def fetch_github_repo(url: str, force_refresh: bool = False) -> dict[str, object]:
    """Fetch full single-repository metadata for import preview and non-destructive refresh."""
    parsed = parse_github_repo_url(url)
    if parsed is None:
        raise ValueError("Enter a valid public GitHub repository URL (https://github.com/owner/repo).")

    owner_slug, repo_slug = parsed
    repo_key = f"{owner_slug}/{repo_slug}".lower()
    now_utc = datetime.now(timezone.utc)
    now_iso = now_utc.isoformat()

    token = os.getenv("GITHUB_TOKEN", "").strip()
    github = Github(auth=Auth.Token(token)) if token else Github()
    try:
        try:
            repository = _get_repo_with_retry(github, f"{owner_slug}/{repo_slug}")
        except UnknownObjectException as exc:
            raise GithubRepoFetchError(
                404,
                f"Public GitHub repository '{owner_slug}/{repo_slug}' was not found or is private.",
            ) from exc
        except RateLimitExceededException as exc:
            raise GithubRepoFetchError(429, "GitHub API rate limit exceeded. Try again shortly.") from exc
        except GithubException as exc:
            status_code = getattr(exc, "status", None)
            if status_code == 404:
                raise GithubRepoFetchError(
                    404,
                    f"Public GitHub repository '{owner_slug}/{repo_slug}' was not found or is private.",
                ) from exc
            if status_code in (403, 429) or "rate limit" in str(exc).lower():
                raise GithubRepoFetchError(429, "GitHub API rate limit exceeded. Try again shortly.") from exc
            raise GithubRepoFetchError(502, f"GitHub API error while loading repository: {exc}") from exc
        except Exception as exc:
            raise GithubRepoFetchError(502, f"Unable to reach GitHub right now: {exc}") from exc

        if bool(getattr(repository, "private", False)):
            raise GithubRepoFetchError(403, "Only public GitHub repositories can be imported.")

        current_pushed_at = _normalize_timestamp(getattr(repository, "pushed_at", None))
        current_updated_at = _normalize_timestamp(getattr(repository, "updated_at", None))
        raw_branch = getattr(repository, "default_branch", None)
        current_branch = raw_branch.strip() if isinstance(raw_branch, str) and raw_branch.strip() else None
        current_etag = _extract_repo_etag(repository)

        owner = _extract_repo_owner(repository, owner_slug) or owner_slug
        raw_name = getattr(repository, "name", None)
        repo_name = raw_name.strip() if isinstance(raw_name, str) and raw_name.strip() else repo_slug
        raw_full_name = getattr(repository, "full_name", None)
        full_name = (
            raw_full_name.strip()
            if isinstance(raw_full_name, str) and raw_full_name.strip()
            else f"{owner}/{repo_name}"
        )
        html_url = _extract_repo_html_url(repository, full_name) or f"https://github.com/{full_name}"
        description = _safe_str_or_none(getattr(repository, "description", None))
        primary_language = _safe_str_or_none(getattr(repository, "language", None))
        homepage = _sanitize_http_url(getattr(repository, "homepage", None))
        stars = _safe_int(getattr(repository, "stargazers_count", 0))
        forks = _safe_int(getattr(repository, "forks_count", 0))
        is_fork = bool(getattr(repository, "fork", False))

        pushed_dt = _parse_iso_datetime(current_pushed_at)
        days_since_push = (now_utc - pushed_dt).days if pushed_dt is not None else None
        has_recent_activity = bool(days_since_push is not None and days_since_push <= 90)

        cached = _lru_get(_SINGLE_REPO_CACHE, repo_key)
        if not force_refresh and cached is not None:
            cached_data, cached_pushed, cached_updated, cached_branch, cached_etag = cached
            unchanged = (
                cached_pushed == current_pushed_at
                and cached_updated == current_updated_at
                and cached_branch == current_branch
                and (
                    (cached_etag is None and current_etag is None)
                    or cached_etag == current_etag
                )
            )
            if unchanged:
                refreshed = copy.deepcopy(cached_data)
                refreshed["owner"] = owner
                refreshed["name"] = repo_name
                refreshed["full_name"] = full_name
                refreshed["html_url"] = html_url
                refreshed["description"] = description
                refreshed["default_branch"] = current_branch
                refreshed["language"] = primary_language
                refreshed["homepage"] = homepage
                refreshed["stars"] = stars
                refreshed["forks"] = forks
                refreshed["is_fork"] = is_fork
                refreshed["pushed_at"] = current_pushed_at
                refreshed["days_since_push"] = days_since_push
                refreshed["has_recent_activity"] = has_recent_activity
                refreshed["cache_hit"] = True
                return refreshed

        unavailable_checks: list[str] = []

        languages, language_bytes, languages_ok = _fetch_single_repo_languages(repository)
        if not languages_ok:
            unavailable_checks.append("languages")

        topics: list[str] = []
        get_topics = getattr(repository, "get_topics", None)
        if callable(get_topics):
            try:
                raw_topics = get_topics() or []
                if isinstance(raw_topics, list):
                    topics = [t.strip() for t in raw_topics if isinstance(t, str) and t.strip()]
            except Exception:
                unavailable_checks.append("topics")

        has_readme = False
        readme_length = 0
        readme_preview: str | None = None
        get_readme = getattr(repository, "get_readme", None)
        if callable(get_readme):
            try:
                readme = get_readme()
                raw_content = getattr(readme, "decoded_content", b"")
                readme_text = (
                    raw_content.decode("utf-8", errors="replace")
                    if isinstance(raw_content, bytes)
                    else str(raw_content)
                )
                has_readme = True
                readme_length = len(readme_text)
                readme_preview = _build_readme_preview(readme_text)
            except UnknownObjectException:
                has_readme = False
            except Exception:
                unavailable_checks.append("readme")

        result: dict[str, object] = {
            "owner": owner,
            "name": repo_name,
            "full_name": full_name,
            "html_url": html_url,
            "description": description,
            "default_branch": current_branch,
            "language": primary_language,
            "languages": languages,
            "language_bytes": language_bytes,
            "topics": topics,
            "stars": stars,
            "forks": forks,
            "is_fork": is_fork,
            "homepage": homepage,
            "pushed_at": current_pushed_at,
            "days_since_push": days_since_push,
            "has_recent_activity": has_recent_activity,
            "has_readme": has_readme,
            "readme_preview": readme_preview,
            "readme_length": readme_length,
            "fetched_at": now_iso,
            "source": "github_api",
            "cache_hit": False,
            "unavailable_checks": unavailable_checks,
        }

        if not unavailable_checks:
            _lru_set(
                _SINGLE_REPO_CACHE,
                repo_key,
                (copy.deepcopy(result), current_pushed_at, current_updated_at, current_branch, current_etag),
                _SINGLE_REPO_CACHE_MAX_SIZE,
            )
        return result
    finally:
        github.close()


def extract_github_username(url_or_username: str) -> str:
    """Extract clean GitHub username from URL or raw username string."""
    if not url_or_username or not url_or_username.strip():
        return ""
    cleaned = url_or_username.strip()
    cleaned = cleaned.split("?")[0].split("#")[0].rstrip("/")
    match = re.search(r"github\.com/([a-zA-Z0-9_\-]+)", cleaned, re.IGNORECASE)
    if match:
        return match.group(1).strip()
    raw = cleaned.replace("@", "").strip()
    if "/" in raw:
        raw = raw.split("/")[-1].strip()
    if re.match(r"^[a-zA-Z0-9_\-]+$", raw):
        return raw
    return raw


def _resolve_repository_with_cache(
    owner: str,
    repository: Repository,
    pinned_names: Optional[set[str]],
    now_utc: datetime,
    now_ts: float,
    now_iso: str,
    force_refresh: bool,
) -> tuple[dict[str, object], bool, bool]:
    """Validate a single repository via SHA/ETag/contents digest and re-inspect only if changed.

    Returns (repo_dict, cache_hit, rate_limited).
    """
    repo_key = _repo_cache_key(owner, repository)
    cached_entry = _lru_get(_REPO_CACHE, repo_key)

    current_pushed_at = _normalize_timestamp(getattr(repository, "pushed_at", None))
    current_updated_at = _normalize_timestamp(getattr(repository, "updated_at", None))
    raw_branch = getattr(repository, "default_branch", None)
    current_branch = raw_branch.strip() if isinstance(raw_branch, str) and raw_branch.strip() else None
    current_etag = _extract_repo_etag(repository)

    normalized_owner = owner.strip().lower()
    metadata_changed = False
    if cached_entry is not None:
        cached_for_user = cached_entry.data.get("inspected_for_username")
        if isinstance(cached_for_user, str) and cached_for_user and cached_for_user != normalized_owner:
            metadata_changed = True
        elif cached_entry.pushed_at != current_pushed_at:
            metadata_changed = True
        elif cached_entry.updated_at != current_updated_at:
            metadata_changed = True
        elif cached_entry.default_branch != current_branch:
            metadata_changed = True
        elif (current_etag is not None or cached_entry.etag is not None) and current_etag != cached_entry.etag:
            metadata_changed = True

    prefetched_contents: Optional[list[object]] = None
    prefetched_contents_available = False
    prefetched_commits: Optional[list[object]] = None
    prefetched_commits_available = False
    observed_head_sha: str | None = None
    observed_commits_etag: str | None = None
    observed_contents_digest: str | None = None

    needs_inspect = cached_entry is None or metadata_changed

    # 1. Try conditional GitHub REST ETag check when running against a real PyGithub requester.
    if_none_match = cached_entry.commits_etag if (cached_entry is not None and not metadata_changed) else None
    remote_status, remote_sha, remote_etag, remote_commits = _fetch_remote_commits_conditional(
        repository,
        current_branch,
        if_none_match,
    )
    if remote_status == "not_modified" and cached_entry is not None and not metadata_changed:
        if remote_etag:
            with _CACHE_LOCK:
                cached_entry.commits_etag = remote_etag
        return _clone_repo_result(cached_entry, repository, pinned_names, now_utc, cache_hit=True), True, False
    if remote_status == "rate_limited":
        if cached_entry is not None:
            return _clone_repo_result(cached_entry, repository, pinned_names, now_utc, cache_hit=True), True, True
        raise RateLimitExceededException(429, {"message": "GitHub API rate limit exceeded."}, {})
    if remote_status == "ok":
        observed_head_sha = remote_sha
        observed_commits_etag = remote_etag
        prefetched_commits = remote_commits
        prefetched_commits_available = True
        if (
            not needs_inspect
            and cached_entry is not None
            and cached_entry.head_sha is not None
            and remote_sha is not None
            and cached_entry.head_sha == remote_sha
        ):
            if remote_etag:
                with _CACHE_LOCK:
                    cached_entry.commits_etag = remote_etag
            return _clone_repo_result(cached_entry, repository, pinned_names, now_utc, cache_hit=True), True, False
        needs_inspect = True
    elif remote_status == "empty":
        observed_commits_etag = remote_etag
        prefetched_commits = []
        prefetched_commits_available = True
        if not needs_inspect and cached_entry is not None and cached_entry.head_sha is None:
            return _clone_repo_result(cached_entry, repository, pinned_names, now_utc, cache_hit=True), True, False
        needs_inspect = True

    # 2. Fallback validator for repositories without PyGithub requester (e.g. fakes/tests).
    if remote_status == "unavailable" and not needs_inspect and cached_entry is not None:
        if hasattr(repository, "get_commits") and callable(getattr(repository, "get_commits", None)):
            try:
                commits = repository.get_commits()
                commit_list: list[object] = []
                for idx, commit in enumerate(commits):
                    if idx >= 10:
                        break
                    commit_list.append(commit)
                prefetched_commits = commit_list
                prefetched_commits_available = True
                if commit_list:
                    _, first_sha, _ = _commit_fields(commit_list[0])
                    if first_sha and first_sha != "commit":
                        observed_head_sha = first_sha
            except (RateLimitExceededException, GithubException) as exc:
                if getattr(exc, "status", None) in (403, 429) or "rate limit" in str(exc).lower():
                    return _clone_repo_result(cached_entry, repository, pinned_names, now_utc, cache_hit=True), True, True
            except Exception:
                pass

            if observed_head_sha is not None:
                if cached_entry.head_sha == observed_head_sha:
                    return _clone_repo_result(cached_entry, repository, pinned_names, now_utc, cache_hit=True), True, False
                needs_inspect = True
            elif cached_entry.head_sha is not None or (force_refresh and cached_entry.etag is None):
                needs_inspect = True

        if not needs_inspect:
            try:
                contents = repository.get_contents("")
                content_items = list(contents) if isinstance(contents, list) else [contents]
                prefetched_contents = content_items
                prefetched_contents_available = True
                observed_contents_digest = _compute_contents_digest(content_items)
            except (RateLimitExceededException, GithubException) as exc:
                if getattr(exc, "status", None) in (403, 429) or "rate limit" in str(exc).lower():
                    return _clone_repo_result(cached_entry, repository, pinned_names, now_utc, cache_hit=True), True, True
            except Exception:
                pass

            if (
                observed_contents_digest is not None
                and cached_entry.contents_digest is not None
                and observed_contents_digest == cached_entry.contents_digest
            ):
                return _clone_repo_result(cached_entry, repository, pinned_names, now_utc, cache_hit=True), True, False
            needs_inspect = True

    # 3. Miss or invalidated: inspect only this repository and update the bounded LRU cache.
    repo_data, meta = _inspect_repository_with_meta(
        repository,
        pinned_names=pinned_names,
        target_username=owner,
        prefetched_contents=prefetched_contents,
        prefetched_contents_available=prefetched_contents_available,
        prefetched_commits=prefetched_commits,
        prefetched_commits_available=prefetched_commits_available,
    )
    meta_head_sha = meta.get("head_sha")
    final_head_sha = (
        observed_head_sha
        if observed_head_sha is not None
        else (meta_head_sha if isinstance(meta_head_sha, str) else None)
    )
    meta_digest = meta.get("contents_digest")
    final_digest = (
        observed_contents_digest
        if observed_contents_digest is not None
        else (meta_digest if isinstance(meta_digest, str) else None)
    )
    had_fetch_error = bool(meta.get("had_fetch_error", False))
    has_pinned_topic = bool(meta.get("has_pinned_topic", False))
    repo_rate_limited = bool(meta.get("rate_limited", False))

    repo_data["fetched_at"] = now_iso
    repo_data["cache_hit"] = False

    if not had_fetch_error and not repo_rate_limited:
        entry = _RepoCacheEntry(
            data=copy.deepcopy(repo_data),
            fetched_at=now_iso,
            cached_at=now_ts,
            pushed_at=current_pushed_at,
            updated_at=current_updated_at,
            default_branch=current_branch,
            etag=current_etag,
            commits_etag=observed_commits_etag,
            head_sha=final_head_sha,
            contents_digest=final_digest,
            has_pinned_topic=has_pinned_topic,
        )
        _lru_set(_REPO_CACHE, repo_key, entry, _REPO_CACHE_MAX_SIZE)

    return repo_data, False, repo_rate_limited


def _copy_profile_response(profile: dict[str, object], *, cache_hit: bool, rate_limited: bool | None = None) -> dict[str, object]:
    copied = copy.deepcopy(profile)
    copied["cache_hit"] = cache_hit
    if rate_limited is not None:
        copied["rate_limited"] = rate_limited
    return copied


def _build_profile_summary_fields(
    repositories: list[dict[str, object]],
    *,
    rate_limited: bool,
) -> dict[str, object]:
    empty_status = "uninspected" if rate_limited else "missing"
    quality_values = [
        score
        for r in repositories
        if isinstance((score := r.get("code_quality_score")), int) and not isinstance(score, bool)
    ]
    avg_code_quality: int | None
    if quality_values:
        avg_code_quality = round(sum(quality_values) / len(quality_values))
    elif repositories:
        avg_code_quality = None
    else:
        avg_code_quality = None if rate_limited else 0

    return {
        "has_pinned_repos": any(bool(r.get("is_pinned")) for r in repositories),
        "has_recent_commit_activity": any(bool(r.get("has_recent_activity")) for r in repositories),
        "has_committed_secrets": any(bool(r.get("has_committed_secrets")) for r in repositories),
        "has_unit_tests": any(bool(r.get("has_unit_tests")) for r in repositories),
        "tests_status": _aggregate_check_status(
            repositories, "tests_status", "has_unit_tests", fallback_empty=empty_status
        ),
        "has_ci_cd": any(bool(r.get("has_ci_cd")) for r in repositories),
        "ci_status": _aggregate_check_status(
            repositories, "ci_status", "has_ci_cd", fallback_empty=empty_status
        ),
        "has_architecture_diagrams": any(bool(r.get("has_architecture_diagram")) for r in repositories),
        "diagram_status": _aggregate_check_status(
            repositories, "diagram_status", "has_architecture_diagram", fallback_empty=empty_status
        ),
        "has_personal_contributions": any(bool(r.get("has_personal_contribution")) for r in repositories),
        "personal_contribution_status": _aggregate_check_status(
            repositories,
            "personal_contribution_status",
            "has_personal_contribution",
            fallback_empty=empty_status,
        ),
        "has_demo_urls": any(bool(r.get("has_demo_url")) for r in repositories),
        "demo_url_status": _aggregate_demo_url_status(repositories, fallback_empty=empty_status),
        "average_code_quality_score": avg_code_quality,
    }


def _fetch_single_repo_profile(
    owner_slug: str,
    repo_slug: str,
    *,
    force_refresh: bool,
    now_utc: datetime,
    now_ts: float,
    now_iso: str,
) -> dict[str, object]:
    target_label = f"{owner_slug}/{repo_slug}"
    cache_key = f"repo:{target_label}".lower()
    cached_profile = _lru_get(_PROFILE_CACHE, cache_key)

    token = os.getenv("GITHUB_TOKEN", "").strip()
    github = Github(auth=Auth.Token(token)) if token else Github()
    try:
        try:
            repository = _get_repo_with_retry(github, target_label)
        except UnknownObjectException:
            return _base_github_error_profile(
                target_label,
                f"GitHub repository '{target_label}' not found or is private.",
                fetched_at=now_iso,
            )
        except (RateLimitExceededException, GithubException) as exc:
            status_code = getattr(exc, "status", None)
            if status_code == 404 or "not found" in str(exc).lower():
                return _base_github_error_profile(
                    target_label,
                    f"GitHub repository '{target_label}' not found or is private.",
                    fetched_at=now_iso,
                )
            is_rate_limit = _is_rate_limit_exception(exc)
            if cached_profile is not None:
                return _copy_profile_response(cached_profile, cache_hit=True, rate_limited=is_rate_limit)
            if is_rate_limit:
                return _base_github_error_profile(
                    target_label,
                    "GitHub API rate limit exceeded.",
                    rate_limited=True,
                    fetched_at=now_iso,
                )
            return _base_github_error_profile(
                target_label,
                f"Link invalid or service unreachable: {exc}",
                score=None,
                fetched_at=now_iso,
            )
        except Exception as exc:
            if cached_profile is not None:
                return _copy_profile_response(cached_profile, cache_hit=True)
            return _base_github_error_profile(
                target_label,
                f"Link invalid or service unreachable: GitHub connection error: {exc}",
                score=None,
                fetched_at=now_iso,
            )

        if bool(getattr(repository, "private", False)):
            return _base_github_error_profile(
                target_label,
                "Only public GitHub repositories can be inspected.",
                score=None,
                fetched_at=now_iso,
            )

        canonical_owner = _extract_repo_owner(repository, owner_slug) or owner_slug
        try:
            repo_result, repo_hit, repo_rate_limited = _resolve_repository_with_cache(
                canonical_owner,
                repository,
                set(),
                now_utc,
                now_ts,
                now_iso,
                force_refresh=force_refresh,
            )
        except (RateLimitExceededException, GithubException) as exc:
            if _is_rate_limit_exception(exc):
                if cached_profile is not None:
                    return _copy_profile_response(cached_profile, cache_hit=True, rate_limited=True)
                return _base_github_error_profile(
                    target_label,
                    "GitHub API rate limit exceeded.",
                    rate_limited=True,
                    fetched_at=now_iso,
                )
            return _base_github_error_profile(
                target_label,
                f"Repository inspection failed: {exc}",
                score=None,
                fetched_at=now_iso,
            )
        except Exception as exc:
            return _base_github_error_profile(
                target_label,
                f"Repository inspection failed: {type(exc).__name__}: {exc}",
                score=None,
                fetched_at=now_iso,
            )

        repositories = [repo_result]
        summary = _build_profile_summary_fields(repositories, rate_limited=repo_rate_limited)
        canonical_full_name = _safe_str_or_none(repo_result.get("full_name")) or target_label
        result: dict[str, object] = {
            "username": canonical_owner,
            "target_repository": canonical_full_name,
            "inspection_mode": "repository",
            "name": None,
            "bio": None,
            "public_repos": 1,
            "followers": 0,
            "following": 0,
            "repositories": repositories,
            "repositories_inspected": 1,
            "rate_limited": repo_rate_limited,
            **summary,
            "fetched_at": str(repo_result.get("fetched_at") or now_iso) if repo_hit else now_iso,
            "cache_hit": repo_hit,
            "repos_cache_hits": 1 if repo_hit else 0,
            "repos_refreshed": 0 if repo_hit else 1,
        }
        if not repo_rate_limited and repo_result.get("repo_status") != "uninspected":
            _lru_set(_PROFILE_CACHE, cache_key, copy.deepcopy(result), _PROFILE_CACHE_MAX_SIZE)
        return result
    finally:
        github.close()


def fetch_github_data(username: str, force_refresh: bool = False) -> dict[str, object]:
    now_utc = datetime.now(timezone.utc)
    now_ts = time.time()
    now_iso = now_utc.isoformat()

    repo_target = parse_github_repo_url(username)
    if repo_target is not None:
        return _fetch_single_repo_profile(
            repo_target[0],
            repo_target[1],
            force_refresh=force_refresh,
            now_utc=now_utc,
            now_ts=now_ts,
            now_iso=now_iso,
        )

    clean_username = extract_github_username(username)
    normalized_username = clean_username.strip().lower()
    if not normalized_username:
        return _base_github_error_profile(username or "unknown", "GitHub profile not found or invalid username.", fetched_at=now_iso)

    cached_profile = _lru_get(_PROFILE_CACHE, normalized_username)

    token = os.getenv("GITHUB_TOKEN", "").strip()
    github = Github(auth=Auth.Token(token)) if token else Github()
    try:
        try:
            user = _get_user_with_retry(github, normalized_username)
        except UnknownObjectException:
            return _base_github_error_profile(normalized_username, "GitHub profile not found or invalid username.", fetched_at=now_iso)
        except (RateLimitExceededException, GithubException) as exc:
            status_code = getattr(exc, "status", None)
            if status_code == 404 or "not found" in str(exc).lower():
                return _base_github_error_profile(normalized_username, "GitHub profile not found or invalid username.", fetched_at=now_iso)
            is_rate_limit = _is_rate_limit_exception(exc)
            if cached_profile is not None:
                return _copy_profile_response(cached_profile, cache_hit=True, rate_limited=is_rate_limit)
            if is_rate_limit:
                return _base_github_error_profile(
                    normalized_username,
                    "GitHub API rate limit exceeded.",
                    rate_limited=True,
                    fetched_at=now_iso,
                )
            return _base_github_error_profile(
                normalized_username,
                f"Link invalid or service unreachable: {str(exc)}",
                score=None,
                fetched_at=now_iso,
            )
        except Exception as exc:
            if cached_profile is not None:
                return _copy_profile_response(cached_profile, cache_hit=True)
            return _base_github_error_profile(
                normalized_username,
                f"Link invalid or service unreachable: GitHub connection error: {str(exc)}",
                score=None,
                fetched_at=now_iso,
            )

        repositories: list[dict[str, object]] = []
        rate_limited = False
        repo_limit = _repository_limit()
        repos_cache_hits = 0
        repos_refreshed = 0
        repos_fetch_error: str | None = None
        repo_inspection_failures: list[str] = []

        # Check GraphQL for pinned items if token is available
        pinned_names: set[str] = set()
        if token:
            try:
                import urllib.request
                gql_query = {
                    "query": """
                    query($login: String!) {
                      user(login: $login) {
                        pinnedItems(first: 6, types: REPOSITORY) {
                          nodes {
                            ... on Repository {
                              name
                            }
                          }
                        }
                      }
                    }
                    """,
                    "variables": {"login": normalized_username},
                }
                req = urllib.request.Request(
                    "https://api.github.com/graphql",
                    data=json.dumps(gql_query).encode("utf-8"),
                    headers={
                        "Authorization": f"Bearer {token}",
                        "User-Agent": "MSOT-Placement-Copilot",
                        "Content-Type": "application/json",
                    },
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    resp_json = json.loads(resp.read().decode())
                    nodes = resp_json.get("data", {}).get("user", {}).get("pinnedItems", {}).get("nodes", [])
                    pinned_names = {n["name"] for n in nodes if isinstance(n, dict) and "name" in n}
            except Exception:
                pass

        try:
            for index, repository in enumerate(user.get_repos(sort="updated")):
                if index >= repo_limit:
                    break
                try:
                    repo_result, repo_hit, repo_rate_limited = _resolve_repository_with_cache(
                        normalized_username,
                        repository,
                        pinned_names,
                        now_utc,
                        now_ts,
                        now_iso,
                        force_refresh=force_refresh,
                    )
                    repositories.append(repo_result)
                    if repo_hit:
                        repos_cache_hits += 1
                    else:
                        repos_refreshed += 1
                    if repo_rate_limited:
                        rate_limited = True
                except (RateLimitExceededException, GithubException) as exc:
                    if _is_rate_limit_exception(exc):
                        rate_limited = True
                        break
                    repo_inspection_failures.append(f"Repository check failed: {getattr(exc, 'status', 'error')}")
                except Exception as exc:
                    repo_inspection_failures.append(f"Repository check failed: {type(exc).__name__}")
        except (RateLimitExceededException, GithubException) as exc:
            if _is_rate_limit_exception(exc):
                rate_limited = True
            elif getattr(exc, "status", None) == 404:
                return _base_github_error_profile(normalized_username, "GitHub profile not found or invalid username.", fetched_at=now_iso)
            else:
                repos_fetch_error = f"Repository listing failed: {getattr(exc, 'status', 'error')}"
        except Exception as exc:
            repos_fetch_error = f"Repository listing failed: {type(exc).__name__}: {exc}"

        if rate_limited and not repositories:
            if cached_profile is not None:
                return _copy_profile_response(cached_profile, cache_hit=True, rate_limited=True)
            return _base_github_error_profile(
                normalized_username,
                "GitHub API rate limit exceeded.",
                rate_limited=True,
                fetched_at=now_iso,
            )

        if not repositories and (repos_fetch_error or repo_inspection_failures):
            error_detail = repos_fetch_error or repo_inspection_failures[0]
            return _base_github_error_profile(
                normalized_username,
                error_detail,
                rate_limited=rate_limited,
                score=None,
                fetched_at=now_iso,
            )

        summary = _build_profile_summary_fields(repositories, rate_limited=rate_limited)

        if repositories:
            overall_cache_hit = repos_refreshed == 0 and repos_cache_hits == len(repositories)
            if overall_cache_hit:
                repo_timestamps = [
                    ts for ts in (r.get("fetched_at") for r in repositories) if isinstance(ts, str) and ts
                ]
                overall_fetched_at = min(repo_timestamps) if repo_timestamps else now_iso
            else:
                overall_fetched_at = now_iso
        elif (
            not rate_limited
            and not repos_fetch_error
            and not repo_inspection_failures
            and cached_profile is not None
            and cached_profile.get("repositories") == []
            and cached_profile.get("public_repos") == user.public_repos
        ):
            overall_cache_hit = True
            cached_ts = cached_profile.get("fetched_at")
            overall_fetched_at = cached_ts if isinstance(cached_ts, str) and cached_ts else now_iso
        else:
            overall_cache_hit = False
            overall_fetched_at = now_iso

        result: dict[str, object] = {
            "username": user.login,
            "name": user.name,
            "bio": user.bio,
            "public_repos": user.public_repos,
            "followers": user.followers,
            "following": user.following,
            "repositories": repositories,
            "repositories_inspected": len(repositories),
            "rate_limited": rate_limited,
            **summary,
            "fetched_at": overall_fetched_at,
            "cache_hit": overall_cache_hit,
            "repos_cache_hits": repos_cache_hits,
            "repos_refreshed": repos_refreshed,
        }

        if not rate_limited and not repos_fetch_error and not repo_inspection_failures:
            _lru_set(_PROFILE_CACHE, normalized_username, copy.deepcopy(result), _PROFILE_CACHE_MAX_SIZE)
        return result
    finally:
        github.close()
