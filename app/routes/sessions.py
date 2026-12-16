"""Session Lifecycle, Idempotent Commands, and Real-Time Event Streaming Routes."""

import asyncio
import json
from typing import Optional, List, Dict, Any, AsyncGenerator
from fastapi import APIRouter, Body, Header, Query, Request, status
from fastapi.responses import StreamingResponse

from app.core.errors import ErrorEnvelope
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

COMMON_ERROR_RESPONSES = {
    400: {"model": ErrorEnvelope, "description": "Illegal state transition or invalid request"},
    403: {"model": ErrorEnvelope, "description": "Rejected by local authorization boundary"},
    404: {"model": ErrorEnvelope, "description": "Session not found"},
    422: {"model": ErrorEnvelope, "description": "Schema validation error"},
}

LIFECYCLE_BODY_EXAMPLES = {
    "default": {
        "summary": "Lifecycle command payload",
        "value": {"reason": "User clicked action in UI", "idempotency_key": "idem-cmd-001"},
    }
}


@router.post(
    "",
    response_model=SessionResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create New Session",
    description="Initializes a new session in 'created' state with in-memory persistence and idempotency.",
    responses={
        201: {
            "description": "Session created",
            "content": {
                "application/json": {
                    "example": {
                        "session_id": "session-a1b2c3d4e5f6",
                        "state": "created",
                        "user_id": "student-dev-01",
                        "created_at": "2026-12-01T10:00:00Z",
                        "updated_at": "2026-12-01T10:00:00Z",
                        "expires_at": "2026-12-01T11:00:00Z",
                        "metadata": {"source": "desktop-app"},
                        "event_count": 0,
                        "is_terminal": False,
                        "command_idempotent": False,
                    }
                }
            },
        },
        413: {"model": ErrorEnvelope, "description": "Payload exceeds maximum allowed bytes"},
        422: {"model": ErrorEnvelope, "description": "Malformed or invalid request payload"},
    },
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
    responses={
        200: {
            "description": "Paginated list of sessions",
            "content": {
                "application/json": {
                    "example": {
                        "sessions": [
                            {
                                "session_id": "session-a1b2c3d4e5f6",
                                "state": "active",
                                "user_id": "student-dev-01",
                                "created_at": "2026-12-01T10:00:00Z",
                                "updated_at": "2026-12-01T10:00:05Z",
                                "expires_at": "2026-12-01T11:00:00Z",
                                "metadata": {},
                                "event_count": 2,
                                "is_terminal": False,
                                "command_idempotent": False,
                            }
                        ],
                        "total": 1,
                    }
                }
            },
        },
        422: {"model": ErrorEnvelope, "description": "Invalid query parameter"},
    },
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
    responses={
        200: {"model": SessionResponse, "description": "Current session state"},
        **COMMON_ERROR_RESPONSES,
    },
)
async def get_session(session_id: str) -> SessionResponse:
    record = await session_repository.get_session(session_id)
    return record.to_response()


@router.post(
    "/{session_id}/pause",
    response_model=SessionResponse,
    summary="Pause Session (Idempotent)",
    description="Idempotently pauses an active session. Repeated calls return the same paused state without error.",
    responses={
        200: {"model": SessionResponse, "description": "Session paused"},
        **COMMON_ERROR_RESPONSES,
    },
)
async def pause_session(
    session_id: str,
    request: Optional[LifecycleCommandRequest] = Body(default=None, openapi_examples=LIFECYCLE_BODY_EXAMPLES),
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
    responses={
        200: {"model": SessionResponse, "description": "Session resumed"},
        **COMMON_ERROR_RESPONSES,
    },
)
async def resume_session(
    session_id: str,
    request: Optional[LifecycleCommandRequest] = Body(default=None, openapi_examples=LIFECYCLE_BODY_EXAMPLES),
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
    responses={
        200: {"model": SessionResponse, "description": "Session stopping or stopped"},
        **COMMON_ERROR_RESPONSES,
    },
)
async def stop_session(
    session_id: str,
    request: Optional[LifecycleCommandRequest] = Body(default=None, openapi_examples=LIFECYCLE_BODY_EXAMPLES),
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
    responses={
        200: {"model": SessionResponse, "description": "Transition applied"},
        **COMMON_ERROR_RESPONSES,
    },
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
    responses={
        201: {"model": MockEventResponse, "description": "Event recorded and broadcast"},
        **COMMON_ERROR_RESPONSES,
    },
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
    responses={
        200: {
            "description": "Ordered list of session events",
            "content": {
                "application/json": {
                    "example": [
                        {
                            "event_id": "evt-1234abcd",
                            "seq": 1,
                            "session_id": "session-a1b2c3d4e5f6",
                            "event_type": "voice_input",
                            "payload": {"message": "Explain this error"},
                            "timestamp": "2026-12-01T10:01:00Z",
                        }
                    ]
                }
            },
        },
        **COMMON_ERROR_RESPONSES,
    },
)
async def list_session_events(session_id: str) -> List[MockEventResponse]:
    record = await session_repository.get_session(session_id)
    return record.events


@router.get(
    "/{session_id}/events/replay",
    response_model=EventReplayResponse,
    summary="Replay Session Events Without Gaps or Duplicates",
    description="Replays ordered events for a session starting from sequence number without gaps or duplicates.",
    responses={
        200: {"model": EventReplayResponse, "description": "Ordered event replay slice"},
        **COMMON_ERROR_RESPONSES,
    },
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
    responses={
        200: {
            "description": "Real-time SSE stream of session events",
            "content": {
                "text/event-stream": {
                    "example": (
                        'id: 1\n'
                        'event: session_event\n'
                        'data: {"event_id":"evt-1234abcd","seq":1,"session_id":"session-001","event_type":"voice_input","payload":{"message":"Hello"},"timestamp":"2026-12-01T10:01:00Z"}\n\n'
                    )
                }
            },
        },
        **COMMON_ERROR_RESPONSES,
    },
)
async def stream_session_events(
    session_id: str,
    req: Request,
    live: bool = Query(True, description="If true, keeps stream open for real-time events. If false, streams recorded events and terminates."),
    from_seq: Optional[int] = Query(None, ge=1, description="Starting sequence number to replay"),
    last_event_id: Optional[str] = Header(None, alias="Last-Event-ID"),
):
    """Server-Sent Events (SSE) streaming endpoint with atomic snapshot & duplicate-free reconnect."""
    start_seq = 1
    if from_seq is not None:
        start_seq = max(1, from_seq)
    elif last_event_id:
        try:
            start_seq = max(1, int(last_event_id) + 1)
        except ValueError:
            start_seq = 1

    # Atomic snapshot + subscriber queue registration under lock prevents gaps/duplicates
    past_events, queue = await session_repository.subscribe_and_snapshot(
        session_id=session_id, start_seq=start_seq
    )

    async def event_generator() -> AsyncGenerator[str, None]:
        seen_event_ids = set()
        try:
            # 1. Stream all missed historical events >= start_seq in chronological order
            for past_event in past_events:
                seen_event_ids.add(past_event.event_id)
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

            # 2. Stream incoming live events as they occur (skipping any already sent in snapshot)
            while True:
                if await req.is_disconnected():
                    break
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=2.0)
                    if event.event_id in seen_event_ids:
                        continue
                    seen_event_ids.add(event.event_id)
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
    responses={
        200: {
            "description": "Audit trail of session state transitions",
            "content": {
                "application/json": {
                    "example": [
                        {
                            "from_state": None,
                            "to_state": "created",
                            "reason": "Initial session creation",
                            "timestamp": "2026-12-01T10:00:00Z",
                        },
                        {
                            "from_state": "created",
                            "to_state": "active",
                            "reason": "User resumed session",
                            "timestamp": "2026-12-01T10:00:05Z",
                        },
                    ]
                }
            },
        },
        **COMMON_ERROR_RESPONSES,
    },
)
async def get_transition_history(session_id: str) -> List[Dict[str, Any]]:
    record = await session_repository.get_session(session_id)
    return record.transition_history
