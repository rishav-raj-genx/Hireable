import io
import os
import re
from collections.abc import Mapping
from typing import Literal, Optional

import docx
from dotenv import load_dotenv
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.prompts import ChatPromptTemplate
from langchain_groq import ChatGroq
from langchain_ollama import ChatOllama
from langchain_openai import ChatOpenAI
from pydantic import BaseModel, Field

load_dotenv()


def extract_docx_data(file_bytes: bytes) -> tuple[str, dict[str, object]]:
    """Extract text and layout geometry metadata from a DOCX byte payload."""
    doc = docx.Document(io.BytesIO(file_bytes))
    paragraphs = [p.text for p in doc.paragraphs if p.text]
    table_texts: list[str] = []
    for table in doc.tables:
        for row in table.rows:
            cells = [c.text.strip() for c in row.cells if c.text.strip()]
            if cells:
                table_texts.append(" | ".join(cells))

    full_text = "\n".join(paragraphs + table_texts)
    table_count = len(doc.tables)
    margins: dict[str, float] = {}
    has_narrow_margins = False
    if doc.sections:
        section = doc.sections[0]
        left_pt = getattr(getattr(section, "left_margin", None), "pt", 72.0)
        right_pt = getattr(getattr(section, "right_margin", None), "pt", 72.0)
        top_pt = getattr(getattr(section, "top_margin", None), "pt", 72.0)
        bottom_pt = getattr(getattr(section, "bottom_margin", None), "pt", 72.0)
        margins = {
            "left": round(float(left_pt), 2),
            "right": round(float(right_pt), 2),
            "top": round(float(top_pt), 2),
            "bottom": round(float(bottom_pt), 2),
        }
        if float(left_pt) < 18.0 or float(right_pt) < 18.0:
            has_narrow_margins = True

    layout_geometry: dict[str, object] = {
        "format": "docx",
        "table_count": table_count,
        "has_tables": table_count > 0,
        "margins": margins,
        "has_narrow_margins": has_narrow_margins,
        "is_multi_column": table_count >= 2,
    }
    return full_text, layout_geometry


def extract_docx_text(file_bytes: bytes) -> str:
    """Extract all text paragraphs from a DOCX byte payload."""
    text, _ = extract_docx_data(file_bytes)
    return text

ModelProvider = Literal["groq", "openai", "ollama", "static"]


class ReviewFinding(BaseModel):
    path: str = Field(
        description="Inspected file, repository, or section path, or 'uninspected' when not checked."
    )
    quoted_passage: str | None = Field(
        default=None,
        description="Exact verbatim excerpt copied from the inspected resume, LinkedIn text, or artifact when available; null if missing or uninspected.",
    )
    evidence: str = Field(
        description="Concrete observed evidence from the inspected artifact, or why it was uninspected."
    )
    why_it_matters: str = Field(
        description="Why this gap matters for the candidate's target role."
    )
    fix: str = Field(
        description="Specific actionable correction referencing the affected path."
    )
    retest: str = Field(
        description="Concrete verification step to confirm the fix after re-running review."
    )


class ReviewResult(BaseModel):
    score: int = Field(ge=0, le=100)
    page_count: int = Field(ge=0)
    is_one_page: bool
    is_ats_friendly: bool
    uses_action_verbs: bool
    has_spelling_or_grammar_issues: bool
    has_coding_profile_links: bool = Field(
        default=False, description="Whether GitHub or LeetCode/coding profile links are included"
    )
    has_project_stack_and_impact: bool = Field(
        default=False, description="Whether projects detail tech stack, impact metrics, and repository/live links"
    )
    has_clean_visual_layout: bool = Field(
        default=True, description="Whether visual layout and structure are clean, readable, and free of clutter"
    )
    has_quantifiable_metrics: bool = Field(
        default=False, description="Whether bullet points contain quantifiable metrics (e.g., percentages, latencies, user counts)"
    )
    has_ats_keywords: bool = Field(
        default=False, description="Whether resume contains industry-standard ATS technical keywords"
    )
    spelling_grammar_issues: list[str] = Field(default_factory=list)
    specific_fixes: list[str] = Field(default_factory=list)
    quoted_advice: list[str] = Field(
        default_factory=list,
        description="Exact quoted passages from the resume paired with truthful suggested edits.",
    )
    findings: list[ReviewFinding] = Field(default_factory=list)
    source: Literal["pdf", "docx", "pasted_text"] | None = None
    fetched_at: str | None = None
    cache_hit: bool = False


class GithubReview(BaseModel):
    score: int = Field(ge=0, le=100)
    has_pinned_repos: bool = Field(default=False, description="Whether representative repositories are pinned")
    has_recent_commit_activity: bool = Field(default=False, description="Whether active commits occurred in last 90 days")
    has_committed_secrets: bool = Field(default=False, description="Whether committed API keys or env files were found")
    has_unit_tests: bool = Field(default=False, description="Whether repositories include unit or integration test suites")
    has_ci_cd: bool = Field(default=False, description="Whether repositories include CI/CD pipelines (e.g. GitHub Actions workflows)")
    has_architecture_diagrams: bool = Field(default=False, description="Whether READMEs contain architecture or system workflow diagrams")
    code_quality_score: int = Field(default=0, ge=0, le=100, description="Score based on structure, linters, CI, and tests")
    specific_fixes: list[str] = Field(default_factory=list)
    findings: list[ReviewFinding] = Field(default_factory=list)
    fetched_at: str | None = None
    cache_hit: bool = False


class LinkedInReviewResult(BaseModel):
    score: int = Field(ge=0, le=100)
    has_complete_profile: bool
    skills_relevant: bool
    has_photo: bool = Field(default=False, description="Whether professional profile photo / headshot is detected")
    has_custom_url: bool = Field(default=False, description="Whether a custom vanity LinkedIn URL is configured")
    has_engagement_markers: bool = Field(default=False, description="Whether profile exhibits network engagement (posts, recommendations, activity)")
    is_copy_paste_of_resume: bool = Field(default=False, description="Whether profile is merely a verbatim copy-paste of resume without network context")
    aligned_with_resume: bool = Field(default=True, description="Whether experiences and target roles align with resume")
    suggested_rewrites: list[str] = Field(
        default_factory=list, description="Ready-to-paste rewrites for headline, about section, and key bullet points"
    )
    specific_fixes: list[str] = Field(
        default_factory=list, description="Specific actionable fixes to improve LinkedIn profile"
    )
    findings: list[ReviewFinding] = Field(default_factory=list)
    source: Literal["pdf", "docx", "pasted_text"] | None = None
    fetched_at: str | None = None
    cache_hit: bool = False


RoleDomain = Literal[
    "engineering",
    "accounting_finance",
    "hr",
    "business_ops",
    "creative_product",
    "unspecified",
]

_ENGINEERING_ROLE_PATTERN = re.compile(
    r"\b("
    r"software\s+engineer|software\s+developer|swe\b|sde\b|"
    r"backend|front[- ]?end|full[- ]?stack|devops|sre\b|site\s+reliability|"
    r"cloud\s+engineer|platform\s+engineer|ml\s+engineer|machine\s+learning\s+engineer|"
    r"ai\s+engineer|data\s+engineer|mobile\s+developer|ios\s+developer|android\s+developer|"
    r"embedded|firmware|systems?\s+engineer|security\s+engineer|qa\s+engineer|"
    r"test\s+engineer|automation\s+engineer|web\s+developer|blockchain|game\s+developer|"
    r"programmer|coder|engineering\s+manager"
    r")\b",
    re.IGNORECASE,
)

_ACCOUNTING_FINANCE_ROLE_PATTERN = re.compile(
    r"\b("
    r"b\.?\s*com|m\.?\s*com|commerce|accounts?|accountant|accounting|"
    r"bookkeep(?:ing|er)|tax(?:ation)?|audit(?:or|ing)?|gst\b|tds\b|payroll|"
    r"billing|finance|financial|banking|banker|treasury|chartered\s+accountant|"
    r"cpa\b|cma\b|cfa\b|insurance|actuar(?:y|ial)|investment|equity\s+research"
    r")\b",
    re.IGNORECASE,
)

_HR_ROLE_PATTERN = re.compile(
    r"\b("
    r"hr\b|hris\b|human\s+resources?|recruiter|recruiting|recruitment|"
    r"talent(?:\s+acquisition)?|people\s+ops|people\s+operations|"
    r"onboarding|employee\s+relations|compensation|benefits"
    r")\b",
    re.IGNORECASE,
)

_CREATIVE_PRODUCT_ROLE_PATTERN = re.compile(
    r"\b("
    r"product\s+manager|pm\b|project\s+manager|program\s+manager|"
    r"designer|ux\b|ui/ux|graphic|brand|illustrator|copywriter|content|"
    r"writer|editor|journalist|communications|pr\b"
    r")\b",
    re.IGNORECASE,
)

_BUSINESS_OPS_ROLE_PATTERN = re.compile(
    r"\b("
    r"marketing|growth|seo\b|social\s+media|sales|account\s+executive|account\s+manager|"
    r"sdr\b|bdr\b|business\s+analyst|operations|ops\b|supply\s+chain|logistics|"
    r"procurement|purchasing|retail|merchandising|hospitality|customer\s+success|"
    r"customer\s+support|consultant|legal|paralegal|compliance|lawyer|attorney|"
    r"company\s+secretary|bba\b|mba\b|economics?|economist|teacher|educator|"
    r"professor|lecturer|trainer|tutor|nurse|nursing|pharmacist|healthcare|"
    r"counselor|social\s+work"
    r")\b",
    re.IGNORECASE,
)

_ENG_TEXT_SIGNALS_RE = re.compile(
    r"\b("
    r"github\.com|leetcode\.com|gitlab\.com|react|next\.js|typescript|javascript|"
    r"python|kubernetes|docker|postgres(?:ql)?|node(?:\.js)?|c\+\+|java\b|"
    r"software\s+engineer|full[- ]?stack|backend|front[- ]?end|devops|"
    r"computer\s+science|b\.?\s*tech|b\.?\s*e\b|bca\b|mca\b|microservices|algorithms"
    r")\b",
    re.IGNORECASE,
)

_ACCOUNTING_TEXT_SIGNALS_RE = re.compile(
    r"\b("
    r"b\.?\s*com|m\.?\s*com|commerce|tally(?:\s+prime)?|gst\b|tds\b|bookkeeping|"
    r"reconciliation|accounts?\s+(?:payable|receivable|intern|executive|assistant)|"
    r"invoices?|vouchers?|general\s+ledger|balance\s+sheet|profit\s+and\s+loss|"
    r"financial\s+(?:reporting|statements?|accounting|analysis)|audit(?:ing|or)?|"
    r"tax(?:ation)?|chartered\s+accountant|zoho\s+books|quickbooks|ind\s+as|gaap|ifrs"
    r")\b",
    re.IGNORECASE,
)

_HR_TEXT_SIGNALS_RE = re.compile(
    r"\b("
    r"human\s+resources?|hr\b|hris\b|recruitment|recruiting|talent\s+acquisition|"
    r"candidate\s+screening|onboarding|payroll|employee\s+relations|workday|"
    r"zoho\s+people|keka|bamboohr|job\s+descriptions?|interviews?\s+scheduled"
    r")\b",
    re.IGNORECASE,
)

_BUSINESS_OPS_TEXT_SIGNALS_RE = re.compile(
    r"\b("
    r"marketing|campaigns?|seo\b|social\s+media|sales\s+pipeline|crm\b|salesforce|"
    r"hubspot|supply\s+chain|procurement|inventory|logistics|vendor\s+management|"
    r"customer\s+(?:success|support)|figma|wireframing|user\s+research|copywriting|"
    r"product\s+roadmap|bba\b|mba\b|operations\s+(?:intern|executive|associate|manager)"
    r")\b",
    re.IGNORECASE,
)

_DOMAIN_LABELS: dict[RoleDomain, str] = {
    "engineering": "software engineering",
    "accounting_finance": "accounting and finance",
    "hr": "human resources",
    "business_ops": "business and operations",
    "creative_product": "product, design, and communications",
    "unspecified": "target role",
}

_CODE_EXTENSION_SET = {
    ".py", ".ts", ".tsx", ".js", ".jsx", ".go", ".rs", ".java", ".c", ".cpp",
    ".cs", ".rb", ".php", ".swift", ".kt", ".scala", ".sql", ".sh",
}


def _classify_role_domain(target_role: Optional[str], text: str = "") -> RoleDomain:
    role_text = target_role.strip() if isinstance(target_role, str) else ""
    if role_text:
        if _HR_ROLE_PATTERN.search(role_text):
            return "hr"
        if _ACCOUNTING_FINANCE_ROLE_PATTERN.search(role_text):
            return "accounting_finance" if not _ENGINEERING_ROLE_PATTERN.search(role_text) else "engineering"
        if _CREATIVE_PRODUCT_ROLE_PATTERN.search(role_text):
            return "creative_product"
        if _BUSINESS_OPS_ROLE_PATTERN.search(role_text):
            return "business_ops" if not _ENGINEERING_ROLE_PATTERN.search(role_text) else "engineering"
        if _ENGINEERING_ROLE_PATTERN.search(role_text):
            return "engineering"

    if text.strip():
        eng_hits = len(set(m.group(0).lower() for m in _ENG_TEXT_SIGNALS_RE.finditer(text)))
        acc_hits = len(set(m.group(0).lower() for m in _ACCOUNTING_TEXT_SIGNALS_RE.finditer(text)))
        hr_hits = len(set(m.group(0).lower() for m in _HR_TEXT_SIGNALS_RE.finditer(text)))
        biz_hits = len(set(m.group(0).lower() for m in _BUSINESS_OPS_TEXT_SIGNALS_RE.finditer(text)))

        if acc_hits >= 2 and acc_hits > eng_hits:
            return "accounting_finance"
        if hr_hits >= 2 and hr_hits > eng_hits:
            return "hr"
        if biz_hits >= 2 and biz_hits > eng_hits:
            return "business_ops"
        if eng_hits >= 2:
            return "engineering"

    return "unspecified"


def _normalize_target_role(target_role: Optional[str]) -> str:
    return target_role.strip() if isinstance(target_role, str) and target_role.strip() else "target role"


def _is_non_engineering_role(target_role: Optional[str], text: str = "") -> bool:
    domain = _classify_role_domain(target_role, text)
    return domain not in {"engineering", "unspecified"}


def _is_non_code_portfolio(repositories: list[object], target_role: Optional[str] = None) -> bool:
    if _is_non_engineering_role(target_role):
        return True
    dict_repos = [r for r in repositories if isinstance(r, dict)]
    if not dict_repos:
        return False
    for repo in dict_repos:
        structure = repo.get("structure") if isinstance(repo.get("structure"), dict) else {}
        if structure.get("has_source_directory") or structure.get("has_dependency_manifest"):
            return False
        if int(repo.get("source_files_analyzed", 0) or 0) > 0:
            return False
        top_files = structure.get("top_level_files")
        if isinstance(top_files, list) and any(
            isinstance(f, str) and os.path.splitext(f.lower())[1] in _CODE_EXTENSION_SET
            for f in top_files
        ):
            return False
    return True


def _repo_inspection_error(repo: Mapping[str, object], prefix: str) -> str | None:
    errors = repo.get("inspection_errors")
    if not isinstance(errors, list):
        return None
    for item in errors:
        if isinstance(item, str) and item.lower().startswith(prefix.lower()):
            return item
    return None


def _summarize_entries(entries: object, fallback: str = "empty directory listing") -> str:
    if isinstance(entries, list):
        names = [str(e) for e in entries if isinstance(e, str) and e.strip()]
        if names:
            return ", ".join(names[:8]) + (f" (+{len(names) - 8} more)" if len(names) > 8 else "")
    return fallback


def _finding_for_legacy_fix(
    fix: str,
    *,
    default_path: str,
    target_role: str,
    retest: str,
) -> ReviewFinding:
    return ReviewFinding(
        path=default_path,
        evidence=fix,
        why_it_matters=f"Directly affects screening strength and evidence clarity for {target_role} evaluations.",
        fix=fix,
        retest=retest,
    )


class ReviewBackendError(RuntimeError):
    """Raised when every configured LLM backend fails."""


def _enabled(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def get_provider_sequence() -> list[ModelProvider]:
    configured = os.getenv("LLM_PROVIDER", "auto").strip().lower()
    if _enabled("USE_LOCAL_MODE"):
        configured = "ollama"

    valid_providers = {"auto", "groq", "openai", "ollama", "static"}
    if configured not in valid_providers:
        raise ValueError(
            "LLM_PROVIDER must be one of: auto, groq, openai, ollama, static."
        )

    if configured == "static":
        return ["static"]
    if configured == "ollama":
        return ["ollama"]

    providers: list[ModelProvider] = []
    if configured == "auto":
        preferred_api = os.getenv("API_LLM_PROVIDER", "groq").strip().lower()
        if preferred_api == "openai" and os.getenv("OPENAI_API_KEY"):
            providers.append("openai")
        elif os.getenv("GROQ_API_KEY"):
            providers.append("groq")
        elif os.getenv("OPENAI_API_KEY"):
            providers.append("openai")
    elif configured == "groq":
        providers.append("groq")
    elif configured == "openai":
        providers.append("openai")

    if _enabled("OLLAMA_FALLBACK", default=True):
        providers.append("ollama")

    return providers or ["ollama"]


def get_backend_status() -> dict[str, object]:
    return {
        "configured_provider": os.getenv("LLM_PROVIDER", "auto").strip().lower(),
        "provider_sequence": get_provider_sequence(),
        "ollama_fallback_enabled": _enabled("OLLAMA_FALLBACK", default=True),
    }


def _get_chat_model(provider: ModelProvider) -> BaseChatModel:
    temperature = 0
    if provider == "groq":
        return ChatGroq(
            model=os.getenv("GROQ_MODEL", "llama-3.1-8b-instant"),
            temperature=temperature,
        )
    if provider == "openai":
        return ChatOpenAI(
            model=os.getenv("OPENAI_MODEL", "gpt-4o-mini"),
            temperature=temperature,
        )
    if provider == "ollama":
        return ChatOllama(
            model=os.getenv("OLLAMA_MODEL", "llama3.1:8b"),
            base_url=os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434"),
            temperature=temperature,
        )
    raise ValueError("The static provider does not create a chat model.")


def _sanitize_error_message(msg: str) -> str:
    """Sanitize upstream provider errors to avoid leaking credentials or sensitive payloads."""
    sanitized = re.sub(
        r"(?i)(bearer|key|token|auth|password|secret)[\s:=]+['\"]?[a-zA-Z0-9_\-\.]{8,}['\"]?",
        r"\1=[REDACTED]",
        msg,
    )
    sanitized = re.sub(r"https?://[^\s\?]+(\?[^\s]*)?", "[URL]", sanitized)
    if len(sanitized) > 100:
        sanitized = sanitized[:100] + "..."
    return sanitized


def _invoke_structured[SchemaType: BaseModel](
    prompt: ChatPromptTemplate,
    schema: type[SchemaType],
    payload: Mapping[str, object],
) -> SchemaType:
    failures: list[str] = []
    for provider in get_provider_sequence():
        if provider == "static":
            continue
        try:
            reviewer = prompt | _get_chat_model(provider).with_structured_output(schema)
            response = reviewer.invoke(dict(payload))
            return response if isinstance(response, schema) else schema.model_validate(response)
        except Exception as exc:  # noqa: BLE001
            failures.append(f"{provider}: {_sanitize_error_message(str(exc))}")

    raise ReviewBackendError("; ".join(failures) or "No LLM provider is enabled.")


ACTION_VERBS = {
    "achieved",
    "analyzed",
    "audited",
    "automated",
    "built",
    "conducted",
    "coordinated",
    "created",
    "delivered",
    "designed",
    "developed",
    "filed",
    "forecasted",
    "implemented",
    "improved",
    "increased",
    "launched",
    "led",
    "maintained",
    "managed",
    "negotiated",
    "onboarded",
    "optimized",
    "prepared",
    "presented",
    "processed",
    "reconciled",
    "recruited",
    "reduced",
    "resolved",
    "scaled",
    "screened",
    "shipped",
    "shortened",
    "streamlined",
    "supervised",
    "trained",
    "verified",
}

COMMON_MISSPELLINGS = {
    "algoritm": "algorithm",
    "algoritms": "algorithms",
    "architechture": "architecture",
    "commited": "committed",
    "compatability": "compatibility",
    "databse": "database",
    "databses": "databases",
    "dependancy": "dependency",
    "developement": "development",
    "enviroment": "environment",
    "excede": "exceed",
    "experiance": "experience",
    "implimented": "implemented",
    "independant": "independent",
    "infrastucture": "infrastructure",
    "maintainance": "maintenance",
    "managment": "management",
    "occured": "occurred",
    "occurrance": "occurrence",
    "performence": "performance",
    "persistant": "persistent",
    "priviledge": "privilege",
    "proccess": "process",
    "recieved": "received",
    "refering": "referring",
    "reponsible": "responsible",
    "responsibile": "responsible",
    "seperate": "separate",
    "succesful": "successful",
    "succesfully": "successfully",
    "teh": "the",
}


def _check_grammar_and_style(text: str) -> list[str]:
    """Perform comprehensive grammatical, stylistic, and technical typo verification."""
    issues: list[str] = []
    normalized = text.lower()
    words = re.findall(r"[a-zA-Z']+", normalized)

    # 1. Spelling verification against technical and professional vocabulary
    for misspelling, correction in COMMON_MISSPELLINGS.items():
        if misspelling in words:
            issues.append(f"Replace '{misspelling}' with '{correction}'.")

    # 2. Repeated words / stuttering
    repeated = re.findall(
        r"\b(the|and|in|with|to|for|is|that|on|at|of|a|an)\s+\1\b", normalized
    )
    for rep in sorted(set(repeated)):
        issues.append(f"Grammar: Repeated word '{rep} {rep}' detected.")

    # 3. Preposition, collocation, and tense issues
    if re.search(r"\bresponsible\s+of\b", normalized):
        issues.append("Grammar: Replace 'responsible of' with 'responsible for'.")
    if re.search(r"\bexperiences\s+in\b", normalized):
        issues.append("Grammar: Use uncountable 'experience in' rather than 'experiences in'.")
    if re.search(r"\b(?:did\s+not|to|will)\s+loose\b|\bloose\s+(?:data|users|performance|access|state)\b", normalized):
        issues.append("Word choice: Replace 'loose' with 'lose'.")
    if re.search(r"\beffected\s+(?:users|performance|latency|throughput|systems?)\b", normalized):
        issues.append("Word choice: Use 'affected' (verb) instead of 'effected'.")
    if re.search(r"\bthere\s+(?:work|code|systems?|projects?|team)\b", normalized):
        issues.append("Grammar: Check 'there' vs possessive 'their'.")

    # 4. Spacing after commas
    punctuation_spacing = re.findall(r"\b[a-zA-Z]+,[a-zA-Z]+\b", text)
    if punctuation_spacing:
        issues.append(f"Punctuation: Missing space after comma (e.g., '{punctuation_spacing[0]}').")

    # 5. Bullet point capitalization
    for line in text.splitlines():
        trimmed = line.strip()
        if trimmed.startswith(("-", "*", "•")):
            bullet_body = trimmed.lstrip("-*• ").strip()
            if bullet_body and bullet_body[0].islower():
                issues.append(f"Style: Capitalize first word of bullet point: '{bullet_body[:30]}...'")
                break

    return issues


ATS_CORE_KEYWORDS = {
    "react", "next.js", "python", "typescript", "javascript", "node", "docker",
    "kubernetes", "postgres", "sql", "redis", "aws", "gcp", "azure", "git",
    "ci/cd", "rest", "graphql", "system design", "algorithms", "microservices"
}

DOMAIN_ATS_KEYWORDS: dict[RoleDomain, set[str]] = {
    "engineering": ATS_CORE_KEYWORDS,
    "accounting_finance": {
        "tally", "tally prime", "gst", "tds", "excel", "ms excel", "vlookup", "pivot",
        "bookkeeping", "reconciliation", "bank reconciliation", "accounts payable",
        "accounts receivable", "general ledger", "ledger", "balance sheet",
        "profit and loss", "p&l", "financial reporting", "financial modeling",
        "financial analysis", "audit", "auditing", "tax", "taxation", "income tax",
        "payroll", "invoice", "invoicing", "billing", "sap", "zoho", "zoho books",
        "quickbooks", "erp", "budgeting", "forecasting", "cash flow", "compliance",
        "gaap", "ifrs", "ind as", "sql", "power bi", "tableau",
    },
    "hr": {
        "recruitment", "recruiting", "talent acquisition", "sourcing", "screening",
        "interviewing", "onboarding", "offboarding", "payroll", "hris", "ats",
        "employee relations", "performance management", "compensation", "benefits",
        "compliance", "labor law", "labour law", "training", "learning and development",
        "l&d", "engagement", "retention", "workday", "bamboohr", "keka", "zoho people",
        "excel", "linkedin recruiter", "job description", "headcount",
    },
    "business_ops": {
        "excel", "power bi", "tableau", "sql", "crm", "salesforce", "hubspot",
        "analytics", "google analytics", "seo", "sem", "campaign", "social media",
        "market research", "lead generation", "pipeline", "negotiation", "stakeholder",
        "operations", "supply chain", "procurement", "inventory", "logistics",
        "vendor management", "kpi", "reporting", "process improvement",
        "project management", "budgeting", "forecasting", "presentation", "powerpoint",
    },
    "creative_product": {
        "figma", "canva", "notion", "jira", "roadmap", "user research", "wireframing",
        "prototyping", "product management", "content", "copywriting", "editing",
        "seo", "analytics", "campaign", "social media", "stakeholder", "storytelling",
        "brand", "presentation", "design systems", "usability testing", "ab testing",
    },
    "unspecified": {
        "excel", "powerpoint", "google sheets", "presentation", "reporting", "analytics",
        "research", "stakeholder", "coordination", "communication", "budget", "compliance",
        "crm", "operations", "project management", "process improvement", "documentation",
        "scheduling", "customer", "vendor", "audit", "reconciliation", "recruitment",
        "onboarding", "campaign", "figma", "notion", "sql", "tableau", "power bi",
    },
}

DOMAIN_TOOL_KEYWORDS: dict[RoleDomain, tuple[str, ...]] = {
    "engineering": ("react", "next.js", "python", "typescript", "postgres", "node", "docker", "api"),
    "accounting_finance": (
        "tally", "gst", "tds", "excel", "bookkeeping", "reconciliation", "payroll",
        "invoice", "sap", "zoho", "quickbooks", "erp", "audit", "ledger", "power bi", "sql",
    ),
    "hr": (
        "recruitment", "onboarding", "hris", "payroll", "screening", "sourcing",
        "workday", "keka", "zoho people", "bamboohr", "excel", "employee relations", "ats",
    ),
    "business_ops": (
        "excel", "sql", "tableau", "power bi", "crm", "salesforce", "hubspot",
        "analytics", "campaign", "seo", "logistics", "procurement", "inventory", "operations",
    ),
    "creative_product": (
        "figma", "canva", "notion", "jira", "roadmap", "user research", "wireframing",
        "prototyping", "copywriting", "content", "campaign", "seo", "analytics",
    ),
    "unspecified": (
        "excel", "powerpoint", "google sheets", "tally", "gst", "figma", "sql",
        "tableau", "power bi", "crm", "notion", "analytics", "reporting", "reconciliation",
        "recruitment", "onboarding", "campaign", "roadmap", "research", "audit",
    ),
}

_DOMAIN_KEYWORD_EXAMPLES: dict[RoleDomain, str] = {
    "accounting_finance": "Tally, GST, TDS, reconciliation, Excel, financial reporting",
    "hr": "recruitment, onboarding, HRIS, payroll, screening, employee relations",
    "business_ops": "Excel, CRM, reporting, analytics, operations, stakeholder management",
    "creative_product": "Figma, user research, roadmap, content strategy, analytics, prototyping",
    "unspecified": "core tools, workflows, and domain skills relevant to your target role",
}

_QUANTIFIABLE_METRICS_RE = re.compile(
    r"\b\d+(?:\.\d+)?\s*%"
    r"|\b\d+(?:\.\d+)?x\b"
    r"|(?:(?<![a-z])(?:rs\.?|inr|usd|eur|gbp)|[$€£₹])\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:k|l|lakh|lakhs|cr|crore|crores|m|million|billion))?\b"
    r"|\b\d[\d,]*(?:\.\d+)?\+?\s*(?:"
    r"users?|req(?:uests)?|rps|qps|ms|seconds?|minutes?|hours?|days?|weeks?|months?|"
    r"k|m|million|billion|lakh|lakhs|crore|crores|"
    r"clients?|sessions?|tps|leads?|conversions?|campaigns?|"
    r"invoices?|vouchers?|bills?|receipts?|entries|entry|ledgers?|accounts?|reconciliations?|"
    r"transactions?|orders?|payments?|filings?|returns?|audits?|reports?|statements?|"
    r"vendors?|suppliers?|receivables?|payables?|discrepancies|savings?|budgets?|"
    r"candidates?|applicants?|resumes?|hires?|interviews?|employees?|staff|associates?|"
    r"students?|tickets?|queries|query|calls?|emails?|deals?|customers?|branches|branch|"
    r"stores?|teams?|members?|events?|participants?|attendees?|projects?|deliverables?|"
    r"records?|files?|documents?|sheets?|batches|batch|shipments?|units?|errors?|defects?|issues?"
    r")\b",
    re.IGNORECASE,
)


def _match_ats_keyword(keyword: str, normalized_text: str) -> bool:
    if len(keyword) <= 3 or keyword in {"hr", "pm", "pr", "gst", "tds", "erp", "sap", "crm", "seo", "sem", "ats", "kpi", "sql", "aws", "gcp", "git", "l&d", "p&l"}:
        return bool(re.search(rf"(?<![a-z0-9]){re.escape(keyword)}(?![a-z0-9])", normalized_text))
    return keyword in normalized_text


def _extract_verbatim_passage(
    text: str,
    pattern: Optional[re.Pattern[str]] = None,
    *,
    prefer_body_line: bool = False,
    max_chars: int = 180,
) -> str | None:
    """Return an exact verbatim line excerpt from text matching pattern, or None."""
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if not lines:
        return None

    def _clip(line: str) -> str:
        return line[:max_chars].rstrip() if len(line) > max_chars else line

    if pattern is not None:
        for line in lines:
            if pattern.search(line):
                return _clip(line)
        return None

    if prefer_body_line:
        heading_words = {"experience", "education", "skills", "projects", "summary", "about", "headline"}
        for line in lines:
            cleaned = line.rstrip(":").strip().lower()
            if cleaned in heading_words:
                continue
            if line.startswith(("-", "*", "•")) or len(line.split()) >= 4:
                return _clip(line)

    return _clip(lines[0])


def _sanitize_quoted_passages(findings: list[ReviewFinding], source_text: str) -> None:
    """Clear any quoted_passage that does not appear verbatim in source_text."""
    normalized_source = re.sub(r"\s+", " ", source_text).strip().lower()
    for finding in findings:
        quote = finding.quoted_passage
        if not quote or not quote.strip():
            finding.quoted_passage = None
            continue
        normalized_quote = re.sub(r"\s+", " ", quote).strip().lower()
        if not normalized_quote or normalized_quote not in normalized_source:
            finding.quoted_passage = None


def _build_quoted_advice(findings: list[ReviewFinding]) -> list[str]:
    advice: list[str] = []
    for finding in findings:
        if finding.quoted_passage:
            advice.append(f'"{finding.quoted_passage}" → {finding.fix}')
    return advice


def _find_issue_passage(text: str, issue: str) -> str | None:
    quoted_terms = re.findall(r"'([^']+)'", issue)
    for term in quoted_terms:
        cleaned = term.rstrip(".").strip()
        if cleaned:
            match = _extract_verbatim_passage(text, re.compile(re.escape(cleaned), re.IGNORECASE))
            if match:
                return match
    return _extract_verbatim_passage(text, prefer_body_line=True)


def _static_resume_review(
    text: str,
    page_count: int,
    layout_geometry: Optional[dict[str, object]] = None,
    target_role: Optional[str] = None,
    *,
    is_pasted_text: bool = False,
) -> ReviewResult:
    role_missing = not (isinstance(target_role, str) and target_role.strip())
    domain = _classify_role_domain(target_role, text)
    is_eng = domain == "engineering"
    role_label = (
        target_role.strip()
        if isinstance(target_role, str) and target_role.strip()
        else _DOMAIN_LABELS[domain]
    )
    normalized = text.lower()
    words = re.findall(r"[a-zA-Z']+", normalized)
    section_matches = sum(
        heading in normalized
        for heading in ("experience", "education", "skills", "projects", "internship")
    )
    unusual_character_count = sum(
        not (character.isprintable() or character in "\n\t") for character in text
    )

    is_one_page = True if is_pasted_text else (page_count == 1)
    is_ats_friendly = len(words) >= 40 and section_matches >= 2 and unusual_character_count == 0
    uses_action_verbs = any(word in ACTION_VERBS for word in words)

    # 1. Coding / Portfolio Links Check
    link_pattern = (
        r"(github\.com|leetcode\.com|gitlab\.com|portfolio)"
        if is_eng
        else r"(linkedin\.com|behance\.net|dribbble\.com|notion\.site|figma\.com|github\.com|portfolio|medium\.com)"
    )
    has_links = bool(re.search(link_pattern, normalized))

    # 2. Quantifiable Metrics Check (supports %, multipliers, INR/USD/EUR/GBP currency, and role-relevant counts/timeframes)
    has_metrics = bool(_QUANTIFIABLE_METRICS_RE.search(text))

    # 3. Project / Applied Experience Tools & Impact Check
    project_keywords = DOMAIN_TOOL_KEYWORDS[domain]
    has_tech_keywords = any(_match_ats_keyword(kw, normalized) for kw in project_keywords)
    has_applied_section = (
        "project" in normalized
        if is_eng
        else any(sec in normalized for sec in ("project", "experience", "internship"))
    )
    has_project_stack = has_applied_section and has_tech_keywords and has_metrics

    # 4. Role-Specific ATS Keywords Check
    domain_keywords = DOMAIN_ATS_KEYWORDS[domain]
    ats_matches = sum(_match_ats_keyword(kw, normalized) for kw in domain_keywords)
    has_ats_keywords = ats_matches >= 3

    # 5. Generic Summary Check
    generic_summary_re = re.compile(
        r"\b(seeking an entry[- ]level|motivated student|hardworking individual|quick learner|eager to learn|enthusiastic developer)\b",
        re.IGNORECASE,
    )
    has_generic_summary = bool(generic_summary_re.search(text))

    # 6. Clean Visual Layout & Geometry Check
    has_narrow_margins = bool(layout_geometry.get("has_narrow_margins")) if (layout_geometry and not is_pasted_text) else False
    is_multi_column = bool(layout_geometry.get("is_multi_column")) if (layout_geometry and not is_pasted_text) else False

    has_clean_layout = unusual_character_count == 0 and section_matches >= 2 and not has_narrow_margins
    if is_multi_column:
        is_ats_friendly = False

    # 7. Comprehensive Grammar and Spelling
    grammar_and_spelling_issues = _check_grammar_and_style(text)
    has_language_issues = bool(grammar_and_spelling_issues)

    fixes: list[str] = [
        "[Heuristic Check] Rule-based evaluation used (free to re-check anytime without using interview credits)."
    ]
    findings: list[ReviewFinding] = []
    retest_resume = "Update your resume file or pasted text and re-run review (free — never uses interview credits)."

    if is_pasted_text:
        findings.append(ReviewFinding(
            path="uninspected",
            quoted_passage=None,
            evidence="Resume was submitted as pasted plain text; PDF/DOCX page count, columns, and margins were not inspected.",
            why_it_matters=f"Visual layout and page budget still affect {role_label} ATS screening once exported to PDF.",
            fix="When ready, export a single-column 1-page PDF and upload it to verify layout geometry (re-checking is free).",
            retest=retest_resume,
        ))

    if role_missing and domain == "unspecified":
        fixes.append(
            "[Target Role Missing] No target role was set, so role-agnostic criteria were used. Set your target role in Profile for tailored keyword feedback."
        )

    # Ruthless Cap: If bullet points lack quantifiable metrics, cap score at 60/100
    if not has_metrics:
        metric_quote = _extract_verbatim_passage(
            text,
            re.compile(r"\b(worked on|responsible for|helped|built|made|improved|developed|created|managed|handled|assisted|processed)\b", re.IGNORECASE),
        ) or _extract_verbatim_passage(text, prefer_body_line=True)
        metric_examples = (
            "%, time saved, latency, or user count"
            if is_eng
            else "count, ₹/$, %, or time saved"
        )
        cap_fix = f"[Score Capped at 60/100] Bullet points lack quantifiable metrics. Add your real measurable outcomes without inventing numbers (e.g., '<Action verb> <what you handled>, achieving [your real metric: {metric_examples}]')."
        fixes.insert(0, cap_fix)
        findings.append(ReviewFinding(
            path="resume:experience",
            quoted_passage=metric_quote,
            evidence="0 quantifiable metrics (%, x, counts, timeframes, or currency values) matched in resume text.",
            why_it_matters=f"{role_label} hiring managers screen for measurable outcomes to distinguish ownership from task lists.",
            fix="Edit bullets to include real scale, delta, or timeframe placeholders (e.g., '[replace with your real % or count]') — do not fabricate metrics.",
            retest=retest_resume,
        ))

    if not is_pasted_text and not is_one_page:
        fixes.append(f"Resume is {page_count} pages instead of 1.")
        findings.append(ReviewFinding(
            path="resume:pages",
            quoted_passage=None,
            evidence=f"PDF/DOCX page_count={page_count} (expected 1 page for early-career candidates).",
            why_it_matters=f"{role_label} recruiters spend seconds on initial scans; multi-page student resumes dilute high-impact bullets.",
            fix=f"Trim lower-signal bullets and whitespace to fit the resume cleanly onto 1 page (currently {page_count} pages).",
            retest=retest_resume,
        ))
    if not is_ats_friendly:
        fixes.append("Use standard section headings, selectable text, and a single-column ATS-friendly layout.")
        findings.append(ReviewFinding(
            path="resume:layout" if layout_geometry else "uninspected",
            quoted_passage=None,
            evidence=(
                f"word_count={len(words)}, standard_headings_matched={section_matches}/4, "
                f"unusual_chars={unusual_character_count}, is_multi_column={is_multi_column}"
                if layout_geometry
                else f"word_count={len(words)}, standard_headings_matched={section_matches}/4; layout_geometry was not supplied."
            ),
            why_it_matters=f"ATS parsing errors drop {role_label} applications before a human reviewer sees them.",
            fix="Use selectable text, standard section headings (Experience, Projects, Skills, Education), and a single-column layout.",
            retest=retest_resume,
        ))
    if is_multi_column:
        fixes.append("Layout Geometry: Multi-column structure detected. ATS parsers read horizontally across columns, corrupting experience timelines. Convert to a single-column layout.")
        findings.append(ReviewFinding(
            path="resume:layout_geometry",
            quoted_passage=None,
            evidence="layout_geometry.is_multi_column=True detected during PDF/DOCX block extraction.",
            why_it_matters=f"Multi-column templates scramble reading order in ATS parsers for {role_label} screening.",
            fix="Convert the resume to a single-column flow without side-by-side tables or text boxes.",
            retest=retest_resume,
        ))
    if has_narrow_margins:
        fixes.append("Layout Geometry: Document margins are too narrow (<0.25in / 18pt), risking text clipping and parser rejection. Maintain standard 0.5in–1.0in margins.")
        findings.append(ReviewFinding(
            path="resume:layout_geometry",
            quoted_passage=None,
            evidence="layout_geometry.has_narrow_margins=True (margin < 18pt / 0.25in).",
            why_it_matters="Overly tight margins clip text in PDF previews and ATS renderers.",
            fix="Increase left/right/top/bottom page margins to 0.5in–1.0in (36pt–72pt).",
            retest=retest_resume,
        ))
    if not uses_action_verbs:
        passive_quote = _extract_verbatim_passage(
            text,
            re.compile(r"\b(was responsible|responsible for|responsible of|worked on|helped|assisted|did|tasked with)\b", re.IGNORECASE),
        ) or _extract_verbatim_passage(text, prefer_body_line=True)
        fixes.append("Start achievement bullets with strong action verbs and quantify outcomes.")
        findings.append(ReviewFinding(
            path="resume:experience",
            quoted_passage=passive_quote,
            evidence="0 strong action verbs from the review verb list found in resume text.",
            why_it_matters=f"Action-led bullets make {role_label} contributions immediately scannable.",
            fix="Rewrite passive openings with a truthful past-tense verb describing what you did (e.g., Built, Led, Reduced, Launched, Automated, Designed).",
            retest=retest_resume,
        ))
    if not has_links:
        header_quote = _extract_verbatim_passage(text)
        link_fix = (
            "Add prominent clickable GitHub and LeetCode/coding profile URLs to your contact header."
            if is_eng
            else "Add a clickable LinkedIn profile URL (and portfolio or work-sample link if relevant) to your contact header."
        )
        fixes.append(link_fix)
        findings.append(ReviewFinding(
            path="resume:header",
            quoted_passage=header_quote,
            evidence=(
                "No github.com, leetcode.com, gitlab.com, or portfolio URL detected in resume text."
                if is_eng
                else "No LinkedIn, portfolio, or work-sample URL detected in resume text."
            ),
            why_it_matters=f"Recruiters reviewing {role_label} candidates expect verifiable external work samples in the header.",
            fix=link_fix,
            retest=retest_resume,
        ))
    if not has_project_stack:
        project_quote = _extract_verbatim_passage(
            text,
            re.compile(r"\b(projects?|experience|internships?)\b", re.IGNORECASE),
        )
        proj_fix = (
            "Detail technologies used, real measurable impact (placeholders OK while drafting), and repository/live demo links for each project."
            if is_eng
            else "Detail tools used and measurable outcomes in your experience, internships, or projects (use your real results only)."
        )
        fixes.append(proj_fix)
        findings.append(ReviewFinding(
            path="resume:projects" if is_eng else "resume:experience",
            quoted_passage=project_quote,
            evidence=f"has_applied_section={has_applied_section}, matched_tools={has_tech_keywords}, has_metrics={has_metrics}.",
            why_it_matters=f"Hiring teams for {role_label} roles evaluate applied depth and measurable outcomes in practical work entries.",
            fix=proj_fix,
            retest=retest_resume,
        ))
    if has_generic_summary:
        summary_quote = _extract_verbatim_passage(text, generic_summary_re)
        summary_fix = (
            "Deducted points for generic summary. Remove clichés like 'hardworking student' or 'seeking an entry-level role' and replace with a targeted technical skills profile."
            if is_eng
            else f"Deducted points for generic summary. Remove clichés like 'hardworking student' or 'seeking an entry-level role' and replace with a concise summary focused on your {role_label} skills and real outcomes."
        )
        fixes.append(summary_fix)
        findings.append(ReviewFinding(
            path="resume:summary",
            quoted_passage=summary_quote,
            evidence="Detected cliché summary phrasing (e.g., 'seeking an entry-level', 'hardworking individual', 'quick learner').",
            why_it_matters=f"Generic openers waste prime top-of-page space without signaling {role_label} fit.",
            fix=f"Replace that line with 1-2 factual sentences stating your {role_label} focus, actual tools used, and one real outcome.",
            retest=retest_resume,
        ))
    if not has_ats_keywords and domain != "unspecified":
        skills_quote = _extract_verbatim_passage(text, re.compile(r"\bskills?\b", re.IGNORECASE))
        if is_eng:
            ats_fix = "Missing core ATS keywords for software engineering. Ensure industry-standard skills (languages, databases, frameworks, CI/CD) you actually use are listed in a Skills section."
            ats_finding_fix = "Add an explicit Skills section listing only languages, frameworks, databases, and tooling you have genuinely used."
        else:
            examples = _DOMAIN_KEYWORD_EXAMPLES[domain]
            domain_name = _DOMAIN_LABELS[domain]
            ats_fix = f"Missing core ATS keywords for {domain_name} (e.g., {examples}). Ensure skills and tools you actually use are listed in a Skills section."
            ats_finding_fix = f"Add an explicit Skills section listing genuine {domain_name} tools and practices you have used (e.g., {examples})."
        fixes.append(ats_fix)
        findings.append(ReviewFinding(
            path="resume:skills",
            quoted_passage=skills_quote,
            evidence=f"Matched {ats_matches}/3 minimum core {role_label} ATS keywords in resume text.",
            why_it_matters=f"ATS keyword matching filters {role_label} resumes missing core role terminology.",
            fix=ats_finding_fix,
            retest=retest_resume,
        ))
    if not has_clean_layout and not has_narrow_margins:
        fixes.append("Improve visual hierarchy with clear section dividers, consistent font sizes, and uncluttered margins.")
        findings.append(ReviewFinding(
            path="resume:layout" if layout_geometry else "uninspected",
            quoted_passage=None,
            evidence=(
                f"unusual_chars={unusual_character_count}, standard_headings_matched={section_matches}/4."
                if layout_geometry
                else f"unusual_chars={unusual_character_count}, standard_headings_matched={section_matches}/4; layout_geometry was not supplied."
            ),
            why_it_matters=f"Poor visual hierarchy makes key {role_label} achievements harder to scan quickly.",
            fix="Use clear section dividers, consistent typography, and balanced whitespace across sections.",
            retest=retest_resume,
        ))
    for issue in grammar_and_spelling_issues:
        fixes.append(issue)
        findings.append(ReviewFinding(
            path="resume:body",
            quoted_passage=_find_issue_passage(text, issue),
            evidence=issue,
            why_it_matters=f"Spelling and grammar slips reduce credibility for detail-oriented {role_label} roles.",
            fix=issue,
            retest=retest_resume,
        ))

    # Balanced score out of 100
    points = 0
    if is_one_page:
        points += 20
    if is_ats_friendly:
        points += 20
    if uses_action_verbs:
        points += 15
    if not has_language_issues:
        points += 15
    if has_links:
        points += 10
    if has_project_stack:
        points += 10
    if has_ats_keywords:
        points += 10

    if has_generic_summary:
        points = max(0, points - 15)

    final_score = min(100, points)
    # Strictly enforce 60/100 cap if bullet points lack quantifiable metrics
    if not has_metrics:
        final_score = min(final_score, 60)

    _sanitize_quoted_passages(findings, text)
    quoted_advice = _build_quoted_advice(findings)

    return ReviewResult(
        score=final_score,
        page_count=0 if is_pasted_text else page_count,
        is_one_page=is_one_page,
        is_ats_friendly=is_ats_friendly,
        uses_action_verbs=uses_action_verbs,
        has_spelling_or_grammar_issues=has_language_issues,
        has_coding_profile_links=has_links,
        has_project_stack_and_impact=has_project_stack,
        has_clean_visual_layout=has_clean_layout,
        has_quantifiable_metrics=has_metrics,
        has_ats_keywords=has_ats_keywords,
        spelling_grammar_issues=grammar_and_spelling_issues,
        specific_fixes=fixes,
        quoted_advice=quoted_advice,
        findings=findings,
        source="pasted_text" if is_pasted_text else None,
    )


def evaluate_text(
    text: str,
    page_count: int,
    layout_geometry: Optional[dict[str, object]] = None,
    target_role: Optional[str] = None,
    *,
    is_pasted_text: bool = False,
) -> ReviewResult:
    domain = _classify_role_domain(target_role, text)
    is_eng = domain == "engineering"
    role_label = (
        target_role.strip()
        if isinstance(target_role, str) and target_role.strip()
        else _DOMAIN_LABELS[domain]
    )
    static_review = _static_resume_review(
        text,
        page_count,
        layout_geometry=layout_geometry,
        target_role=target_role,
        is_pasted_text=is_pasted_text,
    )
    if get_provider_sequence() == ["static"]:
        return static_review

    if is_eng:
        system_prompt = """You are a Principal Technical Recruiter and Engineering Hiring Manager conducting a strict ATS and resume audit for target_role: {target_role}.
Evaluate the candidate's resume against top-tier engineering standards:
1. QUANTIFIABLE METRICS (MANDATORY CAP AT 60):
   - Bullet points MUST contain quantifiable metrics (e.g., "Increased speed by 20%", "Decreased p99 latency by 35%", "Scaled throughput to 10k RPS").
   - If bullet points lack quantifiable metrics or rely on generic statements (e.g. "Made it faster", "Helped team"), YOU MUST CAP THE SCORE AT 60/100 and set has_quantifiable_metrics=False.
2. ATS KEYWORDS & GENERIC SUMMARIES: Deduct 15-20 points for generic introductory summaries or missing ATS technical keywords. Set has_ats_keywords.
3. PAGE COUNT: Must be exactly one page for early career/students. Cap at 75 if > 1 page (skip page penalty if submitted as pasted plain text with page_count=0).
4. CODING PROFILE LINKS: Explicitly check for verified GitHub, LeetCode, or portfolio URLs. Set has_coding_profile_links.
5. PROJECT STACK & IMPACT: Flag basic CRUD apps without clear architecture, tech stack depth, or deployed links. Set has_project_stack_and_impact.
6. VISUAL LAYOUT & ATS COMPLIANCE: Single-column, no multi-column tables/graphics that break ATS parsers. Set has_clean_visual_layout.
7. SPELLING & GRAMMAR: Zero tolerance for typos in technical terms or grammar slips.
8. QUOTED PASSAGES & TRUTHFUL EDITS: For each finding, copy an exact verbatim excerpt from the resume into quoted_passage (null if missing/uninspected). Never invent facts or metrics; use placeholders like [your real metric] when suggesting edits. Remind candidates re-checking is free.

Provide actionable, high-standard recommendations in specific_fixes, quoted_advice, and findings. Return only the ReviewResult schema."""
    else:
        system_prompt = """You are a Senior Recruiter conducting a fair, role-relevant ATS and resume audit for target_role: {target_role} (domain: {role_domain}).
Never assume software engineering standards, coding profiles, or SWE keywords unless the candidate is applying for software engineering:
1. QUANTIFIABLE METRICS (MANDATORY CAP AT 60):
   - Recognize domain-appropriate and regional metrics including counts (e.g., "450 invoices", "25 candidates"), Indian/international currencies (e.g., "Rs. 1,20,000", "₹50,000", "$12K"), timeframes (e.g., "3 days"), percentages, and multipliers.
   - Only cap the score at 60/100 and set has_quantifiable_metrics=False if bullet points truly lack quantifiable outcomes.
2. ROLE-RELEVANT ATS KEYWORDS & GENERIC SUMMARIES: Check skills and tools relevant to {target_role} (for example Tally/GST/TDS/reconciliation/Excel for accounting & finance; recruitment/onboarding/HRIS/payroll for HR). Never penalize missing React/Docker/LeetCode/GitHub keywords. Deduct for generic cliché summaries. Set has_ats_keywords.
3. PAGE COUNT: Prefer one page for early career/students. Cap at 75 if > 1 page (skip page penalty if submitted as pasted plain text with page_count=0).
4. EXTERNAL LINKS: Check for LinkedIn or relevant portfolio/work-sample URLs in has_coding_profile_links. Do NOT require or penalize missing GitHub or LeetCode URLs.
5. APPLIED EXPERIENCE & IMPACT: Evaluate tools used and real measurable outcomes across Experience, Internships, or Projects in has_project_stack_and_impact. Do NOT ask for code repositories or live app deployments.
6. VISUAL LAYOUT & ATS COMPLIANCE: Single-column, no multi-column tables/graphics that break ATS parsers. Set has_clean_visual_layout.
7. SPELLING & GRAMMAR: Flag genuine spelling, punctuation, and grammar slips.
8. QUOTED PASSAGES & TRUTHFUL EDITS: For each finding, copy an exact verbatim excerpt from the resume into quoted_passage (null if missing/uninspected). Never invent facts, tools, titles, or metrics; use placeholders like [your real metric] when suggesting edits. Remind candidates re-checking is free.

Provide actionable, role-relevant recommendations in specific_fixes, quoted_advice, and findings. Return only the ReviewResult schema."""

    prompt = ChatPromptTemplate.from_messages(
        [
            ("system", system_prompt),
            (
                "human",
                "Target role: {target_role}\nRole domain: {role_domain}\nVerified PDF page_count: {page_count}\nInput source: {source_type}\nLayout geometry: {layout_geometry}\n\nExtracted resume text:\n{resume_text}",
            ),
        ]
    )

    try:
        review = _invoke_structured(
            prompt,
            ReviewResult,
            {
                "target_role": role_label,
                "role_domain": _DOMAIN_LABELS[domain],
                "page_count": page_count,
                "source_type": "pasted_text" if is_pasted_text else "file",
                "resume_text": text,
                "layout_geometry": str(layout_geometry or {}),
            },
        )
    except ReviewBackendError:
        return static_review

    review.page_count = 0 if is_pasted_text else page_count
    review.is_one_page = True if is_pasted_text else (page_count == 1)
    review.source = "pasted_text" if is_pasted_text else review.source
    if not is_pasted_text:
        page_fix = f"Resume is {page_count} pages instead of 1."
        if not review.is_one_page and page_fix not in review.specific_fixes:
            review.specific_fixes.insert(0, page_fix)
        if not review.is_one_page:
            review.score = min(review.score, 75)

    if layout_geometry:
        if layout_geometry.get("has_narrow_margins"):
            review.has_clean_visual_layout = False
            margin_fix = "Layout Geometry: Document margins are too narrow (<0.25in / 18pt), risking text clipping and parser rejection. Maintain standard 0.5in–1.0in margins."
            if margin_fix not in review.specific_fixes:
                review.specific_fixes.append(margin_fix)
        if layout_geometry.get("is_multi_column"):
            review.is_ats_friendly = False
            col_fix = "Layout Geometry: Multi-column structure detected. ATS parsers read horizontally across columns, corrupting experience timelines. Convert to a single-column layout."
            if col_fix not in review.specific_fixes:
                review.specific_fixes.append(col_fix)

    if not is_eng and static_review.has_quantifiable_metrics and not review.has_quantifiable_metrics:
        review.has_quantifiable_metrics = True

    # Strictly enforce 60/100 cap if bullet points lack quantifiable metrics
    if not review.has_quantifiable_metrics:
        review.score = min(review.score, 60)
        cap_msg = (
            "[Score Capped at 60/100] Bullet points lack quantifiable metrics. Quantify engineering achievements with concrete numbers and percentages."
            if is_eng
            else "[Score Capped at 60/100] Bullet points lack quantifiable metrics. Add your real measurable outcomes without inventing numbers (e.g., count, ₹/$, %, or time saved)."
        )
        if not any("score capped at 60/100" in f.lower() for f in review.specific_fixes):
            review.specific_fixes.insert(0, cap_msg)

    # Merge deterministic grammar and spelling verification
    deterministic_grammar = _check_grammar_and_style(text)
    if deterministic_grammar:
        review.has_spelling_or_grammar_issues = True
        for issue in deterministic_grammar:
            if issue not in review.spelling_grammar_issues:
                review.spelling_grammar_issues.append(issue)
            if issue not in review.specific_fixes:
                review.specific_fixes.append(issue)

    if not review.findings:
        if static_review.findings:
            review.findings = list(static_review.findings)
        else:
            review.findings = [
                _finding_for_legacy_fix(
                    fix,
                    default_path="resume:body",
                    target_role=role_label,
                    retest="Update your resume file or pasted text and re-run review (free — never uses interview credits).",
                )
                for fix in review.specific_fixes
                if not fix.startswith("[Heuristic Check]")
            ]
    _sanitize_quoted_passages(review.findings, text)
    if not review.quoted_advice:
        review.quoted_advice = _build_quoted_advice(review.findings)

    return review


def _build_github_findings_and_fixes(
    github_data: Mapping[str, object],
    repositories: list[object],
    *,
    target_role: Optional[str],
    has_tests_any: bool,
    has_ci_any: bool,
    has_diagram_any: bool,
    has_manifest_any: bool,
    has_readme_any: bool,
    has_pinned: bool,
    has_recent: bool,
) -> tuple[list[ReviewFinding], list[str], bool]:
    role_label = _normalize_target_role(target_role)
    non_code = _is_non_code_portfolio(repositories, target_role=target_role)
    username = str(github_data.get("username") or "profile").strip()
    profile_path = f"github.com/{username}"
    retest_gh = f"Push changes to GitHub and re-run GET /review/github/{username} (or click Re-Evaluate Profile)."
    findings: list[ReviewFinding] = []
    fixes: list[str] = [
        "[Heuristic Check] Deterministic repository inspection used (LLM provider offline)."
    ]
    has_secrets = bool(github_data.get("has_committed_secrets"))

    dict_repos = [r for r in repositories if isinstance(r, dict)]
    readme_uninspected_repos: list[tuple[str, str]] = []
    structure_uninspected_repos: list[tuple[str, str]] = []
    test_uninspected_repos: list[tuple[str, str]] = []
    ci_uninspected_repos: list[tuple[str, str]] = []
    diagram_uninspected_repos: list[tuple[str, str]] = []
    primary_repo_name = str(dict_repos[0].get("name") or "repository") if dict_repos else "repository"
    primary_structure = (
        dict_repos[0].get("structure", {})
        if dict_repos and isinstance(dict_repos[0].get("structure"), dict)
        else {}
    )

    def _repo_status(repo_obj: dict[str, object], key: str) -> str | None:
        raw = repo_obj.get(key)
        if isinstance(raw, str):
            return raw
        struct = repo_obj.get("structure")
        if isinstance(struct, dict) and isinstance(struct.get(key), str):
            return str(struct.get(key))
        return None

    for repo in dict_repos:
        repo_name = str(repo.get("name") or "repository")
        structure = repo.get("structure", {}) if isinstance(repo.get("structure"), dict) else {}
        top_files = _summarize_entries(structure.get("top_level_files"))
        top_dirs = _summarize_entries(structure.get("top_level_directories"))

        if repo.get("is_empty") or repo.get("repo_status") == "empty":
            findings.append(ReviewFinding(
                path=f"{repo_name}/",
                evidence=f"{repo_name} is an empty Git repository (HTTP 409; no files to inspect).",
                why_it_matters=f"Empty repositories do not provide verifiable work samples for {role_label} reviews.",
                fix=f"Push project code, README.md, tests, and CI config to {repo_name}/ (or remove it from your showcase).",
                retest=retest_gh,
            ))
            continue

        readme_err = _repo_inspection_error(repo, "README check failed")
        if readme_err:
            readme_uninspected_repos.append((repo_name, readme_err))
            diagram_uninspected_repos.append((repo_name, readme_err))
            findings.append(ReviewFinding(
                path="uninspected",
                evidence=f"{repo_name}/README.md could not be fetched ({readme_err}).",
                why_it_matters=f"Documentation checks for {role_label} review could not verify {repo_name}/README.md.",
                fix=f"Confirm {repo_name} is accessible via GitHub API and retry after transient errors clear.",
                retest=retest_gh,
            ))
        elif _repo_status(repo, "diagram_status") == "uninspected":
            diagram_uninspected_repos.append((repo_name, f"{repo_name} README diagram check was uninspected"))

        struct_err = _repo_inspection_error(repo, "Structure check failed")
        if struct_err:
            structure_uninspected_repos.append((repo_name, struct_err))
            test_uninspected_repos.append((repo_name, struct_err))
            ci_uninspected_repos.append((repo_name, struct_err))
            findings.append(ReviewFinding(
                path="uninspected",
                evidence=f"{repo_name}/ directory structure could not be fetched ({struct_err}).",
                why_it_matters=f"File-level checks for {role_label} review could not run on {repo_name}.",
                fix=f"Verify repository visibility and GitHub API quota, then re-run inspection for {repo_name}.",
                retest=retest_gh,
            ))

        test_err = _repo_inspection_error(repo, "Test check failed")
        if test_err:
            test_uninspected_repos.append((repo_name, test_err))
            findings.append(ReviewFinding(
                path="uninspected",
                evidence=f"{repo_name} nested test inspection failed ({test_err}).",
                why_it_matters=f"Automated test verification for {role_label} review could not complete on {repo_name}.",
                fix=f"Confirm {repo_name} contents are accessible via GitHub API and retry inspection.",
                retest=retest_gh,
            ))
        elif not struct_err and _repo_status(repo, "tests_status") == "uninspected":
            test_uninspected_repos.append((repo_name, f"{repo_name} test inspection was uninspected"))

        ci_err = _repo_inspection_error(repo, "CI check failed")
        if ci_err:
            ci_uninspected_repos.append((repo_name, ci_err))
            findings.append(ReviewFinding(
                path="uninspected",
                evidence=f"{repo_name} CI workflow inspection failed ({ci_err}).",
                why_it_matters=f"CI/CD verification for {role_label} review could not complete on {repo_name}.",
                fix=f"Confirm {repo_name}/.github/workflows is accessible via GitHub API and retry inspection.",
                retest=retest_gh,
            ))
        elif not struct_err and _repo_status(repo, "ci_status") == "uninspected":
            ci_uninspected_repos.append((repo_name, f"{repo_name} CI inspection was uninspected"))

        commit_err = _repo_inspection_error(repo, "Commit check failed")
        if commit_err:
            findings.append(ReviewFinding(
                path="uninspected",
                evidence=f"{repo_name} commit history could not be fetched ({commit_err}).",
                why_it_matters=f"Personal authorship and commit-history checks for {role_label} review could not run on {repo_name}.",
                fix=f"Verify GitHub API access/quota for {repo_name} commits and retry inspection.",
                retest=retest_gh,
            ))
        elif (
            repo.get("personal_contribution_status") == "missing"
            and int(repo.get("commits_inspected", 0) or 0) > 0
        ):
            inspected_count = int(repo.get("commits_inspected", 0) or 0)
            fork_prefix = f"{repo_name} is a fork and " if repo.get("is_fork") else ""
            findings.append(ReviewFinding(
                path=f"{repo_name}/",
                evidence=f"{fork_prefix}0 of {inspected_count} inspected recent commits in {repo_name} had author.login matching {username}.",
                why_it_matters=f"Verified personal contributions help {role_label} reviewers confirm hands-on ownership of {repo_name}.",
                fix=f"Link your git email to GitHub and showcase repositories where your commits carry author.login={username}.",
                retest=retest_gh,
            ))

        if repo.get("demo_url_status") == "invalid":
            findings.append(ReviewFinding(
                path=f"{repo_name}/",
                evidence=f"Repository homepage for {repo_name} is not a valid http/https URL.",
                why_it_matters=f"A valid live demo URL lets {role_label} reviewers try {repo_name} directly.",
                fix=f"Update the Website/Homepage field on {repo_name} to a valid https:// URL.",
                retest=retest_gh,
            ))

        if repo.get("has_committed_secrets"):
            has_secrets = True
            secret_evidence = repo.get("detected_secrets")
            secret_detail = (
                "; ".join(str(s) for s in secret_evidence)
                if isinstance(secret_evidence, list) and secret_evidence
                else "Sensitive file or credential pattern matched"
            )
            secret_path = f"{repo_name}/README.md" if "README" in secret_detail else f"{repo_name}/"
            fix_msg = f"CRITICAL: Committed secrets detected in repo '{repo_name}'. Rotate keys and purge from git history immediately."
            fixes.append(fix_msg)
            findings.append(ReviewFinding(
                path=secret_path,
                evidence=secret_detail,
                why_it_matters=f"Exposed credentials are an immediate security risk and disqualification signal in {role_label} reviews.",
                fix=f"Revoke/rotate the exposed credential, remove it from {secret_path}, add secrets to .gitignore, and scrub history if committed.",
                retest=f"After rotating keys and pushing cleanup, run {retest_gh}",
            ))

        history_secrets = repo.get("history_secrets")
        if isinstance(history_secrets, list) and history_secrets:
            has_secrets = True
            history_detail = "; ".join(str(s) for s in history_secrets[:3])
            fix_msg = f"CRITICAL: Leaked credentials found in git commit history of '{repo_name}'. Scrub history immediately using git-filter-repo."
            fixes.append(fix_msg)
            findings.append(ReviewFinding(
                path=f"{repo_name} (git history)",
                evidence=history_detail,
                why_it_matters=f"Secrets left in commit history stay retrievable by anyone cloning {repo_name}.",
                fix=f"Rotate exposed tokens, scrub history with git-filter-repo on {repo_name}, and force-push cleaned branches.",
                retest=retest_gh,
            ))

        if repo.get("has_readme") and not repo.get("has_setup_instructions"):
            readme_fix = (
                f"README in '{repo_name}' lacks clear usage or walkthrough instructions."
                if non_code
                else f"README in '{repo_name}' lacks explicit setup/installation instructions (e.g. 'pnpm install', 'docker compose up')."
            )
            fixes.append(readme_fix)
            findings.append(ReviewFinding(
                path=f"{repo_name}/README.md",
                evidence=(
                    f"Inspected README.md ({int(repo.get('readme_length', 0) or 0)} chars); "
                    "no setup/getting-started heading or runnable command matched."
                ),
                why_it_matters=(
                    f"{role_label} reviewers need clear context and navigation to evaluate deliverables inside {repo_name}."
                    if non_code
                    else f"{role_label} reviewers need reproducible local run steps to verify {repo_name}."
                ),
                fix=(
                    f"Add a 'How to Review' or 'Getting Started' section to {repo_name}/README.md linking key deliverables."
                    if non_code
                    else f"Add a Setup/Installation section to {repo_name}/README.md with exact install, env, and run commands."
                ),
                retest=retest_gh,
            ))

        readability_comments = repo.get("code_readability_comments")
        if not non_code and isinstance(readability_comments, list):
            for comment in readability_comments:
                if isinstance(comment, str) and "Clean" not in comment and "inferred" not in comment:
                    fixes.append(f"Repository '{repo_name}': {comment}")
                    analyzed_count = int(repo.get("source_files_analyzed", 0) or 0)
                    findings.append(ReviewFinding(
                        path=f"{repo_name}/src" if structure.get("has_source_directory") else f"{repo_name}/",
                        evidence=f"{comment} (source_files_analyzed={analyzed_count}; top_level_files={top_files}).",
                        why_it_matters=f"Readable, documented code helps {role_label} reviewers assess maintainability rapidly.",
                        fix=f"Wrap lines >120 chars, add concise module/function docstrings, and keep core files modular inside {repo_name}.",
                        retest=retest_gh,
                    ))

        days_since_push = repo.get("days_since_push")
        if not has_recent and days_since_push is None:
            findings.append(ReviewFinding(
                path="uninspected",
                evidence=f"Commit timestamp (pushed_at) was missing for {repo_name}; activity recency could not be verified.",
                why_it_matters=f"Activity recency helps {role_label} screeners confirm active ownership.",
                fix=f"Verify {repo_name} has commit metadata on GitHub and retry inspection.",
                retest=retest_gh,
            ))

        if not has_readme_any and not repo.get("has_readme") and not readme_err and not repo.get("is_empty") and repo.get("repo_status") != "empty":
            findings.append(ReviewFinding(
                path=f"{repo_name}/README.md",
                evidence=f"README.md missing at repository root of {repo_name} (top_level_files={top_files}).",
                why_it_matters=f"Without a README, {role_label} reviewers cannot understand the problem, outcome, or contents of {repo_name}.",
                fix=(
                    f"Create {repo_name}/README.md summarizing the goal, target audience, process, deliverables, and measurable outcome."
                    if non_code
                    else f"Create {repo_name}/README.md (>150 chars) covering purpose, architecture, setup commands, and demo links."
                ),
                retest=retest_gh,
            ))

    if non_code:
        if not has_diagram_any:
            all_diagrams_uninspected = bool(dict_repos) and len(diagram_uninspected_repos) == len(dict_repos)
            target_path = "uninspected" if all_diagrams_uninspected else f"{primary_repo_name}/README.md"
            evidence = (
                f"README diagram check could not complete for all inspected repos ({diagram_uninspected_repos[0][1]})."
                if target_path == "uninspected"
                else f"No visual diagram, flowchart, or mermaid block matched in {primary_repo_name}/README.md."
            )
            fix_text = (
                f"Retry README diagram inspection for {primary_repo_name} once GitHub API access succeeds."
                if all_diagrams_uninspected
                else f"Add a visual process diagram, user-flow image, or Mermaid flowchart to {primary_repo_name}/README.md illustrating your workflow."
            )
            fixes.insert(0, fix_text)
            findings.append(ReviewFinding(
                path=target_path,
                evidence=evidence,
                why_it_matters=f"Visual diagrams communicate problem framing and outcomes clearly for {role_label} portfolios.",
                fix=fix_text,
                retest=retest_gh,
            ))
    else:
        if not (has_tests_any and has_ci_any and has_diagram_any):
            if not has_tests_any:
                if test_uninspected_repos and len(test_uninspected_repos) == len(dict_repos):
                    test_path = "uninspected"
                    test_ev = f"Automated test check could not be completed ({test_uninspected_repos[0][1]})."
                    test_fix = f"[Score Capped at 50/100] Automated tests could not be inspected in {primary_repo_name}/. Verify GitHub API access and re-run inspection."
                    test_finding_fix = f"Verify repository contents are accessible for {primary_repo_name}/ and re-run inspection."
                else:
                    test_path = f"{primary_repo_name}/"
                    test_ev = (
                        f"No test directory (tests/, test/, spec/, __tests__) or test file found in {primary_repo_name}/ "
                        f"(dirs={_summarize_entries(primary_structure.get('top_level_directories'))}; "
                        f"files={_summarize_entries(primary_structure.get('top_level_files'))})."
                    )
                    test_fix = f"[Score Capped at 50/100] Missing automated unit/integration tests in inspected repositories (e.g., {primary_repo_name}/). Add a tests/ directory with automated checks (e.g., pytest, vitest, or jest)."
                    test_finding_fix = f"Add automated unit or integration tests under {primary_repo_name}/tests/ covering core business logic and error cases."
                fixes.insert(0, test_fix)
                findings.append(ReviewFinding(
                    path=test_path,
                    evidence=test_ev,
                    why_it_matters=f"For {role_label} roles, automated tests prove changes are verifiable and regressions are caught before shipping.",
                    fix=test_finding_fix,
                    retest=f"Run the test suite locally, push to GitHub, and re-run {retest_gh}",
                ))
            if not has_ci_any:
                if ci_uninspected_repos and len(ci_uninspected_repos) == len(dict_repos):
                    ci_path = "uninspected"
                    ci_ev = f"CI/CD workflow check could not be completed ({ci_uninspected_repos[0][1]})."
                    ci_fix = f"[Score Capped at 50/100] CI/CD workflows could not be inspected in {primary_repo_name}/.github/workflows. Verify GitHub API access and re-run inspection."
                    ci_finding_fix = f"Verify {primary_repo_name}/.github/workflows is accessible and re-run inspection."
                else:
                    ci_path = f"{primary_repo_name}/.github/workflows"
                    ci_ev = (
                        f"No workflow YAML under .github/workflows or .circleci/config.yml (or standard CI config) found in {primary_repo_name}/ "
                        f"(dirs={_summarize_entries(primary_structure.get('top_level_directories'))})."
                    )
                    ci_fix = f"[Score Capped at 50/100] Missing CI/CD workflow in {primary_repo_name}/.github/workflows. Add a workflow running linting and tests on push."
                    ci_finding_fix = f"Add {primary_repo_name}/.github/workflows/ci.yml to run install, lint, typecheck, and tests on push and PR."
                fixes.insert(0, ci_fix)
                findings.append(ReviewFinding(
                    path=ci_path,
                    evidence=ci_ev,
                    why_it_matters=f"{role_label} teams expect automated CI checks so pull requests cannot merge broken builds.",
                    fix=ci_finding_fix,
                    retest=f"Push the workflow, confirm a green Actions run on GitHub, and re-run {retest_gh}",
                ))
            if not has_diagram_any:
                if diagram_uninspected_repos and len(diagram_uninspected_repos) == len(dict_repos):
                    diag_path = "uninspected"
                    diag_ev = f"README diagram check could not be completed ({diagram_uninspected_repos[0][1]})."
                    diag_fix = f"[Score Capped at 50/100] Architecture diagram could not be inspected in {primary_repo_name}/README.md. Verify GitHub API access and re-run inspection."
                    diag_finding_fix = f"Confirm {primary_repo_name}/README.md is accessible and re-run inspection."
                else:
                    diag_path = f"{primary_repo_name}/README.md"
                    diag_ev = f"No Mermaid block, PlantUML block, or architecture/diagram image matched in {primary_repo_name}/README.md."
                    diag_fix = f"[Score Capped at 50/100] {primary_repo_name}/README.md lacks an architecture diagram. Add a Mermaid or visual diagram showing system components and data flow."
                    diag_finding_fix = f"Add a Mermaid flowchart or diagram image inside {primary_repo_name}/README.md showing inputs, core services, and storage."
                fixes.insert(0, diag_fix)
                findings.append(ReviewFinding(
                    path=diag_path,
                    evidence=diag_ev,
                    why_it_matters=f"Architecture diagrams help {role_label} interviewers grasp component boundaries and trade-offs quickly.",
                    fix=diag_finding_fix,
                    retest=retest_gh,
                ))

        if not has_manifest_any:
            manifest_path = "uninspected" if (structure_uninspected_repos and len(structure_uninspected_repos) == len(dict_repos)) else f"{primary_repo_name}/"
            manifest_ev = (
                f"Directory structure could not be read ({structure_uninspected_repos[0][1]})."
                if manifest_path == "uninspected"
                else f"No dependency manifest (package.json, pyproject.toml, requirements.txt, go.mod, Cargo.toml, pom.xml) found in {primary_repo_name}/ (files={_summarize_entries(primary_structure.get('top_level_files'))})."
            )
            manifest_fix = f"Include a standard dependency manifest (package.json, requirements.txt, or pyproject.toml) in {primary_repo_name}/."
            fixes.append(manifest_fix)
            findings.append(ReviewFinding(
                path=manifest_path,
                evidence=manifest_ev,
                why_it_matters=f"Without a manifest, {role_label} reviewers cannot install dependencies or reproduce builds.",
                fix=manifest_fix,
                retest=retest_gh,
            ))

    if not has_pinned:
        pin_fix = f"Pin your top 2-3 flagship repositories on {profile_path}."
        fixes.append("Pin your top 2-3 flagship repositories to your GitHub profile overview.")
        findings.append(ReviewFinding(
            path=profile_path,
            evidence=f"0 pinned repositories detected among {len(dict_repos)} inspected repo(s) (requires pinned GraphQL item or 'pinned' topic).",
            why_it_matters=f"Pinned repositories direct {role_label} screeners immediately to your strongest work instead of older forks or sandboxes.",
            fix=pin_fix,
            retest=retest_gh,
        ))

    if not has_recent:
        days_values = [
            int(r["days_since_push"])
            for r in dict_repos
            if isinstance(r.get("days_since_push"), int)
        ]
        recent_ev = (
            f"Most recent push across inspected repositories was {min(days_values)} days ago (threshold: <=90 days)."
            if days_values
            else "No repository push within the last 90 days was confirmed."
        )
        fixes.append("No commits detected in the last 90 days. Maintain regular commit activity on your projects.")
        findings.append(ReviewFinding(
            path=primary_repo_name if days_values else "uninspected",
            evidence=recent_ev,
            why_it_matters=f"Recent updates demonstrate active iteration and ownership relevant to {role_label} hiring.",
            fix=f"Ship meaningful updates (docs, fixes, improvements) to your flagship repository ({primary_repo_name}) and push commits.",
            retest=retest_gh,
        ))

    if not has_readme_any and not any(f.path.endswith("/README.md") for f in findings):
        fixes.append("Add detailed README files (>150 characters) explaining architecture, setup, and demo links.")
        findings.append(ReviewFinding(
            path=f"{primary_repo_name}/README.md",
            evidence=f"No README exceeding 150 characters found across {len(dict_repos)} inspected repository(ies).",
            why_it_matters=f"Detailed READMEs let {role_label} reviewers evaluate impact without cloning the entire repo.",
            fix=f"Expand {primary_repo_name}/README.md above 150 characters with goals, workflow/architecture, and links.",
            retest=retest_gh,
        ))

    return findings, fixes, has_secrets


def evaluate_github(
    github_data: Mapping[str, object],
    target_role: Optional[str] = None,
) -> GithubReview:
    role_label = _normalize_target_role(target_role)
    raw_fetched_at = github_data.get("fetched_at")
    fetched_at = raw_fetched_at if isinstance(raw_fetched_at, str) and raw_fetched_at else None
    cache_hit = bool(github_data.get("cache_hit", False))
    repositories_raw = github_data.get("repositories", [])
    repositories = repositories_raw if isinstance(repositories_raw, list) else []
    non_code = _is_non_code_portfolio(repositories, target_role=target_role)
    username = str(github_data.get("username") or "profile").strip()
    retest_gh = f"Push changes to GitHub and re-run GET /review/github/{username} (or click Re-Evaluate Profile)."

    if not repositories and bool(github_data.get("rate_limited")):
        raise ReviewBackendError(str(github_data.get("reason") or "GitHub API rate limit exceeded."))

    prompt = ChatPromptTemplate.from_messages(
        [
            (
                "system",
                """You are conducting a ruthless GitHub portfolio audit tailored to the candidate's target_role: {target_role}.
For engineering roles:
1. MANDATORY 50/100 SCORE CAP if repositories lack automated tests (has_unit_tests), CI/CD workflows under .github/workflows (has_ci_cd), OR README architecture diagrams (has_architecture_diagrams).
2. Check pinned flagship repositories (has_pinned_repos), activity within 90 days (has_recent_commit_activity), committed secrets (has_committed_secrets), and code quality (code_quality_score 0-100).
For non-engineering roles or non-code portfolios, do NOT give software-testing/CI boilerplate; focus on clarity, documentation, visual workflows, deliverables, and outcomes.
Populate findings with structured objects containing path (exact inspected file/repo path, or 'uninspected' when not checked), evidence (concrete observation or reason uninspected), why_it_matters (tailored to target_role), fix (specific correction), and retest (how to verify).
Return only the GithubReview schema.""",
            ),
            ("human", "{github_data}"),
        ]
    )
    try:
        review = _invoke_structured(
            prompt,
            GithubReview,
            {"github_data": str(dict(github_data)), "target_role": role_label},
        )
        if not non_code and not (review.has_unit_tests and review.has_ci_cd and review.has_architecture_diagrams):
            review.score = min(review.score, 50)
            if not any("capped at 50" in f.lower() for f in review.specific_fixes):
                review.specific_fixes.insert(
                    0,
                    "[Score Capped at 50/100] Repositories lack automated tests, CI/CD workflows (.github/workflows), or README architecture diagrams.",
                )
        if not review.findings:
            fallback_findings, _, _ = _build_github_findings_and_fixes(
                github_data,
                repositories,
                target_role=target_role,
                has_tests_any=review.has_unit_tests,
                has_ci_any=review.has_ci_cd,
                has_diagram_any=review.has_architecture_diagrams,
                has_manifest_any=True,
                has_readme_any=True,
                has_pinned=review.has_pinned_repos,
                has_recent=review.has_recent_commit_activity,
            )
            review.findings = fallback_findings or [
                _finding_for_legacy_fix(
                    fix,
                    default_path=f"github.com/{username}",
                    target_role=role_label,
                    retest=retest_gh,
                )
                for fix in review.specific_fixes
                if not fix.startswith("[Heuristic Check]")
            ]
        review.fetched_at = fetched_at
        review.cache_hit = cache_hit
        return review
    except ReviewBackendError:
        if not repositories:
            reason = str(github_data.get("reason") or "").strip()
            empty_path = "uninspected" if reason else f"github.com/{username}"
            empty_evidence = (
                f"GitHub repositories could not be inspected: {reason}"
                if reason
                else f"0 public repositories returned for github.com/{username}."
            )
            empty_fix = (
                f"Resolve the inspection issue ({reason}) and retry."
                if reason
                else (
                    f"Publish portfolio case studies or documentation repositories under github.com/{username} with clear READMEs and outcomes."
                    if non_code
                    else f"[Score Capped at 50/100] No public repositories found on github.com/{username}. Publish repositories with READMEs, automated tests, CI/CD workflows, and dependency manifests."
                )
            )
            return GithubReview(
                score=0,
                has_pinned_repos=False,
                has_recent_commit_activity=False,
                has_committed_secrets=False,
                has_unit_tests=False,
                has_ci_cd=False,
                has_architecture_diagrams=False,
                code_quality_score=0,
                specific_fixes=[empty_fix],
                findings=[
                    ReviewFinding(
                        path=empty_path,
                        evidence=empty_evidence,
                        why_it_matters=f"{role_label} reviewers cannot verify real work samples without accessible public artifacts.",
                        fix=empty_fix,
                        retest=retest_gh,
                    )
                ],
                fetched_at=fetched_at,
                cache_hit=cache_hit,
            )

        repo_scores: list[float] = []
        has_tests_any = False
        has_ci_any = False
        has_diagram_any = False
        has_manifest_any = False
        has_readme_any = False
        has_pinned = bool(github_data.get("has_pinned_repos"))
        has_recent = bool(github_data.get("has_recent_commit_activity"))

        for repo in repositories:
            if not isinstance(repo, dict):
                continue
            if repo.get("is_empty") or repo.get("repo_status") == "empty":
                continue
            r_score = 15.0
            structure = repo.get("structure", {}) if isinstance(repo.get("structure"), dict) else {}
            if repo.get("has_readme") and int(repo.get("readme_length", 0) or 0) > 150:
                r_score += 20.0
                has_readme_any = True
            if structure.get("has_source_directory") or structure.get("has_dependency_manifest"):
                r_score += 20.0
                has_manifest_any = True
            if structure.get("has_tests") or repo.get("has_unit_tests"):
                r_score += 15.0
                has_tests_any = True
            if structure.get("has_ci_workflow") or repo.get("has_ci_cd"):
                r_score += 15.0
                has_ci_any = True
            if structure.get("has_architecture_diagram") or repo.get("has_architecture_diagram"):
                r_score += 15.0
                has_diagram_any = True
            if repo.get("description"):
                r_score += 5.0
            is_unmodified_fork = (
                bool(repo.get("is_fork"))
                and repo.get("personal_contribution_status") == "missing"
                and int(repo.get("commits_inspected", 0) or 0) > 0
            )
            if not is_unmodified_fork:
                repo_scores.append(min(100.0, r_score))

        findings, fixes, has_secrets = _build_github_findings_and_fixes(
            github_data,
            repositories,
            target_role=target_role,
            has_tests_any=has_tests_any,
            has_ci_any=has_ci_any,
            has_diagram_any=has_diagram_any,
            has_manifest_any=has_manifest_any,
            has_readme_any=has_readme_any,
            has_pinned=has_pinned,
            has_recent=has_recent,
        )

        avg_score = round(sum(repo_scores) / len(repo_scores)) if repo_scores else 0
        if has_secrets:
            avg_score = max(0, avg_score - 40)

        # For engineering code portfolios, strictly cap at 50/100 when tests, CI/CD, or diagrams are missing.
        if not non_code and not (has_tests_any and has_ci_any and has_diagram_any):
            avg_score = min(avg_score, 50)

        quality_score = int(github_data.get("average_code_quality_score") or 0)

        return GithubReview(
            score=avg_score,
            has_pinned_repos=has_pinned,
            has_recent_commit_activity=has_recent,
            has_committed_secrets=has_secrets,
            has_unit_tests=has_tests_any,
            has_ci_cd=has_ci_any,
            has_architecture_diagrams=has_diagram_any,
            code_quality_score=quality_score,
            specific_fixes=fixes,
            findings=findings,
            fetched_at=fetched_at,
            cache_hit=cache_hit,
        )


def evaluate_linkedin_text(
    text: str,
    resume_context: Optional[str] = None,
    target_role: Optional[str] = None,
) -> LinkedInReviewResult:
    domain = _classify_role_domain(target_role, f"{text}\n{resume_context or ''}")
    is_eng = domain == "engineering"
    explicit_role = target_role.strip() if isinstance(target_role, str) and target_role.strip() else None
    role_label = explicit_role or _DOMAIN_LABELS[domain]
    rewrite_role = explicit_role or ("Software Engineer" if is_eng else "[Your Target Role]")
    normalized = text.lower()
    has_photo_hint = bool(re.search(r"\b(photo|picture|headshot|avatar|image|profile photo)\b", normalized))
    has_custom_url = bool(re.search(r"linkedin\.com/in/[a-zA-Z0-9_-]{3,}", normalized)) and not bool(re.search(r"-[0-9a-f]{8,}\b", normalized))
    has_engagement = bool(re.search(r"\b(recommendation|endorsed|post|article|activity|featured|network|mentoring|volunteer|community)\b", normalized))
    retest_li = "Update your LinkedIn PDF or pasted text and re-run review (free — never uses interview credits)."

    prompt = ChatPromptTemplate.from_messages(
        [
            (
                "system",
                """You are a Senior Recruiter and LinkedIn optimization expert evaluating profiles for target_role: {target_role} (domain: {role_domain}).
Never assume software engineering, coding skills, or fake metrics unless explicitly present in the candidate's text:
1. CUSTOM VANITY URL (MANDATORY): Must use a customized LinkedIn URL (e.g., linkedin.com/in/alex-morgan instead of default random numbers linkedin.com/in/alex-12849182/). Set has_custom_url.
2. KEYWORD-RICH HEADLINE: The headline should state the candidate's actual target role and real domain skills/tools (never suggest SWE stacks for non-tech candidates), not generic student titles ("Student at XYZ University").
3. DETAILED EXPERIENCE: Role sections should detail concrete achievements relevant to {target_role} with real quantified impact (including counts, INR/USD currencies, or timeframes).
4. RESUME COPY-PASTE & NETWORK ENGAGEMENT (MANDATORY CAP AT 70):
   - If the profile is merely a copy-paste of the resume without network engagement markers (such as peer recommendations, featured work/posts, or community activity), YOU MUST CAP THE SCORE AT 70/100. Set is_copy_paste_of_resume=True and has_engagement_markers=False.
5. READY-TO-PASTE REWRITES:
   - Output exact, truthful rewrite templates grounded strictly in the candidate's actual text and target_role (never invent roles, tech stacks, or fake metrics like latency/active sessions; use [your real metric] placeholders where numbers are missing):
     * "Ready-to-Paste Headline: <headline tailored to the candidate's actual target role and skills>"
     * "Ready-to-Paste About Section: <1-2 paragraph summary grounded in actual experience and [your real metric] placeholders>"
     * "Ready-to-Paste Experience Bullet: <rewritten bullet with strong action verb and [your real metric] placeholder>"
6. QUOTED PASSAGES: Copy exact verbatim excerpts from linkedin_text into finding.quoted_passage (null if missing/uninspected).

Return only the LinkedInReviewResult schema.""",
            ),
            (
                "human",
                "Target Role: {target_role}\nRole Domain: {role_domain}\nResume Context (for alignment):\n{resume_context}\n\nLinkedIn Export Text:\n{linkedin_text}",
            ),
        ]
    )

    try:
        review = _invoke_structured(
            prompt,
            LinkedInReviewResult,
            {
                "target_role": role_label,
                "role_domain": _DOMAIN_LABELS[domain],
                "linkedin_text": text,
                "resume_context": resume_context or "No explicit resume supplied for cross-check.",
            },
        )
        if review.is_copy_paste_of_resume or not review.has_engagement_markers:
            review.score = min(review.score, 70)
            engagement_tip = (
                "share technical posts"
                if is_eng
                else "share role-relevant posts or work highlights"
            )
            if not any("capped at 70" in f.lower() for f in review.specific_fixes):
                review.specific_fixes.insert(0, f"[Score Capped at 70/100] Profile is a direct copy-paste of the resume without network engagement markers. Request peer recommendations and {engagement_tip} to exceed 70.")
        if not review.findings:
            review.findings = [
                _finding_for_legacy_fix(
                    fix,
                    default_path="linkedin:profile",
                    target_role=role_label,
                    retest=retest_li,
                )
                for fix in review.specific_fixes
            ]
        _sanitize_quoted_passages(review.findings, text)
        return review
    except ReviewBackendError:
        fixes: list[str] = []
        findings: list[ReviewFinding] = []
        if len(normalized.strip()) < 120:
            sparse_fix = "Profile text is too sparse. Populate headline, detailed experience, and skills sections."
            return LinkedInReviewResult(
                score=0,
                has_complete_profile=False,
                skills_relevant=False,
                has_photo=False,
                has_custom_url=False,
                has_engagement_markers=False,
                is_copy_paste_of_resume=False,
                aligned_with_resume=True,
                suggested_rewrites=[
                    f"Ready-to-Paste Headline: {rewrite_role} | [Your top 2-3 verified skills/tools] | [Your focus area]",
                    f"Ready-to-Paste About Section: {rewrite_role} focused on [your core responsibilities and actual tools]. Recent highlight: [describe 1 real experience or project and your actual outcome — do not invent metrics].",
                ],
                specific_fixes=[sparse_fix],
                findings=[
                    ReviewFinding(
                        path="uninspected",
                        evidence=f"Extracted LinkedIn text was only {len(normalized.strip())} chars (<120 char minimum); sections could not be evaluated.",
                        why_it_matters=f"Incomplete profile exports hide {role_label} skills and experience from recruiters.",
                        fix=sparse_fix,
                        retest=retest_li,
                    )
                ],
            )

        has_about = bool(re.search(r"about[:\s\n\r]+.{20,}", normalized, re.DOTALL))
        has_headline = "headline" in normalized or any(
            term in normalized
            for term in (
                "engineer", "developer", "student", "intern", "specialist", "manager",
                "designer", "analyst", "accountant", "accounts", "auditor", "executive",
                "associate", "coordinator", "assistant", "officer", "recruiter",
                "consultant", "advisor", "commerce", "b.com", "bcom", "finance",
                "accounting", "human resources", "marketing", "sales", "operations",
                "teacher", "educator", "writer", "graduate",
            )
        )
        has_skills = "skills" in normalized and bool(re.search(r"skills[:\s\n\r]+.{10,}", normalized, re.DOTALL))
        has_complete = has_about and has_headline

        # Check alignment with resume keywords if provided
        aligned = True
        is_copy_paste = False
        if resume_context:
            res_words = set(re.findall(r"[a-z]{4,}", resume_context.lower()))
            overlap = sum(w in normalized for w in list(res_words)[:30])
            aligned = overlap >= 3
            overlap_ratio = overlap / max(1, len(res_words))
            if (overlap >= 8 or (len(res_words) >= 5 and overlap_ratio >= 0.6)) and not has_engagement:
                is_copy_paste = True

        score = (25 if has_headline else 0) + (25 if has_about else 0) + (20 if has_skills else 0) + (15 if has_photo_hint else 0) + (15 if has_custom_url else 0)

        # Cap at 70/100 if it's just a copy-paste of the resume without network engagement markers
        if is_copy_paste or not has_engagement:
            score = min(score, 70)
            cap_fix = "[Score Capped at 70/100] Profile is a copy-paste of the resume without network engagement markers. Add peer recommendations, featured work, and industry posts to build social proof."
            fixes.append(cap_fix)
            findings.append(ReviewFinding(
                path="linkedin:activity",
                quoted_passage=_extract_verbatim_passage(
                    text,
                    re.compile(r"\b(about|experience|headline)\b", re.IGNORECASE),
                ) or _extract_verbatim_passage(text, prefer_body_line=True),
                evidence=f"is_copy_paste_of_resume={is_copy_paste}, engagement_markers_found={has_engagement}.",
                why_it_matters=f"{role_label} recruiters look for external validation (recommendations, featured work, posts) beyond duplicated resume bullets.",
                fix="Add at least 1-2 featured work items, request a peer/mentor recommendation, and publish a short post summarizing a recent outcome.",
                retest=retest_li,
            ))

        if not has_custom_url:
            url_fix = "Configure a clean LinkedIn vanity URL (e.g., linkedin.com/in/yourname) in Public Profile Settings."
            fixes.append(url_fix)
            findings.append(ReviewFinding(
                path="linkedin:profile_url",
                quoted_passage=_extract_verbatim_passage(
                    text,
                    re.compile(r"linkedin\.com/in/", re.IGNORECASE),
                ),
                evidence="No clean linkedin.com/in/<slug> vanity URL (without trailing random hex suffix) found in profile text.",
                why_it_matters="Clean URLs improve readability and trust on resumes and email signatures.",
                fix=url_fix,
                retest=retest_li,
            ))

        if not has_photo_hint:
            photo_fix = "Upload a professional high-resolution headshot. Profiles with photos receive significantly more recruiter reachouts."
            fixes.append(photo_fix)
            findings.append(ReviewFinding(
                path="uninspected",
                quoted_passage=None,
                evidence="No photo/headshot hint appeared in profile text; images were not visually inspected.",
                why_it_matters=f"Recruiters searching for {role_label} candidates engage far more with profiles that include a clear photo.",
                fix="Confirm a professional headshot is set on your public LinkedIn profile.",
                retest=retest_li,
            ))

        _sanitize_quoted_passages(findings, text)
        if is_eng:
            rewrites = [
                f"Ready-to-Paste Headline: {rewrite_role} | [Your top 2-3 verified tools/skills] | [Your focus area]",
                f"Ready-to-Paste About Section: {rewrite_role} building projects with [your actual tech stack/tools]. Recent highlight: [describe 1 real project and your actual outcome — do not invent metrics].",
                "Ready-to-Paste Experience Bullet: [Strong action verb] [system or feature you actually built] using [your real stack], achieving [your real metric or outcome].",
            ]
        else:
            rewrites = [
                f"Ready-to-Paste Headline: {rewrite_role} | [Your top 2-3 verified skills/tools] | [Your focus area]",
                f"Ready-to-Paste About Section: {rewrite_role} focused on [your core responsibilities and actual tools]. Recent highlight: [describe 1 real experience, internship, or project and your actual outcome — do not invent metrics].",
                "Ready-to-Paste Experience Bullet: [Strong action verb] [process, task, or deliverable you actually handled] using [your actual tools], achieving [your real metric or outcome — e.g., volume, ₹/$, %, or time saved].",
            ]

        return LinkedInReviewResult(
            score=round(score),
            has_complete_profile=has_complete,
            skills_relevant=has_skills,
            has_photo=has_photo_hint,
            has_custom_url=has_custom_url,
            has_engagement_markers=has_engagement,
            is_copy_paste_of_resume=is_copy_paste,
            aligned_with_resume=aligned,
            suggested_rewrites=rewrites,
            specific_fixes=fixes,
            findings=findings,
        )


def extract_projects_from_resume_text(text: str) -> list[dict[str, object]]:
    """
    Parses and extracts candidate project entries directly from resume text.
    Identifies project titles, descriptions, and repository or demo links.
    """
    if not text or not text.strip():
        return []

    projects: list[dict[str, object]] = []

    pattern = re.compile(
        r"(?:^|\n)\s*(?:(?:academic|personal|key|featured|technical|selected)\s+)?projects?\b[:\s]*(.*?)(?=\n\s*(?:(?:work\s+)?experience|employment|education|skills|certifications|achievements|leadership|\Z))",
        re.DOTALL | re.IGNORECASE,
    )
    match = pattern.search(text)
    section_text = match.group(1).strip() if match else text

    blocks = re.split(r"\n\s*\n|\n(?=[A-Z0-9][A-Za-z0-9\s\-–—|]{3,50}(?:\s*\(|\s*\||\s*–|\s*-|\s*:))", section_text)

    for block in blocks:
        lines = [line.strip() for line in block.split("\n") if line.strip()]
        if not lines:
            continue
        first_line = lines[0]
        if re.match(r"^(?:projects?|skills|education|experience|summary|objective)$", first_line.lower()):
            lines = lines[1:]
            if not lines:
                continue
            first_line = lines[0]

        title_parts = re.split(r"[|–—\-(:]", first_line)
        title = title_parts[0].strip()
        clean_title = re.sub(r"^[•\-\*\d\.\)]+\s*", "", title).strip()
        if len(clean_title) < 2 or len(clean_title) > 60:
            continue
        if clean_title.lower() in ("project", "projects", "technical skills", "education", "experience", "languages", "tools"):
            continue

        urls = re.findall(r"https?://[^\s)\]]+|github\.com/[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+", block)
        repo_url = None
        live_url = None
        for u in urls:
            clean_u = u if u.startswith("http") else f"https://{u}"
            if "github.com" in clean_u:
                repo_url = clean_u
            else:
                live_url = clean_u

        desc_lines = lines[1:] if len(lines) > 1 else lines
        desc = " ".join(desc_lines)[:350].strip() or f"Engineering project focused on {clean_title}."

        clean_id = re.sub(r"[^a-z0-9]", "-", clean_title.lower())[:24]
        projects.append({
            "id": f"proj-{clean_id}" if clean_id else f"proj-{len(projects)+1}",
            "name": clean_title,
            "title": clean_title,
            "description": desc,
            "repositoryUrl": repo_url,
            "repoUrl": repo_url,
            "liveUrl": live_url,
        })
        if len(projects) >= 6:
            break

    return projects
