# Demo Mode Guide

This document explains how to run the Voice Co-Pilot frontend in **demo mode**, how to select deterministic demo scenarios, what each journey produces, and how demo mode differs from live backend mode.

> **Important disclaimer:** **Demo outcomes prove nothing about real backend enforcement.**
> All transcripts, workflow steps, approvals, rejections, timeouts, and completion messages in demo mode are simulated locally in client memory (`BackendMockApiClient`). Approving or rejecting an action in demo mode does not verify backend authentication, authorization, persistence, audit logging, or tool-execution enforcement.

---

## 1. Starting Demo Mode

Demo mode is the **default** client mode and runs with **no backend server, no `VITE_API_BASE_URL`, and no API keys**.

### Option A: Zero-config local start (recommended)

```bash
npm install
npm run dev
```

When `VITE_API_CLIENT_MODE` is omitted, `resolveApiClientConfiguration` selects `'demo'`.

### Option B: Explicit environment variables

In `.env` or your shell environment (see `.env.example`):

```powershell
$env:VITE_API_CLIENT_MODE = 'demo'
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

You can optionally pre-select a deterministic scenario via environment variables:

```powershell
$env:VITE_API_CLIENT_MODE = 'demo'
$env:VITE_API_DEMO_SCENARIO = 'completion' # or 'rejection' | 'timeout-recovery'
```

(`VITE_API_MOCK_SCENARIO` also accepts `'completion'`, `'rejection'`, `'timeout-recovery'`, or `'success' | 'session-not-found' | 'server-error' | 'network-failure' | 'transient-error'`.)

### Persistent Demo Mode Banner

Whenever the app is running in `'demo'` mode, an accessible banner (`role="note"`) is displayed persistently across the workspace, approval, results, and developer panels. The workspace mode label is not itself a live region; progress and failures use the shared `Application updates` and `Application errors` regions:

- The workspace header bar (`Application mode`)
- Approval preview & approval result (`Tool approval`)
- Workflow progress / execution results (`Progress`)
- Developer details (`Demo API`)

Banner text:

```text
DEMO MODE: simulated data, not real backend enforcement
```

---

## 2. Picking a Scenario

Demo scenarios are deterministic (fixed session IDs, timestamps, ordered events, and delays; zero `Math.random` or `Date.now` calls in scenario outcomes). Scenarios are selected explicitly—never by hidden prompt text.

### Via the Visible Demo Control in the UI

In demo mode, the **Demo scenarios** panel (`aria-label="Demo scenarios"`) provides:

1. **Scenario selector** (`Demo scenario` combobox):
   - `Completion` (`completion`)
   - `Rejection` (`rejection`)
   - `Timeout recovery` (`timeout-recovery`)
2. **Trigger button**: **Run demo scenario**

Clicking **Run demo scenario** creates and starts the deterministic session, subscribes to the simulated event stream, and executes the chosen scenario flow through the exact same UI components (`LiveVoiceCapturePanel`, `TranscriptTimeline`, `WorkflowProgress`, `ApprovalDecisionDialog`) used in live mode.

### Via Environment Config

Set `VITE_API_DEMO_SCENARIO` (or `VITE_API_MOCK_SCENARIO`) to `'completion'`, `'rejection'`, or `'timeout-recovery'`. Unsupported values throw an explicit configuration error at startup rather than falling back silently.

---

## 3. Expected Output of Each Journey

| Scenario                                    | Fixed Session ID                | Fixed Action / Tool                                             | Step-by-step UI & Accessible Output                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Executor Call Count                                                             |
| ------------------------------------------- | ------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **`completion`** (`Completion`)             | `demo-session-completion`       | `demo-action-completion-001` (`save_note`, risk `B`)            | 1. **Transcript**: Interim utterance (`Listening · interim`) updates into final `Transcript received` (`"Summarize the Q4 planning document and save a note."`).<br>2. **Workflow (`Progress`)**: Processing step finishes -> `Plan ready · 1 step` (`Prepare summary note`) -> `Awaiting approval` (`save_note`).<br>3. **Approval (`Tool approval`)**: Shows `Approval requested` (`Operation summary: save_note — Save generated summary to workspace notes`, `Risk level: B`) with `Approve action` and `Reject action`.<br>4. **After clicking `Approve action`**: Approval records (`Decision recorded · approved`), execution step transitions `Executing…` -> **`Action completed`**, and assistant appends `"Summary note completed in demo mode. Simulated, not real backend enforcement."` | **1** (`getExecutionCount() === 1`; duplicate clicks/keys do not re-execute)    |
| **`rejection`** (`Rejection`)               | `demo-session-rejection`        | `demo-action-rejection-001` (`delete_archived_notes`, risk `C`) | 1. **Transcript**: Interim -> final `Transcript received` (`"Review archived notes and prepare cleanup."`).<br>2. **Workflow (`Progress`)**: `Plan ready · 1 step` (`Propose cleanup step`) -> `Awaiting approval` (`delete_archived_notes`).<br>3. **Approval (`Tool approval`)**: Shows `Approval requested` (`Operation summary: delete_archived_notes — Delete archived workspace notes`, `Risk level: C`).<br>4. **After clicking `Reject action`**: Shows **`Rejected. No action was taken.`** in `Tool approval` (with mock disclaimer), `Progress` marks the step **`Rejected`** without ever entering `Executing…` or `Action completed`, and offers **`Start a new request`** recovery.                                                                                                     | **0** (`getExecutionCount() === 0`)                                             |
| **`timeout-recovery`** (`Timeout recovery`) | `demo-session-timeout-recovery` | `demo-action-timeout-001` (`save_note`, risk `B`)               | 1. **First attempt**: Pipeline times out without fabricating any plan or completion data; renders an assertive alert (`role="alert"`) titled **`Request timed out`** with an enabled **`Retry`** button (`aria-label="Retry request"`). Does **not** auto-retry silently.<br>2. **Explicit `Retry`**: Reuses the same client `idempotencyKey`, disables `Retry` while in flight, and displays **`Retrying…`** (`role="status"`).<br>3. **Second attempt**: Succeeds -> `Transcript received` -> `Plan ready` -> `Approval requested` -> after clicking `Approve action`, transitions `Executing…` -> **`Action completed`**.                                                                                                                                                                          | **0** during timeout; **1** after retry + Approve (`getExecutionCount() === 1`) |

---

## 4. Demo Mode vs. Live Mode Differences

Both modes share the same React UI components and `ApiClient` interface (only the mode banner and demo scenario selector panel differ in the UI). Behavior underneath differs strictly as follows:

| Aspect                                      | Demo Mode (`mode: 'demo'`)                                                                                                                                                                              | Live Mode (`mode: 'live'`)                                                                                                                                                                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Configuration requirements**              | None (defaults to `'demo'`; requires no backend URL and no API keys).                                                                                                                                   | Requires `VITE_API_CLIENT_MODE=live` and a valid `http://` or `https://` `VITE_API_BASE_URL`. Throws an error if missing or invalid.                                                                                                                             |
| **Client implementation**                   | Uses in-memory `BackendMockApiClient` (no HTTP/SSE network requests).                                                                                                                                   | Uses `HttpApiClient` over real `fetch` + `EventSource` SSE against `VITE_API_BASE_URL`.                                                                                                                                                                          |
| **Mode banner & indicator**                 | Displays persistent accessible **`DEMO MODE: simulated data, not real backend enforcement`** banner across workspace, approval preview, and results, plus the **Demo scenarios** selector.              | Hides the demo banner and demo scenario selector; displays **`LIVE`** (`Live backend mode`) indicators instead.                                                                                                                                                  |
| **Error handling & fallback**               | Deterministic scenario timeouts/failures (e.g. `timeout-recovery`) or mock `scenario` failures stay in explicit error states.                                                                           | Maps real network errors, request timeouts (`AbortError`/`TimeoutError`/HTTP `408`/`504`), and HTTP `4xx`/`5xx` responses to distinct `role="alert"` error states. **Never falls back to mock data and never shows mock/success results on live failure.**       |
| **Idempotency / duplicate execution guard** | Reuses one client `idempotencyKey` (`req-<scope>-<uuid>`, _MOCK-ONLY ASSUMPTION_) across retries; `MockApiClient` tracks `getExecutionCount()` and enforces at-most-once execution per approved action. | Reuses the same stable client `idempotencyKey` via `Idempotency-Key` request header (_MOCK-ONLY ASSUMPTION_) across retries and blocks rapid double-clicks / repeated `Enter` presses in UI components. Real execution guarantees depend on the backend service. |
| **Enforcement & security guarantees**       | **None.** Simulated UI workflow only; demo outcomes prove nothing about real backend enforcement.                                                                                                       | Requests target the real configured backend routes (`/api/v1/...`); approval UI notes still clarify that real safety and execution guarantees depend on backend enforcement.                                                                                     |
