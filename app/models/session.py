"""Session Models and State Machine Definitions with OpenAPI Examples."""

from enum import Enum
from datetime import datetime
from typing import Dict, Any, Optional, List, Set
from pydantic import BaseModel, ConfigDict, Field


class SessionState(str, Enum):
    """Enforced session states according to W5 specification."""
    CREATED = "created"
    ACTIVE = "active"
    PAUSED = "paused"
    STOPPING = "stopping"
    COMPLETED = "completed"
    FAILED = "failed"
    EXPIRED = "expired"


# State transition mapping: CurrentState -> Allowed Target States
VALID_TRANSITIONS: Dict[SessionState, Set[SessionState]] = {
    SessionState.CREATED: {SessionState.ACTIVE, SessionState.STOPPING, SessionState.FAILED, SessionState.EXPIRED},
    SessionState.ACTIVE: {SessionState.PAUSED, SessionState.STOPPING, SessionState.FAILED, SessionState.EXPIRED},
    SessionState.PAUSED: {SessionState.ACTIVE, SessionState.STOPPING, SessionState.FAILED, SessionState.EXPIRED},
    SessionState.STOPPING: {SessionState.COMPLETED, SessionState.FAILED},
    SessionState.COMPLETED: set(),  # Terminal state
    SessionState.FAILED: set(),     # Terminal state
    SessionState.EXPIRED: set(),    # Terminal state
}

TERMINAL_STATES: Set[SessionState] = {
    SessionState.COMPLETED,
    SessionState.FAILED,
    SessionState.EXPIRED,
}


class SessionCreateRequest(BaseModel):
    """Payload to create a new session."""
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "user_id": "student-dev-01",
                "metadata": {"source": "desktop-app", "workspace": "lecture-notes"},
                "ttl_seconds": 3600,
                "idempotency_key": "idem-create-001",
            }
        }
    )
    user_id: Optional[str] = Field(default="demo-user", description="Optional user identifier")
    metadata: Dict[str, Any] = Field(default_factory=dict, description="Custom metadata for the session")
    ttl_seconds: Optional[int] = Field(default=None, description="Optional custom session TTL in seconds")
    idempotency_key: Optional[str] = Field(default=None, description="Client idempotency key")


class SessionTransitionRequest(BaseModel):
    """Payload to request a state transition."""
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "target_state": "active",
                "reason": "User activated voice co-pilot",
                "idempotency_key": "idem-trans-001",
            }
        }
    )
    target_state: SessionState = Field(..., description="Target session state")
    reason: Optional[str] = Field(default=None, description="Reason for the state transition")
    idempotency_key: Optional[str] = Field(default=None, description="Client idempotency key")


class LifecycleCommandRequest(BaseModel):
    """Payload for lifecycle command endpoints (pause, resume, stop)."""
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "reason": "User clicked pause in UI",
                "idempotency_key": "idem-cmd-001",
            }
        }
    )
    reason: Optional[str] = Field(default=None, description="Reason for command execution")
    idempotency_key: Optional[str] = Field(default=None, description="Optional client idempotency key")


class SessionResponse(BaseModel):
    """Session representation schema."""
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "session_id": "session-a1b2c3d4e5f6",
                "state": "active",
                "user_id": "student-dev-01",
                "created_at": "2026-12-01T10:00:00Z",
                "updated_at": "2026-12-01T10:00:05Z",
                "expires_at": "2026-12-01T11:00:00Z",
                "metadata": {"source": "desktop-app"},
                "event_count": 2,
                "is_terminal": False,
                "command_idempotent": False,
            }
        }
    )
    session_id: str
    state: SessionState
    user_id: Optional[str] = None
    created_at: datetime
    updated_at: datetime
    expires_at: datetime
    metadata: Dict[str, Any] = Field(default_factory=dict)
    event_count: int = 0
    is_terminal: bool = False
    command_idempotent: bool = Field(
        default=False,
        description="Indicates whether this response was the result of an idempotent repeated command"
    )


class SessionListResponse(BaseModel):
    """List of sessions response."""
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "sessions": [
                    {
                        "session_id": "session-a1b2c3d4e5f6",
                        "state": "active",
                        "user_id": "student-dev-01",
                        "created_at": "2026-12-01T10:00:00Z",
                        "updated_at": "2026-12-01T10:00:05Z",
                        "expires_at": "2026-12-01T11:00:00Z",
                        "metadata": {"source": "desktop-app"},
                        "event_count": 2,
                        "is_terminal": False,
                        "command_idempotent": False,
                    }
                ],
                "total": 1,
            }
        }
    )
    sessions: List[SessionResponse]
    total: int
