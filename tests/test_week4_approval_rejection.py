"""Week 4 approval rejection safety checks."""

from unittest.mock import AsyncMock

from docx import Document
from fastapi.testclient import TestClient

from app.config import settings
from app.gateways.workflow import workflow_gateway


def test_rejected_action_never_calls_dispatcher(client: TestClient, monkeypatch) -> None:
    session_response = client.post("/api/v1/sessions", json={})
    session_id = session_response.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/resume", json={})
    pending = client.post(
        "/api/v1/tools/execute",
        json={
            "session_id": session_id,
            "tool_name": "modify_file",
            "parameters": {"path": "notes.txt"},
            "risk_level": "C",
        },
        headers={"X-Correlation-ID": "corr-approval-rejection"},
    )
    assert pending.status_code == 200
    approval_request = pending.json()["result"]
    action_id = approval_request["action_id"]
    assert approval_request["affected_resource"] == "notes.txt"
    assert approval_request["workflow_id"]
    assert approval_request["step_id"] == action_id
    assert approval_request["correlation_id"] == "corr-approval-rejection"

    dispatcher = AsyncMock(return_value={"output": "dispatched", "exit_code": 0})
    monkeypatch.setattr(workflow_gateway, "dispatch_tool", dispatcher)

    response = client.post(
        "/api/v1/approvals",
        json={
            "session_id": session_id,
            "action_id": action_id,
            "approved": False,
            "reason": "Denied",
        },
    )

    assert response.status_code == 200
    result = response.json()
    assert result["status"] == "rejected_by_user"
    assert result["tool_status"] == "cancelled"
    assert result["session_id"] == session_id
    assert result["workflow_id"] == approval_request["workflow_id"]
    assert result["step_id"] == action_id
    assert result["correlation_id"] == approval_request["correlation_id"]
    assert dispatcher.call_count == 0
    assert dispatcher.await_count == 0

    duplicate = client.post(
        "/api/v1/approvals",
        json={
            "session_id": session_id,
            "action_id": action_id,
            "approved": False,
            "reason": "Denied",
        },
    )
    assert duplicate.status_code == 200
    assert duplicate.json() == result
    assert dispatcher.await_count == 0

    events_response = client.get(f"/api/v1/sessions/{session_id}/events")
    assert events_response.status_code == 200
    events = events_response.json()
    pending_event = next(event for event in events if event["event_type"] == "tool_approval_required")
    pending_payload = pending_event["payload"]
    for field in (
        "action_id",
        "tool_name",
        "risk_level",
        "session_id",
        "operation_summary",
        "affected_resource",
        "workflow_id",
        "step_id",
        "correlation_id",
    ):
        assert pending_payload[field] == approval_request[field]
    assert pending_payload["status"] == "waiting_approval"
    assert pending_payload["approval_required"] is True
    resolved = [event for event in events if event["event_type"] == "approval_resolved"]
    assert len(resolved) == 1
    assert resolved[0]["payload"]["status"] == "rejected_by_user"
    assert resolved[0]["payload"]["tool_status"] == "cancelled"
    assert resolved[0]["payload"]["correlation_id"] == approval_request["correlation_id"]


def _create_pending_note(client: TestClient, content: str = "Reviewed lecture notes.") -> tuple[str, str]:
    session_response = client.post("/api/v1/sessions", json={})
    session_id = session_response.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/resume", json={})
    pending = client.post(
        "/api/v1/tools/execute",
        json={
            "session_id": session_id,
            "tool_name": "save_note",
            "parameters": {"content": content, "title": "Lecture notes"},
            "risk_level": "C",
        },
    )
    assert pending.status_code == 200
    assert pending.json()["status"] == "pending_approval"
    assert pending.json()["result"]["preview"] == content
    return session_id, pending.json()["result"]["action_id"]


def _enable_live_note_writer(monkeypatch, notes_dir) -> None:
    monkeypatch.setattr(settings, "DEMO_MODE", False)
    monkeypatch.setattr(settings, "MOCK_MODE", None)
    monkeypatch.setattr(settings, "NOTES_DIR", notes_dir)


def _enable_live_file_tools(monkeypatch, workspace, exports) -> None:
    monkeypatch.setattr(settings, "DEMO_MODE", False)
    monkeypatch.setattr(settings, "MOCK_MODE", None)
    monkeypatch.setattr(settings, "WORKSPACE_ROOT", workspace)
    monkeypatch.setattr(settings, "EXPORTS_DIR", exports)


def _create_active_session(client: TestClient) -> str:
    session_response = client.post("/api/v1/sessions", json={})
    session_id = session_response.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/resume", json={})
    return session_id


def test_approved_save_note_writes_only_after_approval(
    client: TestClient, monkeypatch, tmp_path
) -> None:
    _enable_live_note_writer(monkeypatch, tmp_path)
    content = "Reviewed lecture notes."
    session_id, action_id = _create_pending_note(client, content)

    assert list(tmp_path.iterdir()) == []

    response = client.post(
        "/api/v1/approvals",
        json={"session_id": session_id, "action_id": action_id, "approved": True},
    )

    assert response.status_code == 200
    result = response.json()
    assert result["status"] == "approved_and_executed"
    assert result["result"]["output"] == "Note saved."
    filename = result["result"]["filename"]
    assert filename.startswith("note-") and filename.endswith(".md")
    assert (tmp_path / filename).read_text(encoding="utf-8") == content + "\n"


def test_rejected_save_note_never_writes(client: TestClient, monkeypatch, tmp_path) -> None:
    _enable_live_note_writer(monkeypatch, tmp_path)
    session_id, action_id = _create_pending_note(client)

    response = client.post(
        "/api/v1/approvals",
        json={"session_id": session_id, "action_id": action_id, "approved": False},
    )

    assert response.status_code == 200
    assert response.json()["status"] == "rejected_by_user"
    assert response.json()["result"] is None
    assert list(tmp_path.iterdir()) == []


def test_save_note_rejects_unsafe_filename_and_oversized_content(
    client: TestClient, monkeypatch, tmp_path
) -> None:
    _enable_live_note_writer(monkeypatch, tmp_path)
    session_response = client.post("/api/v1/sessions", json={})
    session_id = session_response.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/resume", json={})

    for parameters in (
        {"content": "Note body", "filename": "../outside.md"},
        {"content": "x" * (10 * 1024 + 1)},
    ):
        response = client.post(
            "/api/v1/tools/execute",
            json={
                "session_id": session_id,
                "tool_name": "save_note",
                "parameters": parameters,
                "risk_level": "C",
            },
        )
        assert response.status_code == 400


def test_approved_docx_export_writes_only_after_approval(
    client: TestClient, monkeypatch, tmp_path
) -> None:
    exports = tmp_path / "Exports"
    _enable_live_file_tools(monkeypatch, tmp_path / "workspace", exports)
    session_id = _create_active_session(client)

    pending = client.post(
        "/api/v1/tools/execute",
        json={
            "session_id": session_id,
            "tool_name": "file_export",
            "parameters": {
                "format": "docx",
                "filename": "answer.docx",
                "title": "Generated answer",
                "content": "The live answer is ready.",
            },
            "risk_level": "C",
        },
    )
    assert pending.status_code == 200
    assert pending.json()["status"] == "pending_approval"
    approval = pending.json()["result"]
    assert approval["preview"] == "The live answer is ready."
    assert not exports.exists()

    approved = client.post(
        "/api/v1/approvals",
        json={
            "session_id": session_id,
            "action_id": approval["action_id"],
            "approved": True,
        },
    )
    assert approved.status_code == 200
    result = approved.json()
    assert result["status"] == "approved_and_executed"
    assert result["result"]["simulated"] is False
    exported = Document(exports / "answer.docx")
    assert [paragraph.text for paragraph in exported.paragraphs] == [
        "Generated answer",
        "The live answer is ready.",
    ]


def test_rejected_docx_export_creates_no_file(
    client: TestClient, monkeypatch, tmp_path
) -> None:
    exports = tmp_path / "Exports"
    _enable_live_file_tools(monkeypatch, tmp_path / "workspace", exports)
    session_id = _create_active_session(client)
    pending = client.post(
        "/api/v1/tools/execute",
        json={
            "session_id": session_id,
            "tool_name": "file_export",
            "parameters": {"format": "docx", "content": "Do not export this."},
            "risk_level": "C",
        },
    )
    approval = pending.json()["result"]

    rejected = client.post(
        "/api/v1/approvals",
        json={
            "session_id": session_id,
            "action_id": approval["action_id"],
            "approved": False,
        },
    )
    assert rejected.status_code == 200
    assert rejected.json()["status"] == "rejected_by_user"
    assert not exports.exists()


def test_docx_modification_is_previewed_and_applied_only_after_approval(
    client: TestClient, monkeypatch, tmp_path
) -> None:
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    document_path = workspace / "lesson.docx"
    document = Document()
    document.add_paragraph("The lesson is a draft.")
    document.save(document_path)
    _enable_live_file_tools(monkeypatch, workspace, tmp_path / "Exports")
    session_id = _create_active_session(client)

    pending = client.post(
        "/api/v1/tools/execute",
        json={
            "session_id": session_id,
            "tool_name": "modify_file",
            "parameters": {
                "path": "lesson.docx",
                "find_text": "draft",
                "replace_text": "final",
            },
            "risk_level": "C",
        },
    )
    assert pending.status_code == 200
    approval = pending.json()["result"]
    assert "Before: The lesson is a draft." in approval["preview"]
    assert "After: The lesson is a final." in approval["preview"]
    assert Document(document_path).paragraphs[0].text == "The lesson is a draft."

    approved = client.post(
        "/api/v1/approvals",
        json={
            "session_id": session_id,
            "action_id": approval["action_id"],
            "approved": True,
        },
    )
    assert approved.status_code == 200
    assert approved.json()["status"] == "approved_and_executed"
    assert Document(document_path).paragraphs[0].text == "The lesson is a final."


def test_docx_modification_rejection_and_stale_preview_never_overwrite(
    client: TestClient, monkeypatch, tmp_path
) -> None:
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    document_path = workspace / "lesson.docx"
    document = Document()
    document.add_paragraph("The lesson is a draft.")
    document.save(document_path)
    _enable_live_file_tools(monkeypatch, workspace, tmp_path / "Exports")
    session_id = _create_active_session(client)

    rejected_pending = client.post(
        "/api/v1/tools/execute",
        json={
            "session_id": session_id,
            "tool_name": "modify_file",
            "parameters": {
                "path": "lesson.docx",
                "find_text": "draft",
                "replace_text": "final",
            },
            "risk_level": "C",
        },
    )
    rejected_approval = rejected_pending.json()["result"]
    rejected = client.post(
        "/api/v1/approvals",
        json={
            "session_id": session_id,
            "action_id": rejected_approval["action_id"],
            "approved": False,
        },
    )
    assert rejected.status_code == 200
    assert Document(document_path).paragraphs[0].text == "The lesson is a draft."

    stale_pending = client.post(
        "/api/v1/tools/execute",
        json={
            "session_id": session_id,
            "tool_name": "modify_file",
            "parameters": {
                "path": "lesson.docx",
                "find_text": "draft",
                "replace_text": "final",
            },
            "risk_level": "C",
        },
    )
    stale_approval = stale_pending.json()["result"]
    changed = Document()
    changed.add_paragraph("A user-edited version.")
    changed.save(document_path)

    stale_result = client.post(
        "/api/v1/approvals",
        json={
            "session_id": session_id,
            "action_id": stale_approval["action_id"],
            "approved": True,
        },
    )
    assert stale_result.status_code == 409
    assert Document(document_path).paragraphs[0].text == "A user-edited version."


def test_live_docx_tools_reject_paths_outside_workspace(
    client: TestClient, monkeypatch, tmp_path
) -> None:
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    _enable_live_file_tools(monkeypatch, workspace, tmp_path / "Exports")
    session_id = _create_active_session(client)

    response = client.post(
        "/api/v1/tools/execute",
        json={
            "session_id": session_id,
            "tool_name": "modify_file",
            "parameters": {
                "path": "..\\outside.docx",
                "find_text": "draft",
                "replace_text": "final",
            },
            "risk_level": "C",
        },
    )
    assert response.status_code == 400
    assert not (tmp_path / "Exports").exists()

    assert list(tmp_path.iterdir()) == [workspace]
    assert list(workspace.iterdir()) == []
