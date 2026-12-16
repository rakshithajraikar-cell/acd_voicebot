# Operational Runbook — Academia AI Voice Co-Pilot Backend (W5)

> **Audience**: Backend Engineers, QA/Security/DevOps, and Release Reviewers  
> **Scope**: Startup, Configuration, Health Probes, Troubleshooting, Demo Flow, Clean-Clone Verification, and Known Limitations (Week 4 Release Gate).

---

## 1. Service Overview

The Backend & Sessions service (`voice-copilot-backend`) is the central FastAPI orchestrator connecting:
- **Audio Gateway** (`app/gateways/audio.py`) — 16kHz PCM audio validation & simulated VAD
- **Transcription Gateway** (`app/gateways/transcription.py`) — Speech-to-Text transcript synthesis without logging sensitive speech payloads
- **Reasoning Gateway** (`app/gateways/reasoning.py`) — Intent classification, prompt orchestration & tool proposal
- **Workflow & Approvals Gateway** (`app/gateways/workflow.py`) — Risk policy evaluation (Levels A/B/C/D) and Human Approval Gate

---

## 2. Startup & Configuration

### Safe Mock Mode (Default)
The service boots safely with **zero external credentials or paid API keys**:
- `MOCK_MODE=true` (default)
- `ENVIRONMENT=development`
- `HOST=127.0.0.1`
- `PORT=8000`
- `MAX_PAYLOAD_SIZE_BYTES=1048576` (1 MB)
- `RATE_LIMIT_PER_MINUTE=120`
- `LOCAL_AUTH_ENABLED=true`

### Fail-Fast Configuration Checks
At startup (`app/config.py:validate_startup_config`), the backend immediately aborts with `ConfigurationError` if:
- `MOCK_MODE=false` and `AI_API_KEY` is missing or empty.
- `PORT` is outside `1..65535`.
- `SESSION_TTL_SECONDS < 10`, `MAX_PAYLOAD_SIZE_BYTES < 1024`, or `RATE_LIMIT_PER_MINUTE < 1`.

### Starting Locally
```powershell
python run.py
```
Or via launcher scripts: `scripts/launch.bat` (Windows) / `scripts/launch.ps1` (PowerShell).

---

## 3. Health & Readiness Verification

| Probe Endpoint | Expected Status | Purpose |
|---|---|---|
| `GET /health` | `200 OK` | Process liveness (`"status": "ok"`, `"mock_mode": true`) |
| `GET /ready` | `200 OK` | Repository + all 4 module gateways + security layer readiness |
| `GET /api/v1/health/aggregate` | `200 OK` | Aggregated module health JSON for external dashboards |
| `GET /ready?simulate_fail=true` | `503 Service Unavailable` | Verifies degraded readiness reporting |
| `GET /` | `200 OK` (`text/html`) | Interactive Web Console showing **HEALTH CHECK: PASSED** |
| `GET /docs` | `200 OK` | Swagger OpenAPI UI with request/response examples on all endpoints |

---

## 4. Log Hygiene & Correlation Tracing

Every request carries `X-Request-ID` (`req-...`) and `X-Correlation-ID` (`corr-...`) across HTTP headers, error envelopes, gateways, and logs.

### Privacy Guarantees
- **No sensitive payloads in logs**: Raw audio bytes/base64, transcript text, and screen/OCR content are excluded from all gateway logs (`TranscriptionGateway`, `AudioGateway`, `ReasoningGateway`, `WorkflowGateway`).
- **Automated Log Redaction** (`app/core/logging.py:CorrelationLogFilter` & `sanitize_log_message`): Masks `password`, `secret`, `api_key`, `access_token`, `auth_token`, `bearer`, `sk-*`, JWT tokens, `audio_base64`, `transcript`, and `screen` fields with `[REDACTED]`.

### Structured JSON Logging Mode
Set `LOG_FORMAT=json` before starting `run.py` to emit JSON lines:
```json
{"timestamp":"...","level":"INFO","logger":"copilot.backend","request_id":"req-...","correlation_id":"corr-...","message":"..."}
```

---

## 5. Incident Troubleshooting Matrix

| Symptom / HTTP Code | Error Code | Root Cause | Resolution |
|---|---|---|---|
| **403 Forbidden** | `LOCAL_AUTH_FORBIDDEN` | Caller IP is not loopback (`127.0.0.1`, `localhost`, `::1`, `testclient`) or missing valid `X-Local-Auth-Token`. | Run client locally or supply matching `X-Local-Auth-Token` header. |
| **413 Payload Too Large** | `PAYLOAD_TOO_LARGE` | Request `Content-Length` exceeds `MAX_PAYLOAD_SIZE_BYTES` (default 1 MB). | Reduce payload size or adjust `MAX_PAYLOAD_SIZE_BYTES`. |
| **422 Unprocessable** | `VALIDATION_ERROR` | Malformed JSON, missing required fields, or invalid enum/type. | Inspect `error.details_redacted.validation_errors` and compare against `/docs`. |
| **429 Too Many Requests** | `RATE_LIMIT_EXCEEDED` | Client exceeded `RATE_LIMIT_PER_MINUTE` (default 120 req/min). | Wait `Retry-After` seconds before retrying. |
| **503 Service Unavailable** | N/A (`ready=false`) | One or more gateways unhealthy or `simulate_fail=true`. | Check `/api/v1/health/aggregate` `checks` dictionary to pinpoint failing subsystem. |
| **Web UI shows `SSE: RETRYING...` or `404` on `/stop`** | `RESOURCE_NOT_FOUND` | An older Python process from a previous build is still bound to port `8000`. | Stop the stale terminal (`Ctrl + C`), confirm no orphaned `python` process on port 8000, and restart `python run.py`. |

---

## 6. Release Demo Script (Normal Path + Failure Path)

### Normal Path
1. Open [http://localhost:8000/](http://localhost:8000/) and verify **HEALTH CHECK: PASSED** and **MOCK MODE: ACTIVE**.
2. Click **1. Create Session** $\rightarrow$ SSE switches to **SSE: STREAMING LIVE**.
3. Click **2. Resume / Activate** $\rightarrow$ State transitions `created` $\rightarrow$ `active`.
4. Click **3. Run Pipeline (E2E)** $\rightarrow$ Executes Audio $\rightarrow$ Transcription $\rightarrow$ Reasoning $\rightarrow$ Workflow (`200 OK`) and streams monotonic events (`seq: 1, 2, 3, 4`).
5. Click **4. Test Approval Gate (Risk C)** $\rightarrow$ Workflow pauses at `waiting_approval`; clicking **Approve Action** runs the mock dispatcher only. This does not verify production executor safety.
6. Click **5. Replay Events** $\rightarrow$ Returns ordered events without gaps or duplicates.

### Failure Scenarios
1. Click **Test Auth 403** $\rightarrow$ Returns `403 LOCAL_AUTH_FORBIDDEN` typed `ErrorEnvelope` with `correlation_id`.
2. Click **Test Malformed Input (422)** $\rightarrow$ Returns `422 VALIDATION_ERROR` typed `ErrorEnvelope` (zero stack trace).

---

## 7. Clean-Clone Verification

Run the automated clean-clone check from the repository root:
```powershell
powershell -ExecutionPolicy Bypass -File scripts/verify_clean_clone.ps1
```
This script clones the current repository into a fresh temporary folder, creates a new virtual environment, runs `pip install -r requirements.txt`, runs all tests with timeout guards (`python -m pytest`), starts `python run.py`, verifies `/health`, `/ready`, `/api/v1/health/aggregate`, `/`, and `/openapi.json`, and tears down cleanly.

---

## 8. Known Limitations (MVP / Release Gate Disclosure)

1. **In-Memory Persistence Only**: `InMemorySessionRepository` stores sessions, events, and idempotency keys in process RAM. Restarting the server clears active sessions and event history (PostgreSQL/Redis persistence is planned post-MVP).
2. **Mock Mode Gateways by Default**: Audio capture, Whisper transcription, LLM reasoning, and controlled tool execution operate via deterministic in-process mock gateways when `MOCK_MODE=true`. External providers require real adapter wiring and credentials (`MOCK_MODE=false` + `AI_API_KEY`).
3. **Single-Process Rate Limiter**: `SlidingWindowRateLimiter` tracks timestamps in local process memory; multi-worker deployments (`uvicorn --workers > 1`) would require a shared Redis store.
4. **Loopback Local Authorization Boundary**: Security checks rely on client IP (`127.0.0.1`, `localhost`, `::1`, `testclient`) or a static `X-Local-Auth-Token` shared secret intended for local desktop integration rather than multi-tenant OAuth/JWT.
5. **Mock Approval and Executor Only**: Approval-gated mock tools require a session and affected-resource detail; decisions are session-bound and return correlated mock tool status. Same-decision retries do not dispatch twice within the process, and new decisions emit `approval_resolved`. Pending state and events are in memory, and the dispatcher is a mock. No production executor, durable approval state, or production rejection-safety guarantee has been verified.
