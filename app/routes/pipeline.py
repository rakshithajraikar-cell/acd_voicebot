"""End-to-End Pipeline Execution Route.

Executes the session through Audio, Transcription, Reasoning, and Workflow Policy Gateways.
"""

from typing import Optional, Dict, Any, List
import base64
from fastapi import APIRouter, Request, Query, Header, status
from pydantic import BaseModel, Field

from app.gateways.pipeline import pipeline_orchestrator
from app.gateways.workflow import workflow_gateway
from app.repositories.session_repo import session_repository

router = APIRouter(prefix="/api/v1", tags=["Module Pipeline Orchestrator"])


class PipelineRunRequest(BaseModel):
    session_id: Optional[str] = Field(None, description="Session ID. If omitted, uses active or creates a test session.")
    input_text: Optional[str] = Field(None, description="Optional query text / transcription override")
    audio_base64: Optional[str] = Field(None, description="Optional base64 encoded audio payload")
    risk_override: Optional[str] = Field(None, description="Optional risk level override (A, B, C, D)")


class PipelineRunResponse(BaseModel):
    session_id: str
    status: str
    correlation_id: Optional[str]
    request_id: Optional[str]
    transcript: str
    ai_response: str
    workflow: Dict[str, Any]
    steps: List[Dict[str, Any]]
    total_latency_ms: float


@router.post(
    "/sessions/{session_id}/pipeline/run",
    response_model=PipelineRunResponse,
    summary="Run End-to-End Module Pipeline",
    description="Executes a session through Audio, Transcription, Reasoning, and Workflow gateways in mock mode.",
)
async def run_session_pipeline(
    session_id: str,
    request: Request,
    body: Optional[PipelineRunRequest] = None,
) -> PipelineRunResponse:
    # Ensure session exists
    await session_repository.get_session(session_id)

    corr_id = getattr(request.state, "correlation_id", "corr-mock")
    req_id = getattr(request.state, "request_id", "req-mock")

    input_text = body.input_text if body else None
    risk_override = body.risk_override if body else None
    audio_bytes = None
    if body and body.audio_base64:
        try:
            audio_bytes = base64.b64decode(body.audio_base64)
        except Exception:
            pass

    result = await pipeline_orchestrator.run(
        session_id=session_id,
        input_text=input_text,
        audio_bytes=audio_bytes,
        risk_override=risk_override,
        correlation_id=corr_id,
        request_id=req_id,
    )
    return PipelineRunResponse(**result)


@router.post(
    "/pipeline/run",
    response_model=PipelineRunResponse,
    summary="Run Pipeline (Standalone / Auto-Session)",
    description="Convenience endpoint that runs pipeline on an active session or auto-creates one.",
)
async def run_standalone_pipeline(
    request: Request,
    body: Optional[PipelineRunRequest] = None,
) -> PipelineRunResponse:
    session_id = body.session_id if body and body.session_id else None
    if not session_id:
        # Get latest active session or create new one
        sessions, total = await session_repository.list_sessions(limit=1)
        if total > 0:
            session_id = sessions[0].session_id
        else:
            rec, _ = await session_repository.create_session(metadata={"source": "pipeline_auto"})
            session_id = rec.session_id

    return await run_session_pipeline(session_id=session_id, request=request, body=body)
