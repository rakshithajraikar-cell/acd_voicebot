"""Session Lifecycle and Mock Event Routes."""

from fastapi import APIRouter, Query, status
from typing import Optional, List, Dict, Any

from app.models.session import (
    SessionCreateRequest,
    SessionTransitionRequest,
    SessionResponse,
    SessionListResponse,
    SessionState,
)
from app.models.events import (
    MockEventCreateRequest,
    MockEventResponse,
)
from app.repositories.session_repo import session_repository

router = APIRouter(prefix="/api/v1/sessions", tags=["Sessions & Mock Operations"])


@router.post(
    "",
    response_model=SessionResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create New Session",
    description="Initializes a new session in 'created' state with in-memory persistence.",
)
async def create_session(request: SessionCreateRequest) -> SessionResponse:
    record = await session_repository.create_session(
        user_id=request.user_id,
        metadata=request.metadata,
        ttl_seconds=request.ttl_seconds,
    )
    return record.to_response()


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
    "/{session_id}/transition",
    response_model=SessionResponse,
    summary="Transition Session State",
    description="Applies state transition (created -> active -> paused -> stopping -> completed/failed/expired).",
)
async def transition_session(
    session_id: str,
    request: SessionTransitionRequest,
) -> SessionResponse:
    record = await session_repository.transition_state(
        session_id=session_id,
        target_state=request.target_state,
        reason=request.reason,
    )
    return record.to_response()


@router.post(
    "/{session_id}/mock-event",
    response_model=MockEventResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Trigger Mock Session Event",
    description="Simulates a voice, screen context, or AI agent event within an active session.",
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
    "/{session_id}/history",
    response_model=List[Dict[str, Any]],
    summary="Get State Transition History",
    description="Retrieves audit history of all state transitions for this session.",
)
async def get_transition_history(session_id: str) -> List[Dict[str, Any]]:
    record = await session_repository.get_session(session_id)
    return record.transition_history
