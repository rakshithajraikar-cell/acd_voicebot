# AI Voice Co-Pilot — Backend & Sessions (W5 Week 1, Week 2 & Week 3)

> **Core Backend Hub & Multi-Module Integration**: Audio, Transcription, Reasoning & Workflow Gateways, Human Approval Gate (Risk Levels C/D), Monotonic Event History & Gapless Replay, Local Authorization Boundary, Sliding-Window Rate Limiting, Aggregated Health Probes & Trace ID Propagation.

[![Tests](https://img.shields.io/badge/tests-49%20passed-brightgreen.svg)](#running-automated-tests)
[![Mock Mode](https://img.shields.io/badge/mock%20mode-safe%20default-blue.svg)](#safe-mock-mode--configuration)
[![Streaming](https://img.shields.io/badge/streaming-SSE%20%2F%20reconnect-purple.svg)](#event-history--ordered-replay)
[![Security](https://img.shields.io/badge/security-local%20boundary%20%2B%20rate%20limit-orange.svg)](#local-authorization-boundary--rate-limiting)
[![FastAPI](https://img.shields.io/badge/FastAPI-1.0-009688.svg?logo=fastapi)](https://fastapi.tiangolo.com)
[![Branch](https://img.shields.io/badge/branch-RADHIKA--BACKEND-orange.svg)](#git-workflow)

---

## 1. Overview & Architecture (Week 3 Evolution)

In Week 3, the backend transforms into the **central orchestrating hub** that unifies all four subsystems:

```
                      +-----------------------------+
                      |   Desktop UI / Browser /    |
                      |   Client Applications       |
                      +--------------+--------------+
                                     |
               HTTP / SSE (with Last-Event-ID reconnect)
                                     |
                                     v
                  +----------------------------------------+
                  |           Security Middleware          |
                  |  - Local Auth Boundary (127.0.0.1)     |
                  |  - Sliding-Window Rate Limiter (120/m) |
                  |  - Payload Size Enforcer (1 MB)        |
                  |  - X-Request-ID & X-Correlation-ID     |
                  |  - Secret & Credential Redactor        |
                  +-------------------+--------------------+
                                      |
                                      v
 +---------------------------------------------------------------------------------+
 |                           Backend Orchestrator Hub                              |
 |                                                                                 |
 |  [Session Lifecycle]          [Event Replay Engine]       [Aggregated Health]  |
 |  /create, /pause, /resume     /events/replay (from_seq)   /health/aggregate    |
 |  /stop (Idempotent)           SSE reconnect (id: seq)     (Audio+STT+AI+Policy)|
 |                                                                                 |
 |  +---------------------------------------------------------------------------+  |
 |  |                     Module Gateways & Pipeline                            |  |
 |  |                                                                           |  |
 |  |    +-------------------+           +----------------------------+         |  |
 |  |    |   AudioGateway    | --------> |    TranscriptionGateway    |         |  |
 |  |    | (PCM 16kHz, VAD)  |           | (Whisper Mock, Latency Ms) |         |  |
 |  |    +-------------------+           +--------------+-------------+         |  |
 |  |                                                   |                       |  |
 |  |                                                   v                       |  |
 |  |    +-------------------+           +----------------------------+         |  |
 |  |    |  WorkflowGateway  | <-------- |      ReasoningGateway      |         |  |
 |  |    | (Risk A/B/C/D)    |           | (Intent, LLM Chat, Tools)  |         |  |
 |  |    +---------+---------+           +----------------------------+         |  |
 |  |              |                                                            |  |
 |  |              v                                                            |  |
 |  |    [Human Approval Gate] ---> Level C/D Sensitive Action Hold / Resume    |  |
 |  +---------------------------------------------------------------------------+  |
 |                                                                                 |
 |                         +-------------------------+                             |
 |                         |   InMemorySessionRepo   |                             |
 |                         | - Monotonic seq counter |                             |
 |                         | - Gapless Replay cache  |                             |
 |                         | - Thread-safe SSE locks |                             |
 |                         +-------------------------+                             |
 +---------------------------------------------------------------------------------+
```

---

## 2. Key Week 3 Features & Deliverables

### A. Module Gateways & End-to-End Pipeline
- **`AudioGateway`** (`app/gateways/audio.py`): Validates 16kHz PCM audio buffers, enforces payload limits, and tracks simulated VAD.
- **`TranscriptionGateway`** (`app/gateways/transcription.py`): Converts audio inputs into partial and final transcripts with confidence scores and latency metrics.
- **`ReasoningGateway`** (`app/gateways/reasoning.py`): Multi-step AI query reasoning, tool call generation, and risk classification.
- **`WorkflowGateway`** (`app/gateways/workflow.py`): Policy evaluation matrix (Risk Levels A, B, C, D).
  - **Risk Level A (Informational)** & **Level B (Low Impact)**: Auto-executed with audit logs.
  - **Risk Level C (Sensitive)** & **Level D (Destructive)**: Held at the **Human Approval Gate** (`status: "waiting_approval"`). Requires explicit human confirmation via `POST /api/v1/approvals`.
- **`PipelineOrchestrator`** (`app/gateways/pipeline.py`): Orchestrates `POST /api/v1/sessions/{id}/pipeline/run` and `POST /api/v1/pipeline/run` across all 4 gateways end-to-end.

### B. Event History, Replay & SSE Reconnect
- Every recorded event carries a strictly monotonic sequence integer (`seq: 1, 2, 3...`).
- **Ordered Replay Endpoint**: `GET /api/v1/sessions/{session_id}/events/replay?from_seq=1&limit=50` returns ordered event slices without gaps or duplicates.
- **SSE Auto-Reconnect**: `GET /api/v1/sessions/{session_id}/events/stream` supports the W3C standard `Last-Event-ID` header and `from_seq` query parameter. Reconnecting clients immediately receive missed events starting from `from_seq` before entering real-time listening.

### C. Local Authorization Boundary & Rate Limiting
- **Local Auth Boundary** (`app/core/security.py`):
  - Strictly restricts API callers to local computer environments (`127.0.0.1`, `localhost`, `::1`, `testclient`) or clients providing `X-Local-Auth-Token`.
  - Non-local external callers receive a **403 `LOCAL_AUTH_FORBIDDEN`** typed error envelope.
  - Public dashboard and health endpoints (`/`, `/docs`, `/health`, `/ready`) are safely exempt.
- **Sliding-Window Rate Limiter**:
  - Enforces `RATE_LIMIT_PER_MINUTE=120` per client IP across a 60-second sliding window.
  - Bursts exceeding the limit receive a **429 `RATE_LIMIT_EXCEEDED`** typed error envelope with a standard `Retry-After` header.

### D. Health Aggregation & ID Propagation
- **Aggregated Health Probe**: `GET /ready` and `GET /api/v1/health/aggregate` probe all 4 gateways, session storage, rate limiter, and auth boundary in a single unified response.
- **ID Propagation**: `X-Request-ID`, `X-Correlation-ID`, and `session_id` propagate through all gateways and structured JSON logs.

---

## 3. API Endpoints Reference

| Method | Endpoint | Description | Status Code |
|---|---|---|---|
| **GET** | `/health` / `/api/v1/health` | Service liveness probe | `200 OK` |
| **GET** | `/ready` / `/api/v1/health/aggregate` | Aggregated readiness probe (Gateways + Repo + Security) | `200 OK` / `503` |
| **GET** | `/` or `/dashboard` | Interactive Web Status Console | `200 OK` |
| **POST** | `/api/v1/sessions` | Create a new session (Idempotent with `X-Idempotency-Key`) | `201 Created` |
| **GET** | `/api/v1/sessions/{id}` | Get session state and event counts | `200 OK` |
| **POST** | `/api/v1/sessions/{id}/pause` | Idempotently pause session | `200 OK` |
| **POST** | `/api/v1/sessions/{id}/resume` | Idempotently resume session | `200 OK` |
| **POST** | `/api/v1/sessions/{id}/stop` | Idempotently stop session | `200 OK` |
| **POST** | `/api/v1/sessions/{id}/pipeline/run` | Run end-to-end multi-module pipeline | `200 OK` |
| **POST** | `/api/v1/pipeline/run` | Standalone/convenience end-to-end pipeline run | `200 OK` |
| **GET** | `/api/v1/sessions/{id}/events/replay` | Gapless, ordered event replay (`from_seq`) | `200 OK` |
| **GET** | `/api/v1/sessions/{id}/events/stream` | Real-time SSE stream (`Last-Event-ID` reconnect) | `200 OK` |
| **POST** | `/api/v1/approvals` | Submit human approval decision for Level C/D actions | `200 OK` |
| **POST** | `/api/v1/ai/chat` | AI Reasoning / chat completion contract | `200 OK` |
| **POST** | `/api/v1/tools/execute` | Tool execution with risk policy check | `200 OK` |

---

## 4. Running the Backend

### One-Command Launcher (Zero external dependencies)
```bash
python run.py
```
Or double-click `scripts/launch.bat`.

Once launched, visit:
- **Interactive Web Console**: [http://localhost:8000/](http://localhost:8000/)
- **Swagger OpenAPI Documentation**: [http://localhost:8000/docs](http://localhost:8000/docs)
- **Aggregated Health Probe**: [http://localhost:8000/api/v1/health/aggregate](http://localhost:8000/api/v1/health/aggregate)

---

## 5. Running Automated Tests

Run the full suite of **49 automated integration and unit tests**:
```bash
python -m pytest
```

Test coverage breakdown:
- `tests/test_week3_gateways_and_security.py`: Pipeline execution across all 4 gateways, Level C approval gate hold, monotonic sequence replay, SSE `Last-Event-ID` reconnect, local auth 403 envelope, rate limit 429 envelope, aggregated health probe.
- `tests/test_week2_lifecycle.py`: Idempotent pause/resume/stop, idempotency keys, illegal transition error envelopes.
- `tests/test_week2_streaming.py`: Server-Sent Events (SSE) chronological order and disconnections.
- `tests/test_week2_validation_limits.py`: 1MB payload limit enforcement, malformed request handling, startup config validation, sensitive log sanitization.
- `tests/test_sessions.py`: 7 session states, transitions, TTL expiry.
- `tests/test_mock_gateway.py`: Document 04 API contract verification.
- `tests/test_health.py` & `tests/test_middleware.py`: Health probes and correlation ID middleware.
