"""Mock Session Event Models."""

from datetime import datetime, timezone
from typing import Dict, Any, Optional
from pydantic import BaseModel, Field
import uuid


class MockEventType(str):
    VOICE_INPUT = "voice_input"
    SCREEN_CONTEXT = "screen_context"
    AI_THOUGHT = "ai_thought"
    TOOL_APPROVAL = "tool_approval"
    TOOL_EXECUTION = "tool_execution"
    VOICE_RESPONSE = "voice_response"


class MockEventCreateRequest(BaseModel):
    """Payload to trigger a mock event on a session."""
    event_type: str = Field(default="voice_input", description="Type of mock event")
    payload: Dict[str, Any] = Field(
        default_factory=lambda: {"message": "Hello, Co-Pilot! What is happening on my screen?"},
        description="Event payload data"
    )


class MockEventResponse(BaseModel):
    """Event recorded in session history."""
    event_id: str = Field(default_factory=lambda: f"evt-{uuid.uuid4().hex[:8]}")
    session_id: str
    event_type: str
    payload: Dict[str, Any]
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
