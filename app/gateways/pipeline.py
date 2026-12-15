"""End-to-End Pipeline Orchestrator.

Orchestrates the inter-module flow:
Audio -> Transcription -> Reasoning -> Workflow Policy & Approvals.

Fulfills Day 21 acceptance criteria:
- Propagates session_id, request_id, and correlation_id across all modules
- Records intermediate events into session history with monotonic sequence numbers
- Enforces Human Approval Gate for Risk Levels C and D
"""

from typing import Dict, Any, Optional
import time

from app.core.logging import logger
from app.gateways.audio import audio_gateway
from app.gateways.transcription import transcription_gateway
from app.gateways.reasoning import reasoning_gateway
from app.gateways.workflow import workflow_gateway
from app.repositories.session_repo import session_repository


class PipelineOrchestrator:
    """Orchestrates the end-to-end multi-module pipeline."""

    async def run(
        self,
        session_id: str,
        input_text: Optional[str] = None,
        audio_bytes: Optional[bytes] = None,
        risk_override: Optional[str] = None,
        correlation_id: Optional[str] = None,
        request_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Runs the session through Audio, STT, Reasoning, and Workflow gateways."""
        start_time = time.perf_counter()

        logger.info(
            f"[Pipeline] Starting end-to-end execution for session '{session_id}' "
            f"(corr={correlation_id}, req={request_id})"
        )

        steps_log = []

        # 1. Audio Subsystem Gateway
        audio_res = await audio_gateway.capture_or_stream(
            session_id=session_id,
            audio_bytes=audio_bytes,
            correlation_id=correlation_id,
        )
        audio_status = "skipped" if audio_res.get("source") == "text_input" else "completed"
        steps_log.append({"module": "audio", "status": audio_status, "output": audio_res})
        if audio_status == "completed":
            await session_repository.add_event(
                session_id=session_id,
                event_type="audio_processed",
                payload=audio_res,
            )

        # 2. Transcription Subsystem Gateway
        stt_res = await transcription_gateway.transcribe(
            session_id=session_id,
            audio_chunk=audio_res,
            text_override=input_text,
            audio_bytes=audio_bytes,
            correlation_id=correlation_id,
        )
        transcript = stt_res["transcript"]
        steps_log.append({"module": "transcription", "status": "completed", "output": stt_res})
        await session_repository.add_event(
            session_id=session_id,
            event_type="transcription_completed",
            payload=stt_res,
        )

        # 3. Reasoning Subsystem Gateway
        reasoning_res = await reasoning_gateway.reason(
            session_id=session_id,
            query=transcript,
            correlation_id=correlation_id,
        )
        steps_log.append({"module": "reasoning", "status": "completed", "output": reasoning_res})
        await session_repository.add_event(
            session_id=session_id,
            event_type="reasoning_completed",
            payload=reasoning_res,
        )

        # 4. Workflow Subsystem Gateway (Risk Policy & Human Approval Gate)
        suggested_tool = reasoning_res.get("suggested_tool")
        if suggested_tool:
            tool_name = suggested_tool["tool_name"]
            params = suggested_tool["parameters"]
            risk = risk_override or suggested_tool.get("risk_level", "B")

            workflow_res = await workflow_gateway.execute_or_gate(
                session_id=session_id,
                tool_name=tool_name,
                parameters=params,
                risk_level=risk,
                correlation_id=correlation_id,
            )
            steps_log.append({"module": "workflow", "status": workflow_res["status"], "output": workflow_res})

            event_type = "tool_approval_required" if workflow_res.get("approval_required") else "tool_executed"
            await session_repository.add_event(
                session_id=session_id,
                event_type=event_type,
                payload=workflow_res,
            )
            final_status = "waiting_approval" if workflow_res.get("approval_required") else "completed"
        else:
            workflow_res = {"status": "skipped", "message": "No tool execution required"}
            steps_log.append({"module": "workflow", "status": "skipped", "output": workflow_res})
            final_status = "completed"

        total_latency_ms = round((time.perf_counter() - start_time) * 1000.0, 2)

        result = {
            "session_id": session_id,
            "status": final_status,
            "correlation_id": correlation_id,
            "request_id": request_id,
            "transcript": transcript,
            "ai_response": reasoning_res["response"],
            "workflow": workflow_res,
            "steps": steps_log,
            "total_latency_ms": total_latency_ms,
        }

        logger.info(
            f"[Pipeline] Finished end-to-end execution for session '{session_id}' in {total_latency_ms}ms "
            f"(status={final_status})"
        )

        return result


pipeline_orchestrator = PipelineOrchestrator()
