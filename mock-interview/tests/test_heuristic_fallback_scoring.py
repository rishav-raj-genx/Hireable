from __future__ import annotations

from scoring.prompt import parse_scoring_result
from scoring.schemas import InterviewContext, TranscriptTurn


def _score(text: str, context: InterviewContext | None = None):
    return parse_scoring_result(
        "500 upstream error",
        [TranscriptTurn(speaker="student", text=text, turn_id=1)],
        context,
    )


def test_fallback_ranks_correct_and_paraphrase_above_partial_incorrect_and_filler() -> None:
    ctx = InterviewContext(
        target_role="Backend Engineer",
        skills=["Python", "PostgreSQL", "idempotency"],
    )
    full = _score(
        "I used PostgreSQL transactions with an idempotency key in Python to prevent duplicate writes.",
        ctx,
    )
    paraphrase = _score(
        "To stop repeated requests creating duplicates, we enforced unique idempotency keys inside atomic Postgres transactions.",
        ctx,
    )
    partial = _score("We used PostgreSQL.", ctx)
    incorrect = _score("HTTP GET deletes tables and TCP has no reliability.", ctx)
    incorrect_padded = _score(
        "Um like basically HTTP GET deletes tables and TCP has no reliability "
        + " ".join(["basically like you know actually"] * 30),
        ctx,
    )
    keyword_stuffed = _score("Python PostgreSQL idempotency " * 15, ctx)
    filler_only = _score("Um like basically " * 60, ctx)

    assert full.interview_score is not None
    assert paraphrase.interview_score is not None
    assert partial.interview_score is not None
    assert incorrect.interview_score is not None
    assert incorrect_padded.interview_score is not None
    assert keyword_stuffed.interview_score is not None
    assert filler_only.interview_score is not None

    assert full.interview_score > partial.interview_score
    assert paraphrase.interview_score > partial.interview_score
    assert abs(full.interview_score - paraphrase.interview_score) <= 10.0
    assert partial.interview_score > incorrect.interview_score
    assert incorrect_padded.interview_score <= incorrect.interview_score
    assert keyword_stuffed.interview_score < partial.interview_score
    assert filler_only.interview_score == 0.0
    assert filler_only.dimensions["communication"].score == 0
    assert filler_only.dimensions["technical_depth"].score == 0
    assert filler_only.dimensions["behavioral"].score == 0


def test_fallback_aligns_equivalent_paraphrases_identically_without_skill_list() -> None:
    a = _score(
        "I used PostgreSQL transactions with an idempotency key to prevent duplicate writes."
    )
    b = _score(
        "To stop repeated requests creating duplicates, we enforced unique idempotency keys inside atomic Postgres transactions."
    )

    assert a.interview_score is not None
    assert b.interview_score is not None
    assert a.interview_score == b.interview_score
    assert a.dimensions["technical_depth"].score == b.dimensions["technical_depth"].score
    assert a.dimensions["communication"].score == b.dimensions["communication"].score


def test_fallback_marks_inaudible_empty_and_ai_only_as_unassessable() -> None:
    ctx = InterviewContext(target_role="Backend Engineer", skills=["Python", "PostgreSQL"])

    empty = parse_scoring_result("500 upstream error", [], ctx)
    ai_only = parse_scoring_result(
        "500 upstream error",
        [TranscriptTurn(speaker="ai", text="Tell me about yourself.", turn_id=1)],
        ctx,
    )
    inaudible = parse_scoring_result(
        "500 upstream error",
        [TranscriptTurn(speaker="student", text="[inaudible]", turn_id=1)],
        ctx,
    )
    unintelligible = parse_scoring_result(
        "500 upstream error",
        [TranscriptTurn(speaker="student", text="(unintelligible) ... ", turn_id=1)],
        ctx,
    )

    for res in (empty, ai_only, inaudible, unintelligible):
        assert res.evaluation_mode == "unassessable"
        assert res.interview_score is None
        assert res.is_fallback is True
        assert res.is_provisional is True
        assert res.session_status == "abandoned"
        assert all(dim.score is None for dim in res.dimensions.values())
        assert "[UNASSESSABLE]" in res.summary

    assert inaudible.marking_deferred is True
    assert inaudible.deferred_turn_ids == [1]
    assert inaudible.summary.startswith("[MARKING DEFERRED - STT/DISPUTED FACTS]")


def test_fallback_mixed_inaudible_turn_scores_only_assessable_turns() -> None:
    ctx = InterviewContext(skills=["Python", "PostgreSQL", "idempotency"])
    transcript = [
        TranscriptTurn(speaker="student", text="[inaudible]", turn_id=1),
        TranscriptTurn(
            speaker="student",
            text="I used PostgreSQL transactions with an idempotency key in Python to prevent duplicate writes.",
            turn_id=2,
        ),
    ]
    res = parse_scoring_result("500 error", transcript, ctx)
    assert res.marking_deferred is True
    assert res.deferred_turn_ids == [1]
    assert res.evaluation_mode == "uncalibrated_heuristic_fallback"
    assert res.interview_score is not None and res.interview_score >= 60.0


def test_fallback_avoids_substring_false_skill_matches() -> None:
    ctx = InterviewContext(skills=["Java", "Go", "C"])
    with_js = _score("I built a good JavaScript algorithm for consistency.", ctx)
    assert with_js.interview_score is not None
    assert "Addressed relevant skill concepts:" not in with_js.strengths[0]
    assert "Java" not in with_js.strengths[0]
    assert "Go" not in with_js.strengths[0]

    non_tech = _score("I wrote a good cargo logic script in class.", ctx)
    assert non_tech.dimensions["technical_depth"].score == 0
    assert non_tech.strengths[0] == "No target technical concepts were verified by the fallback rubric."
