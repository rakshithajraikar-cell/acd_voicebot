"""Tests for Mock Session Event Operations."""

from fastapi.testclient import TestClient


def test_session_mock_event_flow(client: TestClient):
    """Full demonstration test: Create session -> Activate -> Emit Mock Event -> Verify Event History."""
    # 1. Create Session
    create_res = client.post("/api/v1/sessions", json={"user_id": "student-dev-01"})
    assert create_res.status_code == 201
    session_id = create_res.json()["session_id"]

    # 2. Transition to Active
    trans_res = client.post(
        f"/api/v1/sessions/{session_id}/transition",
        json={"target_state": "active", "reason": "User started co-pilot"},
    )
    assert trans_res.status_code == 200
    assert trans_res.json()["state"] == "active"

    # 3. Emit Mock Voice Input Event
    mock_event_payload = {
        "event_type": "voice_input",
        "payload": {
            "transcript": "Why is this application failing?",
            "audio_duration_seconds": 3.2,
            "confidence": 0.99,
        },
    }
    event_res = client.post(
        f"/api/v1/sessions/{session_id}/mock-event",
        json=mock_event_payload,
    )
    assert event_res.status_code == 201
    event_data = event_res.json()
    assert event_data["event_id"].startswith("evt-")
    assert event_data["session_id"] == session_id
    assert event_data["event_type"] == "voice_input"
    assert event_data["payload"]["transcript"] == "Why is this application failing?"

    # 4. Emit Screen Context Event
    screen_payload = {
        "event_type": "screen_context",
        "payload": {
            "application": "VS Code",
            "file": "main.py",
            "error_line": "ImportError: No module named 'fastapi'",
        },
    }
    client.post(f"/api/v1/sessions/{session_id}/mock-event", json=screen_payload)

    # 5. Retrieve Session Events List
    events_list_res = client.get(f"/api/v1/sessions/{session_id}/events")
    assert events_list_res.status_code == 200
    events = events_list_res.json()
    assert len(events) == 2
    assert events[0]["event_type"] == "voice_input"
    assert events[1]["event_type"] == "screen_context"

    # 6. Verify Session metadata reflects event count
    session_res = client.get(f"/api/v1/sessions/{session_id}")
    assert session_res.status_code == 200
    assert session_res.json()["event_count"] == 2


def test_mock_event_on_non_existent_session(client: TestClient):
    """Failure case: Attempting to trigger event on non-existent session returns 404."""
    res = client.post(
        "/api/v1/sessions/session-non-existent/mock-event",
        json={"event_type": "voice_input", "payload": {}},
    )
    assert res.status_code == 404
    assert res.json()["error"]["code"] == "SESSION_NOT_FOUND"


def test_mock_event_on_terminated_session(client: TestClient):
    """Boundary case: Cannot add event to completed session."""
    # Create and complete
    res = client.post("/api/v1/sessions", json={})
    session_id = res.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "active"})
    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "stopping"})
    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "completed"})

    # Attempt to post event
    res = client.post(
        f"/api/v1/sessions/{session_id}/mock-event",
        json={"event_type": "voice_input", "payload": {}},
    )
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "INVALID_STATE_TRANSITION"
