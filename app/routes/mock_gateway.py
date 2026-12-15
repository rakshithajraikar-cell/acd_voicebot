"""Mock Gateway Endpoints for Inter-Team Parallel Development.

Implements the contract endpoints defined in:
'04. API Specifications & Interface Contracts' (Section 3 & 4)
"""

import base64
import binascii
import uuid
from typing import Optional, Dict, Any, List
from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field

from app.core.errors import BadRequestError, ErrorEnvelope
from app.gateways.reasoning import reasoning_gateway
from app.gateways.transcription import transcription_gateway
from app.repositories.session_repo import session_repository
from app.gateways.workflow import workflow_gateway

router = APIRouter(prefix="/api/v1", tags=["Gateway Contract Endpoints"])


# -------------------------------------------------------------
# Request & Response Contracts from Document 04
# -------------------------------------------------------------

class AIChatRequest(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "session_id": "session-001",
                "message": "Explain this error",
                "context_id": "context-001",
            }
        }
    )
    session_id: Optional[str] = Field(default=None, description="Active session ID")
    message: str = Field(..., description="User prompt or transcribed voice query")
    context_id: Optional[str] = Field(default="context-001", description="Context identifier")


class AIChatResponse(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "request_id": "req-001",
                "status": "completed",
                "response": "The configured reasoning provider response.",
                "requires_approval": False,
                "session_id": "session-001",
            }
        }
    )
    request_id: str
    status: str = "completed"
    response: str
    requires_approval: bool = False
    session_id: Optional[str] = None


class ContextSubmitRequest(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "session_id": "session-001",
                "application": "VS Code",
                "screen": "ImportError: No module named fastapi",
                "user_query": "Why is this failing?",
            }
        }
    )
    session_id: Optional[str] = None
    application: str = Field(..., description="Active desktop application (e.g. VS Code, Chrome)")
    screen: str = Field(
        ...,
        max_length=16000,
        description="User-provided visible/OCR text only; this endpoint does not capture or OCR pixels",
    )
    user_query: Optional[str] = Field(default=None, description="Associated user query")


class ContextSubmitResponse(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "context_id": "context-001",
                "status": "indexed",
                "relevant_context": "Application 'VS Code' visible text extracted. Ready for AI reasoning.",
                "session_id": "session-001",
            }
        }
    )
    context_id: str
    status: str = "accepted"
    relevant_context: str
    session_id: Optional[str] = None


class ToolExecuteRequest(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "session_id": "session-001",
                "tool_name": "file_export",
                "parameters": {"format": "pdf", "filename": "lecture_notes.pdf"},
                "risk_level": "C",
            }
        }
    )
    session_id: Optional[str] = None
    tool_name: str = Field(..., description="Name of controlled tool to execute")
    parameters: Dict[str, Any] = Field(default_factory=dict, description="Tool execution parameters")
    risk_level: str = Field(default="B", description="Risk level (A=Info, B=Low, C=Sensitive, D=Destructive)")


class ToolExecuteResponse(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "tool_name": "file_export",
                "status": "pending_approval",
                "result": {
                    "message": "Action 'file_export' classified as Level C requires human authorization.",
                    "action_id": "act-1234abcd",
                    "operation_summary": "Export file as PDF",
                    "affected_resource": "~/Documents/lecture_notes.pdf",
                },
                "approval_required": True,
            }
        }
    )
    tool_name: str
    status: str = "executed"
    result: Dict[str, Any]
    approval_required: bool = False


class ApprovalSubmitRequest(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "session_id": "session-001",
                "action_id": "act-1234abcd",
                "approved": True,
                "reason": "User confirmed file export",
            }
        }
    )
    session_id: str = Field(..., description="Session that owns the pending approval action")
    action_id: str = Field(..., description="Identifier of action requiring human approval")
    approved: bool = Field(..., description="Human approval decision")
    reason: Optional[str] = None


class ApprovalSubmitResponse(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "action_id": "act-1234abcd",
                "status": "approved_and_executed",
                "tool_status": "executed",
                "session_id": "session-001",
                "workflow_id": "workflow-session-001",
                "step_id": "act-1234abcd",
                "correlation_id": "corr-001",
                "message": "Human approved action 'act-1234abcd'. Tool 'file_export' execution completed.",
                "result": {"output": "Note saved.", "filename": "note-generated.md"},
            }
        }
    )
    action_id: str
    status: str
    tool_status: str
    session_id: str
    workflow_id: str
    step_id: str
    correlation_id: Optional[str] = None
    message: str
    result: Optional[Dict[str, Any]] = None


class VoiceTranscribeRequest(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "session_id": "session-001",
                "audio_base64": "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
                "language": "en",
            }
        }
    )
    session_id: Optional[str] = None
    audio_base64: Optional[str] = Field(default=None, description="Base64 encoded audio bytes")
    language: Optional[str] = Field(default="en", description="Spoken language")


class VoiceTranscribeResponse(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "session_id": "session-001",
                "transcript": "Summarize the key mathematical formulas on the active slide.",
                "confidence": 0.985,
                "latency_ms": 85.0,
            }
        }
    )
    session_id: Optional[str] = None
    transcript: str
    confidence: Optional[float] = None
    latency_ms: float = 85.0


class AgentPlanRequest(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "session_id": "session-001",
                "user_request": "Find this PDF and summarize it.",
                "context_id": "context-001",
            }
        }
    )
    session_id: Optional[str] = None
    user_request: str = Field(..., description="User query or goal to plan")
    context_id: Optional[str] = Field(default="context-001", description="Context reference")


class AgentPlanResponse(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "plan_id": "plan-001",
                "user_request": "Find this PDF and summarize it.",
                "steps": [
                    "1. Observe visible code and application state",
                    "2. Analyze query: 'Find this PDF and summarize it.'",
                    "3. Synthesize explanation and check safety policy",
                    "4. Return verified response to user",
                ],
                "suggested_tool": "context_search",
                "risk_level": "A",
                "requires_approval": False,
            }
        }
    )
    plan_id: str
    user_request: str
    steps: List[str]
    suggested_tool: Optional[str] = None
    risk_level: str = "B"
    requires_approval: bool = False


GATEWAY_ERROR_RESPONSES = {
    403: {"model": ErrorEnvelope, "description": "Rejected by local authorization boundary"},
    422: {"model": ErrorEnvelope, "description": "Schema validation error"},
    429: {"model": ErrorEnvelope, "description": "Rate limit exceeded"},
}


# -------------------------------------------------------------
# Endpoints
# -------------------------------------------------------------

@router.post(
    "/ai/chat",
    response_model=AIChatResponse,
    summary="Process AI Chat Request",
    description="Matches Document 04 contract for POST /api/v1/ai/chat.",
    responses={200: {"model": AIChatResponse}, **GATEWAY_ERROR_RESPONSES},
)
async def ai_chat(req: AIChatRequest, request: Request) -> AIChatResponse:
    req_id = getattr(request.state, "request_id", "req-unavailable")
    session_id = req.session_id or req_id
    if req.session_id:
        await session_repository.get_session(req.session_id)
    result = await reasoning_gateway.reason(
        session_id=session_id,
        query=req.message,
        correlation_id=getattr(request.state, "correlation_id", None),
    )
    suggested_tool = result.get("suggested_tool")
    requires_approval = bool(
        suggested_tool and suggested_tool.get("risk_level") in {"C", "D"}
    )
    if req.session_id:
        await session_repository.add_event(
            session_id=req.session_id,
            event_type="ai_chat_response",
            payload={
                "query": req.message,
                "reply": result["response"],
                "requires_approval": requires_approval,
            },
        )

    return AIChatResponse(
        request_id=req_id,
        status="completed",
        response=result["response"],
        requires_approval=requires_approval,
        session_id=req.session_id,
    )


@router.post(
    "/context",
    response_model=ContextSubmitResponse,
    summary="Submit Application Context",
    description="Matches Document 04 contract for POST /api/v1/context.",
    responses={200: {"model": ContextSubmitResponse}, **GATEWAY_ERROR_RESPONSES},
)
async def submit_context(req: ContextSubmitRequest) -> ContextSubmitResponse:
    if not req.screen.strip() or req.screen.strip() == "...":
        raise BadRequestError(
            message_safe_for_user="Provide the visible or OCR text to add as context.",
            details={"field": "screen"},
        )
    if req.session_id:
        await session_repository.get_session(req.session_id)
    context_id = f"context-{uuid.uuid4().hex[:12]}"
    if req.session_id:
        await session_repository.add_event(
            session_id=req.session_id,
            event_type="screen_context_received",
            payload={
                "context_id": context_id,
                "application": req.application,
                "visible_text": req.screen,
            },
        )

    return ContextSubmitResponse(
        context_id=context_id,
        status="accepted",
        relevant_context=req.screen.strip(),
        session_id=req.session_id,
    )


@router.post(
    "/tools/execute",
    response_model=ToolExecuteResponse,
    summary="Execute Controlled Tool Action",
    description="Matches Document 04 contract for POST /api/v1/tools/execute with safety checks.",
    responses={200: {"model": ToolExecuteResponse}, **GATEWAY_ERROR_RESPONSES},
)
async def execute_tool(req: ToolExecuteRequest, request: Request) -> ToolExecuteResponse:
    corr_id = getattr(request.state, "correlation_id", None)
    policy = workflow_gateway.evaluate_risk(req.risk_level, req.tool_name)
    if policy["requires_approval"] and not req.session_id:
        raise BadRequestError(
            message_safe_for_user="A session_id is required for an approval-gated tool action.",
            details={"field": "session_id"},
        )
    if req.session_id:
        await session_repository.get_session(req.session_id)
    result = await workflow_gateway.execute_or_gate(
        session_id=req.session_id or "session-direct",
        tool_name=req.tool_name,
        parameters=req.parameters,
        risk_level=req.risk_level,
        correlation_id=corr_id,
    )
    if result.get("approval_required"):
        await session_repository.add_event(
            session_id=result["session_id"],
            event_type="tool_approval_required",
            payload=result,
        )
        return ToolExecuteResponse(
            tool_name=req.tool_name,
            status="pending_approval",
            result={
                "message": (
                    f"Action '{req.tool_name}' classified as Level {result['risk_level']} "
                    "requires human authorization."
                ),
                "action_id": result["action_id"],
                "tool_name": result["tool_name"],
                "risk_level": result["risk_level"],
                "session_id": result["session_id"],
                "operation_summary": result["operation_summary"],
                "affected_resource": result["affected_resource"],
                "workflow_id": result["workflow_id"],
                "step_id": result["step_id"],
                "correlation_id": result["correlation_id"],
                **({"preview": result["preview"]} if "preview" in result else {}),
            },
            approval_required=True,
        )

    return ToolExecuteResponse(
        tool_name=req.tool_name,
        status="executed",
        result=result.get("result", {}),
        approval_required=False,
    )


@router.post(
    "/approvals",
    response_model=ApprovalSubmitResponse,
    summary="Submit Human Approval Decision",
    description="Matches Document 04 contract for POST /api/v1/approvals.",
    responses={
        200: {"model": ApprovalSubmitResponse},
        404: {"model": ErrorEnvelope, "description": "Approval action not found"},
        409: {"model": ErrorEnvelope, "description": "Approval action is no longer pending"},
        **GATEWAY_ERROR_RESPONSES,
    },
)
async def submit_approval(req: ApprovalSubmitRequest, request: Request) -> ApprovalSubmitResponse:
    corr_id = getattr(request.state, "correlation_id", None)
    await session_repository.get_session(req.session_id)
    result = await workflow_gateway.resolve_approval(
        session_id=req.session_id,
        action_id=req.action_id,
        approved=req.approved,
        reason=req.reason,
        correlation_id=corr_id,
    )
    if result["newly_resolved"]:
        event_payload = {key: value for key, value in result.items() if key != "newly_resolved"}
        await session_repository.add_event(
            session_id=req.session_id,
            event_type="approval_resolved",
            payload=event_payload,
        )

    return ApprovalSubmitResponse(
        action_id=result["action_id"],
        status=result["status"],
        tool_status=result["tool_status"],
        session_id=result["session_id"],
        workflow_id=result["workflow_id"],
        step_id=result["step_id"],
        correlation_id=result["correlation_id"],
        message=result["message"],
        result=result.get("result"),
    )


@router.post(
    "/voice/transcribe",
    response_model=VoiceTranscribeResponse,
    summary="Convert Voice Audio to Text",
    description="Matches Document 04 contract for POST /api/v1/voice/transcribe.",
    responses={200: {"model": VoiceTranscribeResponse}, **GATEWAY_ERROR_RESPONSES},
)
async def voice_transcribe(req: VoiceTranscribeRequest) -> VoiceTranscribeResponse:
    audio_bytes = None
    if req.audio_base64:
        try:
            audio_bytes = base64.b64decode(req.audio_base64, validate=True)
        except (binascii.Error, ValueError):
            raise BadRequestError(
                message_safe_for_user="Audio must be valid base64-encoded PCM data.",
                details={"field": "audio_base64"},
            ) from None
    if req.session_id:
        await session_repository.get_session(req.session_id)
    result = await transcription_gateway.transcribe(
        session_id=req.session_id or "direct-transcription",
        audio_bytes=audio_bytes,
        language=req.language,
        correlation_id=None,
    )
    if req.session_id:
        await session_repository.add_event(
            session_id=req.session_id,
            event_type="transcription_completed",
            payload={
                "transcript": result["transcript"],
                "confidence": result["confidence"],
                "language": result["language"],
            },
        )

    return VoiceTranscribeResponse(
        session_id=req.session_id,
        transcript=result["transcript"],
        confidence=result["confidence"],
        latency_ms=result["latency_ms"],
    )


@router.post(
    "/agent/plan",
    response_model=AgentPlanResponse,
    summary="Generate Agent Action Plan",
    description="Matches Document 04 contract for POST /api/v1/agent/plan.",
    responses={200: {"model": AgentPlanResponse}, **GATEWAY_ERROR_RESPONSES},
)
async def agent_plan(req: AgentPlanRequest) -> AgentPlanResponse:
    session_id = req.session_id or f"plan-{uuid.uuid4().hex[:12]}"
    if req.session_id:
        await session_repository.get_session(req.session_id)
    reasoning = await reasoning_gateway.reason(
        session_id=session_id,
        query=req.user_request,
    )
    suggested_tool = reasoning.get("suggested_tool")
    if suggested_tool:
        steps = ["Review the request", "Run the proposed permitted tool", "Return the result"]
        tool_name = suggested_tool["tool_name"]
        risk_level = suggested_tool["risk_level"]
    else:
        steps = ["Review the request", "Prepare a response using available context"]
        tool_name = None
        risk_level = "A"
    return AgentPlanResponse(
        plan_id=f"plan-{uuid.uuid4().hex[:12]}",
        user_request=req.user_request,
        steps=steps,
        suggested_tool=tool_name,
        risk_level=risk_level,
        requires_approval=risk_level in {"C", "D"},
    )
