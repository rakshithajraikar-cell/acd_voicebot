"""Tests for Session Lifecycle and State Machine Enforcement."""

import time
from fastapi.testclient import TestClient


def test_session_creation(client: TestClient):
    """Normal case: session is created in 'created' state."""
    res = client.post(
        "/api/v1/sessions",
        json={"user_id": "test-user-1", "metadata": {"source": "unit-test"}},
    )
    assert res.status_code == 201
    data = res.json()
    assert data["session_id"].startswith("session-")
    assert data["state"] == "created"
    assert data["user_id"] == "test-user-1"
    assert data["metadata"]["source"] == "unit-test"
    assert data["event_count"] == 0
    assert data["is_terminal"] is False


def test_valid_session_lifecycle_transitions(client: TestClient):
    """Normal case: created -> active -> paused -> active -> stopping -> completed."""
    # 1. Create
    res = client.post("/api/v1/sessions", json={})
    assert res.status_code == 201
    session_id = res.json()["session_id"]
    assert res.json()["state"] == "created"

    # 2. Transition: created -> active
    res = client.post(
        f"/api/v1/sessions/{session_id}/transition",
        json={"target_state": "active", "reason": "User started session"},
    )
    assert res.status_code == 200
    assert res.json()["state"] == "active"

    # 3. Transition: active -> paused
    res = client.post(
        f"/api/v1/sessions/{session_id}/transition",
        json={"target_state": "paused", "reason": "User paused interaction"},
    )
    assert res.status_code == 200
    assert res.json()["state"] == "paused"

    # 4. Transition: paused -> active (resume)
    res = client.post(
        f"/api/v1/sessions/{session_id}/transition",
        json={"target_state": "active", "reason": "User resumed"},
    )
    assert res.status_code == 200
    assert res.json()["state"] == "active"

    # 5. Transition: active -> stopping
    res = client.post(
        f"/api/v1/sessions/{session_id}/transition",
        json={"target_state": "stopping", "reason": "Finishing session tasks"},
    )
    assert res.status_code == 200
    assert res.json()["state"] == "stopping"

    # 6. Transition: stopping -> completed (terminal)
    res = client.post(
        f"/api/v1/sessions/{session_id}/transition",
        json={"target_state": "completed", "reason": "All tasks completed"},
    )
    assert res.status_code == 200
    assert res.json()["state"] == "completed"
    assert res.json()["is_terminal"] is True


def test_invalid_state_transition_rejected(client: TestClient):
    """Failure case: Attempting an invalid transition (e.g. created -> completed)."""
    res = client.post("/api/v1/sessions", json={})
    session_id = res.json()["session_id"]

    # Attempt illegal skip from created to completed
    res = client.post(
        f"/api/v1/sessions/{session_id}/transition",
        json={"target_state": "completed"},
    )
    assert res.status_code == 400
    err = res.json()["error"]
    assert err["code"] == "INVALID_STATE_TRANSITION"
    assert "Invalid session state transition" in err["message_safe_for_user"]
    assert err["details_redacted"]["current_state"] == "created"
    assert err["details_redacted"]["target_state"] == "completed"


def test_terminal_state_transition_prevention(client: TestClient):
    """Boundary case: Completed session cannot transition further."""
    res = client.post("/api/v1/sessions", json={})
    session_id = res.json()["session_id"]

    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "active"})
    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "stopping"})
    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "completed"})

    # Try transitioning from completed to active
    res = client.post(
        f"/api/v1/sessions/{session_id}/transition",
        json={"target_state": "active"},
    )
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "INVALID_STATE_TRANSITION"


def test_session_ttl_expiration(client: TestClient):
    """Boundary case: Expired session returns 410 SESSION_EXPIRED on transition."""
    # Create session with 1 second TTL
    res = client.post(
        "/api/v1/sessions",
        json={"ttl_seconds": 1},
    )
    assert res.status_code == 201
    session_id = res.json()["session_id"]

    # Wait for TTL expiration
    time.sleep(1.1)

    # Attempt to transition expired session
    res = client.post(
        f"/api/v1/sessions/{session_id}/transition",
        json={"target_state": "active"},
    )
    assert res.status_code == 410
    err = res.json()["error"]
    assert err["code"] == "SESSION_EXPIRED"


def test_list_sessions_and_filter(client: TestClient):
    """Normal case: list sessions with state filtering."""
    # Create 2 sessions
    r1 = client.post("/api/v1/sessions", json={})
    r2 = client.post("/api/v1/sessions", json={})
    s1_id = r1.json()["session_id"]
    s2_id = r2.json()["session_id"]

    # Transition s1 to active
    client.post(f"/api/v1/sessions/{s1_id}/transition", json={"target_state": "active"})

    # List all
    res = client.get("/api/v1/sessions")
    assert res.status_code == 200
    data = res.json()
    assert data["total"] == 2

    # Filter by state=active
    res_active = client.get("/api/v1/sessions?state=active")
    assert res_active.status_code == 200
    active_data = res_active.json()
    assert active_data["total"] == 1
    assert active_data["sessions"][0]["session_id"] == s1_id


def test_transition_history_audit(client: TestClient):
    """Verify state transition history tracks every transition."""
    res = client.post("/api/v1/sessions", json={})
    session_id = res.json()["session_id"]

    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "active", "reason": "Start"})

    res = client.get(f"/api/v1/sessions/{session_id}/history")
    assert res.status_code == 200
    history = res.json()
    assert len(history) == 2
    assert history[0]["to_state"] == "created"
    assert history[1]["to_state"] == "active"
    assert history[1]["reason"] == "Start"
