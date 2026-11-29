"""Tests for Week 2 Real-Time Event Streaming (SSE)."""

from fastapi.testclient import TestClient


def test_event_streaming_chronological_order(client: TestClient):
    """Events stream in exact chronological order via Server-Sent Events."""
    # 1. Create and activate session
    create_res = client.post("/api/v1/sessions", json={"user_id": "stream-user"})
    assert create_res.status_code == 201
    session_id = create_res.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/resume")

    # 2. Add two events in order
    client.post(
        f"/api/v1/sessions/{session_id}/mock-event",
        json={"event_type": "voice_chunk_1", "payload": {"seq": 1}},
    )
    client.post(
        f"/api/v1/sessions/{session_id}/mock-event",
        json={"event_type": "voice_chunk_2", "payload": {"seq": 2}},
    )

    # 3. Connect to stream and verify chronological streaming
    res = client.get(f"/api/v1/sessions/{session_id}/events/stream?live=false")
    assert res.status_code == 200
    assert "text/event-stream" in res.headers["content-type"]

    full_text = res.text
    assert "session_event" in full_text
    assert "voice_chunk_1" in full_text
    assert "voice_chunk_2" in full_text

    # Verify ordering: chunk 1 appears before chunk 2
    idx1 = full_text.find("voice_chunk_1")
    idx2 = full_text.find("voice_chunk_2")
    assert idx1 < idx2, "Events must stream in chronological order"


def test_streaming_non_existent_session(client: TestClient):
    """Connecting to stream for unknown session returns 404 typed envelope."""
    res = client.get(
        "/api/v1/sessions/session-non-existent/events/stream",
        headers={"X-Correlation-ID": "corr-stream-404"},
    )
    assert res.status_code == 404
    data = res.json()
    assert "error" in data
    assert data["error"]["code"] == "SESSION_NOT_FOUND"
    assert data["error"]["correlation_id"] == "corr-stream-404"
