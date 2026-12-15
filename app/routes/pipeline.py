"""End-to-End Pipeline Execution Route.

Executes the session through Audio, Transcription, Reasoning, and Workflow Policy Gateways.
"""

from typing import Optional, Dict, Any, List
import base64
import binascii
from fastapi import APIRouter, Body, Request
from pydantic import BaseModel, ConfigDict, Field

from app.core.errors import BadRequestError, ErrorEnvelope
from app.gateways.pipeline import pipeline_orchestrator
from app.repositories.session_repo import session_repository

router = APIRouter(prefix="/api/v1", tags=["Module Pipeline Orchestrator"])


class PipelineRunRequest(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "session_id": "session-a1b2c3d4e5f6",
                "input_text": "Explain the difference between gradient descent and SGD.",
                "risk_override": "A",
            }
        }
    )
    session_id: Optional[str] = Field(None, description="Session ID. If omitted, uses active or creates a test session.")
    input_text: Optional[str] = Field(None, description="Optional query text / transcription override")
    audio_base64: Optional[str] = Field(None, description="Optional base64 encoded audio payload")
    risk_override: Optional[str] = Field(None, description="Optional risk level override (A, B, C, D)")


class PipelineRunResponse(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "session_id": "session-a1b2c3d4e5f6",
                "status": "completed",
                "correlation_id": "corr-abc123def456",
                "request_id": "req-112233445566",
                "transcript": "Explain the difference between gradient descent and SGD.",
                "ai_response": "AI Co-Pilot Answer: I analyzed your request. Key principles have been extracted.",
                "workflow": {"status": "executed", "tool_name": "context_search", "risk_level": "A", "approval_required": False},
                "steps": [
                    {"module": "audio", "status": "completed", "output": {"vad_detected": True}},
                    {"module": "transcription", "status": "completed", "output": {"confidence": 0.985}},
                    {"module": "reasoning", "status": "completed", "output": {"requires_tool": True}},
                    {"module": "workflow", "status": "executed", "output": {"approval_required": False}},
                ],
                "total_latency_ms": 1.25,
            }
        }
    )
    session_id: str
    status: str
    correlation_id: Optional[str]
    request_id: Optional[str]
    transcript: str
    ai_response: str
    workflow: Dict[str, Any]
    steps: List[Dict[str, Any]]
    total_latency_ms: float


PIPELINE_BODY_EXAMPLES = {
    "normal": {
        "summary": "Low-risk informational query",
        "value": {"input_text": "Explain the difference between gradient descent and SGD."},
    },
    "approval_required": {
        "summary": "Sensitive export requiring Human Approval Gate (Risk C)",
        "value": {"input_text": "Export notes to pdf", "risk_override": "C"},
    },
}

PIPELINE_RESPONSES = {
    200: {"model": PipelineRunResponse, "description": "Pipeline executed across all 4 gateways"},
    400: {"model": ErrorEnvelope, "description": "Malformed base64 or invalid risk override"},
    403: {"model": ErrorEnvelope, "description": "Rejected by local authorization boundary"},
    404: {"model": ErrorEnvelope, "description": "Session not found"},
    422: {"model": ErrorEnvelope, "description": "Schema validation error"},
}


@router.post(
    "/sessions/{session_id}/pipeline/run",
    response_model=PipelineRunResponse,
    summary="Run End-to-End Module Pipeline",
    description="Executes a session through Audio, Transcription, Reasoning, and Workflow gateways in mock mode.",
    responses=PIPELINE_RESPONSES,
)
async def run_session_pipeline(
    session_id: str,
    request: Request,
    body: Optional[PipelineRunRequest] = Body(default=None, openapi_examples=PIPELINE_BODY_EXAMPLES),
) -> PipelineRunResponse:
    # Ensure session exists
    await session_repository.get_session(session_id)

    corr_id = getattr(request.state, "correlation_id", "corr-mock")
    req_id = getattr(request.state, "request_id", "req-mock")

    input_text = body.input_text if body else None
    risk_override = body.risk_override if body else None
    if risk_override is not None and risk_override.upper() not in {"A", "B", "C", "D"}:
        raise BadRequestError(
            message_safe_for_user=f"Invalid risk_override '{risk_override}'. Allowed values are A, B, C, D.",
            details={"field": "risk_override", "allowed_values": ["A", "B", "C", "D"]},
        )

    audio_bytes = None
    if body and body.audio_base64:
        try:
            audio_bytes = base64.b64decode(body.audio_base64, validate=True)
        except (binascii.Error, ValueError):
            raise BadRequestError(
                message_safe_for_user="Invalid base64 encoding in 'audio_base64' field.",
                details={"field": "audio_base64"},
            )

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
    responses=PIPELINE_RESPONSES,
)
async def run_standalone_pipeline(
    request: Request,
    body: Optional[PipelineRunRequest] = Body(default=None, openapi_examples=PIPELINE_BODY_EXAMPLES),
) -> PipelineRunResponse:
    session_id = body.session_id if body and body.session_id else None
    if not session_id:
        sessions, total = await session_repository.list_sessions(limit=1)
        if total > 0:
            session_id = sessions[0].session_id
        else:
            rec, _ = await session_repository.create_session(metadata={"source": "pipeline_auto"})
            session_id = rec.session_id

    return await run_session_pipeline(session_id=session_id, request=request, body=body)
