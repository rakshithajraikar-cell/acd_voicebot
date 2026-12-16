# acd_voicebot — Academia AI Voice Co-Pilot

> **Full-Stack Release Candidate**: Accessible Frontend & UX (W6) integrated with the Backend & Sessions Hub (W5 Weeks 1–4) — Audio, Transcription (Mock / Whisper / Offline Vosk), Reasoning (Mock / Gemini / OpenAI-Compatible / Ollama), Workflow Policy & Human Approval Gate, Event Replay & SSE Reconnect, Log Hygiene, OpenAPI Examples, and Operational Runbook.

---

## 1. Frontend Setup & Checks (`W6 Frontend & UX`)

From the repository root, install the locked dependencies and run the local frontend checks in demo mode. No backend URL, API key, or `.env` file is required:

```powershell
npm ci
$env:VITE_API_CLIENT_MODE = 'demo'
$env:VITE_API_BASE_URL = ''
npm test -- --run
npm run build
npm run test:e2e
```

Playwright starts and stops its local Vite servers for the end-to-end tests. If the required Chromium browser is not installed, install it with:

```powershell
npx playwright install chromium
```

### Run the Frontend Demo
Follow the [demo walkthrough](docs/demo-walkthrough.md) to start the app and exercise the completion, rejection, and timeout-recovery scenarios. Demo results are simulated frontend behavior; they do not prove backend approval enforcement or executor safety.

For frontend recovery instructions, see the [Troubleshooting Guide](docs/troubleshooting.md).

---

## 2. Backend Setup & Clean-Clone Verification (`W5 Weeks 1–4`)

A fresh clone sets up and runs with zero external credentials (`DEMO_MODE=true` default):

```powershell
# 1. Create virtual environment and install dependencies
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt

# 2. Run the automated tests (with built-in 15s per-test timeout guard)
python -m pytest

# 3. Launch the backend server in safe Demo Mode
python run.py
```

Once launched, verify in your browser:
- **Interactive Web Console (`HEALTH CHECK: PASSED`)**: [http://localhost:8000/](http://localhost:8000/)
- **Swagger OpenAPI Docs (with Request/Response Examples)**: [http://localhost:8000/docs](http://localhost:8000/docs)
- **Liveness Health Probe**: [http://localhost:8000/health](http://localhost:8000/health)
- **Aggregated Readiness Probe**: [http://localhost:8000/api/v1/health/aggregate](http://localhost:8000/api/v1/health/aggregate)

### Automated Clean-Clone Check Script
```powershell
powershell -ExecutionPolicy Bypass -File scripts/verify_clean_clone.ps1
```

---

## 3. Architecture Overview (Backend Hub)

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
                  |  - Secret & Payload Log Sanitizer      |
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
 |  |    | (PCM 16kHz, VAD)  |           | (Mock / Whisper / Vosk)    |         |  |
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
 |                         | - Atomic SSE Snapshot   |                             |
 |                         | - Monotonic seq counter |                             |
 |                         | - Per-session isolation |                             |
 |                         +-------------------------+                             |
 +---------------------------------------------------------------------------------+
```

---

## 4. Provider & Approved-Note Configuration

The backend API runs normally in Demo Mode by default. Demo adapters return clearly labeled simulated results and never write notes. To use live adapters, copy `.env.example` to `.env`, remove any deprecated `MOCK_MODE` override, set `DEMO_MODE=false`, then configure:

- `LLM_PROVIDER=gemini` with `GEMINI_API_KEY`, `LLM_PROVIDER=openai_compatible` with a provider key and optional `LLM_BASE_URL`/`LLM_MODEL`, or `LLM_PROVIDER=ollama` (`qwen2.5:3b`).
- `STT_PROVIDER=openai_whisper` (with `OPENAI_API_KEY`), `STT_PROVIDER=groq_whisper` (with `GROQ_API_KEY`), `STT_PROVIDER=vosk` (offline local STT), or `STT_PROVIDER=mock`.
- `NOTES_DIR` for approved note output and `WORKSPACE_ROOT` for bounded, read-only text search.

All credential values in `.env.example` are blank. See [Provider setup](docs/provider-setup.md) for provider-specific details and limitations.

The `save_note` and DOCX export/modification tools require explicit human approval (`risk_level=C`), operate exclusively within `NOTES_DIR` / `WORKSPACE_ROOT`, and never overwrite files unexpectedly. Rejected actions execute nothing.

---

## 5. Backend Deliverables Summary (Weeks 1–4)

- **Week 1–2 (Foundation, Lifecycle & Validation)**: 7-state session FSM, TTL expiry, idempotent lifecycle commands (`/pause`, `/resume`, `/stop`), SSE streaming, 1 MB payload limit (`413`), fail-fast startup validation, typed `ErrorEnvelope`.
- **Week 3 (Gateways, Replay & Security)**: Audio, Transcription, Reasoning & Workflow gateways, end-to-end `/pipeline/run`, Human Approval Gate, monotonic `seq` replay + SSE `Last-Event-ID` reconnect, local authorization boundary (`403`), sliding-window rate limiter (`429`), `/api/v1/health/aggregate`.
- **Week 4 (Release Hardening & Docs)**: Concurrent parallel session isolation, malformed-request error safety, log privacy sanitization (no audio, transcript, screen payloads, or keys in logs), OpenAPI request/response examples across every endpoint, per-test `15s` timeout guard, and operational runbook ([docs/RUNBOOK.md](docs/RUNBOOK.md)).

---

## 6. Running Backend Automated Tests

```bash
python -m pytest
```

Every test is guarded by a strict **15-second timeout** in `tests/conftest.py` so nothing can hang.

---

## 7. Known Limitations

1. **In-Memory Session Store**: Sessions, events, and idempotency keys live in process memory (`InMemorySessionRepository`) and clear on server restart.
2. **Demo Adapters by Default**: STT, LLM reasoning, and tool results are simulated under `DEMO_MODE=true`. Live LLM/STT providers require explicit configuration in local `.env` (or local Ollama/Vosk setup).
3. **Single-Process Rate Limiting**: `SlidingWindowRateLimiter` uses in-memory per-process tracking; multi-worker deployments require an external Redis backend.
4. **Localhost Authorization Model**: Designed for desktop loopback (`127.0.0.1`, `localhost`, `::1`, `testclient`) or `X-Local-Auth-Token`.

For operational procedures, troubleshooting, and demo walkthroughs, see [docs/RUNBOOK.md](docs/RUNBOOK.md).
