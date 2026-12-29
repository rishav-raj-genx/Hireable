from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import cast

import pytest
from fastapi.testclient import TestClient
from github import Github, GithubException, RateLimitExceededException, UnknownObjectException
from github.Repository import Repository

from github_service import (
    GithubRepoFetchError,
    _inspect_repository,
    clear_github_caches,
    fetch_github_repo,
    parse_github_repo_url,
)
from main import app


@pytest.fixture(autouse=True)
def _reset_caches() -> None:
    clear_github_caches()
    yield
    clear_github_caches()


def _make_fake_repo(**overrides: object) -> SimpleNamespace:
    now = datetime.now(timezone.utc)
    defaults: dict[str, object] = {
        "owner": SimpleNamespace(login="octocat"),
        "name": "hello-world",
        "full_name": "octocat/hello-world",
        "html_url": "https://github.com/octocat/hello-world",
        "description": "Sample placement app",
        "default_branch": "main",
        "language": "TypeScript",
        "homepage": "https://hello.example.com",
        "stargazers_count": 25,
        "forks_count": 4,
        "fork": False,
        "private": False,
        "pushed_at": now - timedelta(days=5),
        "updated_at": now - timedelta(days=2),
        "etag": '"etag-v1"',
        "get_languages": lambda: {"Python": 2000, "TypeScript": 8000},
        "get_topics": lambda: ["placement", "nextjs"],
        "get_readme": lambda: SimpleNamespace(
            decoded_content=b"# Hello World\n" + (b"Detailed README content. " * 40)
        ),
        "get_contents": lambda path: [
            SimpleNamespace(type="dir", name="src"),
            SimpleNamespace(type="file", name="package.json"),
        ],
    }
    defaults.update(overrides)
    return SimpleNamespace(**defaults)


def test_parse_github_repo_url_valid_and_invalid() -> None:
    assert parse_github_repo_url("https://github.com/octocat/hello-world") == ("octocat", "hello-world")
    assert parse_github_repo_url("https://www.github.com/org-1/repo_2.git") == ("org-1", "repo_2")
    assert parse_github_repo_url("github.com/octocat/hello-world/tree/main/src") == ("octocat", "hello-world")
    assert parse_github_repo_url("https://gitlab.com/octocat/hello-world") is None
    assert parse_github_repo_url("https://evil.com/github.com/octocat/hello-world") is None
    assert parse_github_repo_url("https://github.com/settings/tokens") is None
    assert parse_github_repo_url("https://user:pass@github.com/octocat/hello-world") is None
    assert parse_github_repo_url("https://github.com/octocat") is None
    assert parse_github_repo_url("octocat/hello-world") is None


def test_inspect_repository_enriches_metadata_without_calling_get_languages() -> None:
    calls = {"languages": 0}

    def fail_if_called() -> dict[str, int]:
        calls["languages"] += 1
        raise AssertionError("bulk _inspect_repository must not make extra get_languages calls")

    repo = _make_fake_repo(get_languages=fail_if_called)
    data = _inspect_repository(cast(Repository, repo))

    assert calls["languages"] == 0
    assert data["owner"] == "octocat"
    assert data["full_name"] == "octocat/hello-world"
    assert data["html_url"] == "https://github.com/octocat/hello-world"
    assert data["default_branch"] == "main"
    assert data["languages"] == ["TypeScript"]
    assert data["topics"] == ["placement", "nextjs"]
    assert data["homepage"] == "https://hello.example.com"
    assert isinstance(data["pushed_at"], str)
    assert isinstance(data["readme_preview"], str)
    assert str(data["readme_preview"]).startswith("# Hello World")


def test_fetch_github_repo_full_metadata_and_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    subcalls = {"languages": 0, "topics": 0, "readme": 0}

    def get_languages() -> dict[str, int]:
        subcalls["languages"] += 1
        return {"Python": 2000, "TypeScript": 8000, "CSS": 500}

    def get_topics() -> list[str]:
        subcalls["topics"] += 1
        return ["placement", "fullstack"]

    def get_readme() -> SimpleNamespace:
        subcalls["readme"] += 1
        return SimpleNamespace(decoded_content=b"# App\n" + (b"x" * 700))

    fake_repo = _make_fake_repo(
        get_languages=get_languages,
        get_topics=get_topics,
        get_readme=get_readme,
        homepage="javascript:alert(1)",
    )
    monkeypatch.setattr(Github, "get_repo", lambda self, full_name: fake_repo)

    first = fetch_github_repo("https://github.com/octocat/hello-world")
    assert first["owner"] == "octocat"
    assert first["name"] == "hello-world"
    assert first["full_name"] == "octocat/hello-world"
    assert first["html_url"] == "https://github.com/octocat/hello-world"
    assert first["default_branch"] == "main"
    assert first["languages"] == ["TypeScript", "Python", "CSS"]
    assert first["topics"] == ["placement", "fullstack"]
    assert first["stars"] == 25
    assert first["homepage"] is None
    assert first["has_recent_activity"] is True
    assert first["has_readme"] is True
    assert isinstance(first["readme_preview"], str)
    assert first["readme_preview"].endswith("…")
    assert len(first["readme_preview"]) <= 601
    assert first["cache_hit"] is False
    assert first["unavailable_checks"] == []
    assert subcalls == {"languages": 1, "topics": 1, "readme": 1}

    # Second fetch with unchanged pushed_at/etag reuses cached sub-resources while refreshing live stars
    fake_repo.stargazers_count = 30
    second = fetch_github_repo("https://github.com/octocat/hello-world")
    assert second["cache_hit"] is True
    assert second["stars"] == 30
    assert subcalls == {"languages": 1, "topics": 1, "readme": 1}

    # Force refresh re-fetches sub-resources
    third = fetch_github_repo("https://github.com/octocat/hello-world", force_refresh=True)
    assert third["cache_hit"] is False
    assert subcalls == {"languages": 2, "topics": 2, "readme": 2}


def test_fetch_github_repo_error_and_partial_unavailable_cases(monkeypatch: pytest.MonkeyPatch) -> None:
    # Private repo rejected
    monkeypatch.setattr(Github, "get_repo", lambda self, full_name: _make_fake_repo(private=True))
    with pytest.raises(GithubRepoFetchError) as exc_private:
        fetch_github_repo("https://github.com/octocat/secret")
    assert exc_private.value.status_code == 403

    # 404 repo rejected
    def raise_404(self, full_name: str):
        raise UnknownObjectException(404, {"message": "Not Found"}, {})

    monkeypatch.setattr(Github, "get_repo", raise_404)
    with pytest.raises(GithubRepoFetchError) as exc_404:
        fetch_github_repo("https://github.com/octocat/missing")
    assert exc_404.value.status_code == 404

    # Rate limit rejected
    def raise_429(self, full_name: str):
        raise RateLimitExceededException(429, {"message": "API rate limit exceeded"}, {})

    monkeypatch.setattr(Github, "get_repo", raise_429)
    with pytest.raises(GithubRepoFetchError) as exc_429:
        fetch_github_repo("https://github.com/octocat/limited")
    assert exc_429.value.status_code == 429

    # Partial failures recorded explicitly without caching partial result
    def raise_topics():
        raise GithubException(500, {"message": "boom"}, {})

    def raise_langs():
        raise GithubException(500, {"message": "boom"}, {})

    def raise_readme():
        raise GithubException(500, {"message": "boom"}, {})

    partial_repo = _make_fake_repo(
        get_languages=raise_langs,
        get_topics=raise_topics,
        get_readme=raise_readme,
    )
    monkeypatch.setattr(Github, "get_repo", lambda self, full_name: partial_repo)
    partial = fetch_github_repo("https://github.com/octocat/partial")
    assert partial["unavailable_checks"] == ["languages", "topics", "readme"]
    assert partial["cache_hit"] is False
    # Not cached due to unavailable checks
    partial_again = fetch_github_repo("https://github.com/octocat/partial")
    assert partial_again["cache_hit"] is False


def test_github_repo_endpoint_auth_and_statuses(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("E2E_MODE", raising=False)
    monkeypatch.setenv("INTERNAL_SERVICE_SECRET", "test-secret")
    client = TestClient(app)

    unauth = client.post("/github/repo", json={"url": "https://github.com/octocat/hello-world"})
    assert unauth.status_code == 401

    bad_url = client.post(
        "/github/repo",
        headers={"Authorization": "Bearer test-secret"},
        json={"url": "https://gitlab.com/octocat/hello-world"},
    )
    assert bad_url.status_code == 400

    monkeypatch.setattr(Github, "get_repo", lambda self, full_name: _make_fake_repo())
    ok = client.post(
        "/github/repo",
        headers={"Authorization": "Bearer test-secret"},
        json={"url": "https://github.com/octocat/hello-world"},
    )
    assert ok.status_code == 200
    body = ok.json()
    assert body["full_name"] == "octocat/hello-world"
    assert body["default_branch"] == "main"
    assert body["languages"] == ["TypeScript", "Python"]
    assert body["topics"] == ["placement", "nextjs"]

    def raise_404(self, full_name: str):
        raise UnknownObjectException(404, {"message": "Not Found"}, {})

    monkeypatch.setattr(Github, "get_repo", raise_404)
    missing = client.post(
        "/github/repo",
        headers={"Authorization": "Bearer test-secret"},
        json={"url": "https://github.com/octocat/missing"},
    )
    assert missing.status_code == 404
