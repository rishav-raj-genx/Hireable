from types import SimpleNamespace
from typing import cast

from github.Repository import Repository

from github_service import _inspect_repository


class FakeRepository:
    name = "placement-copilot"
    description = "Placement readiness platform"
    language = "Python"
    stargazers_count = 4
    forks_count = 1
    fork = False

    @staticmethod
    def get_readme() -> SimpleNamespace:
        return SimpleNamespace(decoded_content=b"# Placement Copilot\nDetailed setup and usage.")

    @staticmethod
    def get_contents(path: str) -> list[SimpleNamespace]:
        assert path == ""
        return [
            SimpleNamespace(type="dir", name="src"),
            SimpleNamespace(type="dir", name="tests"),
            SimpleNamespace(type="file", name="pyproject.toml"),
        ]


class MockRepoWithReadabilityAndHistorySecrets:
    name = "fullstack-service"
    description = "Fullstack application with detailed documentation"
    language = "TypeScript"
    stargazers_count = 10
    forks_count = 2
    fork = False

    @staticmethod
    def get_readme() -> SimpleNamespace:
        return SimpleNamespace(
            decoded_content=b"# Fullstack Service\n## Setup and Installation\nRun `pnpm install` then `pnpm dev` to start."
        )

    @staticmethod
    def get_contents(path: str):
        if path == "":
            return [
                SimpleNamespace(type="dir", name="src"),
                SimpleNamespace(type="file", name="package.json"),
                SimpleNamespace(type="file", name="tsconfig.json"),
            ]
        if path == "src":
            return [
                SimpleNamespace(type="file", name="server.ts"),
            ]
        if path == "src/server.ts":
            code = (
                "/**\n * Application server entrypoint.\n */\n"
                "import express from 'express';\n\n"
                "const app = express();\n"
                "// Middleware configuration\n"
                "app.use(express.json());\n\n"
                "export default app;\n"
            )
            return SimpleNamespace(decoded_content=code.encode("utf-8"))
        return []

    @staticmethod
    def get_commits():
        return [
            SimpleNamespace(
                sha="a1b2c3d4e5f6",
                commit=SimpleNamespace(message="fix: remove leaked API key from config"),
                files=[
                    SimpleNamespace(
                        filename="src/config.ts",
                        patch="+ const key = 'sk-abcdef1234567890abcdef123456789012';",
                    )
                ],
            )
        ]


def test_repository_inspection_checks_readme_and_code_structure() -> None:
    review = _inspect_repository(cast(Repository, FakeRepository()))

    assert review["has_readme"] is True
    assert review["readme_length"] > 0
    structure = review["structure"]
    assert isinstance(structure, dict)
    assert structure["has_source_directory"] is True
    assert structure["has_tests"] is True
    assert structure["has_dependency_manifest"] is True

    # Deep inspection: source readability, setup instructions, and commit history secrets
    deep_review = _inspect_repository(cast(Repository, MockRepoWithReadabilityAndHistorySecrets()))
    assert deep_review["has_setup_instructions"] is True
    assert "pnpm install" in " ".join(deep_review["setup_commands_found"])
    assert deep_review["has_committed_secrets"] is True
    assert len(deep_review["history_secrets"]) > 0
    assert any("sk-" in s or "API Key" in s or "previously committed" in s for s in deep_review["history_secrets"])
    assert deep_review["source_files_analyzed"] == 1
    assert deep_review["code_readability_score"] >= 75
    assert len(deep_review["code_readability_comments"]) > 0


def test_fetch_github_data_handles_404_resiliently(monkeypatch) -> None:
    from github import Github, UnknownObjectException
    from github_service import fetch_github_data

    def mock_get_user(self, username: str):
        raise UnknownObjectException(404, {"message": "Not Found"}, {})

    monkeypatch.setattr(Github, "get_user", mock_get_user)

    result = fetch_github_data("nonexistent_user_999", force_refresh=True)
    assert result["score"] == 0
    assert result["username"] == "nonexistent_user_999"
    assert "not found" in str(result["reason"]).lower()


def test_extract_github_username() -> None:
    from github_service import extract_github_username

    assert extract_github_username("https://github.com/rishav-raj-genx") == "rishav-raj-genx"
    assert extract_github_username("https://github.com/rishav-raj-genx/") == "rishav-raj-genx"
    assert extract_github_username("https://github.com/rishav-raj-genx?tab=repositories") == "rishav-raj-genx"
    assert extract_github_username("https://github.com/rishav-raj-genx#intro") == "rishav-raj-genx"
    assert extract_github_username("http://github.com/rishav-raj-genx") == "rishav-raj-genx"
    assert extract_github_username("@rishav-raj-genx") == "rishav-raj-genx"
    assert extract_github_username("rishav-raj-genx") == "rishav-raj-genx"
    assert extract_github_username("") == ""


def test_fetch_github_data_sanitizes_full_url(monkeypatch) -> None:
    from github import Github
    from github_service import fetch_github_data

    called_username = []

    def mock_get_user(self, username: str):
        called_username.append(username)
        mock_user = SimpleNamespace(
            login="rishav-raj-genx",
            name="Rishav",
            bio="Software Engineer",
            public_repos=5,
            followers=10,
            following=5,
            get_repos=lambda: [],
        )
        return mock_user

    monkeypatch.setattr(Github, "get_user", mock_get_user)

    result = fetch_github_data("https://github.com/rishav-raj-genx", force_refresh=True)
    assert called_username == ["rishav-raj-genx"]
    assert result["username"] == "rishav-raj-genx"
    assert result["public_repos"] == 5


def test_monorepo_nested_tests_detected_and_weak_false_positives_rejected(monkeypatch) -> None:
    from datetime import datetime, timezone
    from ai_reviewer import evaluate_github
    from github_service import _inspect_repository_with_meta

    monkeypatch.setenv("LLM_PROVIDER", "static")
    now = datetime.now(timezone.utc)

    class MonorepoRepo:
        owner = SimpleNamespace(login="monodev")
        name = "fullstack-monorepo"
        full_name = "monodev/fullstack-monorepo"
        description = "Structured monorepo with nested backend tests"
        language = "Python"
        homepage = "https://monorepo.example.com"
        stargazers_count = 1
        forks_count = 0
        fork = False
        pushed_at = now

        @staticmethod
        def get_readme() -> SimpleNamespace:
            content = (
                "# Fullstack Monorepo\n\n"
                "## Architecture\n"
                "```mermaid\n"
                "flowchart LR\n"
                "  Frontend --> Backend\n"
                "  Backend --> Postgres\n"
                "```\n\n"
                "## Setup\n"
                "Run `pnpm install` and `uv run pytest`.\n"
                + ("Details about deployment, testing, and API design. " * 4)
            )
            return SimpleNamespace(decoded_content=content.encode("utf-8"))

        @staticmethod
        def get_contents(path: str):
            tree = {
                "": [
                    SimpleNamespace(type="dir", name="backend"),
                    SimpleNamespace(type="dir", name=".github"),
                    SimpleNamespace(type="file", name="pyproject.toml"),
                    SimpleNamespace(type="file", name="ruff.toml"),
                    SimpleNamespace(type="file", name="LICENSE"),
                ],
                "backend": [
                    SimpleNamespace(type="dir", name="tests"),
                    SimpleNamespace(type="file", name="app.py"),
                ],
                "backend/tests": [
                    SimpleNamespace(type="file", name="test_api.py"),
                ],
                "backend/app.py": SimpleNamespace(
                    decoded_content=b"# FastAPI app\ndef health() -> dict[str, str]:\n    return {'status': 'ok'}\n"
                ),
                ".github": [
                    SimpleNamespace(type="dir", name="workflows"),
                ],
                ".github/workflows": [
                    SimpleNamespace(type="file", name="ci.yml"),
                ],
            }
            return tree.get(path, [])

        @staticmethod
        def get_commits():
            return [
                SimpleNamespace(
                    sha="11111112222222",
                    author=SimpleNamespace(login="monodev"),
                    commit=SimpleNamespace(message="feat: add API tests"),
                    files=[],
                )
            ]

    class WeakFalsePositiveRepo:
        owner = SimpleNamespace(login="weakdev")
        name = "popular-weak-repo"
        full_name = "weakdev/popular-weak-repo"
        description = "Popular repo with misleading filenames and prose"
        language = "Python"
        homepage = ""
        stargazers_count = 120
        forks_count = 30
        fork = False
        pushed_at = now

        @staticmethod
        def get_readme() -> SimpleNamespace:
            content = (
                "# Popular Weak Repo\n\n"
                "We plan to add a mermaid diagram later and maybe plantuml too.\n"
                "## Setup\n"
                "Run `python main.py`.\n"
                + ("Extra marketing text without any architecture diagram. " * 4)
            )
            return SimpleNamespace(decoded_content=content.encode("utf-8"))

        @staticmethod
        def get_contents(path: str):
            tree = {
                "": [
                    SimpleNamespace(type="file", name="contest.py"),
                    SimpleNamespace(type="file", name="pyproject.toml"),
                    SimpleNamespace(type="dir", name=".github"),
                ],
                "contest.py": SimpleNamespace(
                    decoded_content=b"# Contest script\ndef solve(x: int) -> int:\n    return x * 2\n"
                ),
                ".github": [
                    SimpleNamespace(type="dir", name="ISSUE_TEMPLATE"),
                ],
            }
            return tree.get(path, [])

        @staticmethod
        def get_commits():
            return [
                SimpleNamespace(
                    sha="33333334444444",
                    author=SimpleNamespace(login="other-contributor"),
                    commit=SimpleNamespace(message="chore: update README"),
                    files=[],
                )
            ]

    mono_data, _ = _inspect_repository_with_meta(cast(Repository, MonorepoRepo()), target_username="monodev")
    weak_data, _ = _inspect_repository_with_meta(cast(Repository, WeakFalsePositiveRepo()), target_username="weakdev")

    assert mono_data["has_unit_tests"] is True
    assert mono_data["tests_status"] == "present"
    assert mono_data["has_ci_cd"] is True
    assert mono_data["ci_status"] == "present"
    assert mono_data["has_architecture_diagram"] is True
    assert mono_data["diagram_status"] == "present"
    assert mono_data["has_personal_contribution"] is True
    assert mono_data["personal_contribution_status"] == "present"
    assert mono_data["user_authored_commits"] == 1
    assert mono_data["has_demo_url"] is True
    assert mono_data["demo_url_status"] == "present"
    assert mono_data["homepage"] == "https://monorepo.example.com"
    assert mono_data["code_quality_score"] == 100

    assert weak_data["has_unit_tests"] is False
    assert weak_data["tests_status"] == "missing"
    assert weak_data["has_ci_cd"] is False
    assert weak_data["ci_status"] == "missing"
    assert weak_data["has_architecture_diagram"] is False
    assert weak_data["diagram_status"] == "missing"
    assert weak_data["has_personal_contribution"] is False
    assert weak_data["personal_contribution_status"] == "missing"
    assert weak_data["user_authored_commits"] == 0
    assert weak_data["has_demo_url"] is False
    assert weak_data["demo_url_status"] == "missing"
    assert weak_data["homepage"] is None
    assert weak_data["code_quality_score"] < mono_data["code_quality_score"]

    mono_review = evaluate_github(
        {
            "username": "monodev",
            "has_pinned_repos": True,
            "has_recent_commit_activity": True,
            "has_committed_secrets": False,
            "average_code_quality_score": mono_data["code_quality_score"],
            "repositories": [mono_data],
        },
        target_role="Backend Engineer",
    )
    weak_review = evaluate_github(
        {
            "username": "weakdev",
            "has_pinned_repos": True,
            "has_recent_commit_activity": True,
            "has_committed_secrets": False,
            "average_code_quality_score": weak_data["code_quality_score"],
            "repositories": [weak_data],
        },
        target_role="Backend Engineer",
    )

    assert mono_review.score > 50
    assert weak_review.score <= 50
    assert mono_review.score > weak_review.score
    assert any("author.login matching weakdev" in f.evidence for f in weak_review.findings)


def test_test_filename_and_diagram_detection_precision() -> None:
    from github_service import _has_architecture_diagram, _is_test_filename

    for non_test in ("contest.py", "latest.ts", "attest.go", "protest.js", "Contest.java", "conftest.py"):
        assert _is_test_filename(non_test) is False, f"unexpected match: {non_test}"

    for valid_test in (
        "test_api.py",
        "api_test.py",
        "tests.py",
        "App.test.tsx",
        "router.spec.ts",
        "handler_test.go",
        "UserServiceTest.java",
        "order_spec.rb",
    ):
        assert _is_test_filename(valid_test) is True, f"missed test file: {valid_test}"

    for non_diagram in (
        "We plan to add a mermaid diagram later.",
        "Future plantuml architecture doc.",
        "```mermaid\n```",
        "```mermaid\nflowchart TD\n```",
        "```mermaid\nTODO: add diagram\n```",
        "+---+---+\n| a | b |\n+---+---+",
        "![Screenshot](docs/login.png)",
    ):
        assert _has_architecture_diagram(non_diagram) is False, f"unexpected diagram: {non_diagram}"

    for valid_diagram in (
        "```mermaid\nflowchart LR\n  A --> B\n```",
        "```mermaid\n%%{init: {'theme': 'dark'}}%%\ngraph TD\n  UI --> API\n```",
        "```plantuml\n@startuml\nClient -> API: GET\n@enduml\n```",
        "![System Architecture](docs/arch.svg)",
        "![Overview](docs/system-diagram.png)",
        "```\n+--------+    +--------+\n| Client | -> | Server |\n+--------+    +--------+\n```",
    ):
        assert _has_architecture_diagram(valid_diagram) is True, f"missed diagram: {valid_diagram}"


def test_empty_nested_tests_and_ci_edge_cases() -> None:
    def _inspect_tree(tree: dict[str, list[SimpleNamespace]]) -> dict[str, object]:
        class TreeRepo:
            name = "edge-repo"
            language = "Python"
            stargazers_count = 0
            forks_count = 0
            fork = False

            @staticmethod
            def get_readme() -> SimpleNamespace:
                return SimpleNamespace(decoded_content=b"# Edge\n## Setup\nRun `uv run pytest`.")

            @staticmethod
            def get_contents(path: str):
                return tree.get(path, [])

        return _inspect_repository(cast(Repository, TreeRepo()))

    empty_tests = _inspect_tree(
        {
            "": [SimpleNamespace(type="dir", name="backend"), SimpleNamespace(type="dir", name=".github")],
            "backend": [SimpleNamespace(type="dir", name="tests")],
            "backend/tests": [SimpleNamespace(type="file", name=".gitkeep")],
            ".github": [SimpleNamespace(type="dir", name="workflows")],
            ".github/workflows": [SimpleNamespace(type="file", name="README.md")],
        }
    )
    assert empty_tests["has_unit_tests"] is False
    assert empty_tests["tests_status"] == "missing"
    assert empty_tests["has_ci_cd"] is False
    assert empty_tests["ci_status"] == "missing"

    substring_github = _inspect_tree(
        {"": [SimpleNamespace(type="dir", name="my.github.backup"), SimpleNamespace(type="dir", name=".circleci")]}
    )
    assert substring_github["has_ci_cd"] is False
    assert substring_github["ci_status"] == "missing"

    circleci_present = _inspect_tree(
        {
            "": [SimpleNamespace(type="dir", name=".circleci")],
            ".circleci": [SimpleNamespace(type="file", name="config.yml")],
        }
    )
    assert circleci_present["has_ci_cd"] is True
    assert circleci_present["ci_status"] == "present"

    gitlab_ci = _inspect_tree({"": [SimpleNamespace(type="file", name=".gitlab-ci.yml")]})
    assert gitlab_ci["has_ci_cd"] is True
    assert gitlab_ci["ci_status"] == "present"


def test_uninspected_vs_missing_distinction_and_honest_findings(monkeypatch) -> None:
    from github import GithubException
    from ai_reviewer import evaluate_github
    from github_service import _inspect_repository_with_meta

    monkeypatch.setenv("LLM_PROVIDER", "static")

    class FailingSubchecksRepo:
        owner = SimpleNamespace(login="alice")
        name = "flaky-monorepo"
        full_name = "alice/flaky-monorepo"
        language = "Python"
        homepage = "javascript:alert(1)"
        stargazers_count = 0
        forks_count = 0
        fork = False

        @staticmethod
        def get_readme():
            raise GithubException(500, {"message": "server error"}, {})

        @staticmethod
        def get_contents(path: str):
            if path == "":
                return [
                    SimpleNamespace(type="dir", name="backend"),
                    SimpleNamespace(type="dir", name=".github"),
                ]
            if path == ".github":
                return [SimpleNamespace(type="dir", name="workflows")]
            if path in ("backend", ".github/workflows"):
                raise GithubException(403, {"message": "forbidden"}, {})
            return []

        @staticmethod
        def get_commits():
            raise GithubException(403, {"message": "forbidden"}, {})

    repo_data, meta = _inspect_repository_with_meta(cast(Repository, FailingSubchecksRepo()), target_username="alice")
    assert meta["had_fetch_error"] is True
    assert repo_data["readme_status"] == "uninspected"
    assert repo_data["diagram_status"] == "uninspected"
    assert repo_data["has_architecture_diagram"] is False
    assert repo_data["tests_status"] == "uninspected"
    assert repo_data["has_unit_tests"] is False
    assert repo_data["ci_status"] == "uninspected"
    assert repo_data["has_ci_cd"] is False
    assert repo_data["personal_contribution_status"] == "uninspected"
    assert repo_data["has_personal_contribution"] is False
    assert repo_data["has_demo_url"] is False
    assert repo_data["demo_url_status"] == "invalid"
    assert repo_data["homepage"] is None

    review = evaluate_github(
        {
            "username": "alice",
            "has_pinned_repos": False,
            "has_recent_commit_activity": False,
            "has_committed_secrets": False,
            "average_code_quality_score": repo_data["code_quality_score"],
            "repositories": [repo_data],
        },
        target_role="Backend Engineer",
    )
    assert review.score <= 50
    joined_fixes = " ".join(review.specific_fixes)
    assert "Missing automated unit/integration tests" not in joined_fixes
    assert "Missing CI/CD workflow" not in joined_fixes
    assert "could not be inspected" in joined_fixes
    uninspected_evidence = " ".join(f.evidence for f in review.findings if f.path == "uninspected")
    assert "Test check failed" in uninspected_evidence
    assert "CI check failed" in uninspected_evidence
    assert "Commit check failed" in uninspected_evidence
    assert any("not a valid http/https URL" in f.evidence for f in review.findings)

    class FailingRootRepo:
        name = "root-fail"
        language = "Python"
        stargazers_count = 0
        forks_count = 0
        fork = False

        @staticmethod
        def get_readme():
            return SimpleNamespace(decoded_content=b"# Root Fail")

        @staticmethod
        def get_contents(path: str):
            raise GithubException(500, {"message": "boom"}, {})

    root_data = _inspect_repository(cast(Repository, FailingRootRepo()))
    assert root_data["tests_status"] == "uninspected"
    assert root_data["ci_status"] == "uninspected"
    assert root_data["demo_url_status"] == "uninspected"


def test_personal_contribution_edge_cases_and_org_cache_isolation(monkeypatch) -> None:
    from datetime import datetime, timezone
    from github import Github, GithubException
    from github_service import _inspect_repository_with_meta, clear_github_caches, fetch_github_data

    def _repo_with_commits(commits_fn):
        class CommitRepo:
            owner = SimpleNamespace(login="alice")
            name = "svc"
            full_name = "alice/svc"
            language = "Python"
            homepage = None
            stargazers_count = 1
            forks_count = 0
            fork = False

            @staticmethod
            def get_readme():
                return SimpleNamespace(decoded_content=b"# Svc")

            @staticmethod
            def get_contents(path: str):
                return []

            @staticmethod
            def get_commits():
                return commits_fn()

        return cast(Repository, CommitRepo())

    empty_repo, _ = _inspect_repository_with_meta(_repo_with_commits(lambda: []), target_username="alice")
    assert empty_repo["personal_contribution_status"] == "missing"
    assert empty_repo["commits_inspected"] == 0

    def _raise_409():
        raise GithubException(409, {"message": "Git Repository is empty."}, {})

    empty_409, _ = _inspect_repository_with_meta(_repo_with_commits(_raise_409), target_username="alice")
    assert empty_409["personal_contribution_status"] == "missing"
    assert empty_409["commits_inspected"] == 0

    unlinked, _ = _inspect_repository_with_meta(
        _repo_with_commits(
            lambda: [SimpleNamespace(sha="abc123", author=None, commit=SimpleNamespace(message="init"), files=[])]
        ),
        target_username="alice",
    )
    assert unlinked["personal_contribution_status"] == "uninspected"
    assert unlinked["has_personal_contribution"] is False

    mixed_unlinked, _ = _inspect_repository_with_meta(
        _repo_with_commits(
            lambda: [
                SimpleNamespace(
                    sha="abc123",
                    author=SimpleNamespace(login="bob"),
                    commit=SimpleNamespace(message="feat"),
                    files=[],
                ),
                SimpleNamespace(sha="def456", author=None, commit=SimpleNamespace(message="fix"), files=[]),
            ]
        ),
        target_username="alice",
    )
    assert mixed_unlinked["personal_contribution_status"] == "uninspected"

    case_insensitive, _ = _inspect_repository_with_meta(
        _repo_with_commits(
            lambda: [
                SimpleNamespace(
                    sha="abc123",
                    author=SimpleNamespace(login="Alice"),
                    commit=SimpleNamespace(message="feat"),
                    files=[],
                )
            ]
        ),
        target_username="alice",
    )
    assert case_insensitive["personal_contribution_status"] == "present"
    assert case_insensitive["has_personal_contribution"] is True
    assert case_insensitive["user_authored_commits"] == 1

    # Shared org repo cached for user "alice" must re-evaluate personal contribution for user "bob".
    clear_github_caches()
    now = datetime.now(timezone.utc)
    shared_repo = SimpleNamespace(
        owner=SimpleNamespace(login="acme-org"),
        name="shared-app",
        full_name="acme-org/shared-app",
        description="Shared org project",
        language="Python",
        homepage="https://shared.example.com",
        default_branch="main",
        stargazers_count=2,
        forks_count=0,
        fork=False,
        pushed_at=now,
        updated_at=now,
        etag='"shared-v1"',
        get_readme=lambda: SimpleNamespace(decoded_content=b"# Shared App\n## Setup\nRun `uv run pytest`."),
        get_contents=lambda path: [],
        get_topics=lambda: [],
        get_commits=lambda: [
            SimpleNamespace(
                sha="shared-sha-1",
                author=SimpleNamespace(login="alice"),
                commit=SimpleNamespace(message="feat: initial"),
                files=[],
            )
        ],
    )

    def mock_get_user(self, username: str):
        return SimpleNamespace(
            login=username,
            name=username.title(),
            bio="",
            public_repos=1,
            followers=1,
            following=1,
            get_repos=lambda sort="updated": [shared_repo],
        )

    monkeypatch.setattr(Github, "get_user", mock_get_user)

    alice_profile = fetch_github_data("alice", force_refresh=False)
    assert alice_profile["has_personal_contributions"] is True
    assert alice_profile["personal_contribution_status"] == "present"
    assert alice_profile["has_demo_urls"] is True
    assert alice_profile["demo_url_status"] == "present"

    bob_profile = fetch_github_data("bob", force_refresh=False)
    assert bob_profile["has_personal_contributions"] is False
    assert bob_profile["personal_contribution_status"] == "missing"
    assert bob_profile["has_demo_urls"] is True
    assert bob_profile["demo_url_status"] == "present"




