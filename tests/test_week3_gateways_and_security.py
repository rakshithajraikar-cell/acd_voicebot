"""Week 3 Integration Tests: Module Gateways, Event Replay, Local Auth & Rate Limits.

Acceptance Criteria Verified:
1. End-to-end multi-module pipeline execution (Audio -> Transcription -> Reasoning -> Workflow).
2. Human approval gate triggers on sensitive/destructive tool risk levels (Level C/D).
3. Monotonic event sequence numbers and gapless/duplicate-free event replay.
4. SSE reconnect support via Last-Event-ID and from_seq query parameter.
5. Local authorization boundary enforcement (rejection with 403 LOCAL_AUTH_FORBIDDEN envelope).
6. Sliding-window rate limit enforcement (rejection with 429 RATE_LIMIT_EXCEEDED envelope and Retry-After).
7. Aggregated module health probe (/ready and /api/v1/health/aggregate).
8. Propagation of session_id, request_id, and correlation_id across all gateway layers.
"""

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.core.security import rate_limiter
from app.gateways.workflow import workflow_gateway


@pytest.fixture(autouse=True)
def reset_rate_limiter():
    """Resets the rate limiter and workflow gateway tracking before each test."""
    rate_limiter.reset()
    workflow_gateway.reset()
    yield
    rate_limiter.reset()
    workflow_gateway.reset()


def test_end_to_end_module_pipeline_flow(client: TestClient):
    """Verifies that a session executes across Audio, STT, Reasoning, and Workflow gateways in mock mode."""
    # 1. Create active session
    create_res = client.post("/api/v1/sessions", json={"user_id": "test-student"})
    assert create_res.status_code == 201
    session_id = create_res.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "active"})

    # 2. Run pipeline with informational query (Low risk -> auto-completed)
    corr_id = "corr-week3-pipeline-01"
    req_id = "req-week3-pipeline-01"
    run_res = client.post(
        f"/api/v1/sessions/{session_id}/pipeline/run",
        json={"input_text": "Explain the difference between gradient descent and SGD."},
        headers={"X-Correlation-ID": corr_id, "X-Request-ID": req_id},
    )
    assert run_res.status_code == 200
    data = run_res.json()

    assert data["session_id"] == session_id
    assert data["status"] == "completed"
    assert data["correlation_id"] == corr_id
    assert data["request_id"] == req_id
    assert "gradient descent" in data["transcript"].lower()
    assert "AI Co-Pilot Answer:" in data["ai_response"]

    # Verify all 4 modules were invoked in order
    steps = data["steps"]
    assert len(steps) >= 4
    module_names = [step["module"] for step in steps]
    assert module_names == ["audio", "transcription", "reasoning", "workflow"]

    # 3. Verify events were recorded in session history with monotonic sequence numbers
    events_res = client.get(f"/api/v1/sessions/{session_id}/events")
    assert events_res.status_code == 200
    events = events_res.json()
    assert len(events) >= 4

    # Verify monotonic seq
    seqs = [e["seq"] for e in events]
    assert seqs == sorted(seqs)
    assert seqs[0] == 1
    assert len(seqs) == len(set(seqs))  # No duplicates


def test_pipeline_approval_gate_on_risk_level_c(client: TestClient):
    """Verifies that Risk Level C holds the workflow at the Human Approval Gate and executes upon approval."""
    create_res = client.post("/api/v1/sessions", json={})
    session_id = create_res.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "active"})

    # Pre-condition: Execution count is 0
    assert workflow_gateway.get_execution_count("file_export") == 0

    # Query triggering file export (Level C risk)
    run_res = client.post(
        f"/api/v1/sessions/{session_id}/pipeline/run",
        json={"input_text": "Export notes to pdf"},
    )
    assert run_res.status_code == 200
    data = run_res.json()

    assert data["status"] == "waiting_approval"
    workflow = data["workflow"]
    assert workflow["approval_required"] is True
    assert workflow["risk_level"] == "C"
    action_id = workflow["action_id"]

    # Still 0 executions while waiting for approval
    assert workflow_gateway.get_execution_count("file_export") == 0

    # Human approves action
    approval_res = client.post(
        "/api/v1/approvals",
        json={
            "session_id": session_id,
            "action_id": action_id,
            "approved": True,
            "reason": "Approved by user",
        },
    )
    assert approval_res.status_code == 200
    approval_data = approval_res.json()
    assert approval_data["status"] == "approved_and_executed"

    # Execution count MUST be 1 after approval
    assert workflow_gateway.get_execution_count("file_export") == 1


def test_pipeline_rejection_safety_yields_zero_execution(client: TestClient):
    """Rejection Safety Assertion: Rejecting an action (approved=False) MUST yield an
    execution count of ZERO against the mock execution engine.
    """
    create_res = client.post("/api/v1/sessions", json={})
    session_id = create_res.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "active"})

    # Trigger Level C risk action held at Approval Gate
    run_res = client.post(
        f"/api/v1/sessions/{session_id}/pipeline/run",
        json={"input_text": "Export notes to pdf", "risk_override": "C"},
    )
    assert run_res.status_code == 200
    data = run_res.json()
    assert data["status"] == "waiting_approval"
    action_id = data["workflow"]["action_id"]

    # Pre-condition check: Zero tool executions before human decision
    assert workflow_gateway.get_execution_count() == 0
    assert workflow_gateway.get_execution_count("file_export") == 0

    # User explicitly rejects the action via /api/v1/approvals
    reject_res = client.post(
        "/api/v1/approvals",
        json={
            "session_id": session_id,
            "action_id": action_id,
            "approved": False,
            "reason": "Denied by security policy",
        },
    )
    assert reject_res.status_code == 200
    reject_data = reject_res.json()
    assert reject_data["action_id"] == action_id
    assert reject_data["status"] == "rejected_by_user"
    assert "cancelled" in reject_data["message"].lower() or "rejected" in reject_data["message"].lower()

    # REJECTION SAFETY ASSERTION: Execution count against mock execution engine MUST STILL BE ZERO!
    assert workflow_gateway.get_execution_count() == 0
    assert workflow_gateway.get_execution_count("file_export") == 0

    # Verify WorkflowGateway internal state reflects rejection and cancellation
    pending_record = workflow_gateway._pending_approvals[action_id]
    assert pending_record["status"] == "rejected_by_user"
    assert pending_record["tool_status"] == "cancelled"


def test_event_replay_monotonic_and_gapless(client: TestClient):
    """Verifies that replay returns events ordered by seq without gaps or duplicates."""
    create_res = client.post("/api/v1/sessions", json={})
    session_id = create_res.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "active"})

    # Add 5 events
    for i in range(1, 6):
        client.post(
            f"/api/v1/sessions/{session_id}/mock-event",
            json={"event_type": "voice_input", "payload": {"item": i}},
        )

    # Replay from sequence 3
    replay_res = client.get(f"/api/v1/sessions/{session_id}/events/replay?from_seq=3&limit=10")
    assert replay_res.status_code == 200
    replay_data = replay_res.json()

    assert replay_data["session_id"] == session_id
    assert replay_data["from_seq"] == 3
    assert replay_data["count"] == 3
    assert replay_data["total_events"] == 5
    assert replay_data["has_more"] is False

    seq_list = [e["seq"] for e in replay_data["events"]]
    assert seq_list == [3, 4, 5]


def test_sse_stream_reconnect_with_last_event_id(client: TestClient):
    """Verifies SSE streaming reconnect using Last-Event-ID header."""
    create_res = client.post("/api/v1/sessions", json={})
    session_id = create_res.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "active"})

    # Add 4 events
    for i in range(1, 5):
        client.post(
            f"/api/v1/sessions/{session_id}/mock-event",
            json={"event_type": "step_event", "payload": {"index": i}},
        )

    # Reconnect asking for events after seq 2 (Last-Event-ID: 2)
    stream_res = client.get(
        f"/api/v1/sessions/{session_id}/events/stream?live=false",
        headers={"Last-Event-ID": "2"},
    )
    assert stream_res.status_code == 200
    content = stream_res.text

    # Content should include events 3 and 4, but NOT events 1 and 2
    assert "id: 3" in content
    assert "id: 4" in content
    assert "id: 1" not in content
    assert "id: 2" not in content


def test_local_authorization_boundary_rejection(client: TestClient):
    """Verifies that non-local callers are rejected with 403 LOCAL_AUTH_FORBIDDEN typed envelope."""
    # Simulate an external client request
    res = client.post(
        "/api/v1/sessions",
        json={},
        headers={"X-Simulate-External-Client": "198.51.100.42"},
    )
    assert res.status_code == 403
    envelope = res.json()
    assert envelope["error"]["code"] == "LOCAL_AUTH_FORBIDDEN"
    assert "Access forbidden" in envelope["error"]["message_safe_for_user"]
    assert envelope["error"]["retryable"] is False
    assert "correlation_id" in envelope["error"]


def test_local_authorization_token_bypass(client: TestClient):
    """Verifies that providing valid LOCAL_AUTH_TOKEN permits external simulation."""
    original_token = settings.LOCAL_AUTH_TOKEN
    try:
        settings.LOCAL_AUTH_TOKEN = "valid-secret-token"

        res = client.post(
            "/api/v1/sessions",
            json={},
            headers={
                "X-Simulate-External-Client": "198.51.100.42",
                "X-Local-Auth-Token": "valid-secret-token",
            },
        )
        assert res.status_code == 201
    finally:
        settings.LOCAL_AUTH_TOKEN = original_token


def test_sliding_window_rate_limiting_enforcement(client: TestClient):
    """Verifies that exceeding the rate limit returns 429 RATE_LIMIT_EXCEEDED with Retry-After header."""
    original_limit = settings.RATE_LIMIT_PER_MINUTE
    try:
        # Set limit low for fast test execution
        settings.RATE_LIMIT_PER_MINUTE = 5
        rate_limiter.reset()

        # Send 5 allowed requests
        for _ in range(5):
            res = client.get("/api/v1/sessions")
            assert res.status_code == 200

        # The 6th request must exceed the limit
        blocked_res = client.get("/api/v1/sessions")
        assert blocked_res.status_code == 429
        envelope = blocked_res.json()
        assert envelope["error"]["code"] == "RATE_LIMIT_EXCEEDED"
        assert envelope["error"]["retryable"] is True
        assert "Retry-After" in blocked_res.headers
    finally:
        settings.RATE_LIMIT_PER_MINUTE = original_limit
        rate_limiter.reset()


def test_aggregated_health_probe(client: TestClient):
    """Verifies /ready and /api/v1/health/aggregate check all 4 gateways and security layers."""
    for endpoint in ["/ready", "/api/v1/ready", "/api/v1/health/aggregate"]:
        res = client.get(endpoint)
        assert res.status_code == 200
        data = res.json()
        assert data["ready"] is True
        assert data["status"] == "ready"

        checks = data["checks"]
        assert "audio_gateway" in checks
        assert checks["audio_gateway"]["status"] == "healthy"
        assert checks["audio_gateway"]["ready"] is True

        assert "transcription_gateway" in checks
        assert checks["transcription_gateway"]["status"] == "healthy"

        assert "reasoning_gateway" in checks
        assert checks["reasoning_gateway"]["status"] == "healthy"

        assert "workflow_gateway" in checks
        assert checks["workflow_gateway"]["status"] == "healthy"

        assert "session_repository" in checks
        assert "rate_limiter" in checks
        assert "local_auth_boundary" in checks
