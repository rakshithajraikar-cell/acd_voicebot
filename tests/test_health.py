"""Tests for Health and Readiness Probes."""

from fastapi.testclient import TestClient


def test_health_check_endpoint(client: TestClient):
    """Normal case: /health returns 200 with service ok and mock_mode True."""
    res = client.get("/health")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ok"
    assert data["service"] == "voice-copilot-backend"
    assert data["mock_mode"] is True
    assert "version" in data
    assert "timestamp" in data


def test_api_v1_health_alias(client: TestClient):
    """Normal case: /api/v1/health responds identical to /health."""
    res = client.get("/api/v1/health")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ok"
    assert data["mock_mode"] is True


def test_readiness_check_endpoint(client: TestClient):
    """Normal case: /ready returns 200 and ready status."""
    res = client.get("/ready")
    assert res.status_code == 200
    data = res.json()
    assert data["ready"] is True
    assert data["status"] == "ready"
    assert data["checks"]["session_repository"] == "ok"
    assert data["checks"]["mock_engine"] == "active"


def test_readiness_simulated_failure(client: TestClient):
    """Failure/Boundary case: /ready?simulate_fail=true returns 503 Service Unavailable."""
    res = client.get("/ready?simulate_fail=true")
    assert res.status_code == 503
    data = res.json()
    assert data["ready"] is False
    assert data["status"] == "unready"
    assert data["checks"]["session_repository"] == "simulated_failure"


def test_web_dashboard_health_page(client: TestClient):
    """Website check: GET / serves the interactive HTML console showing health check passed."""
    res = client.get("/")
    assert res.status_code == 200
    assert "text/html" in res.headers["content-type"]
    assert "HEALTH CHECK: PASSED" in res.text
    assert "MOCK MODE: ACTIVE" in res.text
