"""Mock Session Event Models with Monotonic Sequencing and Replay Support."""

from datetime import datetime, timezone
from typing import Dict, Any, List, Optional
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
    """Event recorded in session history with monotonic sequence tracking."""
    event_id: str = Field(default_factory=lambda: f"evt-{uuid.uuid4().hex[:8]}")
    seq: int = Field(default=1, description="Strict monotonically increasing sequence number per session")
    session_id: str
    event_type: str
    payload: Dict[str, Any]
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class EventReplayResponse(BaseModel):
    """Ordered event replay payload for reconnecting clients without gaps or duplicates."""
    session_id: str
    from_seq: int
    count: int
    total_events: int
    has_more: bool
    events: List[MockEventResponse]
