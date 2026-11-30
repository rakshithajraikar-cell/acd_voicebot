"""Workflow Policy & Approvals Gateway.

Provides a unified interface to the Workflow and Policy Subsystem:
- Risk-based tool policy evaluation (Levels A, B, C, D)
- Human approval gate enforcement for sensitive operations
- Tool dispatch and execution tracking against mock execution engine
"""

from typing import Dict, Any, Optional
import uuid

from app.core.logging import logger


class WorkflowGateway:
    """Gateway connecting Backend to the Workflow Execution and Policy Engine."""

    def __init__(self):
        self._is_active = True
        self._pending_approvals: Dict[str, Dict[str, Any]] = {}
        self._execution_counts: Dict[str, int] = {}
        self.executed_tools_count: int = 0

    def evaluate_risk(self, risk_level: str) -> Dict[str, Any]:
        """Evaluates policy based on risk level.
        - Level A: Informational (auto-approved)
        - Level B: Low-risk execution (auto-approved with audit)
        - Level C: Sensitive state modification (REQUIRES HUMAN APPROVAL)
        - Level D: Destructive / external action (REQUIRES HUMAN APPROVAL)
        """
        risk = risk_level.upper() if risk_level else "B"
        requires_approval = risk in {"C", "D"}
        return {
            "risk_level": risk,
            "requires_approval": requires_approval,
            "policy": "require_human_in_the_loop" if requires_approval else "auto_execute",
        }

    async def execute_or_gate(
        self,
        session_id: str,
        tool_name: str,
        parameters: Dict[str, Any],
        risk_level: str = "B",
        correlation_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Executes tool if policy permits, or holds at Human Approval Gate if risk is C or D."""
        policy = self.evaluate_risk(risk_level)

        if policy["requires_approval"]:
            action_id = f"act-{uuid.uuid4().hex[:8]}"
            approval_record = {
                "action_id": action_id,
                "session_id": session_id,
                "tool_name": tool_name,
                "parameters": parameters,
                "risk_level": policy["risk_level"],
                "status": "pending_approval",
                "tool_status": "pending",
                "correlation_id": correlation_id,
            }
            self._pending_approvals[action_id] = approval_record

            logger.warning(
                f"[WorkflowGateway] Tool '{tool_name}' (Risk Level {policy['risk_level']}) "
                f"held at Approval Gate for session '{session_id}' (action_id={action_id})"
            )

            return {
                "status": "waiting_approval",
                "action_id": action_id,
                "tool_name": tool_name,
                "risk_level": policy["risk_level"],
                "approval_required": True,
                "message": f"Action '{tool_name}' requires explicit human approval before execution.",
            }

        # Auto-execute for Risk Level A & B
        self.executed_tools_count += 1
        self._execution_counts[tool_name] = self._execution_counts.get(tool_name, 0) + 1

        logger.info(
            f"[WorkflowGateway] Executed tool '{tool_name}' (Risk Level {policy['risk_level']}) "
            f"for session '{session_id}' (total_executions={self.executed_tools_count})"
        )
        return {
            "status": "executed",
            "tool_name": tool_name,
            "risk_level": policy["risk_level"],
            "approval_required": False,
            "result": {
                "output": f"Tool '{tool_name}' executed successfully with params {parameters}.",
                "exit_code": 0,
            },
        }

    async def resolve_approval(
        self,
        action_id: str,
        approved: bool,
        reason: Optional[str] = None,
        correlation_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Resolves a pending human approval decision and triggers mock execution engine if approved."""
        record = self._pending_approvals.get(action_id)
        if not record:
            # Create simulated record if resolving directly
            record = {
                "action_id": action_id,
                "tool_name": "custom_action",
                "status": "pending_approval",
                "tool_status": "pending",
            }
            self._pending_approvals[action_id] = record

        tool_name = record.get("tool_name", "custom_action")

        if approved:
            record["status"] = "approved_and_executed"
            record["tool_status"] = "executed"
            self.executed_tools_count += 1
            self._execution_counts[tool_name] = self._execution_counts.get(tool_name, 0) + 1

            logger.info(
                f"[WorkflowGateway] Action '{action_id}' APPROVED by human. Executing tool '{tool_name}' "
                f"(total_executions={self.executed_tools_count}, corr={correlation_id})"
            )
            return {
                "action_id": action_id,
                "status": "approved_and_executed",
                "tool_status": "executed",
                "message": f"Human approved action '{action_id}'. Tool '{tool_name}' execution completed.",
            }
        else:
            record["status"] = "rejected_by_user"
            record["tool_status"] = "cancelled"
            # Explicit Safety Assertion: Tool execution count remains UNCHANGED (zero execution)

            logger.info(
                f"[WorkflowGateway] Action '{action_id}' REJECTED by human: {reason}. Tool '{tool_name}' "
                f"execution CANCELLED with execution count 0. (corr={correlation_id})"
            )
            return {
                "action_id": action_id,
                "status": "rejected_by_user",
                "tool_status": "cancelled",
                "message": f"Human rejected action '{action_id}': {reason or 'Denied by user'}. Execution cancelled.",
            }

    def get_execution_count(self, tool_name: Optional[str] = None) -> int:
        """Returns the execution count against the mock execution engine."""
        if tool_name:
            return self._execution_counts.get(tool_name, 0)
        return self.executed_tools_count

    def reset(self):
        """Resets pending approvals and execution metrics (for test isolation)."""
        self._pending_approvals.clear()
        self._execution_counts.clear()
        self.executed_tools_count = 0

    async def health_check(self) -> Dict[str, Any]:
        """Returns the readiness status of the Workflow Subsystem."""
        return {
            "status": "healthy" if self._is_active else "unhealthy",
            "module": "workflow",
            "ready": self._is_active,
            "pending_approvals_count": len(self._pending_approvals),
            "executed_tools_count": self.executed_tools_count,
            "policy_engine": "role_risk_matrix",
        }


workflow_gateway = WorkflowGateway()
