# AI Voice Co-Pilot — Backend & Sessions (W5 Week 1)

> **Foundation of the Backend**: App Skeleton, Health/Readiness Probes, Typed Error Envelope, Request & Correlation-ID Middleware, Session State Machine with In-Memory Repository, Mock Session Route, and One-Command Launcher.

[![Tests](https://img.shields.io/badge/tests-22%20passed-brightgreen.svg)](#running-automated-tests)
[![Mock Mode](https://img.shields.io/badge/mock%20mode-active%20by%20default-blue.svg)](#one-command-mock-launcher)
[![FastAPI](https://img.shields.io/badge/FastAPI-1.0-009688.svg?logo=fastapi)](https://fastapi.tiangolo.com)
[![Branch](https://img.shields.io/badge/branch-feature%2Fw5--backend--sessions--week1-orange.svg)](#git-workflow)

---

## 1. Overview & Architecture

The **AI Voice Co-Pilot** backend acts as the central API gateway, session orchestrator, and data coordination layer for the 8-team architecture (Voice, Vision, Multimodal AI, Agentic AI, Desktop, UI/UX, Backend, QA/DevOps).

### Architecture Alignment
- **API-First & Model-Agnostic**: Clean REST contracts with strict JSON schemas.
- **Fail-Safe & Observable**: Every request and log trace is stamped with `X-Request-ID` and `X-Correlation-ID`.
- **Privacy-First**: Sensitive credentials, passwords, and tokens are automatically redacted via the Typed Error Envelope.
- **Default Mock Mode**: Zero external dependencies or paid API keys required for development and testing.

```
                      +-----------------------------+
                      |   Desktop UI / Browser /    |
                      |   Client Applications       |
                      +--------------+--------------+
                                     |
                          HTTP / REST API Requests
                                     |
                                     v
                 +----------------------------------------+
                 |    CorrelationMiddleware               |
                 |  - Injects/extracts X-Request-ID       |
                 |  - Injects/extracts X-Correlation-ID   |
                 |  - Measures X-Response-Time-Ms         |
                 |  - Injects context into logging        |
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
|                                         v                                     |
|                            +-------------------------+                        |
|                            | InMemorySessionRepo     |                        |
|                            | - Thread-safe lock      |                        |
|                            | - Enforced transitions  |                        |
|                            | - Expiration (TTL)      |                        |
|                            | - Mock event history    |                        |
|                            +-------------------------+                        |
+-------------------------------------------------------------------------------+
                                     |
                             Exception Handler
                                     v
                         +-----------------------+
                         |  Typed Error Envelope |
                         |  (details_redacted,   |
                         |  correlation_id, etc) |
                         +-----------------------+
```

---

## 2. Session State Machine

The session lifecycle enforces strict, deterministic state transitions:

```
                  +---------+
                  | created |
                  +----+----+
                       |
                       v
    +------------> +--------+ ------------> +----------+
    |              | active |               | stopping |
    |              +----+---+               +----+-----+
    |                   |                        |
    | resume            | pause                  v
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

### Transition Table

| Current State | Allowed Target States | Terminal? | Notes |
|:---|:---|:---:|:---|
| `created` | `active`, `failed`, `expired` | No | Initial session state upon `POST /api/v1/sessions` |
| `active` | `paused`, `stopping`, `failed`, `expired` | No | Ready to process user voice/screen events |
| `paused` | `active`, `stopping`, `failed`, `expired` | No | Temporarily paused by user |
| `stopping` | `completed`, `failed` | No | Gracefully shutting down agent/tool actions |
| `completed` | *None* | **Yes** | Session finished normally |
| `failed` | *None* | **Yes** | Session failed due to unrecoverable error |
| `expired` | *None* | **Yes** | Session reached TTL expiration limit |

---

## 3. Typed Error Envelope

Whenever an error occurs (validation error, invalid transition, missing session, or internal server error), the API returns a standardized, typed error envelope exposing **no sensitive information**:

```json
{
  "error": {
    "code": "INVALID_STATE_TRANSITION",
    "message": "Invalid session state transition from 'created' to 'completed'.",
    "message_safe_for_user": "Invalid session state transition from 'created' to 'completed'.",
    "retryable": false,
    "correlation_id": "corr-84a5ae2f6654",
    "request_id": "req-fe89acdb3fc4",
    "details_redacted": {
      "session_id": "session-e2898729344c",
      "current_state": "created",
      "target_state": "completed"
    }
  }
}
```

---

## 4. One-Command Mock Launcher

### Option A: Direct Python (Cross-platform)
```bash
python run.py
```

### Option B: Windows Script
```cmd
scripts\launch.bat
```
or via PowerShell:
```powershell
.\scripts\launch.ps1
```

Once started:
- **Interactive Web Health Dashboard**: [http://localhost:8000/](http://localhost:8000/)
- **Swagger Interactive API Documentation**: [http://localhost:8000/docs](http://localhost:8000/docs)
- **ReDoc Documentation**: [http://localhost:8000/redoc](http://localhost:8000/redoc)
- **Health Check JSON**: [http://localhost:8000/health](http://localhost:8000/health)
- **Readiness Check JSON**: [http://localhost:8000/ready](http://localhost:8000/ready)

---

## 5. Running Automated Tests

Run the full pytest suite with 100% pass rate:

```bash
python -m pytest
```

### Test Coverage Highlights (22 Tests)
- `tests/test_health.py`: Verifies `/health`, `/ready`, boundary failure simulation (`503`), and Web Dashboard.
- `tests/test_middleware.py`: Verifies `X-Request-ID`, `X-Correlation-ID`, and `X-Response-Time-Ms` generation and echoing.
- `tests/test_errors.py`: Tests the Typed Error Envelope, 404, 422 validation, and recursive data redaction.
- `tests/test_sessions.py`: Tests full lifecycle (`created -> active -> paused -> active -> stopping -> completed`), invalid state transitions, terminal state enforcement, and TTL expiration.
- `tests/test_mock_events.py`: Tests mock voice events, screen context simulation, and event audit history.

---

## 6. Day 7 Demonstration Guide

Follow this sequence to demonstrate Week 1 deliverables:

### Step 1: Launch Backend
```bash
python run.py
```

### Step 2: Open Web Browser
Navigate to:
```
http://localhost:8000/
```
Verify the live green indicator: **HEALTH CHECK: PASSED** and **MOCK MODE: ACTIVE**.

### Step 3: Demonstrate Session Lifecycle via CLI or Web Console
1. **Create Session**: Click **"1. Create Session"** or run:
   ```bash
   curl -X POST http://localhost:8000/api/v1/sessions -H "Content-Type: application/json" -d "{\"user_id\": \"demo-student\"}"
   ```
2. **Transition to Active**: Click **"2. Activate"** or run:
   ```bash
   curl -X POST http://localhost:8000/api/v1/sessions/<SESSION_ID>/transition -H "Content-Type: application/json" -d "{\"target_state\": \"active\"}"
   ```
3. **Trigger Mock Voice Event**: Click **"3. Send Mock Voice Event"** or run:
   ```bash
   curl -X POST http://localhost:8000/api/v1/sessions/<SESSION_ID>/mock-event -H "Content-Type: application/json" -d "{\"event_type\": \"voice_input\", \"payload\": {\"message\": \"Explain this code error\"}}"
   ```
4. **Demonstrate Invalid Transition Protection**: Click **"Complete"** while in active state. The console immediately renders the typed error envelope rejecting the transition (`active -> completed` is illegal without `stopping`).

---

## 7. Git Workflow & Acceptance Verification

All work is developed on a feature branch without direct pushes to main:
- **Feature Branch**: `feature/w5-backend-sessions-week1`
- **Zero Secrets**: No tokens, API keys, personal recordings, or sensitive data committed.
