"""Pytest Test Configuration, Repository Isolation, and Per-Test Timeout Guard."""

import asyncio
import faulthandler
import time
import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.repositories.session_repo import session_repository
from app.core.security import rate_limiter
from app.gateways.workflow import workflow_gateway

TEST_TIMEOUT_SECONDS = 15.0


def _clear_repo_isolated():
    """Runs repository cleanup on a dedicated temporary loop without altering global event loop."""
    tmp_loop = asyncio.new_event_loop()
    try:
        tmp_loop.run_until_complete(session_repository.clear_all())
    finally:
        tmp_loop.close()


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_call(item):
    """Hard timeout guard so no test can ever hang indefinitely."""
    start = time.perf_counter()
    faulthandler.dump_traceback_later(int(TEST_TIMEOUT_SECONDS), exit=True)
    try:
        yield
    finally:
        faulthandler.cancel_dump_traceback_later()
    elapsed = time.perf_counter() - start
    if elapsed > TEST_TIMEOUT_SECONDS:
        pytest.fail(f"Test '{item.nodeid}' exceeded {TEST_TIMEOUT_SECONDS}s timeout ({elapsed:.2f}s)")


@pytest.fixture(autouse=True)
def clean_repository(monkeypatch):
    """Ensure in-memory repository, config defaults, rate limiter, and gateway reset before each test."""
    monkeypatch.setattr(settings, "DEMO_MODE", True)
    monkeypatch.setattr(settings, "MOCK_MODE", None)
    monkeypatch.setattr(settings, "LLM_PROVIDER", "mock")
    monkeypatch.setattr(settings, "STT_PROVIDER", "mock")
    monkeypatch.setattr(settings, "AI_API_KEY", None)
    monkeypatch.setattr(settings, "GEMINI_API_KEY", None)
    monkeypatch.setattr(settings, "OPENAI_API_KEY", None)
    monkeypatch.setattr(settings, "GROQ_API_KEY", None)
    monkeypatch.setattr(settings, "OPENROUTER_API_KEY", None)
    rate_limiter.reset()
    workflow_gateway.reset()
    _clear_repo_isolated()
    yield
    _clear_repo_isolated()
    rate_limiter.reset()
    workflow_gateway.reset()


@pytest.fixture
def client():
    """FastAPI TestClient instance."""
    with TestClient(app) as test_client:
        yield test_client
