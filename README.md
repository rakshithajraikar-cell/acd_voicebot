# AI Voice Co-Pilot — Backend & Sessions (W5 Week 1 & Week 2)

> **Complete Backend & Session Service**: Full Lifecycle Management, Idempotent Commands, Real-Time Event Streaming (SSE), Request & Payload Limit Validation, Startup Configuration Checks, and Structured Logging with Sensitive Data Masking.

[![Tests](https://img.shields.io/badge/tests-37%20passed-brightgreen.svg)](#running-automated-tests)
[![Mock Mode](https://img.shields.io/badge/mock%20mode-safe%20default-blue.svg)](#startup-configuration-checks)
[![Streaming](https://img.shields.io/badge/streaming-SSE%20%2F%20text--event--stream-purple.svg)](#event-streaming-sse)
[![FastAPI](https://img.shields.io/badge/FastAPI-1.0-009688.svg?logo=fastapi)](https://fastapi.tiangolo.com)
[![Branch](https://img.shields.io/badge/branch-RADHIKA--BACKEND-orange.svg)](#git-workflow)

---

## 1. Overview & Architecture (Week 2 Evolution)

Week 2 evolves the Week 1 backend skeleton into a real, production-ready session service:
- **Full Lifecycle & Idempotency**: Explicit endpoints for `pause`, `resume`, and `stop`. Repeating any command gives the same safe result without throwing illegal transition errors.
- **Real-Time Event Streaming**: Server-Sent Events (SSE) at `GET /api/v1/sessions/{session_id}/events/stream` streaming events in chronological order with keepalive heartbeats.
- **Payload Limits & Validation**: Rejects oversized payloads exceeding 1MB (configurable) with 413 `PAYLOAD_TOO_LARGE` typed envelopes and stamps correlation IDs.
- **Startup Configuration Validation**: Verifies environment variables and port sanity at boot time. Safe mock mode is the default; disables without API keys fail with clear errors.
- **Structured & Sanitized Logging**: Automatically redacts passwords, tokens, API keys (`Bearer ...`, `token=...`) and binds `[req:...]` and `[corr:...]` to every log record.

```
                      +-----------------------------+
                      |   Desktop UI / Browser /    |
                      |   Client Applications       |
                      +--------------+--------------+
                                     |
                          HTTP / SSE Requests
                                     |
                                     v
                 +----------------------------------------+
                 |    Correlation & Limit Middleware      |
                 |  - Injects/extracts X-Request-ID       |
                 |  - Injects/extracts X-Correlation-ID   |
                 |  - Enforces MAX_PAYLOAD_SIZE_BYTES     |
                 |  - Injects context into logging        |
                 |  - Sanitizes sensitive credentials     |
                 +-------------------+--------------------+
                                     |
                                     v
+-------------------------------------------------------------------------------+
|                             FastAPI Application                               |
|                                                                               |
|  +---------------------+   +-------------------------+   +-----------------+  |
|  | Health & Readiness  |   |    Sessions Router      |   |  Web Dashboard  |  |
|  | /health, /ready     |   |    /api/v1/sessions     |   |  / & /dashboard |  |
|  +---------------------+   +------------+------------+   +-----------------+  |
|                                         |                                     |
|                    +--------------------+--------------------+                |
|                    |                    |                    |                |
|                    v                    v                    v                |
|           [Lifecycle Commands]   [Event Streaming]   [Idempotency]            |
|           /pause, /resume, /stop    /events/stream   Idempotency-Key          |
|                    |                    |                    |                |
|                    +--------------------+--------------------+                |
|                                         |                                     |
|                                         v                                     |
|                            +-------------------------+                        |
|                            | InMemorySessionRepo     |                        |
|                            | - Thread-safe lock      |                        |
|                            | - Idempotency cache     |                        |
|                            | - SSE Queue Subscribers |                        |
|                            | - Expiration (TTL)      |                        |
|                            +-------------------------+                        |
+-------------------------------------------------------------------------------+
```

---

## 2. Session Lifecycle & Idempotency Rules

### Legal State Transitions

```
                  +---------+
                  | created |
                  +----+----+
                       |
                       v
    +------------> +--------+ ------------> +----------+
    |              | active |               | stopping |
    |              +----+---+               +----+-----+
    | resume            | pause                  |
    | (idempotent)      | (idempotent)           v
    |                   v                   +-----------+
    +------------  +--------+               | completed | (terminal)
                   | paused |               +-----------+
                   +----+---+
                        |
                        +-----------------> +----------+
                                            |  failed  | (terminal)
    (Any non-terminal state may expire)     +----------+
                        |
                        v
                   +---------+
                   | expired | (terminal)
                   +---------+
```

### Idempotency Matrix

| Endpoint | Current State | Outcome | `command_idempotent` |
|:---|:---|:---|:---:|
| `POST .../pause` | `active` | Transitions to `paused` | `false` |
| `POST .../pause` | `paused` | **Replays `paused` safely** | **`true`** |
| `POST .../resume` | `paused` | Transitions to `active` | `false` |
| `POST .../resume` | `active` | **Replays `active` safely** | **`true`** |
| `POST .../stop` | `active` / `paused` | Transitions to `stopping` | `false` |
| `POST .../stop` | `stopping` | **Replays `stopping` safely** | **`true`** |
| Any command | `completed` / `failed` / `expired` | **Rejected with 400 Typed Error** | N/A |

---

## 3. Real-Time Event Streaming (SSE)

Clients subscribe to real-time events via standard Server-Sent Events:

```http
GET /api/v1/sessions/{session_id}/events/stream HTTP/1.1
Accept: text/event-stream
```

### Stream Payload Format
```text
event: session_event
data: {
  "event_id": "evt-7a91bf20",
  "session_id": "session-597ab4062337",
  "event_type": "voice_input",
  "payload": {
    "transcript": "Explain how session streaming works"
  },
  "timestamp": "2026-11-29T11:45:00.000Z"
}

: ping
```
- Existing recorded events stream in exact **chronological order** first.
- New events broadcast in real-time as they are posted.
- Heartbeat `: ping` sent every 2 seconds to keep connections active.

---

## 4. One-Command Mock Launcher & Live Web Console

### Start the Application
```bash
python run.py
```
*(Or run `scripts\launch.bat` on Windows)*

### Open the Browser Dashboard
Visit: **[http://localhost:8000/](http://localhost:8000/)**
- 🟢 **HEALTH CHECK: PASSED**
- 🔵 **MOCK MODE: ACTIVE**
- 🟣 **SSE: STREAMING LIVE**
- Interactive session console testing `create`, `resume`, `pause`, `stop`, `mock voice events`, and `oversized payload limits` live!

---

## 5. Running Automated Tests

Run the complete 37-test suite:

```bash
python -m pytest
```

### Passing Output (37/37 Tests):
```text
============================= test session starts =============================
collected 37 items

tests/test_errors.py::test_typed_error_envelope_structure PASSED         [  2%]
tests/test_errors.py::test_validation_error_typed_envelope PASSED        [  5%]
tests/test_errors.py::test_redact_sensitive_data_helper PASSED           [  8%]
tests/test_errors.py::test_404_not_found_envelope PASSED                 [ 10%]
tests/test_health.py::test_health_check_endpoint PASSED                  [ 13%]
tests/test_health.py::test_api_v1_health_alias PASSED                    [ 16%]
tests/test_health.py::test_readiness_check_endpoint PASSED               [ 18%]
tests/test_health.py::test_readiness_simulated_failure PASSED            [ 21%]
tests/test_health.py::test_web_dashboard_health_page PASSED              [ 24%]
tests/test_middleware.py::test_middleware_auto_generates_ids PASSED      [ 27%]
tests/test_middleware.py::test_middleware_propagates_incoming_correlation_id PASSED [ 29%]
tests/test_middleware.py::test_middleware_headers_on_error_responses PASSED [ 32%]
tests/test_mock_events.py::test_session_mock_event_flow PASSED           [ 35%]
tests/test_mock_events.py::test_mock_event_on_non_existent_session PASSED [ 37%]
tests/test_mock_events.py::test_mock_event_on_terminated_session PASSED  [ 40%]
tests/test_sessions.py::test_session_creation PASSED                     [ 43%]
tests/test_sessions.py::test_valid_session_lifecycle_transitions PASSED  [ 45%]
tests/test_sessions.py::test_invalid_state_transition_rejected PASSED    [ 48%]
tests/test_sessions.py::test_terminal_state_transition_prevention PASSED [ 51%]
tests/test_sessions.py::test_session_ttl_expiration PASSED               [ 54%]
tests/test_sessions.py::test_list_sessions_and_filter PASSED             [ 56%]
tests/test_sessions.py::test_transition_history_audit PASSED             [ 59%]
tests/test_week2_lifecycle.py::test_session_lifecycle_pause_and_resume PASSED [ 62%]
tests/test_week2_lifecycle.py::test_idempotent_pause_command PASSED      [ 64%]
tests/test_week2_lifecycle.py::test_idempotent_resume_command PASSED     [ 67%]
tests/test_week2_lifecycle.py::test_idempotent_stop_command PASSED       [ 70%]
tests/test_week2_lifecycle.py::test_idempotency_key_header_support PASSED [ 72%]
tests/test_week2_lifecycle.py::test_illegal_lifecycle_transitions_return_typed_error PASSED [ 75%]
tests/test_week2_streaming.py::test_event_streaming_chronological_order PASSED [ 78%]
tests/test_week2_streaming.py::test_streaming_non_existent_session PASSED [ 81%]
tests/test_week2_validation_limits.py::test_payload_limit_enforcement PASSED [ 83%]
tests/test_week2_validation_limits.py::test_malformed_request_validation PASSED [ 86%]
tests/test_week2_validation_limits.py::test_startup_config_validation_success PASSED [ 89%]
tests/test_week2_validation_limits.py::test_startup_config_validation_failure_on_missing_api_key PASSED [ 91%]
tests/test_week2_validation_limits.py::test_startup_config_validation_invalid_port PASSED [ 94%]
tests/test_week2_validation_limits.py::test_sensitive_log_message_sanitization PASSED [ 97%]
tests/test_week2_validation_limits.py::test_structured_json_formatter PASSED [100%]

============================= 37 passed in 2.04s ==============================
```

---

## 6. Acceptance Criteria Checklist (Week 2)

| Acceptance Criteria | Status | Verification Reference |
|:---|:---:|:---|
| **All lifecycle transitions work; illegal return typed error** | ✅ **Passed** | [app/repositories/session_repo.py](file:///d:/INTERNSHIP%20BACKEND/app/repositories/session_repo.py) |
| **Repeating same command gives same result (idempotent)** | ✅ **Passed** | Verified in `tests/test_week2_lifecycle.py` |
| **Events stream in order (SSE)** | ✅ **Passed** | `/api/v1/sessions/{id}/events/stream` verified in `tests/test_week2_streaming.py` |
| **Oversized / malformed requests rejected with correlation IDs** | ✅ **Passed** | `PayloadLimitMiddleware` (413 & 422) in `tests/test_week2_validation_limits.py` |
| **Invalid config fails at startup; mock mode is safe default** | ✅ **Passed** | `validate_startup_config` in [app/config.py](file:///d:/INTERNSHIP%20BACKEND/app/config.py) |
| **Structured logs carry correlation IDs & redact sensitive payloads** | ✅ **Passed** | `StructuredJsonFormatter` & `sanitize_log_message` in [app/core/logging.py](file:///d:/INTERNSHIP%20BACKEND/app/core/logging.py) |
| **API tests pass; no duplicate schemas** | ✅ **Passed** | 37/37 tests pass, schemas cleanly reused from Week 1 |
