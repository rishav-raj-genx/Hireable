"""Regression tests ensuring missing resumes never leak placeholders and non-code/blank roles never default to backend/Monaco."""

from __future__ import annotations

from agent.context_adapter import adapt_resume
from agent.session import (
    BACKEND_QUESTION_POOL,
    FRONTEND_QUESTION_POOL,
    NON_ENGINEERING_QUESTION_POOL,
    InterviewSession,
    build_agent_system_prompt,
    build_question_plan,
    resolve_round_format,
)
from livekit_worker import _interview_instructions, _session_config_from_metadata
from scoring.schemas import InterviewContext, SessionConfig

LEGACY_PLACEHOLDER = "[Provisional - candidate resume PDF not uploaded or parsed; using profile claims]"


class _FakeLLM:
    def complete(self, system_prompt: str, user_prompt: str) -> str:
        return "{}"


def test_adapt_resume_marks_missing_or_reference_resume_unknown_without_bracket_placeholder() -> None:
    for payload in (
        {"student": {"name": "Priya", "targetRole": "Accounts Intern"}},
        {"student": {"name": "Priya"}, "resume": {"parsedText": "Resume reference: intv_999"}},
        {"student": {"name": "Priya"}, "resume": {"parsedText": LEGACY_PLACEHOLDER}},
    ):
        ctx = adapt_resume(payload)
        assert ctx.summary == ""
        assert ctx.resume_status == "unknown"
        assert "[provisional" not in ctx.summary.lower()

    parsed = adapt_resume(
        {
            "student": {"name": "Priya", "targetRole": "Accounts Intern"},
            "resume": {"parsedText": "Reconciled 450 monthly invoices in Tally Prime."},
        }
    )
    assert parsed.resume_status == "parsed"
    assert parsed.summary == "Reconciled 450 monthly invoices in Tally Prime."


def test_build_question_plan_never_recites_placeholder_text() -> None:
    contexts = [
        adapt_resume({"student": {"name": "Priya", "targetRole": "Accounts Intern"}}),
        InterviewContext(
            target_role="HR Coordinator",
            summary=LEGACY_PLACEHOLDER,
            projects=[LEGACY_PLACEHOLDER],
            experience=["Resume reference: abc123"],
            resume_status="unknown",
        ),
    ]
    cfg = SessionConfig(
        technical_question_count=5,
        project_deep_dive_count=3,
        hr_question_count=1,
    )

    for ctx in contexts:
        plan = build_question_plan(ctx, cfg)
        assert len(plan) == 10
        for item in plan:
            lowered = item.text.lower()
            assert "[provisional" not in lowered
            assert "candidate resume pdf not uploaded" not in lowered
            assert "resume reference:" not in lowered


def test_non_code_and_blank_roles_use_role_safe_pools_and_omit_monaco() -> None:
    backend_markers = ("redis", "kafka", "database transactions", "sequential scan")
    non_eng_questions = {q for q, _ in NON_ENGINEERING_QUESTION_POOL}
    backend_questions = {q for q, _ in BACKEND_QUESTION_POOL}
    frontend_questions = {q for q, _ in FRONTEND_QUESTION_POOL}

    for role in ("Accounts Intern", "HR Coordinator", ""):
        ctx = adapt_resume({"student": {"name": "Candidate", "targetRole": role}})
        default_cfg = SessionConfig(technical_question_count=5, project_deep_dive_count=2, hr_question_count=1)
        worker_cfg = _session_config_from_metadata({"durationMinutes": 15}, ctx)

        for cfg in (default_cfg, worker_cfg):
            assert resolve_round_format(ctx, cfg) == "viva_only"
            plan = build_question_plan(ctx, cfg)
            all_text = " ".join(item.text for item in plan).lower()
            for marker in backend_markers:
                assert marker not in all_text
            if cfg.technical_question_count > 2:
                bank_questions = {item.text for item in plan if item.id.startswith("q_tech_") and item.id[-1].isdigit()}
                assert bank_questions
                assert bank_questions.issubset(non_eng_questions)

            assert "Monaco IDE" not in build_agent_system_prompt(ctx, cfg)
            worker_prompt = _interview_instructions(ctx, cfg)
            assert "Monaco IDE" not in worker_prompt
            assert "Resume status: unknown" in worker_prompt

    be_plan = build_question_plan(
        InterviewContext(target_role="Backend Engineer"),
        SessionConfig(technical_question_count=4, project_deep_dive_count=1, hr_question_count=1),
    )
    be_bank = {item.text for item in be_plan if item.id in {"q_tech_1", "q_tech_2"}}
    assert be_bank.issubset(backend_questions)

    fe_plan = build_question_plan(
        InterviewContext(target_role="Frontend Engineer"),
        SessionConfig(technical_question_count=4, project_deep_dive_count=1, hr_question_count=1),
    )
    fe_bank = {item.text for item in fe_plan if item.id in {"q_tech_1", "q_tech_2"}}
    assert fe_bank.issubset(frontend_questions)


def test_non_code_greeting_acknowledgment_and_worker_prompt_sanitize_legacy_placeholder() -> None:
    ctx = InterviewContext(
        target_role="Accounts Intern",
        summary=LEGACY_PLACEHOLDER,
    )
    cfg = SessionConfig(technical_question_count=2, project_deep_dive_count=1, hr_question_count=1)
    session = InterviewSession(ctx, _FakeLLM(), config=cfg)

    greeting = session.greeting()
    assert "technical depth" not in greeting.lower()
    assert "architectural trade-offs" not in greeting.lower()

    session.next_question()
    session.accept_answer("I don't know.")
    next_turn = session.next_question()
    assert "in engineering," not in next_turn.lower()

    prompt = _interview_instructions(ctx, cfg)
    assert "[provisional" not in prompt.lower()
    assert "candidate resume pdf not uploaded" not in prompt.lower()
    assert '"resume_status":"unknown"' in prompt
    assert '"summary":""' in prompt
