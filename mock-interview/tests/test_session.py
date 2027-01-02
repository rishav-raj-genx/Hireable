from agent.session import InterviewSession
from scoring.schemas import InterviewContext


class FakeLLM:
    def complete(self, system_prompt, user_prompt):
        assert "Return only valid JSON" in system_prompt
        assert "Order API" in user_prompt
        return {
            "interview_score": 78,
            "summary": "Solid answer with room for more detail.",
            "strengths": ["Clear communication"],
            "improvement_areas": ["Add measurable outcomes"],
            "dimension_scores": {
                "communication": {"score": 80, "feedback": "Clear"},
                "technical_depth": {"score": 76, "feedback": "Sound fundamentals"},
                "behavioral": {"score": 78, "feedback": "Structured response"},
            },
        }


def test_session_greets_questions_and_scores():
    session = InterviewSession(
        InterviewContext(
            candidate_name="Asha",
            target_role="Backend Engineer",
            projects=["Order API"],
            skills=["Python"],
        ),
        FakeLLM(),
    )

    assert session.greeting().startswith("Hi Asha")
    assert "Backend Engineer" in session.next_question()
    session.accept_answer("I build reliable APIs.")
    assert "Order API" in session.next_question()
    result = session.finish()

    assert result.contract_version == "v0"
    assert result.interview_score == 78
    assert result.transcript[-2].text == "I build reliable APIs."
    assert result.transcript[-1].speaker == "ai"


def test_question_plan_has_four_technical_and_two_hr_questions():
    session = InterviewSession(
        InterviewContext(
            target_role="Backend Engineer",
            projects=["Order API - idempotent payment processing"],
            skills=["Python"],
        ),
        FakeLLM(),
    )

    questions = []
    while session.has_more_questions:
        questions.append(session.next_question())

    assert len(questions) == 6
    assert "Order API" in questions[1]
    assert "Order API" in questions[2]
    assert "Python" in questions[3]
    assert "feedback" in questions[5]
    assert session.is_complete is True


def test_session_rejects_empty_answers():
    session = InterviewSession(InterviewContext(), FakeLLM())
    try:
        session.accept_answer(" ")
    except ValueError as exc:
        assert "empty" in str(exc)
    else:
        raise AssertionError("empty answer was accepted")


def test_session_finalizes_as_abandoned_without_candidate_answers():
    session = InterviewSession(
        InterviewContext(projects=["Order API"]),
        FakeLLM(),
    )
    session.greeting()
    session.next_question()

    result = session.finish()

    assert result.session_status == "abandoned"
    assert result.is_abandoned is True
    assert result.is_provisional is True
    assert result.transcript


def test_problem_2_full_configuration_and_question_bank():
    from scoring.schemas import SessionConfig

    config = SessionConfig(
        target_duration_minutes=20,
        technical_question_count=6,
        project_deep_dive_count=2,
        hr_question_count=1,
        role_category="backend",
    )
    session = InterviewSession(
        InterviewContext(
            candidate_name="Rahul",
            target_role="Senior Backend Engineer",
            projects=["Distributed Ledger", "Auth Gateway"],
            skills=["Python", "PostgreSQL", "Kafka"],
        ),
        FakeLLM(),
        config=config,
    )

    greeting = session.greeting()
    assert "20 minutes" in greeting
    assert session.target_duration_minutes == 20
    assert session.max_duration_minutes == 20

    questions = []
    while session.has_more_questions:
        questions.append(session.next_question())

    # 1 intro + 2 project + 6 technical + 1 behavioral = 10 questions
    assert len(questions) == 10
    assert len(questions) == config.total_question_target
    assert "Distributed Ledger" in questions[1]
    assert "Auth Gateway" in questions[2]
    assert "Python" in questions[3]  # skill
    # Bank questions cover concurrency, caching, or APIs
    assert any("database" in q.lower() or "cache" in q.lower() or "transaction" in q.lower() for q in questions)


def test_session_lifecycle_states_and_rejections():
    from agent.session import SessionState

    session = InterviewSession(
        InterviewContext(candidate_name="Asha", projects=["Order API"]),
        FakeLLM(),
    )
    assert session.state == SessionState.CREATED


    session.greeting()
    assert session.state == SessionState.IN_PROGRESS

    session.accept_answer("I specialize in Python microservices.")
    session.next_question()
    session.accept_answer("I designed the database replication.")

    result = session.finish()
    assert session.state == SessionState.COMPLETED
    assert result.interview_score == 78

    # Rejects accepting answers after session is completed
    try:
        session.accept_answer("Another answer")
    except ValueError as exc:
        assert "completed" in str(exc)
    else:
        raise AssertionError("accepted answer on completed session")


def test_session_adaptive_follow_up_policy():
    session = InterviewSession(
        InterviewContext(
            target_role="Backend Engineer",
            projects=["Payments Engine"],
            skills=["FastAPI"],
        ),
        FakeLLM(),
    )
    session.greeting()
    # Question 1: Intro
    session.next_question()

    # Case A: Candidate is unsure / passes -> advances without grilling
    session.accept_answer("I don't know much about that.")
    q2 = session.next_question()
    assert "Payments Engine" in q2  # advanced immediately to question 2

    # Case B: Candidate gives very brief answer on project -> nudges for details
    session.accept_answer("I built it.")
    follow_up = session.next_question()
    assert "elaborate" in follow_up.lower()  # nudge generated

    # After follow-up, next turn advances to next primary question regardless
    session.accept_answer("I used FastAPI with PostgreSQL connection pools.")
    q3 = session.next_question()
    assert "trade-off" in q3.lower() or "fastapi" in q3.lower()


def test_hard_session_uses_focus_topic_and_aggressive_scale_probe():
    from scoring.schemas import SessionConfig

    session = InterviewSession(
        InterviewContext(
            target_role="Backend Engineer",
            projects=["Payments Engine"],
            skills=["Python"],
        ),
        FakeLLM(),
        config=SessionConfig(
            difficulty="hard",
            focus_topics=["Distributed Systems"],
            technical_question_count=2,
            project_deep_dive_count=1,
            hr_question_count=1,
        ),
    )
    session.greeting()
    session.next_question()
    session.accept_answer("I built services.")

    assert session.next_question() == "How does that scale to 1 million users?"
    assert any("Distributed Systems" in question for question in session.questions)


def test_transcript_turns_include_timestamps_and_turn_ids():
    session = InterviewSession(
        InterviewContext(candidate_name="Meera"),
        FakeLLM(),
    )
    session.greeting()
    session.next_question()
    session.accept_answer("I worked on high-throughput streaming systems.")

    assert len(session.transcript) == 3
    for idx, turn in enumerate(session.transcript):
        assert turn.turn_id == idx + 1
        assert turn.timestamp_sec is not None
        assert turn.timestamp_sec >= 0


def test_hard_difficulty_faang_system_prompt():
    from scoring.schemas import SessionConfig

    session = InterviewSession(
        InterviewContext(
            candidate_name="Rahul",
            target_role="Staff Systems Engineer",
            skills=["Distributed Systems", "C++"],
        ),
        FakeLLM(),
        SessionConfig(
            target_duration_minutes=20,
            difficulty="hard",
            focus_topics=["Distributed Systems", "Memory Management"],
        ),
    )
    prompt = session.system_prompt
    assert "Principal Staff Engineer at a FAANG company" in prompt
    assert "Do not provide hints unless explicitly asked" in prompt
    assert "Probe deeply into system architecture, scalability bottlenecks, memory management, and time/space complexity trade-offs" in prompt
    assert "If the candidate gives a superficial answer, aggressively ask 'Why?' and 'How does that scale to 1 million users?'" in prompt
    assert "Monaco IDE" in prompt
    assert "algorithmic efficiency" in prompt


def test_hard_non_engineering_role_skips_scale_probe_and_refocuses_off_topic():
    from scoring.schemas import SessionConfig

    session = InterviewSession(
        InterviewContext(
            target_role="Accounts Intern",
            projects=["Monthly Invoice Reconciliation"],
            skills=["Excel", "Tally"],
        ),
        FakeLLM(),
        config=SessionConfig(
            difficulty="hard",
            technical_question_count=3,
            project_deep_dive_count=1,
            hr_question_count=1,
        ),
    )
    prompt = session.system_prompt
    assert "1 million users" not in prompt
    assert "FAANG" not in prompt
    assert "Monaco IDE" not in prompt
    assert all(q.count("?") == 1 for q in session.questions)
    assert not any("redis" in q.lower() or "database" in q.lower() for q in session.questions)

    session.greeting()
    session.next_question()
    session.accept_answer("I love playing cricket on weekends.")
    refocus = session.next_question()
    assert refocus.count("?") == 1
    assert "1 million users" not in refocus.lower()
    assert "off-topic" in refocus.lower()

    # Second off-topic reply does not loop
    session.accept_answer("Cricket is my favorite sport.")
    q2 = session.next_question()
    assert "Monthly Invoice Reconciliation" in q2


def test_hard_non_software_engineer_and_frontend_skip_backend_scale_probes():
    from scoring.schemas import SessionConfig

    for role in ("Sales Engineer", "Mechanical Engineer", "Frontend Engineer"):
        session = InterviewSession(
            InterviewContext(target_role=role, projects=["Portal Redesign"]),
            FakeLLM(),
            config=SessionConfig(difficulty="hard", technical_question_count=2),
        )
        session.greeting()
        session.next_question()  # intro
        session.next_question()  # project 1
        session.accept_answer("I worked on the main project.")
        follow_up = session.next_question()
        assert "1 million users" not in follow_up.lower()
        assert "10x traffic spike" not in follow_up.lower()


def test_follow_up_skips_already_covered_traffic_spikes_and_network_partitions():
    from scoring.schemas import SessionConfig

    session = InterviewSession(
        InterviewContext(
            target_role="Backend Engineer",
            projects=["Payments Engine", "Ledger Cluster"],
            skills=["Python"],
        ),
        FakeLLM(),
        config=SessionConfig(
            difficulty="hard",
            project_deep_dive_count=2,
            technical_question_count=2,
            hr_question_count=1,
        ),
    )
    session.greeting()
    session.next_question()  # q1 intro
    session.next_question()  # q2 project 1

    session.accept_answer(
        "We handled sudden 10x traffic spikes by pre-warming workers and using autoscaling."
    )
    q3 = session.next_question()
    assert "10x traffic spike" not in q3.lower()
    assert "1 million users" not in q3.lower()
    assert "Ledger Cluster" in q3

    # Covered network partition should not be re-asked either; when scale is covered it advances
    session.accept_answer(
        "Our Raft cluster survived network partitions with quorum writes while scaling to 1 million users."
    )
    q4 = session.next_question()
    assert "network partition" not in q4.lower()
    assert "1 million users" not in q4.lower()
    assert "python" in q4.lower()

    # Uncovered 100k load triggers a single traffic-spike probe; uncovered Raft triggers network partition
    uncovered = InterviewSession(
        InterviewContext(
            target_role="Backend Engineer",
            projects=["Payments Engine", "Ledger Cluster"],
            skills=["Python"],
        ),
        FakeLLM(),
        config=SessionConfig(
            difficulty="medium",
            project_deep_dive_count=2,
            technical_question_count=2,
            hr_question_count=1,
        ),
    )
    uncovered.greeting()
    uncovered.next_question()  # q1 intro
    uncovered.next_question()  # q2 project 1
    uncovered.accept_answer("We designed for 100k requests per second with high concurrency.")
    spike_probe = uncovered.next_question()
    assert spike_probe == "How would that design handle a sudden 10x traffic spike?"

    uncovered.accept_answer("We autoscale workers and queue excess writes.")
    q3_uncovered = uncovered.next_question()
    assert "Ledger Cluster" in q3_uncovered
    uncovered.accept_answer("We ran a multi-region Raft cluster for state coordination.")
    partition_probe = uncovered.next_question()
    assert partition_probe == "How would that system behave during a network partition?"

    # Medium mode also skips re-asking network partition even without explicit 1M-user scale
    medium = InterviewSession(
        InterviewContext(
            target_role="Backend Engineer",
            projects=["Ledger Cluster"],
            skills=["Python"],
        ),
        FakeLLM(),
        config=SessionConfig(
            difficulty="medium",
            project_deep_dive_count=1,
            technical_question_count=2,
            hr_question_count=1,
        ),
    )
    medium.greeting()
    medium.next_question()  # q1 intro
    medium.next_question()  # q2 project 1
    medium.accept_answer(
        "Our Raft cluster survived network partitions with quorum writes and leader leases."
    )
    q3_medium = medium.next_question()
    assert "network partition" not in q3_medium.lower()
    assert "python" in q3_medium.lower()


def test_partial_six_word_answer_gets_targeted_clarification_without_architecture_jargon():
    from scoring.schemas import SessionConfig

    session = InterviewSession(
        InterviewContext(
            target_role="Accounts Intern",
            projects=["Vendor Reconciliation"],
            skills=["Excel"],
        ),
        FakeLLM(),
        config=SessionConfig(
            difficulty="medium",
            project_deep_dive_count=1,
            technical_question_count=2,
            hr_question_count=1,
        ),
    )
    session.greeting()
    session.next_question()  # q1 intro
    session.next_question()  # q2 project 1

    session.accept_answer("I reconciled vendor invoices every month.")
    follow_up = session.next_question()
    assert follow_up.count("?") == 1
    assert "elaborate" in follow_up.lower()
    assert "architectural steps" not in follow_up.lower()

    # Concise complete 6-word answer advances without unnecessary follow-up
    backend = InterviewSession(
        InterviewContext(
            target_role="Backend Engineer",
            projects=["Payments Engine"],
            skills=["Python"],
        ),
        FakeLLM(),
        config=SessionConfig(
            difficulty="medium",
            project_deep_dive_count=1,
            technical_question_count=2,
            hr_question_count=1,
        ),
    )
    backend.greeting()
    backend.next_question()  # q1 intro
    backend.next_question()  # q2 project 1
    backend.accept_answer("I added retries and reduced errors.")
    next_turn = backend.next_question()
    assert "python" in next_turn.lower()


def test_question_plan_asks_single_concise_question_per_turn():
    from agent.session import (
        BACKEND_QUESTION_POOL,
        BEHAVIORAL_QUESTION_POOL,
        FRONTEND_QUESTION_POOL,
        NON_ENGINEERING_QUESTION_POOL,
        build_question_plan,
    )
    from scoring.schemas import SessionConfig

    for role in ("Backend Engineer", "Frontend Engineer", "Accounts Intern"):
        plan = build_question_plan(
            InterviewContext(
                target_role=role,
                projects=["Project Alpha", "Project Beta", "Project Gamma"],
                skills=["Python"],
                experience=["Acme Corp"],
            ),
            SessionConfig(
                technical_question_count=8,
                project_deep_dive_count=3,
                hr_question_count=3,
            ),
        )
        for item in plan:
            assert item.text.count("?") <= 1, f"Stacked question in {item.id}: {item.text}"
            assert item.text.endswith(("?", ".")), f"Unexpected ending in {item.id}: {item.text}"
            assert "what problem did it solve" not in item.text.lower()
            assert "alternative you rejected" not in item.text.lower()
            assert "failure handling, testing, and performance" not in item.text.lower()

    for pool in (
        BACKEND_QUESTION_POOL,
        FRONTEND_QUESTION_POOL,
        NON_ENGINEERING_QUESTION_POOL,
        BEHAVIORAL_QUESTION_POOL,
    ):
        for q_text, _ in pool:
            assert q_text.count("?") <= 1, f"Stacked pool question: {q_text}"


def test_follow_up_edge_cases_do_not_reuse_previous_turn_or_misclassify_unsure():
    from scoring.schemas import SessionConfig

    session = InterviewSession(
        InterviewContext(
            target_role="Backend Engineer",
            projects=["Payments Engine"],
            skills=["Python"],
        ),
        FakeLLM(),
        config=SessionConfig(difficulty="hard", project_deep_dive_count=1, technical_question_count=2),
    )
    session.greeting()
    session.next_question()  # q1 intro
    session.accept_answer("I built services.")
    q1_follow = session.next_question()
    assert q1_follow == "How does that scale to 1 million users?"

    # Calling next_question without answering the follow-up must not reuse the previous turn
    q2 = session.next_question()
    assert "Payments Engine" in q2

    # Calling next_question again with no answer for q2 must advance rather than reuse q1's answer
    q3 = session.next_question()
    assert "python" in q3.lower()

    # Unsure detection must not false-positive on 'password' or 'passed'
    session.accept_answer("I handled password hashing and passed all integration tests.")
    follow_or_next = session.next_question()
    assert "scale to 1 million users" in follow_or_next.lower()

    # Whitespace-only target_role falls back cleanly instead of staying blank
    from agent.session import build_question_plan

    plan = build_question_plan(
        InterviewContext(target_role="   ", projects=["   "]),
        SessionConfig(difficulty="medium", role_category="accounts"),
    )
    assert "your target role" in plan[0].text.lower()
    assert "strongest project" in plan[1].text.lower()


def test_conversational_acknowledgment_uses_word_boundaries_and_avoids_false_praise():
    from agent.session import _generate_conversational_acknowledgment

    # Substrings inside ordinary words must not trigger unsure or tech praise.
    for ordinary in (
        "My main goal was sharing clear information through a simple form.",
        "I am interested in learning more about customer stories.",
        "We rotated the password after a user skipped the optional step.",
    ):
        ack = _generate_conversational_acknowledgment(ordinary)
        assert "bounds of your experience" not in ack
        assert "clean data contracts" not in ack
        assert "walking me through that approach" not in ack

    # Off-topic replies get a neutral transition, not invented praise.
    off_topic = _generate_conversational_acknowledgment(
        "I like cricket and watching movies on the weekend with friends."
    )
    assert "walking me through that approach" not in off_topic
    assert "excellent" not in off_topic.lower()
    assert "thoughtful" not in off_topic.lower()

    # Real standalone terms still match cleanly.
    assert "bounds of your experience" in _generate_conversational_acknowledgment("I want to pass")
    assert "bounds of your experience" in _generate_conversational_acknowledgment("skip")
    assert "Rest" in _generate_conversational_acknowledgment("I built a REST service for orders.")
    assert "Orm" in _generate_conversational_acknowledgment("We used an ORM for migrations.")
    assert "Go" in _generate_conversational_acknowledgment("I wrote the worker in Go.")
    assert "algorithmic trade-offs" in _generate_conversational_acknowledgment(
        "The lookup runs in O(n) time."
    )



