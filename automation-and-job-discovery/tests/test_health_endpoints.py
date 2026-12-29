from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from src.api import server


@pytest.fixture
def client(monkeypatch):
    monkeypatch.delenv("E2E_MODE", raising=False)
    monkeypatch.delenv("AUTOMATION_E2E_MODE", raising=False)
    # Not used as a context manager: startup checks are not under test.
    return TestClient(server.app)


@pytest.fixture
def storage():
    """The database client, live and working unless a test changes it."""
    fake = MagicMock(is_live=True)
    fake.check_operational.return_value = True
    with patch.object(server, "db_client", fake):
        yield fake


@pytest.mark.parametrize("production", [True, False])
def test_ready_is_503_when_supabase_is_down(client, storage, production):
    storage.check_operational.return_value = False
    with patch.object(server.config, "is_production", return_value=production):
        response = client.get("/ready")

    assert response.status_code == 503
    assert response.json()["ready"] is False
    assert response.json()["status"] == "degraded"


def test_ready_is_503_in_production_on_the_sqlite_fallback(client, storage):
    storage.is_live = False
    with patch.object(server.config, "is_production", return_value=True):
        response = client.get("/ready")

    assert response.status_code == 503
    assert response.json()["storage_mode"] == "sqlite_fallback"


def test_ready_is_200_in_development_on_the_sqlite_fallback(client, storage):
    storage.is_live = False
    with patch.object(server.config, "is_production", return_value=False):
        response = client.get("/ready")

    assert response.status_code == 200
    assert response.json()["ready"] is True


def test_ready_is_200_when_storage_works(client, storage):
    with patch.object(server.config, "is_production", return_value=True):
        response = client.get("/ready")

    assert response.status_code == 200
    assert response.json()["ready"] is True


def test_health_stays_200_when_supabase_is_down(client, storage):
    storage.check_operational.return_value = False

    assert client.get("/health").status_code == 200
