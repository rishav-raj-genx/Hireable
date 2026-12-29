from src.job_discovery.boolean_parser import BooleanSearchParser


def test_boolean_and_operator():
    query = "React AND TypeScript"
    assert BooleanSearchParser.matches(query, "We are looking for a React and TypeScript engineer.")
    assert not BooleanSearchParser.matches(query, "Looking for a React developer with Python.")


def test_boolean_or_operator():
    query = "React OR Vue"
    assert BooleanSearchParser.matches(query, "Looking for a Vue developer")
    assert BooleanSearchParser.matches(query, "Looking for a React developer")
    assert not BooleanSearchParser.matches(query, "Looking for an Angular developer")


def test_boolean_parentheses_and_quotes():
    query = '("React" OR "Next.js") AND (intern OR internship) AND (remote OR "Bangalore")'

    text_match = "We have an opening for a Next.js Intern based in Bangalore or Remote."
    assert BooleanSearchParser.matches(query, text_match)

    text_no_role = "Senior React Architect in Bangalore."
    assert not BooleanSearchParser.matches(query, text_no_role)


def test_boolean_not_operator():
    query = "Python AND NOT Senior"
    assert BooleanSearchParser.matches(query, "Junior Python Developer")
    assert not BooleanSearchParser.matches(query, "Senior Python Developer")


def test_build_query_from_profile():
    query = BooleanSearchParser.build_query_from_profile(
        skills=["React", "Node.js"],
        target_role="Frontend Intern",
        locations=["Remote", "Bangalore"],
    )
    assert '("React" OR "Node.js")' in query
    assert "Remote" in query


def test_malformed_boolean_query_raises_value_error():
    import pytest

    with pytest.raises(ValueError, match="Invalid query|unparsed tokens|Unclosed|Mismatched"):
        BooleanSearchParser.matches("Python AND (Senior OR", "Python Senior")

    with pytest.raises(ValueError):
        BooleanSearchParser.matches("Python AND AND Java", "Python Java")

    with pytest.raises(ValueError):
        BooleanSearchParser.matches("Python NOT", "Python")


def test_special_char_skills_and_boundaries():
    assert BooleanSearchParser.matches("C++ AND Linux", "Skills: C++, Python, Linux")
    assert BooleanSearchParser.matches("C# AND .NET", "Experience with C#/.NET Core")
    assert BooleanSearchParser.matches("Node.js", "Backend APIs using Node.js and SQL")
    assert BooleanSearchParser.matches("Java", "Experience in Java.")
    assert not BooleanSearchParser.matches("Java", "Experience in JavaScript")
    assert not BooleanSearchParser.matches("C", "Skills: C++, C#")
    assert not BooleanSearchParser.matches(".NET", "Hosted at https://example.net/jobs")


def test_build_query_preserves_two_letter_role_terms_and_avoids_eng_pollution():
    hr_query = BooleanSearchParser.build_query_from_profile(
        skills=["Communication"],
        target_role="HR Trainee",
        locations=["India"],
    )
    assert '"HR"' in hr_query
    assert '"Engineer"' not in hr_query
    assert '"Developer"' not in hr_query

    qa_query = BooleanSearchParser.build_query_from_profile(
        skills=["Selenium"],
        target_role="QA Intern",
        locations=["Remote"],
    )
    assert '"QA"' in qa_query
