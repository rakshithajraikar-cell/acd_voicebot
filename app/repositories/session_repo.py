"""Thread-safe In-Memory Session Repository with State Machine Enforcement."""

import asyncio
import uuid
from datetime import datetime, timezone, timedelta
from typing import Dict, List, Optional, Tuple, Any

from app.config import settings
from app.core.errors import (
    SessionNotFoundError,
    InvalidStateTransitionError,
    SessionExpiredError,
)
from app.models.session import (
    SessionState,
    VALID_TRANSITIONS,
    TERMINAL_STATES,
    SessionResponse,
)
from app.models.events import MockEventResponse


class SessionRecord:
    """Internal representation of a session stored in memory."""

    def __init__(
        self,
        session_id: str,
        user_id: Optional[str],
        metadata: Dict[str, Any],
        expires_at: datetime,
    ):
        now = datetime.now(timezone.utc)
        self.session_id = session_id
        self.user_id = user_id
        self.state: SessionState = SessionState.CREATED
        self.metadata = metadata
        self.created_at = now
        self.updated_at = now
        self.expires_at = expires_at
        self.events: List[MockEventResponse] = []
        self.transition_history: List[Dict[str, Any]] = [
            {
                "from_state": None,
                "to_state": SessionState.CREATED.value,
                "reason": "Initial session creation",
                "timestamp": now.isoformat(),
            }
        ]

    def is_expired(self, now: Optional[datetime] = None) -> bool:
        current_time = now or datetime.now(timezone.utc)
        return current_time >= self.expires_at

    def to_response(self) -> SessionResponse:
        return SessionResponse(
            session_id=self.session_id,
            state=self.state,
            user_id=self.user_id,
            created_at=self.created_at,
            updated_at=self.updated_at,
            expires_at=self.expires_at,
            metadata=self.metadata,
            event_count=len(self.events),
            is_terminal=self.state in TERMINAL_STATES,
        )


class InMemorySessionRepository:
    """Thread-safe, asynchronous in-memory repository for session state lifecycle."""

    def __init__(self):
        self._sessions: Dict[str, SessionRecord] = {}
        self._lock = asyncio.Lock()

    async def create_session(
        self,
        user_id: Optional[str] = "demo-user",
        metadata: Optional[Dict[str, Any]] = None,
        ttl_seconds: Optional[int] = None,
    ) -> SessionRecord:
        """Creates and stores a new session in CREATED state."""
        ttl = ttl_seconds or settings.SESSION_TTL_SECONDS
        now = datetime.now(timezone.utc)
        expires_at = now + timedelta(seconds=ttl)
        session_id = f"session-{uuid.uuid4().hex[:12]}"

        record = SessionRecord(
            session_id=session_id,
            user_id=user_id,
            metadata=metadata or {},
            expires_at=expires_at,
        )

        async with self._lock:
            self._sessions[session_id] = record

        return record

    async def get_session(
        self, session_id: str, auto_expire: bool = True
    ) -> SessionRecord:
        """Retrieves a session by ID. Raises SessionNotFoundError if missing."""
        async with self._lock:
            record = self._sessions.get(session_id)
            if not record:
                raise SessionNotFoundError(session_id=session_id)

            if auto_expire and record.state not in TERMINAL_STATES and record.is_expired():
                # Perform automatic expiration
                old_state = record.state
                record.state = SessionState.EXPIRED
                record.updated_at = datetime.now(timezone.utc)
                record.transition_history.append(
                    {
                        "from_state": old_state.value,
                        "to_state": SessionState.EXPIRED.value,
                        "reason": "Session TTL expired",
                        "timestamp": record.updated_at.isoformat(),
                    }
                )

            return record

    async def transition_state(
        self,
        session_id: str,
        target_state: SessionState,
        reason: Optional[str] = None,
    ) -> SessionRecord:
        """Validates and applies a state transition."""
        async with self._lock:
            record = self._sessions.get(session_id)
            if not record:
                raise SessionNotFoundError(session_id=session_id)

            now = datetime.now(timezone.utc)

            # Check if session has expired
            if record.state != SessionState.EXPIRED and record.is_expired(now):
                record.state = SessionState.EXPIRED
                record.updated_at = now
                record.transition_history.append(
                    {
                        "from_state": record.state.value,
                        "to_state": SessionState.EXPIRED.value,
                        "reason": "Session TTL expired",
                        "timestamp": now.isoformat(),
                    }
                )
                raise SessionExpiredError(session_id=session_id)

            # Check if target state is valid from current state
            allowed = VALID_TRANSITIONS.get(record.state, set())
            if target_state not in allowed:
                raise InvalidStateTransitionError(
                    current_state=record.state.value,
                    target_state=target_state.value,
                    session_id=session_id,
                )

            # Apply transition
            from_state = record.state
            record.state = target_state
            record.updated_at = now
            record.transition_history.append(
                {
                    "from_state": from_state.value,
                    "to_state": target_state.value,
                    "reason": reason or f"Transitioned to {target_state.value}",
                    "timestamp": now.isoformat(),
                }
            )

            return record

    async def add_event(
        self,
        session_id: str,
        event_type: str,
        payload: Dict[str, Any],
    ) -> MockEventResponse:
        """Adds a mock event to the session."""
        async with self._lock:
            record = self._sessions.get(session_id)
            if not record:
                raise SessionNotFoundError(session_id=session_id)

            # Verify session is not terminated
            if record.state in {SessionState.COMPLETED, SessionState.FAILED, SessionState.EXPIRED}:
                raise InvalidStateTransitionError(
                    current_state=record.state.value,
                    target_state="event_addition",
                    session_id=session_id,
                )

            event = MockEventResponse(
                session_id=session_id,
                event_type=event_type,
                payload=payload,
            )
            record.events.append(event)
            record.updated_at = datetime.now(timezone.utc)
            return event

    async def list_sessions(
        self,
        limit: int = 50,
        offset: int = 0,
        state: Optional[SessionState] = None,
    ) -> Tuple[List[SessionRecord], int]:
        """Lists sessions with optional state filtering and pagination."""
        async with self._lock:
            filtered = list(self._sessions.values())
            if state:
                filtered = [s for s in filtered if s.state == state]

            # Sort by created_at descending
            filtered.sort(key=lambda s: s.created_at, reverse=True)
            total = len(filtered)
            paginated = filtered[offset : offset + limit]
            return paginated, total

    async def clear_all(self):
        """Clears all sessions (used primarily for test isolation)."""
        async with self._lock:
            self._sessions.clear()

    async def get_stats(self) -> Dict[str, Any]:
        """Returns diagnostic metrics for readiness probes."""
        async with self._lock:
            total = len(self._sessions)
            active = sum(1 for s in self._sessions.values() if s.state == SessionState.ACTIVE)
            expired = sum(1 for s in self._sessions.values() if s.state == SessionState.EXPIRED)
            return {
                "total_sessions": total,
                "active_sessions": active,
                "expired_sessions": expired,
                "backend_storage": "in_memory",
            }


# Global repository singleton instance
session_repository = InMemorySessionRepository()
