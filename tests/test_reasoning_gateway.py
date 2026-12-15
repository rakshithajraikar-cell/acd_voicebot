"""Tests for ReasoningGateway live API calling, concise greetings, and tool-routing contracts."""

from datetime import datetime
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
import pytest

from app.config import settings
from app.gateways.reasoning import (
    ANSWER_PREFIX,
    GREETING_RESPONSE,
    _try_evaluate_math,
    reasoning_gateway,
)


@pytest.mark.asyncio
async def test_reasoning_real_date_and_time():
    res = await reasoning_gateway.reason(
        session_id="test-session-dt",
        query="What is todays date and time?",
    )
    now = datetime.now().astimezone()
    assert res["response"].startswith(ANSWER_PREFIX)
    assert str(now.year) in res["response"]
    assert now.strftime("%B") in res["response"]


@pytest.mark.asyncio
async def test_reasoning_concise_greeting_without_capability_list():
    for greeting in ("Hi", "hello", "Hey!"):
        res = await reasoning_gateway.reason(
            session_id="test-session-hi",
            query=greeting,
        )
        assert res["response"] == f"{ANSWER_PREFIX}{GREETING_RESPONSE}"
        assert "arithmetic" not in res["response"].lower()
        assert "date/time" not in res["response"].lower()
        assert res["requires_tool"] is False


@pytest.mark.asyncio
async def test_reasoning_safe_math_and_ast_sandbox():
    res = await reasoning_gateway.reason(
        session_id="test-session-math",
        query="What is (12 + 8) * 3?",
    )
    assert res["response"].startswith(ANSWER_PREFIX)
    assert "60" in res["response"]

    pct_res = await reasoning_gateway.reason(
        session_id="test-session-pct",
        query="What is 15% of 200?",
    )
    assert "30" in pct_res["response"]

    div_zero = await reasoning_gateway.reason(
        session_id="test-session-div0",
        query="Calculate 10 / 0",
    )
    assert "zero" in div_zero["response"].lower()

    assert _try_evaluate_math("Calculate __import__('os').system('dir') + 1") is None


@pytest.mark.asyncio
async def test_reasoning_calls_live_llm_api_for_open_ended_query():
    with patch.object(
        reasoning_gateway,
        "_call_llm_api",
        new=AsyncMock(return_value="Photosynthesis converts light energy into chemical energy in plants."),
    ) as mock_llm:
        res = await reasoning_gateway.reason(
            session_id="test-session-llm",
            query="Explain photosynthesis",
        )
    mock_llm.assert_awaited_once()
    assert res["response"] == (
        f"{ANSWER_PREFIX}Photosynthesis converts light energy into chemical energy in plants."
    )
    assert res["requires_tool"] is True
    assert res["suggested_tool"]["tool_name"] == "context_search"
    assert res["suggested_tool"]["risk_level"] == "A"


@pytest.mark.asyncio
async def test_gemini_key_is_sent_in_header_not_url(monkeypatch):
    class FakeResponse:
        status_code = 200

        @staticmethod
        def raise_for_status():
            return None

        @staticmethod
        def json():
            return {"candidates": [{"content": {"parts": [{"text": "Provider answer."}]}}]}

    class FakeClient:
        request = None

        def __init__(self, timeout):
            assert timeout == 20.0

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def post(self, url, **kwargs):
            self.request = (url, kwargs)
            return FakeResponse()

    fake_client = FakeClient(timeout=20.0)
    monkeypatch.setattr("app.gateways.reasoning.httpx.AsyncClient", lambda **_kwargs: fake_client)
    monkeypatch.setattr(settings, "DEMO_MODE", False)
    monkeypatch.setattr(settings, "MOCK_MODE", None)
    monkeypatch.setattr(settings, "LLM_PROVIDER", "gemini")
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "test-only-secret")
    monkeypatch.setattr(settings, "LLM_MODEL", "gemini-test-model")

    answer = await reasoning_gateway._call_llm_api("Explain a test.", [])

    assert answer == "Provider answer."
    assert fake_client.request is not None
    url, options = fake_client.request
    assert "test-only-secret" not in url
    assert options["headers"]["x-goog-api-key"] == "test-only-secret"
    assert "params" not in options


@pytest.mark.asyncio
async def test_reasoning_export_tool_contract():
    exp_res = await reasoning_gateway.reason(
        session_id="test-session-exp",
        query="Please export the assignment summary to PDF format",
    )
    assert exp_res["response"].startswith(ANSWER_PREFIX)
    assert exp_res["requires_tool"] is True
    assert exp_res["suggested_tool"]["tool_name"] == "file_export"
    assert exp_res["suggested_tool"]["risk_level"] == "C"


@pytest.mark.asyncio
async def test_docx_export_uses_live_llm_answer(monkeypatch):
    monkeypatch.setattr(settings, "DEMO_MODE", False)
    monkeypatch.setattr(settings, "MOCK_MODE", None)
    with patch.object(
        reasoning_gateway,
        "_call_llm_api",
        new=AsyncMock(return_value="Generated document content."),
    ) as mock_llm:
        result = await reasoning_gateway.reason(
            session_id="test-session-docx",
            query="Export this answer as a DOCX document",
        )

    mock_llm.assert_awaited_once()
    assert result["suggested_tool"]["tool_name"] == "file_export"
    assert result["suggested_tool"]["parameters"]["format"] == "docx"
    assert result["suggested_tool"]["parameters"]["content"] == "Generated document content."


@pytest.mark.asyncio
async def test_docx_modification_intent_is_exact_and_approval_gated():
    result = await reasoning_gateway.reason(
        session_id="test-session-docx-edit",
        query='Replace "draft text" with "final text" in lesson.docx',
    )

    assert result["suggested_tool"]["tool_name"] == "modify_file"
    assert result["suggested_tool"]["risk_level"] == "C"
    assert result["suggested_tool"]["parameters"] == {
        "find_text": "draft text",
        "replace_text": "final text",
        "path": "lesson.docx",
    }


def test_pipeline_followup_answer_uses_session_history(client: TestClient):
    create_res = client.post("/api/v1/sessions", json={"user_id": "test-user"})
    assert create_res.status_code == 201
    session_id = create_res.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/transition", json={"target_state": "active"})

    first_run = client.post(
        f"/api/v1/sessions/{session_id}/pipeline/run",
        json={"input_text": "What is 25 * 4?"},
    )
    assert first_run.status_code == 200
    assert "100" in first_run.json()["ai_response"]

    followup_run = client.post(
        f"/api/v1/sessions/{session_id}/pipeline/run",
        json={"input_text": "PLEASE Answer"},
    )
    assert followup_run.status_code == 200
    body = followup_run.json()
    assert body["ai_response"].startswith(ANSWER_PREFIX)
    assert "100" in body["ai_response"]
