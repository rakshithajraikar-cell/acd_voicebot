"""Workflow Policy & Approvals Gateway.

Provides a unified interface to the Workflow and Policy Subsystem:
- Risk-based tool policy evaluation (Levels A, B, C, D)
- Human approval gate enforcement for sensitive operations
- Demo simulation and scoped live local-tool execution
"""

import asyncio
from hashlib import sha256
from io import BytesIO
import os
import re
from pathlib import Path, PureWindowsPath
from tempfile import NamedTemporaryFile
from typing import Dict, Any, Iterator, Optional, Tuple
import uuid
from zipfile import BadZipFile

from docx import Document
from docx.document import Document as DocxDocument
from docx.opc.exceptions import PackageNotFoundError
from docx.text.paragraph import Paragraph
from docx.text.run import Run

from app.config import settings
from app.core.errors import AppException, BadRequestError, ConflictError, NotFoundError
from app.core.logging import logger
from app.repositories.session_repo import session_repository


RISK_ORDER = {"A": 0, "B": 1, "C": 2, "D": 3}
MAX_NOTE_BYTES = 10 * 1024
MAX_SEARCH_FILES = 500
MAX_SEARCH_RESULTS = 20
MAX_TEXT_FILE_BYTES = 256 * 1024
MAX_DOCX_BYTES = 5 * 1024 * 1024
MAX_TOOL_TEXT_BYTES = 256 * 1024
MAX_APPROVAL_PREVIEW_CHARS = 2000
SEARCHABLE_SUFFIXES = {".css", ".html", ".js", ".json", ".md", ".py", ".toml", ".ts", ".tsx", ".txt", ".yaml", ".yml"}
IGNORED_SEARCH_DIRECTORIES = {".git", ".venv", "data", "dist", "node_modules", "__pycache__"}

TOOL_POLICIES = {
    "context_search": {"minimum_risk": "A", "label": "Search session context", "resource_parameter": "query"},
    "search_files": {"minimum_risk": "B", "label": "Search files", "resource_parameter": "query"},
    "file_export": {"minimum_risk": "C", "label": "Export file", "resource_parameter": "filename"},
    "modify_file": {"minimum_risk": "C", "label": "Modify file", "resource_parameter": "path"},
    "save_note": {"minimum_risk": "C", "label": "Save note", "resource_parameter": "filename"},
}


class WorkflowGateway:
    """Gateway connecting Backend to the Workflow Execution and Policy Engine."""

    def __init__(self):
        self._is_active = True
        self._pending_approvals: Dict[str, Dict[str, Any]] = {}
        self._execution_counts: Dict[str, int] = {}
        self.executed_tools_count: int = 0
        self._approval_lock = asyncio.Lock()

    def evaluate_risk(self, risk_level: str, tool_name: Optional[str] = None) -> Dict[str, Any]:
        """Evaluates policy based on risk level.
        - Level A: Informational (auto-approved)
        - Level B: Low-risk execution (auto-approved with audit)
        - Level C: Sensitive state modification (REQUIRES HUMAN APPROVAL)
        - Level D: Destructive / external action (REQUIRES HUMAN APPROVAL)
        """
        risk = risk_level.strip().upper() if risk_level else ""
        if risk not in RISK_ORDER:
            raise BadRequestError(
                message_safe_for_user="Risk level must be one of A, B, C, or D.",
                details={"field": "risk_level", "allowed_values": list(RISK_ORDER)},
            )
        tool_policy = TOOL_POLICIES.get(tool_name) if tool_name else None
        if tool_name and tool_policy is None:
            raise BadRequestError(
                message_safe_for_user=f"Tool '{tool_name}' is not in the permitted tool allowlist.",
                details={"field": "tool_name"},
            )
        if tool_policy and RISK_ORDER[risk] < RISK_ORDER[tool_policy["minimum_risk"]]:
            risk = tool_policy["minimum_risk"]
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
        if tool_name == "save_note":
            parameters = self._prepare_note(parameters)
        elif not settings.demo_mode and tool_name == "file_export":
            parameters = self._prepare_export(parameters)
        elif not settings.demo_mode and tool_name == "modify_file":
            parameters = self._prepare_file_modification(parameters)
        policy = self.evaluate_risk(risk_level, tool_name)

        if policy["requires_approval"]:
            tool_policy = TOOL_POLICIES[tool_name]
            resource_parameter = tool_policy["resource_parameter"]
            resource = parameters.get(resource_parameter)
            if not isinstance(resource, str) or not resource.strip():
                raise BadRequestError(
                    message_safe_for_user=(
                        f"An affected resource is required before requesting approval for '{tool_name}'."
                    ),
                    details={"field": f"parameters.{resource_parameter}"},
                )
            resource = resource.strip()
            if len(resource) > 500:
                raise BadRequestError(
                    message_safe_for_user="The affected resource is too long to review safely.",
                    details={"field": f"parameters.{resource_parameter}", "max_length": 500},
                )

            operation_summary = tool_policy["label"]
            if tool_name == "file_export":
                output_format = parameters.get("format")
                operation_summary = (
                    "Export DOCX document"
                    if output_format == "docx"
                    else f"Export file as {output_format.strip().upper()}"
                    if isinstance(output_format, str) and output_format.strip()
                    else "Export file"
                )
            elif tool_name == "save_note":
                title = parameters.get("title")
                if isinstance(title, str) and title.strip():
                    operation_summary = f"Save note: {title.strip()[:80]}"
                else:
                    operation_summary = "Save note"
            elif tool_name == "modify_file":
                operation_summary = "Modify DOCX document"

            action_id = f"act-{uuid.uuid4().hex[:8]}"
            workflow_id = f"workflow-{session_id}"
            approval_record = {
                "action_id": action_id,
                "session_id": session_id,
                "tool_name": tool_name,
                "parameters": parameters,
                "risk_level": policy["risk_level"],
                "operation_summary": operation_summary,
                "affected_resource": resource,
                "workflow_id": workflow_id,
                "step_id": action_id,
                "status": "pending_approval",
                "tool_status": "pending",
                "correlation_id": correlation_id,
            }
            if tool_name == "save_note":
                approval_record["preview"] = parameters["content"]
            elif "_preview" in parameters:
                approval_record["preview"] = parameters["_preview"]
            self._pending_approvals[action_id] = approval_record

            logger.warning(
                f"[WorkflowGateway] Tool '{tool_name}' (Risk Level {policy['risk_level']}) "
                f"held at Approval Gate for session '{session_id}' (action_id={action_id})"
            )

            return {
                "status": "waiting_approval",
                "action_id": action_id,
                "session_id": session_id,
                "tool_name": tool_name,
                "risk_level": policy["risk_level"],
                "operation_summary": operation_summary,
                "affected_resource": resource,
                "workflow_id": workflow_id,
                "step_id": action_id,
                "correlation_id": correlation_id,
                "approval_required": True,
                "message": f"Action '{tool_name}' requires explicit human approval before execution.",
                **(
                    {"preview": approval_record["preview"]}
                    if "preview" in approval_record
                    else {}
                ),
            }

        # Auto-execute for Risk Level A & B
        if tool_name == "context_search":
            execution_result = await self.dispatch_tool(tool_name, parameters, session_id=session_id)
        elif tool_name == "search_files":
            execution_result = await self.dispatch_tool(tool_name, parameters)
        else:
            execution_result = await self.dispatch_tool(tool_name, parameters)

        logger.info(
            f"[WorkflowGateway] Executed tool '{tool_name}' (Risk Level {policy['risk_level']}) "
            f"for session '{session_id}' (total_executions={self.executed_tools_count})"
        )
        return {
            "status": "executed",
            "tool_name": tool_name,
            "risk_level": policy["risk_level"],
            "approval_required": False,
            "result": execution_result,
        }

    async def dispatch_tool(
        self,
        tool_name: str,
        parameters: Dict[str, Any],
        session_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Dispatches only explicitly supported tools through the configured execution path."""
        if tool_name not in TOOL_POLICIES:
            raise BadRequestError(
                message_safe_for_user=f"Tool '{tool_name}' is not in the permitted tool allowlist.",
                details={"field": "tool_name"},
            )
        if settings.demo_mode:
            self.executed_tools_count += 1
            self._execution_counts[tool_name] = self._execution_counts.get(tool_name, 0) + 1
            return {
                "output": f"Demo-only simulated execution for '{tool_name}'. No external action was performed.",
                "exit_code": 0,
                "simulated": True,
            }

        if tool_name == "save_note":
            result = await asyncio.to_thread(self._write_note, parameters)
        elif tool_name == "context_search":
            if not session_id:
                raise BadRequestError(
                    message_safe_for_user="A session_id is required for context search.",
                    details={"field": "session_id"},
                )
            result = await self._search_session_context(session_id, parameters)
        elif tool_name == "search_files":
            result = await asyncio.to_thread(self._search_workspace_files, parameters)
        elif tool_name == "file_export":
            result = await asyncio.to_thread(self._write_docx_export, parameters)
        elif tool_name == "modify_file":
            result = await asyncio.to_thread(self._apply_docx_modification, parameters)
        else:
            raise BadRequestError(
                message_safe_for_user=f"Tool '{tool_name}' has no live execution handler.",
                details={"field": "tool_name"},
            )

        self.executed_tools_count += 1
        self._execution_counts[tool_name] = self._execution_counts.get(tool_name, 0) + 1
        return result

    async def resolve_approval(
        self,
        session_id: str,
        action_id: str,
        approved: bool,
        reason: Optional[str] = None,
        correlation_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Resolves a pending decision and dispatches approved work at most once."""
        async with self._approval_lock:
            record = self._pending_approvals.get(action_id)
            if not record:
                raise NotFoundError(
                    message_safe_for_user=f"Approval action '{action_id}' was not found.",
                    details={"action_id": action_id},
                )
            if record["session_id"] != session_id:
                raise NotFoundError(
                    message_safe_for_user="Approval action was not found for this session.",
                    details={"action_id": action_id, "session_id": session_id},
                )

            status = record["status"]
            if status != "pending_approval":
                already_approved = status == "approved_and_executed"
                already_rejected = status == "rejected_by_user"
                if approved and already_approved or not approved and already_rejected:
                    return self._approval_result(record, newly_resolved=False)
                raise ConflictError(
                    message_safe_for_user=f"Approval action '{action_id}' is no longer pending.",
                    details={"action_id": action_id, "status": status},
                )

            tool_name = record["tool_name"]
            if approved:
                record["status"] = "dispatching"
                try:
                    if tool_name in {"save_note", "context_search"}:
                        execution_result = await self.dispatch_tool(
                            tool_name,
                            record["parameters"],
                            session_id=record["session_id"],
                        )
                    else:
                        execution_result = await self.dispatch_tool(
                            tool_name,
                            record["parameters"],
                        )
                except (AppException, OSError):
                    record["status"] = "dispatch_failed"
                    record["tool_status"] = "failed"
                    raise

                record["status"] = "approved_and_executed"
                record["tool_status"] = "executed"
                record["result"] = execution_result
                record["message"] = (
                    f"Human approved action '{action_id}'. Tool '{tool_name}' execution completed."
                )
                logger.info(
                    f"[WorkflowGateway] Action '{action_id}' APPROVED by human. Executed tool '{tool_name}' "
                    f"(total_executions={self.executed_tools_count}, corr={correlation_id})"
                )
            else:
                record["status"] = "rejected_by_user"
                record["tool_status"] = "cancelled"
                record["message"] = "Action was rejected. No execution was performed."
                logger.info(
                    f"[WorkflowGateway] Action '{action_id}' REJECTED by human. "
                    f"Tool '{tool_name}' execution CANCELLED. (corr={correlation_id})"
                )

            return self._approval_result(record, newly_resolved=True)

    @staticmethod
    def _approval_result(record: Dict[str, Any], newly_resolved: bool) -> Dict[str, Any]:
        fields = (
            "action_id",
            "session_id",
            "tool_name",
            "risk_level",
            "operation_summary",
            "affected_resource",
            "workflow_id",
            "step_id",
            "correlation_id",
            "status",
            "tool_status",
            "message",
            "preview",
            "result",
        )
        return {**{field: record.get(field) for field in fields}, "newly_resolved": newly_resolved}

    @staticmethod
    def _prepare_note(parameters: Dict[str, Any]) -> Dict[str, Any]:
        content = parameters.get("content")
        if not isinstance(content, str) or not content.strip():
            raise BadRequestError(
                message_safe_for_user="A non-empty note body is required.",
                details={"field": "parameters.content"},
            )
        if len(content.encode("utf-8")) > MAX_NOTE_BYTES:
            raise BadRequestError(
                message_safe_for_user="The note is too large to save (maximum 10 KB).",
                details={"field": "parameters.content", "max_bytes": MAX_NOTE_BYTES},
            )

        supplied_filename = parameters.get("filename")
        if supplied_filename is not None:
            if not isinstance(supplied_filename, str) or not WorkflowGateway._is_safe_basename(
                supplied_filename
            ):
                raise BadRequestError(
                    message_safe_for_user="A note filename cannot contain paths or traversal components.",
                    details={"field": "parameters.filename"},
                )

        filename = f"note-{uuid.uuid4().hex}.md"
        title = parameters.get("title")
        if title is not None and (not isinstance(title, str) or len(title) > 160):
            raise BadRequestError(
                message_safe_for_user="The note title must be text no longer than 160 characters.",
                details={"field": "parameters.title"},
            )
        return {"content": content, "filename": filename, "title": title or ""}

    @staticmethod
    def _is_safe_basename(value: str) -> bool:
        return (
            bool(value)
            and value not in {".", ".."}
            and ".." not in value
            and "/" not in value
            and "\\" not in value
            and not Path(value).is_absolute()
            and not PureWindowsPath(value).is_absolute()
            and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._ -]{0,119}\.(?:md|txt)", value, re.IGNORECASE)
        )

    @staticmethod
    def _write_note(parameters: Dict[str, Any]) -> Dict[str, Any]:
        filename = parameters["filename"]
        if not WorkflowGateway._is_safe_basename(filename):
            raise BadRequestError(
                message_safe_for_user="A note filename cannot contain paths or traversal components.",
                details={"field": "parameters.filename"},
            )
        content = parameters["content"]
        content_bytes = content.encode("utf-8")
        if len(content_bytes) > MAX_NOTE_BYTES:
            raise BadRequestError(
                message_safe_for_user="The note is too large to save (maximum 10 KB).",
                details={"field": "parameters.content", "max_bytes": MAX_NOTE_BYTES},
            )

        notes_dir = Path(settings.NOTES_DIR).expanduser().resolve()
        target = (notes_dir / filename).resolve()
        if target.parent != notes_dir:
            raise BadRequestError(
                message_safe_for_user="The note path is outside the configured notes directory.",
                details={"field": "parameters.filename"},
            )
        notes_dir.mkdir(parents=True, exist_ok=True)
        try:
            with target.open("x", encoding="utf-8", newline="\n") as note_file:
                note_file.write(content)
                if not content.endswith("\n"):
                    note_file.write("\n")
        except FileExistsError as exc:
            raise ConflictError(
                message_safe_for_user="A note with that generated filename already exists; no file was overwritten.",
                details={"filename": filename},
            ) from exc

        return {
            "output": "Note saved.",
            "filename": filename,
            "bytes_written": len(content_bytes),
            "simulated": False,
        }

    @staticmethod
    def _prepare_export(parameters: Dict[str, Any]) -> Dict[str, Any]:
        export_format = parameters.get("format")
        content = parameters.get("content")
        if export_format != "docx":
            raise BadRequestError(
                message_safe_for_user="Live export currently supports DOCX documents only.",
                details={"field": "parameters.format", "allowed_values": ["docx"]},
            )
        if not isinstance(content, str) or not content.strip():
            raise BadRequestError(
                message_safe_for_user="Non-empty document content is required for export.",
                details={"field": "parameters.content"},
            )
        if len(content.encode("utf-8")) > MAX_TOOL_TEXT_BYTES:
            raise BadRequestError(
                message_safe_for_user="The document content is too large to export.",
                details={"field": "parameters.content", "max_bytes": MAX_TOOL_TEXT_BYTES},
            )

        filename = parameters.get("filename")
        if filename is None:
            filename = f"answer-{uuid.uuid4().hex[:12]}.docx"
        if not isinstance(filename, str) or not WorkflowGateway._is_docx_basename(filename):
            raise BadRequestError(
                message_safe_for_user="An export filename must be a DOCX basename without a path.",
                details={"field": "parameters.filename"},
            )
        title = parameters.get("title") or ""
        if not isinstance(title, str) or len(title) > 160:
            raise BadRequestError(
                message_safe_for_user="The document title must be text no longer than 160 characters.",
                details={"field": "parameters.title"},
            )

        return {
            "format": "docx",
            "filename": filename,
            "title": title,
            "content": content,
            "_preview": content[:MAX_APPROVAL_PREVIEW_CHARS],
        }

    @staticmethod
    def _is_docx_basename(value: str) -> bool:
        return (
            bool(value)
            and value not in {".", ".."}
            and ".." not in value
            and "/" not in value
            and "\\" not in value
            and not Path(value).is_absolute()
            and not PureWindowsPath(value).is_absolute()
            and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._ -]{0,119}\.docx", value, re.IGNORECASE)
        )

    @staticmethod
    def _prepare_file_modification(parameters: Dict[str, Any]) -> Dict[str, Any]:
        target = WorkflowGateway._resolve_workspace_docx(parameters.get("path"))
        find_text = parameters.get("find_text")
        replace_text = parameters.get("replace_text")
        if not isinstance(find_text, str) or not find_text.strip():
            raise BadRequestError(
                message_safe_for_user="The exact text to replace is required.",
                details={"field": "parameters.find_text"},
            )
        if not isinstance(replace_text, str) or not replace_text.strip():
            raise BadRequestError(
                message_safe_for_user="Replacement text must be non-empty; deletions are not supported.",
                details={"field": "parameters.replace_text"},
            )
        if max(len(find_text.encode("utf-8")), len(replace_text.encode("utf-8"))) > MAX_TOOL_TEXT_BYTES:
            raise BadRequestError(
                message_safe_for_user="The requested text change is too large.",
                details={"max_bytes": MAX_TOOL_TEXT_BYTES},
            )

        original_bytes = WorkflowGateway._read_docx_bytes(target)
        document = WorkflowGateway._load_docx(original_bytes)
        paragraph, run = WorkflowGateway._locate_docx_text(document, find_text)
        preview = (
            f"File: {target.relative_to(Path(settings.WORKSPACE_ROOT).expanduser().resolve()).as_posix()}\n"
            f"Before: {paragraph.text[:900]}\n"
            f"After: {paragraph.text.replace(find_text, replace_text, 1)[:900]}"
        )
        return {
            "path": str(target.relative_to(Path(settings.WORKSPACE_ROOT).expanduser().resolve())),
            "find_text": find_text,
            "replace_text": replace_text,
            "_expected_sha256": sha256(original_bytes).hexdigest(),
            "_preview": preview[:MAX_APPROVAL_PREVIEW_CHARS],
        }

    @staticmethod
    def _resolve_workspace_docx(path_value: Any) -> Path:
        if not isinstance(path_value, str) or not path_value.strip() or len(path_value) > 500:
            raise BadRequestError(
                message_safe_for_user="A workspace-relative DOCX path is required.",
                details={"field": "parameters.path"},
            )
        relative = Path(path_value)
        windows_relative = PureWindowsPath(path_value)
        if (
            relative.is_absolute()
            or windows_relative.is_absolute()
            or ".." in relative.parts
            or ".." in windows_relative.parts
            or relative.suffix.lower() != ".docx"
        ):
            raise BadRequestError(
                message_safe_for_user="The document path must be a DOCX file inside the configured workspace.",
                details={"field": "parameters.path"},
            )

        root = Path(settings.WORKSPACE_ROOT).expanduser().resolve()
        target = root / relative
        current = root
        for part in relative.parts:
            if part in {"", "."}:
                continue
            current = current / part
            if current.is_symlink():
                raise BadRequestError(
                    message_safe_for_user="Symbolic links are not allowed for document access.",
                    details={"field": "parameters.path"},
                )
        try:
            resolved = target.resolve(strict=True)
            resolved.relative_to(root)
        except (OSError, ValueError) as exc:
            raise BadRequestError(
                message_safe_for_user="The document must exist inside the configured workspace.",
                details={"field": "parameters.path"},
            ) from exc
        if not resolved.is_file():
            raise BadRequestError(
                message_safe_for_user="The requested DOCX file is unavailable.",
                details={"field": "parameters.path"},
            )
        return resolved

    @staticmethod
    def _read_docx_bytes(path: Path) -> bytes:
        if path.stat().st_size > MAX_DOCX_BYTES:
            raise BadRequestError(
                message_safe_for_user="The DOCX file is too large to process.",
                details={"max_bytes": MAX_DOCX_BYTES},
            )
        return path.read_bytes()

    @staticmethod
    def _load_docx(content: bytes) -> DocxDocument:
        try:
            return Document(BytesIO(content))
        except (BadZipFile, KeyError, PackageNotFoundError, ValueError) as exc:
            raise BadRequestError(
                message_safe_for_user="The selected file is not a valid DOCX document.",
                details={"field": "parameters.path"},
            ) from exc

    @staticmethod
    def _locate_docx_text(document: DocxDocument, find_text: str) -> Tuple[Paragraph, Run]:
        paragraphs = []
        total_matches = 0
        for paragraph in WorkflowGateway._iter_docx_paragraphs(document):
            count = paragraph.text.count(find_text)
            if count:
                paragraphs.append(paragraph)
                total_matches += count
        if total_matches != 1:
            raise BadRequestError(
                message_safe_for_user=(
                    "The exact text must occur once in a document paragraph before it can be changed."
                ),
                details={"field": "parameters.find_text", "matches": total_matches},
            )
        paragraph = paragraphs[0]
        for run in paragraph.runs:
            if find_text in run.text:
                return paragraph, run
        raise BadRequestError(
            message_safe_for_user="The exact text spans Word formatting runs and cannot be safely changed.",
            details={"field": "parameters.find_text"},
        )

    @staticmethod
    def _iter_docx_paragraphs(document: DocxDocument) -> Iterator[Paragraph]:
        yield from document.paragraphs
        seen_cells = set()

        def table_paragraphs(tables) -> Iterator[Paragraph]:
            for table in tables:
                for row in table.rows:
                    for cell in row.cells:
                        cell_identity = id(cell._tc)
                        if cell_identity in seen_cells:
                            continue
                        seen_cells.add(cell_identity)
                        yield from cell.paragraphs
                        yield from table_paragraphs(cell.tables)

        yield from table_paragraphs(document.tables)

    @staticmethod
    def _write_docx_export(parameters: Dict[str, Any]) -> Dict[str, Any]:
        exports_dir = Path(settings.EXPORTS_DIR).expanduser().resolve()
        exports_dir.mkdir(parents=True, exist_ok=True)
        filename = parameters["filename"]
        target = (exports_dir / filename).resolve()
        if target.parent != exports_dir:
            raise BadRequestError(
                message_safe_for_user="The export path is outside the configured exports directory.",
                details={"field": "parameters.filename"},
            )

        document = Document()
        title = parameters.get("title")
        if title:
            document.add_heading(title, level=1)
        for line in parameters["content"].splitlines() or [parameters["content"]]:
            document.add_paragraph(line)
        content = BytesIO()
        document.save(content)
        try:
            with target.open("xb") as export_file:
                export_file.write(content.getvalue())
        except FileExistsError as exc:
            raise ConflictError(
                message_safe_for_user="An export with that filename already exists; no file was overwritten.",
                details={"filename": filename},
            ) from exc
        except OSError:
            if target.exists():
                target.unlink()
            raise
        return {
            "output": f"DOCX document exported to {target}",
            "filename": filename,
            "path": str(target),
            "bytes_written": len(content.getvalue()),
            "simulated": False,
        }

    @staticmethod
    def _apply_docx_modification(parameters: Dict[str, Any]) -> Dict[str, Any]:
        target = WorkflowGateway._resolve_workspace_docx(parameters["path"])
        original_bytes = WorkflowGateway._read_docx_bytes(target)
        if sha256(original_bytes).hexdigest() != parameters["_expected_sha256"]:
            raise ConflictError(
                message_safe_for_user="The document changed after preview; review the change again before approving.",
                details={"path": parameters["path"]},
            )

        document = WorkflowGateway._load_docx(original_bytes)
        _, run = WorkflowGateway._locate_docx_text(document, parameters["find_text"])
        run.text = run.text.replace(parameters["find_text"], parameters["replace_text"], 1)
        updated = BytesIO()
        document.save(updated)

        temporary_path: Optional[Path] = None
        try:
            with NamedTemporaryFile(
                mode="wb",
                prefix=f".{target.name}.",
                suffix=".tmp",
                dir=target.parent,
                delete=False,
            ) as temporary_file:
                temporary_path = Path(temporary_file.name)
                temporary_file.write(updated.getvalue())
            current_bytes = WorkflowGateway._read_docx_bytes(target)
            if sha256(current_bytes).hexdigest() != parameters["_expected_sha256"]:
                raise ConflictError(
                    message_safe_for_user="The document changed while applying the approved edit.",
                    details={"path": parameters["path"]},
                )
            os.replace(temporary_path, target)
            temporary_path = None
        finally:
            if temporary_path is not None:
                temporary_path.unlink(missing_ok=True)
        return {
            "output": "DOCX document updated.",
            "path": parameters["path"],
            "simulated": False,
        }

    @staticmethod
    async def _search_session_context(
        session_id: str,
        parameters: Dict[str, Any],
    ) -> Dict[str, Any]:
        query = parameters.get("query")
        if not isinstance(query, str) or not query.strip():
            raise BadRequestError(
                message_safe_for_user="A non-empty search query is required.",
                details={"field": "parameters.query"},
            )
        query_terms = query.casefold().split()
        events, _, _ = await session_repository.replay_events(session_id, from_seq=1, limit=200)
        matches = []
        for event in events:
            if not isinstance(event.payload, dict):
                continue
            text = " ".join(
                str(event.payload[key])
                for key in ("transcript", "response", "relevant_context", "query")
                if isinstance(event.payload.get(key), str)
            )
            if text and all(term in text.casefold() for term in query_terms):
                matches.append(
                    {
                        "event_id": event.event_id,
                        "event_type": event.event_type,
                        "excerpt": text[:300],
                    }
                )
        return {"output": "Session context search completed.", "matches": matches[:MAX_SEARCH_RESULTS]}

    @staticmethod
    def _search_workspace_files(parameters: Dict[str, Any]) -> Dict[str, Any]:
        query = parameters.get("query")
        if not isinstance(query, str) or not query.strip() or len(query) > 256:
            raise BadRequestError(
                message_safe_for_user="A search query of 1–256 characters is required.",
                details={"field": "parameters.query"},
            )
        root = Path(settings.WORKSPACE_ROOT).expanduser().resolve()
        if not root.is_dir():
            raise BadRequestError(
                message_safe_for_user="The configured workspace search directory is unavailable.",
                details={"field": "WORKSPACE_ROOT"},
            )

        matches = []
        files_scanned = 0
        for path in root.rglob("*"):
            if any(part in IGNORED_SEARCH_DIRECTORIES for part in path.parts):
                continue
            if path.is_symlink() or not path.is_file() or path.suffix.lower() not in SEARCHABLE_SUFFIXES:
                continue
            files_scanned += 1
            if files_scanned > MAX_SEARCH_FILES:
                break
            try:
                if path.stat().st_size > MAX_TEXT_FILE_BYTES:
                    continue
                contents = path.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                continue
            index = contents.casefold().find(query.casefold())
            if index < 0:
                continue
            relative_path = path.resolve().relative_to(root).as_posix()
            matches.append(
                {
                    "path": relative_path,
                    "excerpt": contents[max(0, index - 100) : index + len(query) + 200],
                }
            )
            if len(matches) >= MAX_SEARCH_RESULTS:
                break
        return {
            "output": "Workspace search completed.",
            "matches": matches,
            "files_scanned": min(files_scanned, MAX_SEARCH_FILES),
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
