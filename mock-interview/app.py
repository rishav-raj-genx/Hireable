"""FastAPI websocket entry point for text and voice-enabled interviews."""

from __future__ import annotations

import asyncio
import base64
import binascii
import contextlib
import os
from collections.abc import Mapping

from fastapi import FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel, Field

from agent.auth import AuthenticationError, authenticate_student, parse_bearer_token
from agent.context_adapter import adapt_resume
from agent.providers import (
    DeepgramSTT,
    DeepgramTTS,
    GroqLLM,
    HTTPProviderError,
    InterviewLLM,
    SpeechToText,
    TextToSpeech,
)
from agent.session import InterviewSession, detect_jd_round_signal
from scoring.coding_evaluator import (
    CODING_PROBLEM_BANK,
    evaluate_coding_submission,
)
from scoring.result_store import (
    InterviewSessionResultStore,
    PersistenceError,
    ResultStore,
    SupabaseInterviewSessionStore,
    SupabaseResultStore,
    has_completed_round1,
    record_round1_completed,
    save_coding_interview_session,
)
from scoring.schemas import SessionConfig, TranscriptTurn


class CodingSubmissionPayload(BaseModel):
    problem_id: str
    language: str = "javascript"
    code: str = Field(..., max_length=20000)
    auth_token: str | None = None
    student_id: str | None = None
    follow_up_answer: str | None = None
    run_sandbox: bool = False
    action: str = "submit"
    allow_direct: bool = False
    round_mode: str | None = None
    job_description: str | None = None


def _is_direct_coding_allowed(
    *,
    direct: bool = False,
    round_mode: str | None = None,
    job_description: str | None = None,
) -> bool:
    if direct:
        return True
    if (round_mode or "").strip().lower() == "coding_only":
        return True
    return detect_jd_round_signal(job_description) in {"coding_stated", "viva_then_coding"}


MAX_AUDIO_BASE64_LENGTH = 15 * 1024 * 1024  # 15MB base64 limit (~10MB decoded)
MAX_TEXT_PAYLOAD_LENGTH = 30_000
RECOVERABLE_PROVIDER_ERRORS = (
    HTTPProviderError,
    RuntimeError,
    OSError,
    TimeoutError,
    ValueError,
)


def create_app(
    llm: InterviewLLM | None = None,
    stt: SpeechToText | None = None,
    tts: TextToSpeech | None = None,
    result_store: ResultStore | None = None,
    session_result_store: InterviewSessionResultStore | None = None,
    require_auth: bool = True,
    runtime_mode: str = "live",
) -> FastAPI:
    """Create the websocket app with injectable providers for tests."""

    app = FastAPI(title="Mock Interview Voice Service")
    scoring_llm = llm or GroqLLM()
    speech_to_text = stt or DeepgramSTT()
    text_to_speech = tts or DeepgramTTS()
    persistence = result_store or SupabaseResultStore()
    session_persistence = session_result_store or SupabaseInterviewSessionStore()
    active_sessions: dict[str, tuple[InterviewSession, str | None]] = {}
    completed_session_ids: set[str] = set()

    @app.get("/health")
    async def health() -> dict[str, object]:
        return {
            "status": "ok",
            "mode": runtime_mode,
            "transport": "websocket",
            "stt": "disabled" if runtime_mode == "e2e" else "deepgram",
            "tts": "text-only" if runtime_mode == "e2e" else "deepgram",
            "scoring": "deterministic" if runtime_mode == "e2e" else "groq",
            "groq_configured": bool(os.getenv("GROQ_API_KEY")),
            "deepgram_configured": bool(os.getenv("DEEPGRAM_API_KEY")),
            "supabase_configured": bool(os.getenv("SUPABASE_URL") and os.getenv("SUPABASE_SERVICE_ROLE_KEY")),
            "target_duration_minutes": InterviewSession.TARGET_DURATION_MINUTES,
            "max_duration_minutes": InterviewSession.MAX_DURATION_MINUTES,
            "supported_duration_minutes": [15, 20],
            "rounds_supported": ["theoretical_technical", "dsa_webdev_ide"],
        }

    @app.get("/api/interview/coding-problems")
    async def list_coding_problems(
        student_id: str | None = None,
        direct: bool = False,
        round_mode: str | None = None,
        job_description: str | None = None,
        authorization: str | None = Header(None),
    ) -> dict[str, object]:
        """Return the curated problem bank with public example cases only."""
        resolved_student = student_id
        if not resolved_student and authorization:
            with contextlib.suppress(Exception):
                token = parse_bearer_token(authorization)
                resolved_student = authenticate_student(token)

        direct_allowed = _is_direct_coding_allowed(
            direct=direct,
            round_mode=round_mode,
            job_description=job_description,
        )
        round1_done = (
            has_completed_round1(resolved_student)
            if resolved_student and resolved_student not in {"service_caller", "e2e_candidate"}
            else True
        )

        # Gate Round 2 unless Round 1 was completed or direct coding is explicitly requested / stated by JD
        if resolved_student and resolved_student not in {"service_caller", "e2e_candidate"} and not round1_done and not direct_allowed:
            return {
                "status": "locked",
                "round1_completed": False,
                "direct_access": False,
                "message": "Select direct coding practice (or state a coding round in the JD) or complete a Viva first.",
                "problems": [],
            }

        return {
            "status": "ok",
            "round1_completed": round1_done,
            "direct_access": direct_allowed and not round1_done,
            "problems": [
                {
                    "id": p.id,
                    "title": p.title,
                    "category": p.category,
                    "difficulty": p.difficulty,
                    "description": p.description,
                    "constraints": p.constraints,
                    "starter_code": p.starter_code,
                    "example_cases": p.test_cases[:1],  # Issue 24: Hide private evaluation test cases
                    "optimal_time_complexity": p.optimal_time_complexity,
                    "optimal_space_complexity": p.optimal_space_complexity,
                }
                for p in CODING_PROBLEM_BANK.values()
            ],
        }

    @app.post("/api/interview/coding-evaluate")
    async def evaluate_coding(
        submission: CodingSubmissionPayload,
        authorization: str | None = Header(None),
    ) -> dict[str, object]:
        """Evaluate submitted candidate code via static AST benchmarks and secure runner."""
        if submission.problem_id not in CODING_PROBLEM_BANK:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unknown problem ID '{submission.problem_id}'. Supported problems are: {list(CODING_PROBLEM_BANK.keys())}",
            )

        verified_student_id = submission.student_id
        if require_auth:
            token = submission.auth_token or (parse_bearer_token(authorization) if authorization else None)
            if not token:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Authentication token is required for coding evaluation.",
                )
            try:
                verified_student_id = authenticate_student(token, submission.student_id)
            except AuthenticationError as exc:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail=str(exc),
                ) from exc

        # Gate coding unless Round 1 was completed or direct coding is explicitly requested / stated by JD
        student_for_gating = submission.student_id or (verified_student_id if verified_student_id != "service_caller" else None)
        direct_allowed = _is_direct_coding_allowed(
            direct=submission.allow_direct,
            round_mode=submission.round_mode,
            job_description=submission.job_description,
        )
        round1_done = has_completed_round1(student_for_gating) if student_for_gating else True
        if require_auth and student_for_gating and not round1_done and not direct_allowed:
            return {
                "status": "locked",
                "round1_completed": False,
                "direct_access": False,
                "error": "Select direct coding practice (or state a coding round in the JD) or complete a Viva first.",
            }

        try:
            result = await asyncio.to_thread(
                evaluate_coding_submission,
                problem_id=submission.problem_id,
                language=submission.language,
                code=submission.code,
                follow_up_answer=submission.follow_up_answer,
                run_sandbox=submission.run_sandbox,
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            ) from exc

        # Only persist to interview_sessions if this is a final submission (not a test run)
        persisted_interview_id: str | None = None
        effective_student_id = student_for_gating or verified_student_id
        if submission.action != "run" and effective_student_id and effective_student_id not in {"service_caller", "unknown"}:
            try:
                persisted_interview_id = await asyncio.to_thread(
                    save_coding_interview_session,
                    effective_student_id,
                    submission.problem_id,
                    result,
                    submission.code,
                    submission.language,
                )
            except PersistenceError as exc:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="Coding evaluation succeeded, but its evidence could not be saved.",
                ) from exc

        return {
            "status": "ok",
            "round1_completed": round1_done,
            "direct_access": direct_allowed and not round1_done,
            "persisted": persisted_interview_id is not None,
            "interview_id": persisted_interview_id,
            "result": result.model_dump(),
        }

    @app.websocket("/ws/interview")
    async def interview_socket(websocket: WebSocket) -> None:
        await websocket.accept()
        session: InterviewSession | None = None
        student_id: str | None = None
        interview_id: str | None = None
        duration_task: asyncio.Task[None] | None = None
        finalization_lock = asyncio.Lock()
        finalized = asyncio.Event()
        paused = False
        tts_degraded_reason: str | None = None

        async def send_voice_event(
            event_name: str,
            text: str,
            *,
            extra: Mapping[str, object] | None = None,
        ) -> None:
            nonlocal tts_degraded_reason
            tts_degraded_reason = await _send_voice_event(
                websocket,
                event_name,
                text,
                text_to_speech,
                degraded_reason=tts_degraded_reason,
                extra=extra,
            )

        async def send_next_question(active_session: InterviewSession) -> None:
            nonlocal tts_degraded_reason
            tts_degraded_reason = await _send_next_question(
                websocket,
                active_session,
                text_to_speech,
                degraded_reason=tts_degraded_reason,
            )

        async def finalize_session(reason: str) -> None:
            nonlocal session
            async with finalization_lock:
                if finalized.is_set() or session is None:
                    return

                if reason == "duration_exceeded":
                    await websocket.send_json(
                        {
                            "event": "closing",
                            "reason": reason,
                            "text": (
                                "We have reached the configured interview time. "
                                "Thank you for your answers; I am finalizing your feedback now."
                            ),
                        }
                    )

                if interview_id:
                    await asyncio.to_thread(
                        session_persistence.save_transcript,
                        interview_id,
                        session.transcript,
                    )
                result = await asyncio.to_thread(session.finish)
                if interview_id:
                    await asyncio.to_thread(session_persistence.save, interview_id, result)
                if persistence is not None and student_id is not None:
                    await asyncio.to_thread(persistence.save, student_id, result)
                if (
                    student_id
                    and not getattr(result, "is_abandoned", False)
                    and not getattr(result, "is_provisional", False)
                ):
                    record_round1_completed(student_id)
                await websocket.send_json(
                    {
                        "event": "result",
                        "reason": reason,
                        "result": result.model_dump(mode="json"),
                    }
                )
                if interview_id:
                    active_sessions.pop(interview_id, None)
                    completed_session_ids.add(interview_id)
                finalized.set()

        async def enforce_duration_limit(active_session: InterviewSession) -> None:
            remaining_seconds = max(
                0.0,
                (active_session.config.effective_max_minutes * 60)
                - active_session.elapsed_seconds,
            )
            await asyncio.sleep(remaining_seconds)
            await finalize_session("duration_exceeded")
            with contextlib.suppress(RuntimeError):
                await websocket.close(code=1000, reason="Interview duration completed")

        try:
            while True:
                raw_message = await websocket.receive_json()
                should_finish = False
                try:
                    if not isinstance(raw_message, Mapping):
                        raise TypeError("websocket message must be a JSON object")
                    message = raw_message
                    event = message.get("event")

                    if finalized.is_set():
                        return

                    if event == "start":
                        if session is not None:
                            raise ValueError("session is already in progress; finish before starting a new one")
                        resume_raw = message.get("resume")
                        if isinstance(resume_raw, str) and len(resume_raw) > MAX_TEXT_PAYLOAD_LENGTH:
                            raise ValueError("resume payload exceeds maximum allowed length")
                        if require_auth:
                            student_id = authenticate_student(
                                message.get("auth_token"), message.get("student_id")
                            )
                        raw_interview_id = message.get("interview_id")
                        interview_id = (
                            raw_interview_id.strip()
                            if isinstance(raw_interview_id, str) and raw_interview_id.strip()
                            else None
                        )
                        cfg_raw = message.get("session_config")
                        cfg = SessionConfig.model_validate(cfg_raw) if isinstance(cfg_raw, dict) else None
                        if cfg is not None:
                            if cfg.target_duration_minutes not in {15, 20}:
                                raise ValueError("interview duration must be 15 or 20 minutes")
                            cfg = cfg.model_copy(
                                update={"max_duration_minutes": cfg.target_duration_minutes}
                            )
                        session = InterviewSession(adapt_resume(resume_raw), scoring_llm, config=cfg)
                        if interview_id:
                            active_sessions[interview_id] = (session, student_id)
                        duration_task = asyncio.create_task(enforce_duration_limit(session))
                        greeting = session.greeting()
                        await send_voice_event("greeting", greeting)
                        await send_next_question(session)

                    elif event == "resume":
                        if session is not None:
                            raw_interview_id = message.get("interview_id")
                            requested_id = (
                                raw_interview_id.strip()
                                if isinstance(raw_interview_id, str) and raw_interview_id.strip()
                                else None
                            )
                            if requested_id is not None and interview_id is not None and requested_id != interview_id:
                                raise ValueError("cannot resume a different interview while a session is attached on this socket")
                            paused = False
                            current_q_text = (
                                session.questions[session.question_number - 1]
                                if 1 <= session.question_number <= len(session.questions)
                                else None
                            )
                            last_speaker = session.transcript[-1].speaker if session.transcript else None
                            is_ready_to_finish = not session.has_more_questions and last_speaker == "student"
                            await websocket.send_json(
                                {
                                    "event": "resumed",
                                    "interview_id": interview_id,
                                    "question_number": session.question_number,
                                    "total_questions": len(session.questions),
                                    "current_question": current_q_text,
                                    "ready_to_finish": is_ready_to_finish,
                                    "paused": False,
                                    "transcript": [
                                        turn.model_dump(mode="json") for turn in session.transcript
                                    ],
                                }
                            )
                            continue
                        raw_interview_id = message.get("interview_id")
                        resume_interview_id = (
                            raw_interview_id.strip()
                            if isinstance(raw_interview_id, str) and raw_interview_id.strip()
                            else None
                        )
                        if not resume_interview_id:
                            raise ValueError("interview_id is required to resume a session")
                        if resume_interview_id in completed_session_ids:
                            raise ValueError("interview session is already completed and cannot be resumed")

                        if require_auth:
                            student_id = authenticate_student(
                                message.get("auth_token"), message.get("student_id")
                            )

                        checkpoint = active_sessions.get(resume_interview_id)
                        if checkpoint is not None:
                            saved_session, owner_id = checkpoint
                            if require_auth and owner_id and owner_id != student_id:
                                raise AuthenticationError("cannot resume another student's interview session")
                            session = saved_session
                            interview_id = resume_interview_id
                            if owner_id is not None:
                                student_id = owner_id
                        else:
                            raw_question_number = message.get("question_number")
                            raw_transcript = message.get("transcript")
                            if not isinstance(raw_question_number, int) or isinstance(raw_question_number, bool):
                                raise ValueError("session checkpoint not found; question_number is required to resume")
                            if not isinstance(raw_transcript, list):
                                raise ValueError("session checkpoint not found; transcript list is required to resume")
                            resume_raw = message.get("resume")
                            if isinstance(resume_raw, str) and len(resume_raw) > MAX_TEXT_PAYLOAD_LENGTH:
                                raise ValueError("resume payload exceeds maximum allowed length")
                            cfg_raw = message.get("session_config")
                            cfg = SessionConfig.model_validate(cfg_raw) if isinstance(cfg_raw, dict) else None
                            if cfg is not None:
                                if cfg.target_duration_minutes not in {15, 20}:
                                    raise ValueError("interview duration must be 15 or 20 minutes")
                                cfg = cfg.model_copy(
                                    update={"max_duration_minutes": cfg.target_duration_minutes}
                                )
                            validated_turns = [
                                TranscriptTurn.model_validate(item) for item in raw_transcript
                            ]
                            raw_elapsed = message.get("elapsed_seconds")
                            elapsed = (
                                float(raw_elapsed)
                                if isinstance(raw_elapsed, (int, float)) and not isinstance(raw_elapsed, bool)
                                else None
                            )
                            restored = InterviewSession(adapt_resume(resume_raw), scoring_llm, config=cfg)
                            restored.restore_state(
                                question_number=raw_question_number,
                                transcript=validated_turns,
                                elapsed_seconds=elapsed,
                            )
                            session = restored
                            interview_id = resume_interview_id
                            active_sessions[interview_id] = (session, student_id)

                        duration_task = asyncio.create_task(enforce_duration_limit(session))
                        current_q_text = (
                            session.questions[session.question_number - 1]
                            if 1 <= session.question_number <= len(session.questions)
                            else None
                        )
                        last_speaker = session.transcript[-1].speaker if session.transcript else None
                        is_ready_to_finish = not session.has_more_questions and last_speaker == "student"
                        await websocket.send_json(
                            {
                                "event": "resumed",
                                "interview_id": interview_id,
                                "question_number": session.question_number,
                                "total_questions": len(session.questions),
                                "current_question": current_q_text,
                                "ready_to_finish": is_ready_to_finish,
                                "transcript": [
                                    turn.model_dump(mode="json") for turn in session.transcript
                                ],
                            }
                        )
                        if session.question_number == 0:
                            await send_next_question(session)
                        elif is_ready_to_finish:
                            await websocket.send_json(
                                {
                                    "event": "ready_to_finish",
                                    "question_count": session.question_number,
                                }
                            )

                    elif event == "pause":
                        if session is None:
                            raise ValueError("send a start event before pausing")
                        paused = True
                        await websocket.send_json(
                            {
                                "event": "paused",
                                "interview_id": interview_id,
                                "question_number": session.question_number,
                                "paused": True,
                            }
                        )

                    elif event == "repeat":
                        if session is None:
                            raise ValueError("send a start event before repeating")
                        last_ai_turn = next(
                            (turn.text for turn in reversed(session.transcript) if turn.speaker == "ai"),
                            None,
                        )
                        repeat_text = last_ai_turn or (
                            session.questions[session.question_number - 1]
                            if 1 <= session.question_number <= len(session.questions)
                            else None
                        )
                        if not repeat_text:
                            raise ValueError("no question available to repeat")
                        await send_voice_event(
                            "repeated",
                            repeat_text,
                            extra={"question_number": session.question_number},
                        )

                    elif event == "answer":
                        if session is None:
                            raise ValueError("send a start event before answering")
                        text = message.get("text")
                        if not isinstance(text, str):
                            raise ValueError("answer.text must be a string")
                        if len(text) > MAX_TEXT_PAYLOAD_LENGTH:
                            raise ValueError("answer.text exceeds maximum allowed length")
                        if not text.strip():
                            await websocket.send_json(
                                {
                                    "event": "clarification",
                                    "kind": "silence",
                                    "question_number": session.question_number,
                                    "text": (
                                        "I didn't catch a response. Take your time—would you like me to repeat "
                                        "the question, or share your answer when you're ready?"
                                    ),
                                }
                            )
                            continue
                        paused = False
                        session.accept_answer(text)
                        await send_next_question(session)

                    elif event == "audio_answer":
                        if session is None:
                            raise ValueError("send a start event before answering")
                        audio = _decode_audio(message.get("audio_base64"))
                        content_type = message.get("content_type", "audio/webm")
                        if not isinstance(content_type, str):
                            raise TypeError("content_type must be a string")
                        try:
                            text = await asyncio.to_thread(
                                speech_to_text.transcribe,
                                audio,
                                content_type,
                            )
                        except RECOVERABLE_PROVIDER_ERRORS as exc:
                            detail = str(exc).strip() or "speech-to-text provider failed"
                            await websocket.send_json(
                                {
                                    "event": "error",
                                    "code": "stt_unavailable",
                                    "recoverable": True,
                                    "mode": "text",
                                    "message": (
                                        f"Speech-to-text failed ({detail}). "
                                        "Continue answering in text mode."
                                    ),
                                }
                            )
                            continue
                        if not isinstance(text, str) or not text.strip():
                            await websocket.send_json(
                                {
                                    "event": "error",
                                    "code": "stt_empty_transcript",
                                    "recoverable": True,
                                    "mode": "text",
                                    "message": (
                                        "Speech-to-text returned an empty transcript. "
                                        "Retry audio or continue answering in text mode."
                                    ),
                                }
                            )
                            continue
                        paused = False
                        cleaned_text = text.strip()
                        session.accept_answer(cleaned_text)
                        await websocket.send_json({"event": "transcript", "text": cleaned_text})
                        await send_next_question(session)

                    elif event == "finish":
                        if session is None:
                            raise ValueError("send a start event before finishing")
                        should_finish = True

                    else:
                        raise ValueError(
                            "event must be start, resume, pause, repeat, answer, audio_answer, or finish"
                        )
                except AuthenticationError:
                    raise
                except (TypeError, ValueError) as exc:
                    await websocket.send_json(
                        {
                            "event": "error",
                            "recoverable": True,
                            "message": str(exc),
                        }
                    )
                    continue

                if should_finish:
                    await finalize_session("student_requested")
                    return
        except WebSocketDisconnect:
            if session is not None and interview_id and session.transcript and not finalized.is_set():
                with contextlib.suppress(Exception):
                    await asyncio.to_thread(
                        session_persistence.save_transcript,
                        interview_id,
                        session.transcript,
                    )
            return
        except (AuthenticationError, TypeError, ValueError, RuntimeError, OSError, TimeoutError) as exc:
            if session is not None and interview_id and session.transcript and not finalized.is_set():
                with contextlib.suppress(Exception):
                    await asyncio.to_thread(
                        session_persistence.save_transcript,
                        interview_id,
                        session.transcript,
                    )
            is_auth_error = isinstance(exc, AuthenticationError)
            payload: dict[str, object] = {
                "event": "error",
                "recoverable": False,
                "message": str(exc),
            }
            if is_auth_error:
                payload["code"] = "authentication_error"
            with contextlib.suppress(Exception):
                await websocket.send_json(payload)
            await _safe_close_websocket(
                websocket,
                code=1008 if is_auth_error else 1011,
                reason="Authentication failed" if is_auth_error else "Interview session error",
            )
        finally:
            if duration_task and duration_task is not asyncio.current_task():
                duration_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await duration_task


    return app


def create_runtime_app() -> FastAPI:
    """Create the live app, or deterministic providers when explicitly requested."""
    if os.getenv("MOCK_INTERVIEW_E2E_MODE", "false").lower() not in {"1", "true", "yes"}:
        return create_app()

    from agent.e2e_providers import DeterministicInterviewLLM, NoopResultStore, TextOnlyTTS

    return create_app(
        llm=DeterministicInterviewLLM(),
        tts=TextOnlyTTS(),
        result_store=NoopResultStore(),
        require_auth=False,
        runtime_mode="e2e",
    )


async def _send_next_question(
    websocket: WebSocket,
    session: InterviewSession,
    tts: TextToSpeech,
    *,
    degraded_reason: str | None = None,
) -> str | None:
    if not session.has_more_questions:
        await websocket.send_json(
            {
                "event": "ready_to_finish",
                "question_count": session.question_number,
            }
        )
        return degraded_reason
    question = session.next_question()
    return await _send_voice_event(
        websocket,
        "question",
        question,
        tts,
        degraded_reason=degraded_reason,
    )


async def _send_voice_event(
    websocket: WebSocket,
    event: str,
    text: str,
    tts: TextToSpeech,
    *,
    degraded_reason: str | None = None,
    extra: Mapping[str, object] | None = None,
) -> str | None:
    def _with_extra(payload: dict[str, object]) -> dict[str, object]:
        if extra:
            payload.update(extra)
        return payload

    if degraded_reason is not None:
        await websocket.send_json(
            _with_extra(
                {
                    "event": event,
                    "text": text,
                    "audio_base64": None,
                    "audio_available": False,
                    "mode": "text",
                    "tts_error": degraded_reason,
                }
            )
        )
        return degraded_reason

    try:
        audio = await asyncio.to_thread(tts.synthesize, text)
    except RECOVERABLE_PROVIDER_ERRORS as exc:
        detail = str(exc).strip() or "Text-to-speech provider failed"
        await websocket.send_json(
            _with_extra(
                {
                    "event": event,
                    "text": text,
                    "audio_base64": None,
                    "audio_available": False,
                    "mode": "text",
                    "tts_error": detail,
                }
            )
        )
        return detail

    if not isinstance(audio, (bytes, bytearray)) or len(audio) == 0:
        detail = "Text-to-speech returned empty audio"
        await websocket.send_json(
            _with_extra(
                {
                    "event": event,
                    "text": text,
                    "audio_base64": None,
                    "audio_available": False,
                    "mode": "text",
                    "tts_error": detail,
                }
            )
        )
        return detail

    await websocket.send_json(
        _with_extra(
            {
                "event": event,
                "text": text,
                "audio_base64": base64.b64encode(bytes(audio)).decode("ascii"),
            }
        )
    )
    return None


async def _safe_close_websocket(
    websocket: WebSocket,
    *,
    code: int = 1011,
    reason: str = "Interview session error",
) -> None:
    with contextlib.suppress(Exception):
        await websocket.close(code=code, reason=reason)


def _decode_audio(value: object) -> bytes:
    if not isinstance(value, str):
        raise TypeError("audio_base64 must be a string")
    if len(value) > MAX_AUDIO_BASE64_LENGTH:
        raise ValueError(f"audio payload exceeds maximum permitted size ({MAX_AUDIO_BASE64_LENGTH} bytes)")
    try:
        return base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise ValueError("audio_base64 is invalid") from exc
