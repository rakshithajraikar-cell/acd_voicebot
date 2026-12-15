"""Tests for Week 2 Session Lifecycle and Idempotent Commands."""

from fastapi.testclient import TestClient


def test_session_lifecycle_pause_and_resume(client: TestClient):
    """Lifecycle flow: create -> resume (activate) -> pause -> resume -> stop."""
    # 1. Create
    create_res = client.post("/api/v1/sessions", json={"user_id": "test-user"})
    assert create_res.status_code == 201
    session_id = create_res.json()["session_id"]
    assert create_res.json()["state"] == "created"

    # 2. Resume (transitions from created to active)
    resume_res = client.post(f"/api/v1/sessions/{session_id}/resume")
    assert resume_res.status_code == 200
    assert resume_res.json()["state"] == "active"
    assert resume_res.json()["command_idempotent"] is False

    # 3. Pause (transitions from active to paused)
    pause_res = client.post(f"/api/v1/sessions/{session_id}/pause", json={"reason": "User taking a break"})
    assert pause_res.status_code == 200
    assert pause_res.json()["state"] == "paused"
    assert pause_res.json()["command_idempotent"] is False

    # 4. Resume (transitions back from paused to active)
    resume2_res = client.post(f"/api/v1/sessions/{session_id}/resume", json={"reason": "User back"})
    assert resume2_res.status_code == 200
    assert resume2_res.json()["state"] == "active"
    assert resume2_res.json()["command_idempotent"] is False

    # 5. Stop (transitions from active to stopping)
    stop_res = client.post(f"/api/v1/sessions/{session_id}/stop")
    assert stop_res.status_code == 200
    assert stop_res.json()["state"] == "stopping"
    assert stop_res.json()["command_idempotent"] is False


def test_idempotent_pause_command(client: TestClient):
    """Repeating the pause command on a paused session gives the same result (idempotent)."""
    # Create and activate
    res = client.post("/api/v1/sessions", json={})
    session_id = res.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/resume")

    # First pause -> command_idempotent=False
    p1 = client.post(f"/api/v1/sessions/{session_id}/pause")
    assert p1.status_code == 200
    assert p1.json()["state"] == "paused"
    assert p1.json()["command_idempotent"] is False

    # Second pause -> command_idempotent=True, returns same state without error!
    p2 = client.post(f"/api/v1/sessions/{session_id}/pause")
    assert p2.status_code == 200
    assert p2.json()["state"] == "paused"
    assert p2.json()["command_idempotent"] is True

    # Third pause -> still returns paused safely!
    p3 = client.post(f"/api/v1/sessions/{session_id}/pause")
    assert p3.status_code == 200
    assert p3.json()["state"] == "paused"
    assert p3.json()["command_idempotent"] is True


def test_idempotent_resume_command(client: TestClient):
    """Repeating the resume command on an active session gives the same result (idempotent)."""
    res = client.post("/api/v1/sessions", json={})
    session_id = res.json()["session_id"]

    # First resume -> active
    r1 = client.post(f"/api/v1/sessions/{session_id}/resume")
    assert r1.status_code == 200
    assert r1.json()["state"] == "active"
    assert r1.json()["command_idempotent"] is False

    # Repeated resume -> active, command_idempotent=True
    r2 = client.post(f"/api/v1/sessions/{session_id}/resume")
    assert r2.status_code == 200
    assert r2.json()["state"] == "active"
    assert r2.json()["command_idempotent"] is True


def test_idempotent_stop_command(client: TestClient):
    """Repeating the stop command on a stopping session gives the same result (idempotent)."""
    res = client.post("/api/v1/sessions", json={})
    session_id = res.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/resume")

    # First stop
    s1 = client.post(f"/api/v1/sessions/{session_id}/stop")
    assert s1.status_code == 200
    assert s1.json()["state"] == "stopping"
    assert s1.json()["command_idempotent"] is False

    # Repeated stop
    s2 = client.post(f"/api/v1/sessions/{session_id}/stop")
    assert s2.status_code == 200
    assert s2.json()["state"] == "stopping"
    assert s2.json()["command_idempotent"] is True


def test_idempotency_key_header_support(client: TestClient):
    """Sending the same X-Idempotency-Key returns cached idempotent response."""
    key = "idem-test-key-998877"
    res1 = client.post(
        "/api/v1/sessions",
        json={"user_id": "test-key-user"},
        headers={"X-Idempotency-Key": key},
    )
    assert res1.status_code == 201
    sid1 = res1.json()["session_id"]
    assert res1.json()["command_idempotent"] is False

    # Repeat with same idempotency key
    res2 = client.post(
        "/api/v1/sessions",
        json={"user_id": "test-key-user"},
        headers={"X-Idempotency-Key": key},
    )
    assert res2.status_code == 201
    assert res2.json()["session_id"] == sid1
    assert res2.json()["command_idempotent"] is True


def test_illegal_lifecycle_transitions_return_typed_error(client: TestClient):
    """Illegal transitions return typed error envelope with correlation ID."""
    res = client.post("/api/v1/sessions", json={})
    session_id = res.json()["session_id"]

    # Transition to stopping and then completed
    client.post(f"/api/v1/sessions/{session_id}/stop")
    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "completed"})

    # Attempt to pause a completed session
    pause_res = client.post(
        f"/api/v1/sessions/{session_id}/pause",
        headers={"X-Correlation-ID": "corr-illegal-pause-001"},
    )
    assert pause_res.status_code == 400
    err = pause_res.json()["error"]
    assert err["code"] == "INVALID_STATE_TRANSITION"
    assert err["correlation_id"] == "corr-illegal-pause-001"
    assert "Invalid session state transition" in err["message_safe_for_user"]

    # Attempt to resume a completed session
    resume_res = client.post(
        f"/api/v1/sessions/{session_id}/resume",
        headers={"X-Correlation-ID": "corr-illegal-resume-002"},
    )
    assert resume_res.status_code == 400
    err2 = resume_res.json()["error"]
    assert err2["code"] == "INVALID_STATE_TRANSITION"
    assert err2["correlation_id"] == "corr-illegal-resume-002"
