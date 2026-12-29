from __future__ import annotations

from fastapi.testclient import TestClient

from agent.session import InterviewSession
from app import create_app
from scoring.schemas import InterviewContext, SessionConfig


class FakeLLM:
    def complete(self, system_prompt: str, user_prompt: str) -> dict[str, object]:
        return {
            "interview_score": 80,
            "summary": "Completed interview.",
            "strengths": ["Clear answers"],
            "improvement_areas": ["Add metrics"],
            "dimensions": {
                "communication": {"score": 80, "feedback": "Clear."},
                "technical_depth": {"score": 80, "feedback": "Solid."},
                "behavioral": {"score": 80, "feedback": "Balanced."},
            },
        }


class HealthyTTS:
    def synthesize(self, text: str) -> bytes:
        return f"audio:{text}".encode()


class NoopResultStore:
    def save(self, student_id: str, result: object) -> None:
        return None


class NoopSessionStore:
    def save_transcript(self, interview_id: str, transcript: object) -> None:
        return None

    def save(self, interview_id: str, result: object) -> None:
        return None


def test_unclear_numbers_prompt_clarification_instead_of_engineering_follow_up() -> None:
    session = InterviewSession(
        InterviewContext(target_role="Backend Engineer", projects=["Payments API"], skills=["Python"]),
        FakeLLM(),
        config=SessionConfig(difficulty="medium", project_deep_dive_count=1, technical_question_count=2),
    )
    session.greeting()
    session.next_question()  # intro
    session.next_question()  # project

    session.accept_answer("fifty fifteen maybe")
    follow_up = session.next_question()
    assert session.question_number == 2
    assert "fifty" in follow_up.lower()
    assert "fifteen" in follow_up.lower()
    assert "which value" in follow_up.lower()
    assert "architectural steps" not in follow_up.lower()
    assert "off-topic" not in follow_up.lower()

    # Clarifying the number advances cleanly to the next primary question
    session.accept_answer("fifty")
    q3 = session.next_question()
    assert session.question_number == 3
    assert "python" in q3.lower()


def test_self_correction_confirms_updated_value_and_advances_on_confirmation() -> None:
    session = InterviewSession(
        InterviewContext(target_role="Backend Engineer", projects=["Payments API"], skills=["Python"]),
        FakeLLM(),
        config=SessionConfig(difficulty="hard", project_deep_dive_count=1, technical_question_count=2),
    )
    session.greeting()
    session.next_question()  # intro
    session.next_question()  # project

    session.accept_answer("We cut p99 latency to fifteen ... sorry, fifty ms.")
    confirmation = session.next_question()
    assert session.question_number == 2
    assert "fifty" in confirmation.lower()
    assert "fifteen" in confirmation.lower()
    assert "confirm" in confirmation.lower()

    # Even in hard mode, confirming the updated value advances cleanly without scale grilling
    session.accept_answer("Yes, fifty ms.")
    q3 = session.next_question()
    assert session.question_number == 3
    assert "python" in q3.lower()


def test_confident_numeric_ranges_do_not_trigger_unclear_number_clarification() -> None:
    session = InterviewSession(
        InterviewContext(target_role="Backend Engineer", projects=["Payments API"], skills=["Python"]),
        FakeLLM(),
        config=SessionConfig(difficulty="medium", project_deep_dive_count=1, technical_question_count=2),
    )
    session.greeting()
    session.next_question()  # intro
    session.next_question()  # project

    session.accept_answer("We reduced p99 latency from 200ms to 50ms by adding Redis caching.")
    q3 = session.next_question()
    assert session.question_number == 3
    assert "which value" not in q3.lower()
    assert "confirm" not in q3.lower()


def test_silence_marker_prompts_clarification_instead_of_off_topic() -> None:
    session = InterviewSession(
        InterviewContext(target_role="Backend Engineer", projects=["Payments API"], skills=["Python"]),
        FakeLLM(),
    )
    session.greeting()
    session.next_question()  # intro

    session.accept_answer("[silence]")
    clarify = session.next_question()
    assert session.question_number == 1
    assert "didn't catch" in clarify.lower()
    assert "off-topic" not in clarify.lower()


def test_ws_empty_answer_repeat_pause_resume_keep_socket_alive() -> None:
    app = create_app(
        llm=FakeLLM(),
        tts=HealthyTTS(),
        result_store=NoopResultStore(),
        session_result_store=NoopSessionStore(),
        require_auth=False,
    )

    with TestClient(app).websocket_connect("/ws/interview") as ws:
        ws.send_json(
            {
                "event": "start",
                "interview_id": "intv_controls_1",
                "resume": {
                    "name": "Asha",
                    "target_role": "Backend Engineer",
                    "text": "SKILLS\nPython\nPROJECTS\nOrder API",
                },
            }
        )
        greeting = ws.receive_json()
        q1 = ws.receive_json()
        assert greeting["event"] == "greeting"
        assert q1["event"] == "question"

        # Empty / blank answer clarifies without error or closing socket
        ws.send_json({"event": "answer", "text": "   "})
        clarify = ws.receive_json()
        assert clarify["event"] == "clarification"
        assert clarify["kind"] == "silence"
        assert clarify["question_number"] == 1

        # Repeat returns current question without advancing question_number
        ws.send_json({"event": "repeat"})
        repeated = ws.receive_json()
        assert repeated["event"] == "repeated"
        assert repeated["text"] == q1["text"]
        assert repeated["question_number"] == 1
        assert repeated["audio_base64"]

        # Pause and same-socket resume keep session alive without closing
        ws.send_json({"event": "pause"})
        paused = ws.receive_json()
        assert paused["event"] == "paused"
        assert paused["paused"] is True
        assert paused["question_number"] == 1

        ws.send_json({"event": "resume", "interview_id": "intv_controls_1"})
        resumed = ws.receive_json()
        assert resumed["event"] == "resumed"
        assert resumed["paused"] is False
        assert resumed["question_number"] == 1

        # Different interview_id on active socket returns recoverable error without killing socket
        ws.send_json({"event": "resume", "interview_id": "other_interview"})
        err = ws.receive_json()
        assert err["event"] == "error"
        assert err["recoverable"] is True

        # Self-correction triggers confirmation, then candidate confirms and finishes
        ws.send_json({"event": "answer", "text": "We reduced latency from fifteen ... sorry, fifty."})
        confirm = ws.receive_json()
        assert confirm["event"] == "question"
        assert "fifty" in confirm["text"].lower()
        assert "fifteen" in confirm["text"].lower()

        ws.send_json({"event": "answer", "text": "Yes, fifty."})
        q2 = ws.receive_json()
        assert q2["event"] == "question"
        assert "Order API" in q2["text"]

        ws.send_json({"event": "finish"})
        result = ws.receive_json()
        assert result["event"] == "result"
        student_turns = [t for t in result["result"]["transcript"] if t["speaker"] == "student"]
        assert len(student_turns) == 2
