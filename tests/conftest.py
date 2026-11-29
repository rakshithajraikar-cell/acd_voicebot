"""Pytest Test Configuration and Fixtures."""

import pytest
import asyncio
from fastapi.testclient import TestClient

from app.main import app
from app.repositories.session_repo import session_repository


@pytest.fixture(autouse=True)
def clean_repository():
    """Ensure in-memory repository is reset before each test."""
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    loop.run_until_complete(session_repository.clear_all())
    yield
    loop.run_until_complete(session_repository.clear_all())
    loop.close()


@pytest.fixture
def client():
    """FastAPI TestClient instance."""
    with TestClient(app) as test_client:
        yield test_client
