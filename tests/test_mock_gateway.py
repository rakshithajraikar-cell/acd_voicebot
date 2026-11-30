"""Tests for Document 04 API Specifications & Mock Gateway Contracts."""

from fastapi.testclient import TestClient


def test_ai_chat_contract_endpoint(client: TestClient):
    """POST /api/v1/ai/chat matches Document 04 contract."""
    res = client.post(
        "/api/v1/ai/chat",
        json={
            "session_id": "session-001",
            "message": "Explain this error",
            "context_id": "context-001",
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert "request_id" in data
    assert data["status"] == "completed"
    assert "The error" in data["response"] or "Mock AI Response" in data["response"]
    assert data["requires_approval"] is False


def test_context_submission_contract_endpoint(client: TestClient):
    """POST /api/v1/context matches Document 04 contract."""
    res = client.post(
        "/api/v1/context",
        json={
            "application": "VS Code",
            "screen": "...",
            "user_query": "Explain this error",
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "indexed"
    assert "relevant_context" in data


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
    res_c = client.post(
        "/api/v1/tools/execute",
        json={"tool_name": "modify_file", "risk_level": "C"},
    )
    assert res_c.status_code == 200
    assert res_c.json()["status"] == "pending_approval"
    assert res_c.json()["approval_required"] is True


def test_human_approval_submission(client: TestClient):
    """POST /api/v1/approvals records user authorization decisions."""
    res = client.post(
        "/api/v1/approvals",
        json={"action_id": "act-999", "approved": True, "reason": "Authorized by user"},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["action_id"] == "act-999"
    assert data["status"] == "approved_and_executed"


def test_voice_transcribe_contract_endpoint(client: TestClient):
    """POST /api/v1/voice/transcribe matches Document 04 contract."""
    res = client.post(
        "/api/v1/voice/transcribe",
        json={"session_id": "session-mock", "language": "en"},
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
