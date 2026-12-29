from __future__ import annotations

import base64

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from agent.providers import HTTPProviderError
from app import create_app


class FakeLLM:
    def complete(self, system_prompt: str, user_prompt: str) -> dict[str, object]:
        return {
            "interview_score": 78,
            "summary": "Completed interview.",
            "strengths": ["Clear answer"],
            "improvement_areas": ["Add metrics"],
            "dimensions": {
                "communication": {"score": 80, "feedback": "Clear."},
                "technical_depth": {"score": 76, "feedback": "Solid."},
                "behavioral": {"score": 78, "feedback": "Balanced."},
            },
        }


class HealthyTTS:
    def __init__(self) -> None:
        self.calls = 0

    def synthesize(self, text: str) -> bytes:
        self.calls += 1
        return f"audio:{text}".encode()


class FailingTTS:
    def __init__(self, exc: Exception) -> None:
        self.exc = exc
        self.calls = 0

    def synthesize(self, text: str) -> bytes:
        self.calls += 1
        raise self.exc


class FlakyTTS:
    def __init__(self, fail_on_call: int, exc: Exception) -> None:
        self.fail_on_call = fail_on_call
        self.exc = exc
        self.calls = 0

    def synthesize(self, text: str) -> bytes:
        self.calls += 1
        if self.calls == self.fail_on_call:
            raise self.exc
        return f"audio:{text}".encode()


class EmptyTTS:
    def synthesize(self, text: str) -> bytes:
        return b""


class FailingSTT:
    def __init__(self, exc: Exception) -> None:
        self.exc = exc

    def transcribe(self, audio: bytes, content_type: str = "audio/webm") -> str:
        raise self.exc


class SequenceSTT:
    def __init__(self, outcomes: list[str | Exception]) -> None:
        self._outcomes = list(outcomes)

    def transcribe(self, audio: bytes, content_type: str = "audio/webm") -> str:
        outcome = self._outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


class NoopResultStore:
    def save(self, student_id: str, result: object) -> None:
        return None


class NoopSessionStore:
    def save_transcript(self, interview_id: str, transcript: object) -> None:
        return None

    def save(self, interview_id: str, result: object) -> None:
        return None


class FailingSaveSessionStore(NoopSessionStore):
    def save(self, interview_id: str, result: object) -> None:
        raise RuntimeError("database unavailable")


def _audio_b64(payload: bytes = b"fake-audio") -> str:
    return base64.b64encode(payload).decode("ascii")


def _start_payload(interview_id: str) -> dict[str, object]:
    return {
        "event": "start",
        "interview_id": interview_id,
        "resume": {
            "name": "Asha",
            "target_role": "Backend Engineer",
            "text": "SKILLS\nPython\nPROJECTS\nOrder API",
        },
    }


def test_stt_failure_degrades_to_text_and_allows_continuation() -> None:
    app = create_app(
        llm=FakeLLM(),
        stt=FailingSTT(RuntimeError("deepgram 503")),
        tts=HealthyTTS(),
        result_store=NoopResultStore(),
        session_result_store=NoopSessionStore(),
        require_auth=False,
    )

    with TestClient(app).websocket_connect("/ws/interview") as ws:
        ws.send_json(_start_payload("intv_stt_503"))
        greeting = ws.receive_json()
        q1 = ws.receive_json()
        assert greeting["event"] == "greeting"
        assert q1["event"] == "question"

        ws.send_json(
            {
                "event": "audio_answer",
                "audio_base64": _audio_b64(),
                "content_type": "audio/webm",
            }
        )
        err = ws.receive_json()
        assert err["event"] == "error"
        assert err["code"] == "stt_unavailable"
        assert err["recoverable"] is True
        assert err["mode"] == "text"
        assert "deepgram 503" in err["message"]

        ws.send_json(
            {
                "event": "answer",
                "text": "I design idempotent REST services using Python and PostgreSQL.",
            }
        )
        q2 = ws.receive_json()
        assert q2["event"] == "question"
        assert q2["audio_base64"]

        ws.send_json({"event": "finish"})
        result_event = ws.receive_json()
        assert result_event["event"] == "result"
        student_turns = [
            t for t in result_event["result"]["transcript"] if t["speaker"] == "student"
        ]
        assert len(student_turns) == 1
        assert "idempotent" in student_turns[0]["text"]


def test_empty_and_transient_stt_failures_stay_alive_and_recover() -> None:
    stt = SequenceSTT(
        [
            HTTPProviderError("deepgram timeout"),
            "   ",
            "Recovered audio transcript.",
        ]
    )
    app = create_app(
        llm=FakeLLM(),
        stt=stt,
        tts=HealthyTTS(),
        result_store=NoopResultStore(),
        session_result_store=NoopSessionStore(),
        require_auth=False,
    )

    with TestClient(app).websocket_connect("/ws/interview") as ws:
        ws.send_json(_start_payload("intv_stt_seq"))
        ws.receive_json()  # greeting
        ws.receive_json()  # q1

        ws.send_json({"event": "audio_answer", "audio_base64": _audio_b64()})
        err1 = ws.receive_json()
        assert err1["code"] == "stt_unavailable"
        assert err1["recoverable"] is True
        assert err1["mode"] == "text"

        ws.send_json({"event": "audio_answer", "audio_base64": _audio_b64()})
        err2 = ws.receive_json()
        assert err2["code"] == "stt_empty_transcript"
        assert err2["recoverable"] is True
        assert err2["mode"] == "text"

        ws.send_json({"event": "audio_answer", "audio_base64": _audio_b64()})
        transcript = ws.receive_json()
        assert transcript == {"event": "transcript", "text": "Recovered audio transcript."}
        q2 = ws.receive_json()
        assert q2["event"] == "question"


def test_tts_failure_on_start_delivers_text_session_without_retrying_provider() -> None:
    tts = FailingTTS(HTTPProviderError("deepgram 503"))
    app = create_app(
        llm=FakeLLM(),
        tts=tts,
        result_store=NoopResultStore(),
        session_result_store=NoopSessionStore(),
        require_auth=False,
    )

    with TestClient(app).websocket_connect("/ws/interview") as ws:
        ws.send_json(_start_payload("intv_tts_start"))
        greeting = ws.receive_json()
        q1 = ws.receive_json()

        assert greeting["event"] == "greeting"
        assert greeting["text"]
        assert greeting["audio_base64"] is None
        assert greeting["audio_available"] is False
        assert greeting["mode"] == "text"
        assert greeting["tts_error"] == "deepgram 503"

        assert q1["event"] == "question"
        assert q1["text"]
        assert q1["audio_base64"] is None
        assert q1["audio_available"] is False
        assert q1["mode"] == "text"
        assert q1["tts_error"] == "deepgram 503"
        assert tts.calls == 1

        ws.send_json({"event": "answer", "text": "I build backend services in Python."})
        q2 = ws.receive_json()
        assert q2["event"] == "question"
        assert q2["audio_base64"] is None
        assert q2["mode"] == "text"
        assert tts.calls == 1

        ws.send_json({"event": "finish"})
        result_event = ws.receive_json()
        assert result_event["event"] == "result"


def test_empty_tts_bytes_degrades_honestly_to_text_mode() -> None:
    app = create_app(
        llm=FakeLLM(),
        tts=EmptyTTS(),
        result_store=NoopResultStore(),
        session_result_store=NoopSessionStore(),
        require_auth=False,
    )

    with TestClient(app).websocket_connect("/ws/interview") as ws:
        ws.send_json(_start_payload("intv_tts_empty"))
        greeting = ws.receive_json()
        q1 = ws.receive_json()

        assert greeting["event"] == "greeting"
        assert greeting["audio_base64"] is None
        assert greeting["audio_available"] is False
        assert greeting["mode"] == "text"
        assert "empty audio" in greeting["tts_error"].lower()
        assert q1["event"] == "question"
        assert q1["mode"] == "text"


def test_mid_session_tts_failure_keeps_prior_voice_payload_shape_and_degrades() -> None:
    tts = FlakyTTS(fail_on_call=3, exc=TimeoutError("deepgram timed out"))
    app = create_app(
        llm=FakeLLM(),
        tts=tts,
        result_store=NoopResultStore(),
        session_result_store=NoopSessionStore(),
        require_auth=False,
    )

    with TestClient(app).websocket_connect("/ws/interview") as ws:
        ws.send_json(_start_payload("intv_tts_mid"))
        greeting = ws.receive_json()
        q1 = ws.receive_json()
        assert set(greeting.keys()) == {"event", "text", "audio_base64"}
        assert set(q1.keys()) == {"event", "text", "audio_base64"}

        ws.send_json({"event": "answer", "text": "I owned the Order API service."})
        q2 = ws.receive_json()
        assert q2["event"] == "question"
        assert q2["audio_base64"] is None
        assert q2["audio_available"] is False
        assert q2["mode"] == "text"
        assert "timed out" in q2["tts_error"]
        assert tts.calls == 3

        ws.send_json({"event": "answer", "text": "I added idempotency keys and retries."})
        q3 = ws.receive_json()
        assert q3["event"] == "question"
        assert q3["mode"] == "text"
        assert tts.calls == 3


def test_invalid_message_payload_mid_session_returns_recoverable_error() -> None:
    app = create_app(
        llm=FakeLLM(),
        tts=HealthyTTS(),
        result_store=NoopResultStore(),
        session_result_store=NoopSessionStore(),
        require_auth=False,
    )

    with TestClient(app).websocket_connect("/ws/interview") as ws:
        ws.send_json(_start_payload("intv_validation"))
        ws.receive_json()  # greeting
        ws.receive_json()  # q1

        ws.send_json({"event": "answer", "text": "   "})
        err = ws.receive_json()
        assert err["event"] == "error"
        assert err["recoverable"] is True

        ws.send_json({"event": "audio_answer", "audio_base64": "%%%invalid%%%"})
        err2 = ws.receive_json()
        assert err2["event"] == "error"
        assert err2["recoverable"] is True

        ws.send_json({"event": "answer", "text": "Valid answer after bad payloads."})
        q2 = ws.receive_json()
        assert q2["event"] == "question"


def test_fatal_finish_error_emits_error_and_closes_socket() -> None:
    app = create_app(
        llm=FakeLLM(),
        tts=HealthyTTS(),
        result_store=NoopResultStore(),
        session_result_store=FailingSaveSessionStore(),
        require_auth=False,
    )

    with TestClient(app).websocket_connect("/ws/interview") as ws:
        ws.send_json(_start_payload("intv_fatal_finish"))
        ws.receive_json()  # greeting
        ws.receive_json()  # q1
        ws.send_json({"event": "answer", "text": "Backend engineer with Python APIs."})
        ws.receive_json()  # q2

        ws.send_json({"event": "finish"})
        err = ws.receive_json()
        assert err["event"] == "error"
        assert err["recoverable"] is False
        assert "database unavailable" in err["message"]

        with pytest.raises(WebSocketDisconnect) as exc_info:
            ws.receive_json()
        assert exc_info.value.code == 1011


def test_fatal_auth_error_emits_error_and_closes_socket_with_1008() -> None:
    app = create_app(
        llm=FakeLLM(),
        tts=HealthyTTS(),
        result_store=NoopResultStore(),
        session_result_store=NoopSessionStore(),
        require_auth=True,
    )

    with TestClient(app).websocket_connect("/ws/interview") as ws:
        ws.send_json(_start_payload("intv_auth_fail"))
        err = ws.receive_json()
        assert err["event"] == "error"
        assert err["code"] == "authentication_error"
        assert err["recoverable"] is False

        with pytest.raises(WebSocketDisconnect) as exc_info:
            ws.receive_json()
        assert exc_info.value.code == 1008
