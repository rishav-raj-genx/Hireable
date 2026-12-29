from agent.context_adapter import adapt_resume
from agent.session import build_agent_system_prompt
from livekit_worker import _interview_instructions, _session_config_from_metadata
from scoring.schemas import InterviewContext, SessionConfig


def test_adapt_resume_uses_resume_target_role_and_preserves_job_metadata():
    ctx = adapt_resume(
        {
            "resume": {
                "target_role": "Data Engineer",
                "parsedText": "Built ETL pipelines on Airflow and Spark.",
                "keySkills": ["Python", "SQL"],
            },
            "job": {
                "id": "job_51",
                "company": "Acme Analytics",
                "location": "Bengaluru",
                "description": "Own batch and streaming ETL reliability.",
                "responsibilities": ["Maintain Airflow DAGs", "Monitor SLA latency"],
                "preferred_skills": ["dbt", "Kafka"],
            },
            "config": {
                "companyType": "product_based",
                "customInstructions": "Probe partitioning strategies and backfill safety.",
            },
        }
    )

    assert ctx.target_role == "Data Engineer"
    assert ctx.job_id == "job_51"
    assert ctx.target_company == "Acme Analytics"
    assert ctx.company_type == "product_based"
    assert ctx.job_location == "Bengaluru"
    assert ctx.job_description == "Own batch and streaming ETL reliability."
    assert ctx.responsibilities == ["Maintain Airflow DAGs", "Monitor SLA latency"]
    assert ctx.preferred_skills == ["dbt", "Kafka"]
    assert ctx.custom_instructions == "Probe partitioning strategies and backfill safety."


def test_prompts_and_worker_config_include_company_jd_and_custom_instructions():
    metadata = {
        "jobId": "job_88",
        "targetRole": "Backend Engineer",
        "targetCompany": "Stripe",
        "companyType": "product_based",
        "customInstructions": "Ask about idempotency keys and webhook retries.",
        "job": {
            "id": "job_88",
            "title": "Backend Engineer",
            "company": "Stripe",
            "location": "Dublin",
            "description": "Design resilient payments APIs with strong consistency.",
            "responsibilities": ["Ship payment APIs", "Lead incident reviews"],
            "preferredSkills": ["Ruby", "Go"],
        },
        "config": {
            "difficulty": "medium",
            "durationMinutes": 15,
            "focusAreas": ["Idempotency", "APIs"],
        },
    }

    ctx = adapt_resume(metadata)
    cfg = _session_config_from_metadata(metadata, ctx)

    assert cfg.job_id == "job_88"
    assert cfg.target_company == "Stripe"
    assert cfg.company_type == "product_based"
    assert cfg.custom_instructions == "Ask about idempotency keys and webhook retries."
    assert cfg.job_description == "Design resilient payments APIs with strong consistency."

    for prompt in (
        build_agent_system_prompt(ctx, cfg),
        _interview_instructions(ctx, cfg),
    ):
        assert "Stripe" in prompt
        assert "product based" in prompt
        assert "Dublin" in prompt
        assert "Ship payment APIs; Lead incident reviews" in prompt
        assert "Ruby, Go" in prompt
        assert "Design resilient payments APIs with strong consistency." in prompt
        assert "Ask about idempotency keys and webhook retries." in prompt


def test_prompts_omit_empty_job_context_labels():
    ctx = InterviewContext(target_role="Backend Engineer")
    cfg = SessionConfig()
    prompt = build_agent_system_prompt(ctx, cfg)
    assert "Target company context" not in prompt
    assert "Company type:" not in prompt
    assert "Job location:" not in prompt
    assert "Role responsibilities:" not in prompt
    assert "Preferred skills:" not in prompt
    assert "Candidate custom interviewer instructions:" not in prompt
