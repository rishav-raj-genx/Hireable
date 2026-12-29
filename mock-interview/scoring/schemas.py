"""Pydantic schemas shared by the mock interview service and its consumers.

This module is the single source of truth for the draft v0 output contract.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, SerializerFunctionWrapHandler, model_serializer, model_validator

CONTRACT_VERSION = "v0"


class InterviewContext(BaseModel):
    """Normalized context consumed by interview and scoring code."""

    model_config = ConfigDict(extra="forbid")

    contract_version: Literal["v0"] = CONTRACT_VERSION
    candidate_name: str = ""
    target_role: str = ""
    summary: str = ""
    resume_status: Literal["parsed", "unknown"] | None = None
    skills: list[str] = Field(default_factory=list)
    projects: list[str] = Field(default_factory=list)
    experience: list[str] = Field(default_factory=list)
    education: list[str] = Field(default_factory=list)
    job_id: str = ""
    target_company: str = ""
    company_type: str = ""
    custom_instructions: str = ""
    job_location: str = ""
    job_description: str = ""
    responsibilities: list[str] = Field(default_factory=list)
    preferred_skills: list[str] = Field(default_factory=list)


class SessionConfig(BaseModel):
    """Configuration for an interview session, duration, question plan, and role."""

    model_config = ConfigDict(extra="forbid")

    target_duration_minutes: int = Field(default=15, ge=5, le=60)
    max_duration_minutes: int | None = Field(default=None, ge=5, le=90)
    technical_question_count: int = Field(default=6, ge=1, le=12)
    project_deep_dive_count: int = Field(default=1, ge=1, le=3)
    hr_question_count: int = Field(default=1, ge=1, le=3)
    role_category: str = ""
    difficulty: Literal["easy", "medium", "hard", "adaptive"] = "medium"
    focus_topics: list[str] = Field(default_factory=list, max_length=8)
    experience_level: str = "entry_level"
    question_source: Literal["curated_bank", "template", "custom"] = "curated_bank"
    round_format: Literal["auto", "viva_only", "coding_only", "viva_then_coding"] = "auto"
    include_coding: bool | None = None
    job_id: str = ""
    target_company: str = ""
    company_type: str = ""
    custom_instructions: str = ""
    job_description: str = ""

    @property
    def effective_max_minutes(self) -> int:
        return self.max_duration_minutes if self.max_duration_minutes is not None else self.target_duration_minutes

    @property
    def total_question_target(self) -> int:
        # 1 intro + project deep dive + technical + hr
        return 1 + self.project_deep_dive_count + self.technical_question_count + self.hr_question_count


class TranscriptAlternative(BaseModel):
    """Alternative STT hypothesis retained alongside the primary transcript text."""

    model_config = ConfigDict(extra="forbid")

    text: str
    confidence: float | None = Field(default=None, ge=0.0, le=1.0)


class TranscriptCorrection(BaseModel):
    """Explicit clarification or correction applied separately from raw STT output."""

    model_config = ConfigDict(extra="forbid")

    original_text: str
    corrected_text: str
    source: Literal["candidate_clarification", "interviewer_check", "reviewer", "system"]
    reason: str | None = None
    verified: bool = False


class DisputedFact(BaseModel):
    """Fact whose marking must be tracked separately or deferred due to STT uncertainty."""

    model_config = ConfigDict(extra="forbid")

    claim: str
    kind: Literal["number", "inaudible", "stt_mismatch", "clarification_needed"]
    raw_heard: str | None = None
    alternatives: list[str] = Field(default_factory=list)
    reason: str = ""
    resolution: Literal["deferred", "corrected", "confirmed"] = "deferred"


class TranscriptTurn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    speaker: Literal["ai", "student"]
    text: str
    timestamp_sec: float | None = Field(default=None, ge=0)
    turn_id: int | None = None
    raw_stt_text: str | None = None
    corrected_text: str | None = None
    stt_confidence: float | None = Field(default=None, ge=0.0, le=1.0)
    stt_alternatives: list[TranscriptAlternative] = Field(default_factory=list)
    stt_provider: str | None = None
    inaudible: bool = False
    correction: TranscriptCorrection | None = None
    disputed_facts: list[DisputedFact] = Field(default_factory=list)
    marking_deferred: bool = False

    def resolved_text(self) -> str:
        """Return verified clarified/corrected wording when present, otherwise turn text."""
        if self.correction and self.correction.verified and self.correction.corrected_text.strip():
            return self.correction.corrected_text
        if self.corrected_text and self.corrected_text.strip():
            return self.corrected_text
        return self.text

    @model_serializer(mode="wrap")
    def _serialize_compact_provenance(self, handler: SerializerFunctionWrapHandler) -> dict[str, object]:
        data: dict[str, object] = handler(self)
        # Preserve legacy 4-key shape unless STT provenance fields are actually populated.
        optional_fields = (
            "raw_stt_text",
            "corrected_text",
            "stt_confidence",
            "stt_alternatives",
            "stt_provider",
            "inaudible",
            "correction",
            "disputed_facts",
            "marking_deferred",
        )
        for field in optional_fields:
            value = data.get(field)
            if value is None or value == [] or value is False:
                data.pop(field, None)
        return data


class DimensionScore(BaseModel):
    model_config = ConfigDict(extra="forbid")

    score: int | None = Field(default=None, ge=0, le=100)
    feedback: str = ""
    strengths: list[str] = Field(default_factory=list)
    improvement_areas: list[str] = Field(default_factory=list)
    evidence: list[str] = Field(default_factory=list)
    inferences: list[str] = Field(default_factory=list)
    deferred_facts: list[DisputedFact] = Field(default_factory=list)


class InterviewResult(BaseModel):
    """Stable result returned after an interview and persisted for consumers."""

    model_config = ConfigDict(extra="forbid")

    contract_version: Literal["v0"] = CONTRACT_VERSION
    interview_score: float | None = Field(default=None, ge=0, le=100)
    transcript: list[TranscriptTurn] = Field(default_factory=list)
    summary: str = Field(min_length=1)
    strengths: list[str] = Field(min_length=1)
    improvement_areas: list[str] = Field(min_length=1)
    dimensions: dict[str, DimensionScore] = Field(min_length=3)
    rubric_version: str = "v1.0-standard"
    evaluation_mode: str = "llm_rubric"
    is_fallback: bool = False
    is_provisional: bool = False
    is_abandoned: bool = False
    session_status: str = "completed"
    disputed_facts: list[DisputedFact] = Field(default_factory=list)
    marking_deferred: bool = False
    deferred_turn_ids: list[int] = Field(default_factory=list)

    @model_validator(mode="after")
    def require_scoring_dimensions(self) -> InterviewResult:
        required = {"communication", "technical_depth", "behavioral"}
        missing = sorted(required.difference(self.dimensions))
        if missing:
            raise ValueError(f"missing scoring dimensions: {', '.join(missing)}")
        return self



def contract_markdown() -> str:
    """Render the draft contract from the Pydantic models.

    Keeping this renderer next to the models makes the generated markdown
    discoverable and prevents documentation from becoming a second schema.
    """

    result_schema = InterviewResult.model_json_schema()
    context_schema = InterviewContext.model_json_schema()
    transcript_schema = TranscriptTurn.model_json_schema()
    dimension_schema = DimensionScore.model_json_schema()
    return f"""# Mock Interview Contract

**DRAFT v0, not agreed with teammates**

This document is generated from `scoring/schemas.py`. The Pydantic models are
the single source of truth.

## Versioning

- `contract_version` is `"v0"` on every context and result.
- `interview_score` is always a top-level number from 0 through 100.
- Transcript speakers are `"ai"` or `"student"`, with `timestamp_sec`.

## Internal interview context

```json
{_pretty_json(context_schema)}
```

## Interview result

```json
{_pretty_json(result_schema)}
```

## Supporting objects

### Transcript turn

```json
{_pretty_json(transcript_schema)}
```

### Dimension score

```json
{_pretty_json(dimension_schema)}
```
"""


def _pretty_json(value: object) -> str:
    import json

    return json.dumps(value, indent=2, sort_keys=True)
