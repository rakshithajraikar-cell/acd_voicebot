"""Week 4 Release-Readiness Tests:
1. Concurrent parallel sessions with zero cross-session event leaks
2. Malformed requests returning typed ErrorEnvelope (never a stack trace)
3. Disconnect & reconnect SSE/REST event replay with zero gaps/duplicates
4. Log hygiene verification (no audio, transcript, screen payloads, keys, or tokens)
5. OpenAPI request & response example completeness across every endpoint
"""

import asyncio
import base64
import io
import json
import logging
import re

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.logging import CorrelationLogFilter, StructuredJsonFormatter
from app.main import app, create_app
from app.repositories.session_repo import session_repository


def _resolve_schema_example(spec: dict, schema_obj: dict) -> bool:
    """Checks whether a schema object or its $ref target defines an OpenAPI example."""
    if not isinstance(schema_obj, dict):
        return False
    if "example" in schema_obj or "examples" in schema_obj:
        return True
    if "$ref" in schema_obj:
        ref_name = schema_obj["$ref"].split("/")[-1]
        target = spec.get("components", {}).get("schemas", {}).get(ref_name, {})
        return "example" in target or "examples" in target
    for key in ("anyOf", "oneOf", "allOf"):
        if key in schema_obj and any(_resolve_schema_example(spec, sub) for sub in schema_obj[key]):
            return True
    if schema_obj.get("type") == "array" and isinstance(schema_obj.get("items"), dict):
        return _resolve_schema_example(spec, schema_obj["items"])
    return False


# ------------------------------------------------------------------
# 1. Concurrent-Session Isolation Tests
# ------------------------------------------------------------------

async def test_concurrent_parallel_sessions_no_event_leaking():
    """Runs 6 parallel sessions concurrently and proves zero event leakage between sessions."""
    num_sessions = 6
    events_per_session = 4

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
        timeout=10.0,
    ) as async_client:

        async def run_worker(worker_idx: int):
            tag = f"worker-{worker_idx}-exclusive"
            create_res = await async_client.post(
                "/api/v1/sessions",
                json={"user_id": f"user-{worker_idx}", "metadata": {"worker": worker_idx}},
            )
            assert create_res.status_code == 201
            session_id = create_res.json()["session_id"]

            res_act = await async_client.post(
                f"/api/v1/sessions/{session_id}/resume",
                json={"reason": f"Activate {tag}"},
            )
            assert res_act.status_code == 200

            for step in range(1, events_per_session + 1):
                evt_res = await async_client.post(
                    f"/api/v1/sessions/{session_id}/mock-event",
                    json={
                        "event_type": "voice_input",
                        "payload": {"tag": tag, "step": step},
                    },
                )
                assert evt_res.status_code == 201

            pipe_res = await async_client.post(
                f"/api/v1/sessions/{session_id}/pipeline/run",
                json={"input_text": f"Explain topic for {tag}"},
            )
            assert pipe_res.status_code == 200

            return session_id, tag

        results = await asyncio.wait_for(
            asyncio.gather(*(run_worker(i) for i in range(num_sessions))),
            timeout=10.0,
        )

        # Verify each session contains strictly its own events & monotonic seqs
        for worker_idx, (session_id, tag) in enumerate(results):
            events_res = await async_client.get(f"/api/v1/sessions/{session_id}/events")
            assert events_res.status_code == 200
            events = events_res.json()

            # 4 mock events + 4 pipeline events (audio, transcription, reasoning, workflow) = 8
            assert len(events) == 8
            seqs = [e["seq"] for e in events]
            assert seqs == list(range(1, len(events) + 1))

            for evt in events:
                assert evt["session_id"] == session_id
                serialized = json.dumps(evt)
                for other_idx in range(num_sessions):
                    if other_idx != worker_idx:
                        assert f"worker-{other_idx}-exclusive" not in serialized

            # Also verify SSE non-live stream isolation
            sse_res = await async_client.get(f"/api/v1/sessions/{session_id}/events/stream?live=false")
            assert sse_res.status_code == 200
            for other_idx in range(num_sessions):
                if other_idx != worker_idx:
                    assert f"worker-{other_idx}-exclusive" not in sse_res.text


async def test_concurrent_sse_snapshot_no_missed_or_duplicate_events():
    """Verifies atomic subscribe_and_snapshot isolates concurrent subscriber queues."""
    rec_a, _ = await session_repository.create_session(user_id="user-a")
    rec_b, _ = await session_repository.create_session(user_id="user-b")
    await session_repository.resume_session(rec_a.session_id)
    await session_repository.resume_session(rec_b.session_id)

    await session_repository.add_event(rec_a.session_id, "voice_input", {"owner": "A", "idx": 1})
    past_a, queue_a = await session_repository.subscribe_and_snapshot(rec_a.session_id, start_seq=1)
    past_b, queue_b = await session_repository.subscribe_and_snapshot(rec_b.session_id, start_seq=1)

    try:
        assert len(past_a) == 1
        assert len(past_b) == 0

        await asyncio.gather(
            session_repository.add_event(rec_a.session_id, "voice_input", {"owner": "A", "idx": 2}),
            session_repository.add_event(rec_b.session_id, "voice_input", {"owner": "B", "idx": 1}),
        )

        evt_a = await asyncio.wait_for(queue_a.get(), timeout=2.0)
        evt_b = await asyncio.wait_for(queue_b.get(), timeout=2.0)

        assert evt_a.session_id == rec_a.session_id
        assert evt_a.payload["owner"] == "A"
        assert evt_b.session_id == rec_b.session_id
        assert evt_b.payload["owner"] == "B"
        assert queue_a.empty()
        assert queue_b.empty()
    finally:
        session_repository.unsubscribe_events(rec_a.session_id, queue_a)
        session_repository.unsubscribe_events(rec_b.session_id, queue_b)


# ------------------------------------------------------------------
# 2. Malformed-Request Tests (Typed ErrorEnvelope, Never Stack Trace)
# ------------------------------------------------------------------

def test_malformed_requests_return_typed_envelope_never_stack_trace(client: TestClient):
    """Verifies broken JSON, bad types, bad base64, invalid enums & 500s return ErrorEnvelope."""
    create_res = client.post("/api/v1/sessions", json={})
    session_id = create_res.json()["session_id"]

    malformed_cases = [
        # Broken JSON syntax
        client.post(
            "/api/v1/sessions",
            content="{broken json payload",
            headers={"Content-Type": "application/json", "X-Correlation-ID": "corr-mal-1"},
        ),
        # Invalid enum value
        client.post(
            f"/api/v1/sessions/{session_id}/transition",
            json={"target_state": "nonexistent_state"},
            headers={"X-Correlation-ID": "corr-mal-2"},
        ),
        # Invalid query param types
        client.get(
            f"/api/v1/sessions/{session_id}/events/replay?from_seq=notanint&limit=9999",
            headers={"X-Correlation-ID": "corr-mal-3"},
        ),
        # Invalid base64 in pipeline request
        client.post(
            f"/api/v1/sessions/{session_id}/pipeline/run",
            json={"audio_base64": "!!!not-valid-base64!!!"},
            headers={"X-Correlation-ID": "corr-mal-4"},
        ),
        # Invalid risk_override in pipeline request
        client.post(
            f"/api/v1/sessions/{session_id}/pipeline/run",
            json={"input_text": "hello", "risk_override": "Z"},
            headers={"X-Correlation-ID": "corr-mal-5"},
        ),
        # Missing required fields on contract endpoint
        client.post(
            "/api/v1/tools/execute",
            json={},
            headers={"X-Correlation-ID": "corr-mal-6"},
        ),
        # Wrong HTTP method
        client.delete(
            f"/api/v1/sessions/{session_id}",
            headers={"X-Correlation-ID": "corr-mal-7"},
        ),
    ]

    for res in malformed_cases:
        assert res.status_code in {400, 405, 422}
        raw_text = res.text
        assert "Traceback" not in raw_text
        assert 'File "' not in raw_text

        data = res.json()
        assert "error" in data
        err = data["error"]
        for field in ("code", "message", "message_safe_for_user", "retryable", "correlation_id", "details_redacted"):
            assert field in err


def test_unhandled_internal_exception_returns_typed_envelope_no_stack_trace():
    """Verifies unexpected server errors return 500 ErrorEnvelope with no traceback leaked."""
    isolated_app = create_app()

    @isolated_app.get("/api/v1/_test-crash")
    async def crash_route():
        raise RuntimeError("Simulated unexpected crash with secret=TopSecretValue999")

    with TestClient(isolated_app, raise_server_exceptions=False) as safe_client:
        res = safe_client.get("/api/v1/_test-crash", headers={"X-Correlation-ID": "corr-crash-1"})
        assert res.status_code == 500
        assert "Traceback" not in res.text
        assert "TopSecretValue999" not in res.text
        data = res.json()
        assert data["error"]["code"] == "INTERNAL_SERVER_ERROR"
        assert data["error"]["correlation_id"] == "corr-crash-1"
        assert data["error"]["retryable"] is True


# ------------------------------------------------------------------
# 3. Disconnect & Reconnect Replay Tests
# ------------------------------------------------------------------

def test_client_disconnect_and_reconnect_replays_only_missed_events(client: TestClient):
    """Proves a disconnected client receives exact missed events without gaps or duplicates."""
    create_res = client.post("/api/v1/sessions", json={"user_id": "reconnect-user"})
    session_id = create_res.json()["session_id"]
    client.post(f"/api/v1/sessions/{session_id}/resume", json={})

    # Phase 1: Initial events 1 and 2 received before disconnect
    for i in (1, 2):
        client.post(
            f"/api/v1/sessions/{session_id}/mock-event",
            json={"event_type": "voice_input", "payload": {"phase": "before_disconnect", "idx": i}},
        )

    initial_sse = client.get(f"/api/v1/sessions/{session_id}/events/stream?live=false")
    assert initial_sse.status_code == 200
    assert "id: 1\n" in initial_sse.text
    assert "id: 2\n" in initial_sse.text

    # Phase 2: Client disconnects; events 3, 4, 5 occur while offline
    for i in (3, 4, 5):
        client.post(
            f"/api/v1/sessions/{session_id}/mock-event",
            json={"event_type": "ai_thought", "payload": {"phase": "missed_offline", "idx": i}},
        )

    # Phase 3a: Client reconnects via SSE with Last-Event-ID: 2
    reconnect_sse = client.get(
        f"/api/v1/sessions/{session_id}/events/stream?live=false",
        headers={"Last-Event-ID": "2"},
    )
    assert reconnect_sse.status_code == 200
    sse_ids = [int(m) for m in re.findall(r"^id: (\d+)$", reconnect_sse.text, flags=re.MULTILINE)]
    assert sse_ids == [3, 4, 5]

    # Phase 3b: Client queries REST replay endpoint from seq=3
    replay_res = client.get(f"/api/v1/sessions/{session_id}/events/replay?from_seq=3&limit=50")
    assert replay_res.status_code == 200
    replay_data = replay_res.json()
    assert replay_data["count"] == 3
    assert [e["seq"] for e in replay_data["events"]] == [3, 4, 5]


# ------------------------------------------------------------------
# 4. Log Hygiene Test (No Audio, Transcript, Screen, Keys or Tokens)
# ------------------------------------------------------------------

def test_logs_contain_no_sensitive_payloads_keys_or_tokens(client: TestClient):
    """Proves logs contain zero audio, transcript, screen payloads, API keys, or tokens."""
    log_buffer = io.StringIO()
    mem_handler = logging.StreamHandler(log_buffer)
    mem_handler.setFormatter(StructuredJsonFormatter())
    mem_handler.addFilter(CorrelationLogFilter())

    backend_logger = logging.getLogger("copilot.backend")
    backend_logger.addHandler(mem_handler)
    old_level = backend_logger.level
    backend_logger.setLevel(logging.INFO)

    sentinel_audio = b"SENTINEL_RAW_AUDIO_BYTES_9911"
    if len(sentinel_audio) % 2:
        sentinel_audio += b"_"
    sentinel_audio_b64 = base64.b64encode(sentinel_audio).decode("ascii")
    sentinel_transcript = "CONFIDENTIAL_TRANSCRIPT_PAYLOAD_XYZ_8822"
    sentinel_screen = "CONFIDENTIAL_SCREEN_OCR_CONTENT_ABC_7733"
    sentinel_api_key = "sk-sentinel-secret-apikey-6644"
    sentinel_token = "Bearer sentinel-jwt-auth-token-5555"

    try:
        # 1. Create and activate session
        create_res = client.post(
            "/api/v1/sessions",
            json={"user_id": "privacy-tester"},
            headers={"Authorization": sentinel_token},
        )
        assert create_res.status_code == 201
        session_id = create_res.json()["session_id"]
        client.post(f"/api/v1/sessions/{session_id}/resume", json={})

        # 2. Send sensitive screen payload
        ctx_res = client.post(
            "/api/v1/context",
            json={
                "session_id": session_id,
                "application": "VS Code",
                "screen": sentinel_screen,
                "user_query": sentinel_transcript,
            },
        )
        assert ctx_res.status_code == 200

        # 3. Run full pipeline with sensitive audio and transcript
        pipe_res = client.post(
            f"/api/v1/sessions/{session_id}/pipeline/run",
            json={
                "input_text": sentinel_transcript,
                "audio_base64": sentinel_audio_b64,
            },
            headers={"Authorization": sentinel_token, "X-API-Key": sentinel_api_key},
        )
        assert pipe_res.status_code == 200

        # 4. Trigger rejected non-local auth + direct logger calls with sensitive patterns
        client.post(
            "/api/v1/sessions",
            json={},
            headers={
                "X-Simulate-External-Client": "203.0.113.10",
                "X-Local-Auth-Token": sentinel_api_key,
            },
        )
        backend_logger.info(
            f"Simulated direct check api_key={sentinel_api_key} "
            f"transcript='{sentinel_transcript}' screen='{sentinel_screen}' audio_base64={sentinel_audio_b64}"
        )

        captured_logs = log_buffer.getvalue()
        assert len(captured_logs) > 0

        for forbidden in (
            sentinel_audio_b64,
            sentinel_audio.decode("ascii").rstrip("_"),
            sentinel_transcript,
            sentinel_screen,
            sentinel_api_key,
            "sentinel-jwt-auth-token-5555",
        ):
            assert forbidden not in captured_logs, f"Sensitive payload leaked into logs: {forbidden}"
    finally:
        backend_logger.removeHandler(mem_handler)
        backend_logger.setLevel(old_level)


# ------------------------------------------------------------------
# 5. OpenAPI Spec Request & Response Examples Completeness Test
# ------------------------------------------------------------------

def test_openapi_spec_has_request_and_response_examples_for_every_endpoint(client: TestClient):
    """Verifies /openapi.json has request and response examples for every endpoint without duplicate schemas."""
    res = client.get("/openapi.json")
    assert res.status_code == 200
    spec = res.json()

    paths = spec.get("paths", {})
    assert len(paths) > 0

    # Verify ErrorEnvelope schema itself has an example
    error_schema = spec.get("components", {}).get("schemas", {}).get("ErrorEnvelope", {})
    assert "example" in error_schema

    for path, methods in paths.items():
        for method, operation in methods.items():
            if method.lower() not in {"get", "post", "put", "patch", "delete"}:
                continue

            # Check response examples on 200/201
            responses = operation.get("responses", {})
            success_codes = [c for c in ("200", "201") if c in responses]
            assert len(success_codes) > 0, f"{method.upper()} {path} missing 200/201 response definition"

            has_response_example = False
            for code in success_codes:
                content = responses[code].get("content", {})
                for media_type, media_obj in content.items():
                    if "example" in media_obj or "examples" in media_obj:
                        has_response_example = True
                    elif "schema" in media_obj and _resolve_schema_example(spec, media_obj["schema"]):
                        has_response_example = True
            assert has_response_example, f"{method.upper()} {path} is missing a response example in OpenAPI"

            # Check request examples when endpoint accepts a requestBody
            if "requestBody" in operation:
                req_content = operation["requestBody"].get("content", {})
                has_request_example = False
                for media_type, media_obj in req_content.items():
                    if "example" in media_obj or "examples" in media_obj:
                        has_request_example = True
                    elif "schema" in media_obj and _resolve_schema_example(spec, media_obj["schema"]):
                        has_request_example = True
                assert has_request_example, f"{method.upper()} {path} is missing a requestBody example in OpenAPI"
