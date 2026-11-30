"""Session Lifecycle, Idempotent Commands, and Real-Time Event Streaming Routes."""

import asyncio
import json
from typing import Optional, List, Dict, Any, AsyncGenerator
from fastapi import APIRouter, Header, Query, Request, status
from fastapi.responses import StreamingResponse

from app.models.session import (
    SessionCreateRequest,
    SessionTransitionRequest,
    LifecycleCommandRequest,
    SessionResponse,
    SessionListResponse,
    SessionState,
)
from app.models.events import (
    MockEventCreateRequest,
    MockEventResponse,
    EventReplayResponse,
)
from app.repositories.session_repo import session_repository

router = APIRouter(prefix="/api/v1/sessions", tags=["Sessions & Lifecycle Operations"])


@router.post(
    "",
    response_model=SessionResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create New Session",
    description="Initializes a new session in 'created' state with in-memory persistence and idempotency.",
)
async def create_session(
    request: SessionCreateRequest,
    x_idempotency_key: Optional[str] = Header(None, alias="X-Idempotency-Key"),
) -> SessionResponse:
    idempotency_key = request.idempotency_key or x_idempotency_key
    record, is_idempotent = await session_repository.create_session(
        user_id=request.user_id,
        metadata=request.metadata,
        ttl_seconds=request.ttl_seconds,
        idempotency_key=idempotency_key,
    )
    return record.to_response(idempotent=is_idempotent)


@router.get(
    "",
    response_model=SessionListResponse,
    summary="List Sessions",
    description="Lists existing sessions with optional state filtering and pagination.",
)
async def list_sessions(
    state: Optional[SessionState] = Query(None, description="Filter by state"),
    limit: int = Query(50, ge=1, le=100, description="Page size"),
    offset: int = Query(0, ge=0, description="Offset"),
) -> SessionListResponse:
    records, total = await session_repository.list_sessions(
        limit=limit, offset=offset, state=state
    )
    return SessionListResponse(
        sessions=[r.to_response() for r in records],
        total=total,
    )


@router.get(
    "/{session_id}",
    response_model=SessionResponse,
    summary="Get Session Details",
    description="Retrieves current state and metadata for a specific session.",
)
async def get_session(session_id: str) -> SessionResponse:
    record = await session_repository.get_session(session_id)
    return record.to_response()


@router.post(
    "/{session_id}/pause",
    response_model=SessionResponse,
    summary="Pause Session (Idempotent)",
    description="Idempotently pauses an active session. Repeated calls return the same paused state without error.",
)
async def pause_session(
    session_id: str,
    request: Optional[LifecycleCommandRequest] = None,
    x_idempotency_key: Optional[str] = Header(None, alias="X-Idempotency-Key"),
) -> SessionResponse:
    reason = request.reason if request else None
    key = (request.idempotency_key if request else None) or x_idempotency_key
    record, is_idempotent = await session_repository.pause_session(
        session_id=session_id,
        reason=reason,
        idempotency_key=key,
    )
    return record.to_response(idempotent=is_idempotent)


@router.post(
    "/{session_id}/resume",
    response_model=SessionResponse,
    summary="Resume Session (Idempotent)",
    description="Idempotently resumes a paused session to active. Repeated calls return the same active state.",
)
async def resume_session(
    session_id: str,
    request: Optional[LifecycleCommandRequest] = None,
    x_idempotency_key: Optional[str] = Header(None, alias="X-Idempotency-Key"),
) -> SessionResponse:
    reason = request.reason if request else None
    key = (request.idempotency_key if request else None) or x_idempotency_key
    record, is_idempotent = await session_repository.resume_session(
        session_id=session_id,
        reason=reason,
        idempotency_key=key,
    )
    return record.to_response(idempotent=is_idempotent)


@router.post(
    "/{session_id}/stop",
    response_model=SessionResponse,
    summary="Stop Session (Idempotent)",
    description="Idempotently stops a session. Repeated calls return the stopping or completed state safely.",
)
async def stop_session(
    session_id: str,
    request: Optional[LifecycleCommandRequest] = None,
    x_idempotency_key: Optional[str] = Header(None, alias="X-Idempotency-Key"),
) -> SessionResponse:
    reason = request.reason if request else None
    key = (request.idempotency_key if request else None) or x_idempotency_key
    record, is_idempotent = await session_repository.stop_session(
        session_id=session_id,
        reason=reason,
        idempotency_key=key,
    )
    return record.to_response(idempotent=is_idempotent)


@router.post(
    "/{session_id}/transition",
    response_model=SessionResponse,
    summary="Transition Session State",
    description="Applies state transition (created -> active -> paused -> stopping -> completed/failed/expired).",
)
async def transition_session(
    session_id: str,
    request: SessionTransitionRequest,
    x_idempotency_key: Optional[str] = Header(None, alias="X-Idempotency-Key"),
) -> SessionResponse:
    key = request.idempotency_key or x_idempotency_key
    record = await session_repository.transition_state(
        session_id=session_id,
        target_state=request.target_state,
        reason=request.reason,
        idempotency_key=key,
    )
    return record.to_response()


@router.post(
    "/{session_id}/mock-event",
    response_model=MockEventResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Trigger Mock Session Event",
    description="Simulates a voice, screen context, or AI agent event within an active session and broadcasts it to streams.",
)
async def create_mock_event(
    session_id: str,
    request: MockEventCreateRequest,
) -> MockEventResponse:
    event = await session_repository.add_event(
        session_id=session_id,
        event_type=request.event_type,
        payload=request.payload,
    )
    return event


@router.get(
    "/{session_id}/events",
    response_model=List[MockEventResponse],
    summary="List Session Mock Events",
    description="Retrieves the chronological list of mock events recorded for this session.",
)
async def list_session_events(session_id: str) -> List[MockEventResponse]:
    record = await session_repository.get_session(session_id)
    return record.events


@router.get(
    "/{session_id}/events/replay",
    response_model=EventReplayResponse,
    summary="Replay Session Events Without Gaps or Duplicates",
    description="Replays ordered events for a session starting from sequence number without gaps or duplicates.",
)
async def replay_session_events(
    session_id: str,
    from_seq: int = Query(1, ge=1, description="Starting sequence number (inclusive)"),
    limit: int = Query(50, ge=1, le=200, description="Maximum events to return"),
) -> EventReplayResponse:
    events, total, has_more = await session_repository.replay_events(
        session_id=session_id, from_seq=from_seq, limit=limit
    )
    return EventReplayResponse(
        session_id=session_id,
        from_seq=from_seq,
        count=len(events),
        total_events=total,
        has_more=has_more,
        events=events,
    )


@router.get(
    "/{session_id}/events/stream",
    summary="Server-Sent Events (SSE) Event Streaming & Reconnect Endpoint",
    description="Streams session events in chronological order with Last-Event-ID / from_seq reconnect support.",
    response_class=StreamingResponse,
)
async def stream_session_events(
    session_id: str,
    req: Request,
    live: bool = Query(True, description="If true, keeps stream open for real-time events. If false, streams recorded events and terminates."),
    from_seq: Optional[int] = Query(None, description="Starting sequence number to replay"),
    last_event_id: Optional[str] = Header(None, alias="Last-Event-ID"),
):
    """Server-Sent Events (SSE) streaming endpoint with reconnect."""
    record = await session_repository.get_session(session_id)

    # Determine starting sequence number for reconnect
    start_seq = 1
    if from_seq is not None:
        start_seq = max(1, from_seq)
    elif last_event_id:
        try:
            start_seq = int(last_event_id) + 1
        except ValueError:
            start_seq = 1

    async def event_generator() -> AsyncGenerator[str, None]:
        queue = session_repository.subscribe_events(session_id)
        try:
            # 1. Stream all past historical events >= start_seq in chronological order
            past_events = [e for e in record.events if e.seq >= start_seq]
            past_events.sort(key=lambda e: e.seq)

            for past_event in past_events:
                event_dict = {
                    "event_id": past_event.event_id,
                    "seq": past_event.seq,
                    "session_id": past_event.session_id,
                    "event_type": past_event.event_type,
                    "payload": past_event.payload,
                    "timestamp": past_event.timestamp.isoformat(),
                }
                yield f"id: {past_event.seq}\nevent: session_event\ndata: {json.dumps(event_dict)}\n\n"

            if not live:
                return

            # 2. Stream incoming live events as they occur
            while True:
                if await req.is_disconnected():
                    break
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=2.0)
                    event_dict = {
                        "event_id": event.event_id,
                        "seq": event.seq,
                        "session_id": event.session_id,
                        "event_type": event.event_type,
                        "payload": event.payload,
                        "timestamp": event.timestamp.isoformat(),
                    }
                    yield f"id: {event.seq}\nevent: session_event\ndata: {json.dumps(event_dict)}\n\n"
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            session_repository.unsubscribe_events(session_id, queue)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get(
    "/{session_id}/history",
    response_model=List[Dict[str, Any]],
    summary="Get State Transition History",
    description="Retrieves audit history of all state transitions for this session.",
)
async def get_transition_history(session_id: str) -> List[Dict[str, Any]]:
    record = await session_repository.get_session(session_id)
    return record.transition_history
