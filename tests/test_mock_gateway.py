"""Tests for Document 04 API Specifications & Mock Gateway Contracts."""

from unittest.mock import AsyncMock

from fastapi.testclient import TestClient

from app.gateways.workflow import workflow_gateway


def _create_pending_approval(client: TestClient) -> tuple[str, str]:
    session_response = client.post("/api/v1/sessions", json={})
    session_id = session_response.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/resume", json={})
    response = client.post(
        "/api/v1/tools/execute",
        json={
            "session_id": session_id,
            "tool_name": "modify_file",
            "parameters": {"path": "notes.txt"},
            "risk_level": "C",
        },
    )
    assert response.status_code == 200
    return session_id, response.json()["result"]["action_id"]


def test_ai_chat_contract_endpoint(client: TestClient):
    """POST /api/v1/ai/chat matches Document 04 contract."""
    session_id = client.post("/api/v1/sessions", json={}).json()["session_id"]
    res = client.post(
        "/api/v1/ai/chat",
        json={
            "session_id": session_id,
            "message": "Explain this error",
            "context_id": "context-001",
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert "request_id" in data
    assert data["status"] == "completed"
    assert data["response"].startswith("AI Co-Pilot Answer: ")
    assert data["requires_approval"] is False


def test_context_submission_contract_endpoint(client: TestClient):
    """POST /api/v1/context matches Document 04 contract."""
    res = client.post(
        "/api/v1/context",
        json={
            "application": "VS Code",
            "screen": "ImportError: No module named fastapi",
            "user_query": "Explain this error",
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "accepted"
    assert data["relevant_context"] == "ImportError: No module named fastapi"


def test_tools_execute_with_safety_level(client: TestClient):
    """POST /api/v1/tools/execute respects safety categories (Level C/D requires approval)."""
    # Low risk (Level B) -> executed
    res_b = client.post(
        "/api/v1/tools/execute",
        json={"tool_name": "search_files", "risk_level": "B"},
    )
    assert res_b.status_code == 200
    assert res_b.json()["status"] == "executed"
    assert res_b.json()["approval_required"] is False

    # Sensitive (Level C) -> pending approval
    session_response = client.post("/api/v1/sessions", json={})
    session_id = session_response.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/resume", json={})
    res_c = client.post(
        "/api/v1/tools/execute",
        json={
            "session_id": session_id,
            "tool_name": "modify_file",
            "parameters": {"path": "notes.txt"},
            "risk_level": "C",
        },
    )
    assert res_c.status_code == 200
    assert res_c.json()["status"] == "pending_approval"
    assert res_c.json()["approval_required"] is True
    assert res_c.json()["result"]["session_id"] == session_id
    assert res_c.json()["result"]["affected_resource"] == "notes.txt"
    assert res_c.json()["result"]["workflow_id"]
    assert res_c.json()["result"]["step_id"] == res_c.json()["result"]["action_id"]


def test_approval_gated_tool_requires_session_and_escalates_risk(client: TestClient):
    without_session = client.post(
        "/api/v1/tools/execute",
        json={
            "tool_name": "file_export",
            "parameters": {"filename": "notes.pdf"},
            "risk_level": "A",
        },
    )
    assert without_session.status_code == 400
    assert without_session.json()["error"]["details_redacted"]["field"] == "session_id"

    session_response = client.post("/api/v1/sessions", json={})
    session_id = session_response.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/resume")
    escalated = client.post(
        "/api/v1/tools/execute",
        json={
            "session_id": session_id,
            "tool_name": "file_export",
            "parameters": {"filename": "notes.pdf"},
            "risk_level": "A",
        },
    )
    assert escalated.status_code == 200
    assert escalated.json()["approval_required"] is True
    assert escalated.json()["result"]["risk_level"] == "C"


def test_unknown_tool_is_rejected(client: TestClient):
    response = client.post(
        "/api/v1/tools/execute",
        json={"tool_name": "arbitrary_command", "risk_level": "B"},
    )
    assert response.status_code == 400


def test_human_approval_submission(client: TestClient, monkeypatch):
    """POST /api/v1/approvals records user authorization decisions."""
    session_id, action_id = _create_pending_approval(client)
    dispatcher = AsyncMock(return_value={"output": "dispatched", "exit_code": 0})
    monkeypatch.setattr(workflow_gateway, "dispatch_tool", dispatcher)

    res = client.post(
        "/api/v1/approvals",
        json={
            "session_id": session_id,
            "action_id": action_id,
            "approved": True,
            "reason": "Authorized by user",
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["action_id"] == action_id
    assert data["status"] == "approved_and_executed"
    assert data["tool_status"] == "executed"
    assert data["session_id"] == session_id
    assert data["workflow_id"] == f"workflow-{session_id}"
    assert data["step_id"] == action_id
    assert data["correlation_id"]
    dispatcher.assert_awaited_once_with("modify_file", {"path": "notes.txt"})


def test_rejected_approval_never_dispatches(client: TestClient, monkeypatch):
    session_id, action_id = _create_pending_approval(client)
    dispatcher = AsyncMock(return_value={"output": "dispatched", "exit_code": 0})
    monkeypatch.setattr(workflow_gateway, "dispatch_tool", dispatcher)

    response = client.post(
        "/api/v1/approvals",
        json={
            "session_id": session_id,
            "action_id": action_id,
            "approved": False,
            "reason": "Denied",
        },
    )

    assert response.status_code == 200
    assert response.json()["status"] == "rejected_by_user"
    assert response.json()["tool_status"] == "cancelled"
    assert dispatcher.await_count == 0


def test_approval_action_cannot_be_resolved_from_another_session(client: TestClient):
    session_id, action_id = _create_pending_approval(client)
    other_session_response = client.post("/api/v1/sessions", json={})
    other_session_id = other_session_response.json()["session_id"]
    client.post(f"/api/v1/sessions/{other_session_id}/resume")

    response = client.post(
        "/api/v1/approvals",
        json={
            "session_id": other_session_id,
            "action_id": action_id,
            "approved": True,
        },
    )

    assert session_id != other_session_id
    assert response.status_code == 404
    assert workflow_gateway.get_execution_count() == 0


def test_duplicate_approval_dispatches_only_once(client: TestClient, monkeypatch):
    session_id, action_id = _create_pending_approval(client)
    dispatcher = AsyncMock(return_value={"output": "dispatched", "exit_code": 0})
    monkeypatch.setattr(workflow_gateway, "dispatch_tool", dispatcher)
    payload = {"session_id": session_id, "action_id": action_id, "approved": True}

    first_response = client.post("/api/v1/approvals", json=payload)
    duplicate_response = client.post("/api/v1/approvals", json=payload)

    assert first_response.status_code == 200
    assert duplicate_response.status_code == 200
    assert duplicate_response.json() == first_response.json()
    assert dispatcher.await_count == 1


def test_stale_opposite_approval_decision_conflicts(client: TestClient, monkeypatch):
    session_id, action_id = _create_pending_approval(client)
    dispatcher = AsyncMock(return_value={"output": "dispatched", "exit_code": 0})
    monkeypatch.setattr(workflow_gateway, "dispatch_tool", dispatcher)

    approved = client.post(
        "/api/v1/approvals",
        json={"session_id": session_id, "action_id": action_id, "approved": True},
    )
    stale_rejection = client.post(
        "/api/v1/approvals",
        json={"session_id": session_id, "action_id": action_id, "approved": False},
    )

    assert approved.status_code == 200
    assert stale_rejection.status_code == 409
    assert stale_rejection.json()["error"]["code"] == "STALE_APPROVAL_DECISION"
    assert dispatcher.await_count == 1


def test_unknown_approval_action_is_not_found(client: TestClient, monkeypatch):
    dispatcher = AsyncMock(return_value={"output": "dispatched", "exit_code": 0})
    monkeypatch.setattr(workflow_gateway, "dispatch_tool", dispatcher)

    session_response = client.post("/api/v1/sessions", json={})
    session_id = session_response.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/resume", json={})
    response = client.post(
        "/api/v1/approvals",
        json={"session_id": session_id, "action_id": "act-unknown", "approved": True},
    )

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "RESOURCE_NOT_FOUND"
    assert dispatcher.await_count == 0


def test_voice_transcribe_contract_endpoint(client: TestClient):
    """POST /api/v1/voice/transcribe matches Document 04 contract."""
    session_id = client.post("/api/v1/sessions", json={}).json()["session_id"]
    res = client.post(
        "/api/v1/voice/transcribe",
        json={"session_id": session_id, "language": "en"},
    )
    assert res.status_code == 200
    data = res.json()
    assert "transcript" in data
    assert data["confidence"] > 0.9


def test_agent_plan_contract_endpoint(client: TestClient):
    """POST /api/v1/agent/plan matches Document 04 contract."""
    res = client.post(
        "/api/v1/agent/plan",
        json={"user_request": "Find this PDF and summarize it"},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["plan_id"].startswith("plan-")
    assert len(data["steps"]) >= 3
    assert data["requires_approval"] is False
