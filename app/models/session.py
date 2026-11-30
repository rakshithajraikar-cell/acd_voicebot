"""Session Models and State Machine Definitions."""

from enum import Enum
from datetime import datetime
from typing import Dict, Any, Optional, List, Set
from pydantic import BaseModel, Field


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
    user_id: Optional[str] = Field(default="demo-user", description="Optional user identifier")
    metadata: Dict[str, Any] = Field(default_factory=dict, description="Custom metadata for the session")
    ttl_seconds: Optional[int] = Field(default=None, description="Optional custom session TTL in seconds")
    idempotency_key: Optional[str] = Field(default=None, description="Client idempotency key")


class SessionTransitionRequest(BaseModel):
    """Payload to request a state transition."""
    target_state: SessionState = Field(..., description="Target session state")
    reason: Optional[str] = Field(default=None, description="Reason for the state transition")
    idempotency_key: Optional[str] = Field(default=None, description="Client idempotency key")


class LifecycleCommandRequest(BaseModel):
    """Payload for lifecycle command endpoints (pause, resume, stop)."""
    reason: Optional[str] = Field(default=None, description="Reason for command execution")
    idempotency_key: Optional[str] = Field(default=None, description="Optional client idempotency key")


class SessionResponse(BaseModel):
    """Session representation schema."""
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
    sessions: List[SessionResponse]
    total: int
