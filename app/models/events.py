"""Mock Session Event Models with Monotonic Sequencing, Replay Support & OpenAPI Examples."""

from datetime import datetime, timezone
from typing import Dict, Any, List, Optional
from pydantic import BaseModel, ConfigDict, Field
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
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "event_type": "voice_input",
                "payload": {
                    "message": "Explain the mathematical derivation shown on my screen.",
                    "confidence": 0.99,
                },
            }
        }
    )
    event_type: str = Field(default="voice_input", description="Type of mock event")
    payload: Dict[str, Any] = Field(
        default_factory=lambda: {"message": "Hello, Co-Pilot! What is happening on my screen?"},
        description="Event payload data"
    )


class MockEventResponse(BaseModel):
    """Event recorded in session history with monotonic sequence tracking."""
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "event_id": "evt-1234abcd",
                "seq": 1,
                "session_id": "session-a1b2c3d4e5f6",
                "event_type": "voice_input",
                "payload": {"message": "Explain this derivation"},
                "timestamp": "2026-12-01T10:01:00Z",
            }
        }
    )
    event_id: str = Field(default_factory=lambda: f"evt-{uuid.uuid4().hex[:8]}")
    seq: int = Field(default=1, description="Strict monotonically increasing sequence number per session")
    session_id: str
    event_type: str
    payload: Dict[str, Any]
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class EventReplayResponse(BaseModel):
    """Ordered event replay payload for reconnecting clients without gaps or duplicates."""
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "session_id": "session-a1b2c3d4e5f6",
                "from_seq": 1,
                "count": 1,
                "total_events": 1,
                "has_more": False,
                "events": [
                    {
                        "event_id": "evt-1234abcd",
                        "seq": 1,
                        "session_id": "session-a1b2c3d4e5f6",
                        "event_type": "voice_input",
                        "payload": {"message": "Explain this derivation"},
                        "timestamp": "2026-12-01T10:01:00Z",
                    }
                ],
            }
        }
    )
    session_id: str
    from_seq: int
    count: int
    total_events: int
    has_more: bool
    events: List[MockEventResponse]
