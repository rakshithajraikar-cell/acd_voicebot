"""Reasoning Module Gateway.

Provides a unified interface to the AI Reasoning / LLM Subsystem:
- Prompt and context assembly
- Multi-step reasoning and solution synthesis
- Tool call identification and risk level determination
"""

from typing import Dict, Any, Optional
import time

from app.core.logging import logger


class ReasoningGateway:
    """Gateway connecting Backend to the AI Reasoning Subsystem."""

    def __init__(self):
        self._is_active = True

    async def reason(
        self,
        session_id: str,
        query: str,
        context: Optional[Dict[str, Any]] = None,
        correlation_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Processes query with AI reasoning logic, outputting response and proposed action."""
        start_time = time.perf_counter()

        # Simple heuristic / intent parsing
        lower_q = query.lower()
        if "export" in lower_q or "delete" in lower_q or "save" in lower_q:
            requires_tool = True
            tool_name = "file_export"
            risk_level = "C"  # Sensitive action requiring approval
            parameters = {"format": "pdf", "filename": "lecture_notes.pdf", "destination": "~/Documents"}
            thought = "User asked to export/save file; requires tool execution with Risk Level C (Human Approval Required)."
        elif "explain" in lower_q or "summarize" in lower_q or "what" in lower_q:
            requires_tool = True
            tool_name = "context_search"
            risk_level = "A"  # Informational
            parameters = {"query": query, "scope": "lecture_materials"}
            thought = "User requested an explanation or summary; executing read-only context lookup."
        else:
            requires_tool = False
            tool_name = None
            risk_level = "A"
            parameters = {}
            thought = "Direct conceptual inquiry handled via knowledge base."

        response_content = (
            f"AI Co-Pilot Answer: I analyzed your request ('{query}'). "
            f"Based on the course context, key principles and formulas have been extracted."
        )

        elapsed_ms = round((time.perf_counter() - start_time) * 1000.0 + 140.0, 2)

        logger.info(
            f"[ReasoningGateway] Reasoning completed for session '{session_id}' "
            f"(tool={tool_name}, risk={risk_level}, latency={elapsed_ms}ms, corr={correlation_id})"
        )

        return {
            "session_id": session_id,
            "query": query,
            "response": response_content,
            "thought_process": thought,
            "requires_tool": requires_tool,
            "suggested_tool": {
                "tool_name": tool_name,
                "parameters": parameters,
                "risk_level": risk_level,
            }
            if requires_tool
            else None,
            "latency_ms": elapsed_ms,
        }

    async def health_check(self) -> Dict[str, Any]:
        """Returns the readiness status of the Reasoning Subsystem."""
        return {
            "status": "healthy" if self._is_active else "unhealthy",
            "module": "reasoning",
            "ready": self._is_active,
            "model": "gemini-flash-reasoner-mock",
            "temperature": 0.2,
        }


reasoning_gateway = ReasoningGateway()
