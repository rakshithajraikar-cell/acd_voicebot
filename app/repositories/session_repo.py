"""Thread-safe In-Memory Session Repository with State Machine & Idempotent Commands."""

import asyncio
import uuid
from datetime import datetime, timezone, timedelta
from typing import Dict, List, Optional, Tuple, Any, Set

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
        self.next_seq: int = 1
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

    def to_response(self, idempotent: bool = False) -> SessionResponse:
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
            command_idempotent=idempotent,
        )


class InMemorySessionRepository:
    """Thread-safe, asynchronous in-memory repository for session state lifecycle,
    idempotent command execution, and real-time event streaming.
    """

    def __init__(self):
        self._sessions: Dict[str, SessionRecord] = {}
        self._lock = asyncio.Lock()
        self._idempotency_cache: Dict[str, Dict[str, Any]] = {}
        self._subscribers: Dict[str, List[asyncio.Queue]] = {}

    async def create_session(
        self,
        user_id: Optional[str] = "demo-user",
        metadata: Optional[Dict[str, Any]] = None,
        ttl_seconds: Optional[int] = None,
        idempotency_key: Optional[str] = None,
    ) -> Tuple[SessionRecord, bool]:
        """Creates and stores a new session in CREATED state."""
        async with self._lock:
            # Check idempotency
            if idempotency_key and idempotency_key in self._idempotency_cache:
                cached = self._idempotency_cache[idempotency_key]
                session_id = cached["session_id"]
                if session_id in self._sessions:
                    return self._sessions[session_id], True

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

            self._sessions[session_id] = record

            if idempotency_key:
                self._idempotency_cache[idempotency_key] = {
                    "session_id": session_id,
                    "action": "create",
                    "timestamp": now.isoformat(),
                }

            return record, False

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

    async def pause_session(
        self,
        session_id: str,
        reason: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Tuple[SessionRecord, bool]:
        """Idempotently pauses an active session."""
        async with self._lock:
            record = self._sessions.get(session_id)
            if not record:
                raise SessionNotFoundError(session_id=session_id)

            now = datetime.now(timezone.utc)
            if record.state != SessionState.EXPIRED and record.is_expired(now):
                record.state = SessionState.EXPIRED
                raise SessionExpiredError(session_id=session_id)

            # Idempotency check: if already paused or key already cached
            if record.state == SessionState.PAUSED:
                return record, True

            if idempotency_key and idempotency_key in self._idempotency_cache:
                return record, True

            # Valid transition: active -> paused
            if record.state != SessionState.ACTIVE:
                raise InvalidStateTransitionError(
                    current_state=record.state.value,
                    target_state=SessionState.PAUSED.value,
                    session_id=session_id,
                )

            from_state = record.state
            record.state = SessionState.PAUSED
            record.updated_at = now
            record.transition_history.append(
                {
                    "from_state": from_state.value,
                    "to_state": SessionState.PAUSED.value,
                    "reason": reason or "User requested pause",
                    "timestamp": now.isoformat(),
                }
            )

            if idempotency_key:
                self._idempotency_cache[idempotency_key] = {
                    "session_id": session_id,
                    "action": "pause",
                    "timestamp": now.isoformat(),
                }

            # Broadcast lifecycle event
            self._broadcast_event(
                session_id,
                MockEventResponse(
                    session_id=session_id,
                    event_type="session_paused",
                    payload={"reason": reason or "Session paused"},
                ),
            )

            return record, False

    async def resume_session(
        self,
        session_id: str,
        reason: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Tuple[SessionRecord, bool]:
        """Idempotently resumes a paused session to active."""
        async with self._lock:
            record = self._sessions.get(session_id)
            if not record:
                raise SessionNotFoundError(session_id=session_id)

            now = datetime.now(timezone.utc)
            if record.state != SessionState.EXPIRED and record.is_expired(now):
                record.state = SessionState.EXPIRED
                raise SessionExpiredError(session_id=session_id)

            # Idempotency check: if already active
            if record.state == SessionState.ACTIVE:
                return record, True

            if idempotency_key and idempotency_key in self._idempotency_cache:
                return record, True

            # Valid transitions to active: from paused or created
            if record.state not in {SessionState.PAUSED, SessionState.CREATED}:
                raise InvalidStateTransitionError(
                    current_state=record.state.value,
                    target_state=SessionState.ACTIVE.value,
                    session_id=session_id,
                )

            from_state = record.state
            record.state = SessionState.ACTIVE
            record.updated_at = now
            record.transition_history.append(
                {
                    "from_state": from_state.value,
                    "to_state": SessionState.ACTIVE.value,
                    "reason": reason or "User requested resume",
                    "timestamp": now.isoformat(),
                }
            )

            if idempotency_key:
                self._idempotency_cache[idempotency_key] = {
                    "session_id": session_id,
                    "action": "resume",
                    "timestamp": now.isoformat(),
                }

            # Broadcast lifecycle event
            self._broadcast_event(
                session_id,
                MockEventResponse(
                    session_id=session_id,
                    event_type="session_resumed",
                    payload={"reason": reason or "Session resumed to active"},
                ),
            )

            return record, False

    async def stop_session(
        self,
        session_id: str,
        reason: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Tuple[SessionRecord, bool]:
        """Idempotently stops a session."""
        async with self._lock:
            record = self._sessions.get(session_id)
            if not record:
                raise SessionNotFoundError(session_id=session_id)

            # Idempotency check: if already stopping or completed
            if record.state in {SessionState.STOPPING, SessionState.COMPLETED}:
                return record, True

            if idempotency_key and idempotency_key in self._idempotency_cache:
                return record, True

            if record.state in {SessionState.FAILED, SessionState.EXPIRED}:
                raise InvalidStateTransitionError(
                    current_state=record.state.value,
                    target_state=SessionState.STOPPING.value,
                    session_id=session_id,
                )

            now = datetime.now(timezone.utc)
            from_state = record.state
            record.state = SessionState.STOPPING
            record.updated_at = now
            record.transition_history.append(
                {
                    "from_state": from_state.value,
                    "to_state": SessionState.STOPPING.value,
                    "reason": reason or "User initiated stop",
                    "timestamp": now.isoformat(),
                }
            )

            if idempotency_key:
                self._idempotency_cache[idempotency_key] = {
                    "session_id": session_id,
                    "action": "stop",
                    "timestamp": now.isoformat(),
                }

            # Broadcast lifecycle event
            self._broadcast_event(
                session_id,
                MockEventResponse(
                    session_id=session_id,
                    event_type="session_stopping",
                    payload={"reason": reason or "Session stopping"},
                ),
            )

            return record, False

    async def transition_state(
        self,
        session_id: str,
        target_state: SessionState,
        reason: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> SessionRecord:
        """Validates and applies a state transition (Week 1 transition support)."""
        async with self._lock:
            record = self._sessions.get(session_id)
            if not record:
                raise SessionNotFoundError(session_id=session_id)

            now = datetime.now(timezone.utc)

            # Idempotency: if already in target state, return without error
            if record.state == target_state:
                return record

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

            # Broadcast lifecycle state transition
            self._broadcast_event(
                session_id,
                MockEventResponse(
                    session_id=session_id,
                    event_type=f"session_{target_state.value}",
                    payload={"from_state": from_state.value, "to_state": target_state.value},
                ),
            )

            return record

    def _record_and_broadcast_event(
        self,
        record: SessionRecord,
        event_type: str,
        payload: Dict[str, Any],
    ) -> MockEventResponse:
        seq = record.next_seq
        record.next_seq += 1
        event = MockEventResponse(
            session_id=record.session_id,
            seq=seq,
            event_type=event_type,
            payload=payload,
        )
        record.events.append(event)
        self._broadcast_event(record.session_id, event)
        return event

    async def add_event(
        self,
        session_id: str,
        event_type: str,
        payload: Dict[str, Any],
    ) -> MockEventResponse:
        """Adds an event to session history with monotonic seq and streams it."""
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

            record.updated_at = datetime.now(timezone.utc)
            return self._record_and_broadcast_event(record, event_type, payload)

    async def replay_events(
        self,
        session_id: str,
        from_seq: int = 1,
        limit: int = 50,
    ) -> Tuple[List[MockEventResponse], int, bool]:
        """Retrieves ordered event replay without gaps or duplicates."""
        async with self._lock:
            record = self._sessions.get(session_id)
            if not record:
                raise SessionNotFoundError(session_id=session_id)

            filtered = [e for e in record.events if e.seq >= from_seq]
            filtered.sort(key=lambda e: e.seq)
            total = len(record.events)
            sliced = filtered[:limit]
            has_more = len(filtered) > len(sliced)
            return sliced, total, has_more

    def subscribe_events(self, session_id: str) -> asyncio.Queue:
        """Registers a listener queue for real-time event streaming."""
        queue: asyncio.Queue = asyncio.Queue()
        if session_id not in self._subscribers:
            self._subscribers[session_id] = []
        self._subscribers[session_id].append(queue)
        return queue

    async def subscribe_and_snapshot(
        self, session_id: str, start_seq: int = 1
    ) -> Tuple[List[MockEventResponse], asyncio.Queue]:
        """Atomically snapshots events >= start_seq and registers a subscriber queue under lock."""
        async with self._lock:
            record = self._sessions.get(session_id)
            if not record:
                raise SessionNotFoundError(session_id=session_id)

            past_events = [e for e in record.events if e.seq >= start_seq]
            past_events.sort(key=lambda e: e.seq)
            queue = self.subscribe_events(session_id)
            return past_events, queue

    def unsubscribe_events(self, session_id: str, queue: asyncio.Queue):
        """Removes a listener queue upon client disconnection."""
        if session_id in self._subscribers:
            try:
                self._subscribers[session_id].remove(queue)
            except ValueError:
                pass
            if not self._subscribers[session_id]:
                del self._subscribers[session_id]

    def _broadcast_event(self, session_id: str, event: MockEventResponse):
        """Pushes event into all subscriber queues for this session."""
        if session_id in self._subscribers:
            for q in self._subscribers[session_id]:
                q.put_nowait(event)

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

            filtered.sort(key=lambda s: s.created_at, reverse=True)
            total = len(filtered)
            paginated = filtered[offset : offset + limit]
            return paginated, total

    async def clear_all(self):
        """Clears all sessions and idempotency caches (for test isolation)."""
        async with self._lock:
            self._sessions.clear()
            self._idempotency_cache.clear()
            self._subscribers.clear()

    async def get_stats(self) -> Dict[str, Any]:
        """Returns diagnostic metrics for readiness probes."""
        async with self._lock:
            total = len(self._sessions)
            active = sum(1 for s in self._sessions.values() if s.state == SessionState.ACTIVE)
            paused = sum(1 for s in self._sessions.values() if s.state == SessionState.PAUSED)
            expired = sum(1 for s in self._sessions.values() if s.state == SessionState.EXPIRED)
            return {
                "total_sessions": total,
                "active_sessions": active,
                "paused_sessions": paused,
                "expired_sessions": expired,
                "backend_storage": "in_memory",
                "idempotency_cache_size": len(self._idempotency_cache),
                "active_event_streams": sum(len(q_list) for q_list in self._subscribers.values()),
            }


# Global repository singleton instance
session_repository = InMemorySessionRepository()
