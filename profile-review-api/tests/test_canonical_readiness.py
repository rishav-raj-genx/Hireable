from ai_reviewer import ReviewResult
from main import _build_analyze_response, _compute_canonical_readiness_score


def _make_resume_review(score: int) -> ReviewResult:
    return ReviewResult(
        score=score,
        page_count=1,
        is_one_page=True,
        is_ats_friendly=True,
        uses_action_verbs=True,
        has_spelling_or_grammar_issues=False,
        has_clean_visual_layout=True,
        specific_fixes=[],
    )


def test_canonical_readiness_score_weights_and_half_up_rounding() -> None:
    # Shared parity vector with frontend-core and automation-and-job-discovery
    assert (
        _compute_canonical_readiness_score(
            resume=80,
            projects=82,
            mock_interview=85,
            github=75,
            coding_practice=85,
            linkedin=90,
            co_curricular=60,
        )
        == 81.0
    )

    # Half-up boundary checks (must not use Python banker's rounding)
    assert (
        _compute_canonical_readiness_score(
            resume=70,
            projects=74,
            mock_interview=75,
            github=75,
            coding_practice=80,
            linkedin=80,
            co_curricular=80,
        )
        == 75.0
    )
    assert _compute_canonical_readiness_score(resume=80) == 20.0
    assert _compute_canonical_readiness_score(resume=150) == 25.0
    assert _compute_canonical_readiness_score(resume=-20) == 0.0


def test_build_analyze_response_uses_canonical_weighted_total_not_unweighted_mean() -> None:
    response = _build_analyze_response(
        resume_review=_make_resume_review(80),
        github_review=None,
        linkedin_review=None,
        leetcode_review=None,
        resume_context="",
        resume_error=None,
        github_error=None,
        linkedin_error=None,
        leetcode_error=None,
    )
    assert response.document_review_subtotal == 80.0
    assert response.total_readiness_score == 20.0

    errored = _build_analyze_response(
        resume_review=_make_resume_review(80),
        github_review=None,
        linkedin_review=None,
        leetcode_review=None,
        resume_context="",
        resume_error="Temporary parser outage",
        github_error=None,
        linkedin_error=None,
        leetcode_error=None,
    )
    assert errored.total_readiness_score == 0.0
