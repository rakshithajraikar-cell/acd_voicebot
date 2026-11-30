"""Mock Gateway Endpoints for Inter-Team Parallel Development.

Implements the contract endpoints defined in:
'04. API Specifications & Interface Contracts' (Section 3 & 4)
"""

from typing import Optional, Dict, Any, List
from fastapi import APIRouter, Request, status
from pydantic import BaseModel, Field

from app.models.session import SessionResponse
from app.repositories.session_repo import session_repository
from app.gateways.workflow import workflow_gateway
from app.gateways.workflow import workflow_gateway

router = APIRouter(prefix="/api/v1", tags=["Mock Gateway (Contract Endpoints)"])


# -------------------------------------------------------------
# Request & Response Contracts from Document 04
# -------------------------------------------------------------

class AIChatRequest(BaseModel):
    session_id: Optional[str] = Field(default=None, description="Active session ID")
    message: str = Field(..., description="User prompt or transcribed voice query")
    context_id: Optional[str] = Field(default="context-001", description="Context identifier")


class AIChatResponse(BaseModel):
    request_id: str
    status: str = "completed"
    response: str
    requires_approval: bool = False
    session_id: Optional[str] = None


class ContextSubmitRequest(BaseModel):
    session_id: Optional[str] = None
    application: str = Field(..., description="Active desktop application (e.g. VS Code, Chrome)")
    screen: Optional[str] = Field(default="...", description="Base64 or OCR summary of visible screen")
    user_query: Optional[str] = Field(default=None, description="Associated user query")


class ContextSubmitResponse(BaseModel):
    context_id: str
    status: str = "indexed"
    relevant_context: str
    session_id: Optional[str] = None


class ToolExecuteRequest(BaseModel):
    session_id: Optional[str] = None
    tool_name: str = Field(..., description="Name of controlled tool to execute")
    parameters: Dict[str, Any] = Field(default_factory=dict, description="Tool execution parameters")
    risk_level: str = Field(default="B", description="Risk level (A=Info, B=Low, C=Sensitive, D=Destructive)")


class ToolExecuteResponse(BaseModel):
    tool_name: str
    status: str = "executed"
    result: Dict[str, Any]
    approval_required: bool = False


class ApprovalSubmitRequest(BaseModel):
    session_id: Optional[str] = None
    action_id: str = Field(..., description="Identifier of action requiring human approval")
    approved: bool = Field(..., description="Human approval decision")
    reason: Optional[str] = None


class ApprovalSubmitResponse(BaseModel):
    action_id: str
    status: str
    message: str


class VoiceTranscribeRequest(BaseModel):
    session_id: Optional[str] = None
    audio_base64: Optional[str] = Field(default=None, description="Base64 encoded audio bytes")
    language: Optional[str] = Field(default="en", description="Spoken language")


class VoiceTranscribeResponse(BaseModel):
    session_id: Optional[str] = None
    transcript: str
    confidence: float = 0.985
    latency_ms: float = 85.0


class AgentPlanRequest(BaseModel):
    session_id: Optional[str] = None
    user_request: str = Field(..., description="User query or goal to plan")
    context_id: Optional[str] = Field(default="context-001", description="Context reference")


class AgentPlanResponse(BaseModel):
    plan_id: str
    user_request: str
    steps: List[str]
    suggested_tool: Optional[str] = None
    risk_level: str = "B"
    requires_approval: bool = False


# -------------------------------------------------------------
# Endpoints
# -------------------------------------------------------------

@router.post(
    "/ai/chat",
    response_model=AIChatResponse,
    summary="Process AI Chat Request",
    description="Matches Document 04 contract for POST /api/v1/ai/chat.",
)
async def ai_chat(req: AIChatRequest, request: Request) -> AIChatResponse:
    req_id = getattr(request.state, "request_id", "req-001")
    response_text = f"Mock AI Response: Understood query '{req.message}'. Context verified successfully."

    # If linked to a session, record as an AI event
    if req.session_id:
        try:
            await session_repository.add_event(
                session_id=req.session_id,
                event_type="ai_chat_response",
                payload={"query": req.message, "reply": response_text},
            )
        except Exception:
            pass

    return AIChatResponse(
        request_id=req_id,
        status="completed",
        response=response_text,
        requires_approval=False,
        session_id=req.session_id,
    )


@router.post(
    "/context",
    response_model=ContextSubmitResponse,
    summary="Submit Application Context",
    description="Matches Document 04 contract for POST /api/v1/context.",
)
async def submit_context(req: ContextSubmitRequest) -> ContextSubmitResponse:
    context_text = f"Application '{req.application}' visible text extracted. Ready for AI reasoning."

    if req.session_id:
        try:
            await session_repository.add_event(
                session_id=req.session_id,
                event_type="screen_context_indexed",
                payload={"application": req.application, "relevant_context": context_text},
            )
        except Exception:
            pass

    return ContextSubmitResponse(
        context_id="context-001",
        status="indexed",
        relevant_context=context_text,
        session_id=req.session_id,
    )


@router.post(
    "/tools/execute",
    response_model=ToolExecuteResponse,
    summary="Execute Controlled Tool Action",
    description="Matches Document 04 contract for POST /api/v1/tools/execute with safety checks.",
)
async def execute_tool(req: ToolExecuteRequest, request: Request) -> ToolExecuteResponse:
    corr_id = getattr(request.state, "correlation_id", None)
    result = await workflow_gateway.execute_or_gate(
        session_id=req.session_id or "session-direct",
        tool_name=req.tool_name,
        parameters=req.parameters,
        risk_level=req.risk_level,
        correlation_id=corr_id,
    )
    if result.get("approval_required"):
        return ToolExecuteResponse(
            tool_name=req.tool_name,
            status="pending_approval",
            result={
                "message": f"Action '{req.tool_name}' classified as Level {req.risk_level} requires human authorization.",
                "action_id": result["action_id"],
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
)
async def submit_approval(req: ApprovalSubmitRequest, request: Request) -> ApprovalSubmitResponse:
    corr_id = getattr(request.state, "correlation_id", None)
    result = await workflow_gateway.resolve_approval(
        action_id=req.action_id,
        approved=req.approved,
        reason=req.reason,
        correlation_id=corr_id,
    )
    if req.session_id:
        try:
            await session_repository.add_event(
                session_id=req.session_id,
                event_type="approval_resolved",
                payload=result,
            )
        except Exception:
            pass

    return ApprovalSubmitResponse(
        action_id=result["action_id"],
        status=result["status"],
        message=result["message"],
    )


@router.post(
    "/voice/transcribe",
    response_model=VoiceTranscribeResponse,
    summary="Convert Voice Audio to Text",
    description="Matches Document 04 contract for POST /api/v1/voice/transcribe.",
)
async def voice_transcribe(req: VoiceTranscribeRequest) -> VoiceTranscribeResponse:
    transcript = "Summarize the key mathematical formulas on the active slide."
    if req.session_id:
        try:
            await session_repository.add_event(
                session_id=req.session_id,
                event_type="transcription_completed",
                payload={"transcript": transcript, "confidence": 0.985},
            )
        except Exception:
            pass

    return VoiceTranscribeResponse(
        session_id=req.session_id,
        transcript=transcript,
        confidence=0.985,
        latency_ms=85.0,
    )


@router.post(
    "/agent/plan",
    response_model=AgentPlanResponse,
    summary="Generate Agent Action Plan",
    description="Matches Document 04 contract for POST /api/v1/agent/plan.",
)
async def agent_plan(req: AgentPlanRequest) -> AgentPlanResponse:
    plan_id = "plan-001"
    steps = [
        "1. Observe visible code and application state",
        f"2. Analyze query: '{req.user_request}'",
        "3. Synthesize explanation and check safety policy",
        "4. Return verified response to user",
    ]
    return AgentPlanResponse(
        plan_id=plan_id,
        user_request=req.user_request,
        steps=steps,
        suggested_tool="context_search",
        risk_level="A",
        requires_approval=False,
    )
