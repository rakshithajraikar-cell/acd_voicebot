# Week 3 keyboard-only walkthrough: live & mock workflows

This document provides a comprehensive, step-by-step walkthrough for testing and demonstrating the Voice Co-Pilot using **keyboard navigation alone**. It covers the approval dialog, rejection path, stream timeout/disconnection recovery, live smoke action, and privacy controls.

---

## Accessibility guarantees

- **100% Keyboard-Operable**: Every interactive control (links, buttons, switches, dialogs) is reachable and operable using `Tab`, `Shift + Tab`, `Space`, `Enter`, and `Escape`. No mouse or touch actions are required.
- **High-Contrast Visible Focus**: All interactive elements display a prominent visible focus ring (`outline: 3px solid #5147b8; outline-offset: 3px;`) when focused via keyboard navigation (`:focus-visible`).
- **Modal Focus Containment**: Opening the approval dialog traps `Tab` navigation strictly within the active dialog; pressing `Escape` closes the dialog and restores focus back to the invoking review button.
- **Live Announcements (`aria-live`)**: State transitions, stream status changes, pipeline results, and error notifications use standard `aria-live="polite"` (for regular status updates) and `role="alert"` / `aria-live="assertive"` (for critical errors and warnings).

---

## Walkthrough environments

You can run this walkthrough in either **Live mode** (connecting to the started backend) or **Demo mode** (runs locally with no backend URL and no API keys):

### Option A: Live backend mode (Port 8000 / 8001)

Ensure the Voice Co-Pilot FastAPI backend is running (for example on `http://127.0.0.1:8001`):

```powershell
$env:VITE_API_CLIENT_MODE = 'live'
$env:VITE_API_BASE_URL = 'http://127.0.0.1:8001'
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

### Option B: Demo mode with simulated disconnect/replay (no backend URL, no API keys)

```powershell
$env:VITE_API_CLIENT_MODE = 'demo'
$env:VITE_API_BACKEND_MOCK_REPLAY = 'disconnect-once'
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open `http://127.0.0.1:5173/` in your browser.

---

## Stage-by-stage text, ARIA announcement & recovery reference

| Stage                                      | Expected visible text                                                                                                                                                                                  | ARIA role & `aria-live` announcement                                                                                                                                                                  | Focus & recovery action                                                                                                                                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Idle (before mic/text action)**          | `Voice or text idle`; in voice panel: `Microphone off. No audio is being recorded or transmitted.`                                                                                                     | `role="status"`, `aria-live="polite"` (`Input stage`)                                                                                                                                                 | Focus remains on active control; mic permission is never requested automatically                                                                                                                                 |
| **Listening (explicit mic start)**         | `Listening…` (`Input stage`) and `Listening… Recording · {elapsed}s / 20s` (only after clicking **Start recording · request microphone**)                                                              | `role="status"`, `aria-live="polite"` (`Input stage` & voice capture status)                                                                                                                          | Press `Tab` to **Stop recording and review** or **Discard recording**                                                                                                                                            |
| **Typing (text composer)**                 | `Typing` (`Input stage`) while focusing or entering text in `Text request input`                                                                                                                       | `role="status"`, `aria-live="polite"` (`Input stage`)                                                                                                                                                 | Press `Enter` or activate **Send message** (`aria-label="Send message"`). Never touches microphone                                                                                                               |
| **Interim transcript**                     | Partial utterance with `Listening · interim` badge                                                                                                                                                     | `role="status"`, `aria-live="polite"` (`Transcript updates`, 800 ms debounce): `"You, interim transcript: …"`                                                                                         | Focus stays where the user is; updated in place by `segmentId` without duplicates                                                                                                                                |
| **Transcript received (final)**            | `Transcript received` badge alongside the finalized user text (and `Backend transcript result` after explicit voice upload)                                                                            | `role="status"`, `aria-live="polite"`: `"You: …"` or `"You, transcript revised: …"` (voice upload moves focus to `Backend transcript result`)                                                         | Review finalized text in `Conversation transcript`; **Clear voice result** or **Start recording** to reset voice capture                                                                                         |
| **Processing**                             | `Processing…` (or `Running…`) with description `Processing your request…`                                                                                                                              | `role="status"`, `aria-live="polite"` (`Workflow status announcements`): `"{stepTitle}: Processing…"`                                                                                                 | Never shows a bare spinner; wait for plan/completion or use session **End or stop session**                                                                                                                      |
| **Plan ready**                             | `Plan ready · {count} step(s)` banner above the ordered step list, plus `Plan ready` step label when a step has `plan_ready`                                                                           | `role="status"`, `aria-live="polite"` (`Workflow status announcements`): `"{stepTitle}: Plan ready"`                                                                                                  | Press `Tab` to inspect controls or proceed to approval review                                                                                                                                                    |
| **Approval requested / Awaiting approval** | `Approval requested`, `Awaiting approval` badge, `Operation summary: {toolName} — {message}`, `Risk level: {riskLevel}`, plus **Approve action**, **Reject action**, and **Review {toolName} request** | `role="status"`, `aria-live="polite"`: `"A backend approval request for {toolName} is ready for review."` (`Workflow status announcements`: `"{stepTitle}: Awaiting approval"`)                       | Activate **Review {toolName} request** to open focus-trapped dialog (`Approve action` / `Reject action` / `Close review` / `Escape`) or decide inline. In mock mode: `"Simulated, not real backend enforcement"` |
| **Executing**                              | Separate execution step (`{toolName} execution`) with `Executing…` and `Executing the approved action…`                                                                                                | `role="status"`, `aria-live="polite"` (`Decision recorded · …` + `Workflow status announcements`: `"{toolName} execution: Executing…"`)                                                               | Focus moves to `Decision recorded · …` heading after Approve; approval remains separate from execution                                                                                                           |
| **Action completed**                       | `Action completed` on the separate execution step (`The approved action completed.`)                                                                                                                   | `role="status"`, `aria-live="polite"` (`Workflow status announcements`: `"{toolName} execution: Action completed"`)                                                                                   | Review completion in `Progress` or submit a new text/voice request. Mock outputs note `"Simulated, not real backend enforcement"`                                                                                |
| **Rejected**                               | `Rejected. No action was taken.` (`Rejected` badge in `Progress` & `Tool approval`; `Simulated, not real backend enforcement; local rejection does not prove backend safety.` in mock mode)            | `role="status"`, `aria-live="polite"` (`Decision recorded` / `Rejected. No action was taken.`); `role="alert"`, `aria-live="assertive"` (`Workflow failure announcements`: `"{stepTitle}: Rejected"`) | Focus moves to `Rejected. No action was taken.` heading; press `Tab` to **Start a new request** (clears pending state and focuses `Text request input`). Reject never invokes execution                          |
| **Timeout failure**                        | `Request timed out` banner (`Request timed out. No response was received.`)                                                                                                                            | `role="alert"`, `aria-live="assertive"` (`Pipeline failure`)                                                                                                                                          | Focus moves to `Request timed out` heading; press `Tab` to **Retry** (`aria-label="Retry request"`) to re-submit the exact request                                                                               |
| **Network / offline failure**              | `Check connection` banner (`Network unavailable. No response was received.` or network error text); stream drops show `Reconnecting` / `Connection failed`                                             | `role="alert"`, `aria-live="assertive"`                                                                                                                                                               | Focus moves to `Check connection` heading; press `Tab` to **Retry** (`aria-label="Retry request"`) or **Reconnect** for SSE stream replay (`from_seq`)                                                           |
| **Generic processing failure**             | `Processing error` banner showing safe error message (e.g. `Could not run the sample workflow. …`) or `Failed` execution step                                                                          | `role="alert"`, `aria-live="assertive"`                                                                                                                                                               | Focus moves to `Processing error` heading; press `Tab` to **Retry** (`Retry request`) or **Edit request** (restores the failed text and focuses `Text request input`)                                            |

---

## Stage-by-stage text, ARIA announcement & recovery reference

| Stage                                      | Expected visible text                                                                                                                                                                                  | ARIA role & `aria-live` announcement                                                                                                                                                                  | Focus & recovery action                                                                                                                                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Idle (before mic/text action)**          | `Voice or text idle`; in voice panel: `Microphone off. No audio is being recorded or transmitted.`                                                                                                     | `role="status"`, `aria-live="polite"` (`Input stage`)                                                                                                                                                 | Focus remains on active control; mic permission is never requested automatically                                                                                                                                 |
| **Listening (explicit mic start)**         | `Listening…` (`Input stage`) and `Listening… Recording · {elapsed}s / 20s` (only after clicking **Start recording · request microphone**)                                                              | `role="status"`, `aria-live="polite"` (`Input stage` & voice capture status)                                                                                                                          | Press `Tab` to **Stop recording and review** or **Discard recording**                                                                                                                                            |
| **Typing (text composer)**                 | `Typing` (`Input stage`) while focusing or entering text in `Text request input`                                                                                                                       | `role="status"`, `aria-live="polite"` (`Input stage`)                                                                                                                                                 | Press `Enter` or activate **Send message** (`aria-label="Send message"`). Never touches microphone                                                                                                               |
| **Interim transcript**                     | Partial utterance with `Listening · interim` badge                                                                                                                                                     | `role="status"`, `aria-live="polite"` (`Transcript updates`, 800 ms debounce): `"You, interim transcript: …"`                                                                                         | Focus stays where the user is; updated in place by `segmentId` without duplicates                                                                                                                                |
| **Transcript received (final)**            | `Transcript received` badge alongside the finalized user text (and `Backend transcript result` after explicit voice upload)                                                                            | `role="status"`, `aria-live="polite"`: `"You: …"` or `"You, transcript revised: …"` (voice upload moves focus to `Backend transcript result`)                                                         | Review finalized text in `Conversation transcript`; **Clear voice result** or **Start recording** to reset voice capture                                                                                         |
| **Processing**                             | `Processing…` (or `Running…`) with description `Processing your request…`                                                                                                                              | `role="status"`, `aria-live="polite"` (`Workflow status announcements`): `"{stepTitle}: Processing…"`                                                                                                 | Never shows a bare spinner; wait for plan/completion or use session **End or stop session**                                                                                                                      |
| **Plan ready**                             | `Plan ready · {count} step(s)` banner above the ordered step list, plus `Plan ready` step label when a step has `plan_ready`                                                                           | `role="status"`, `aria-live="polite"` (`Workflow status announcements`): `"{stepTitle}: Plan ready"`                                                                                                  | Press `Tab` to inspect controls or proceed to approval review                                                                                                                                                    |
| **Approval requested / Awaiting approval** | `Approval requested`, `Awaiting approval` badge, `Operation summary: {toolName} — {message}`, `Risk level: {riskLevel}`, plus **Approve action**, **Reject action**, and **Review {toolName} request** | `role="status"`, `aria-live="polite"`: `"A backend approval request for {toolName} is ready for review."` (`Workflow status announcements`: `"{stepTitle}: Awaiting approval"`)                       | Activate **Review {toolName} request** to open focus-trapped dialog (`Approve action` / `Reject action` / `Close review` / `Escape`) or decide inline. In mock mode: `"Simulated, not real backend enforcement"` |
| **Executing**                              | Separate execution step (`{toolName} execution`) with `Executing…` and `Executing the approved action…`                                                                                                | `role="status"`, `aria-live="polite"` (`Decision recorded · …` + `Workflow status announcements`: `"{toolName} execution: Executing…"`)                                                               | Focus moves to `Decision recorded · …` heading after Approve; approval remains separate from execution                                                                                                           |
| **Action completed**                       | `Action completed` on the separate execution step (`The approved action completed.`)                                                                                                                   | `role="status"`, `aria-live="polite"` (`Workflow status announcements`: `"{toolName} execution: Action completed"`)                                                                                   | Review completion in `Progress` or submit a new text/voice request. Mock outputs note `"Simulated, not real backend enforcement"`                                                                                |
| **Rejected**                               | `Rejected. No action was taken.` (`Rejected` badge in `Progress` & `Tool approval`; `Simulated, not real backend enforcement; local rejection does not prove backend safety.` in mock mode)            | `role="status"`, `aria-live="polite"` (`Decision recorded` / `Rejected. No action was taken.`); `role="alert"`, `aria-live="assertive"` (`Workflow failure announcements`: `"{stepTitle}: Rejected"`) | Focus moves to `Rejected. No action was taken.` heading; press `Tab` to **Start a new request** (clears pending state and focuses `Text request input`). Reject never invokes execution                          |
| **Timeout failure**                        | `Request timed out` banner (`Request timed out. No response was received.`)                                                                                                                            | `role="alert"`, `aria-live="assertive"` (`Pipeline failure`)                                                                                                                                          | Focus moves to `Request timed out` heading; press `Tab` to **Retry** (`aria-label="Retry request"`) to re-submit the exact request                                                                               |
| **Network / offline failure**              | `Check connection` banner (`Network unavailable. No response was received.` or network error text); stream drops show `Reconnecting` / `Connection failed`                                             | `role="alert"`, `aria-live="assertive"`                                                                                                                                                               | Focus moves to `Check connection` heading; press `Tab` to **Retry** (`aria-label="Retry request"`) or **Reconnect** for SSE stream replay (`from_seq`)                                                           |
| **Generic processing failure**             | `Processing error` banner showing safe error message (e.g. `Could not run the sample workflow. …`) or `Failed` execution step                                                                          | `role="alert"`, `aria-live="assertive"`                                                                                                                                                               | Focus moves to `Processing error` heading; press `Tab` to **Retry** (`Retry request`) or **Edit request** (restores the failed text and focuses `Text request input`)                                            |

---

## Step-by-step keyboard walkthrough

### Step 1: Skip to main content

1. Press `Tab` once from the browser address bar.
2. The **Skip to main content** link slides into view at the top of the viewport with a high-contrast focus outline.
3. Press `Enter`. Focus immediately jumps past the sidebar navigation to the main application area.

---

### Step 2: Create and start a session

1. Press `Tab` to navigate to **New session** and press `Enter` or `Space`. In live mode, this sends `POST /api/v1/sessions` to the real backend and initializes a session.
2. Press `Tab` to reach **Start session** (`button-primary`) and press `Enter` or `Space`.
3. In live mode, this sends `POST /api/v1/sessions/{id}/resume` and connects to the live Server-Sent Events stream (`GET /api/v1/sessions/{id}/events/stream`).
4. **Status Announcement**: The **Session connection status** indicator updates and announces `"Connected"` via `aria-live="polite"`.

---

### Step 3: Trigger live text-pipeline smoke action

1. With the session active, press `Tab` to reach the **Run sample workflow** button located in the conversation toolbar.
2. Verify the button exhibits a prominent `3px` focus ring.
3. Press `Enter` or `Space` to execute the live text-pipeline action.
4. **In-Flight State (`Typing` / `Processing…`)**:
   - Focusing or typing in `Text request input` updates **Input stage** to `Typing`.
   - Clicking **Run sample workflow** disables the button (`aria-busy="true"`) with a spinning `<LoaderCircle>` icon alongside text.
   - In live mode, the client dispatches `POST /api/v1/sessions/{id}/pipeline/run`.
5. **Success & Plan Ready**:
   - When the pipeline responds, `role="status"` (`aria-live="polite"`) receives focus and announces:
     `"Sample workflow submitted. Progress will appear from backend events."`
   - `Progress` displays `Plan ready · {n} steps` and updates each step (`Processing…`, `Plan ready`, `Awaiting approval`, etc.).
6. **Failure Paths (`Request timed out`, `Check connection`, `Processing error`)**:
   - Focus moves automatically to the failure heading inside `role="alert"` (`aria-live="assertive"`).
   - **Timeout**: displays `Request timed out` and **Retry** (`Retry request`).
   - **Network / offline**: displays `Check connection` and **Retry** (`Retry request`).
   - **Processing error**: displays `Processing error`, the safe backend message, **Retry**, and **Edit request** (restoring text and focusing `Text request input`).

---

### Step 4: Stream timeout & disconnection recovery

1. When a network timeout or connection drop occurs (or during the `disconnect-once` scenario):
   - **Indicator Transition**: The connection indicator transitions `Connected → Reconnecting → Connection failed` or `Offline`.
   - **Error Alert**: Screen readers announce the stream interruption via `role="alert"` (`"Session event stream disconnected"` or `"Session event stream failed after 5 reconnect attempts"`).
2. Press `Tab` to navigate to the **Reconnect** button (`.event-stream-reconnect`) that appears in the toolbar.
3. Press `Enter` or `Space` to initiate recovery.
4. **Cursor Replay**:
   - The client cleans up existing event-source listeners and issues a fresh subscription passing `from_seq=<lastSequence>`.
   - The backend re-streams any missed events from that sequence cursor.
   - Deduplication logic ensures that replayed events do not produce duplicate transcript entries or workflow rows.
   - The connection status returns to `"Connected"` or `"Reconnected"`.

---

### Step 5: Open approval review dialog

1. When the pipeline encounters a Risk Level C action (e.g., file export or document deletion), the backend emits a `tool_approval_required` event with `approval_required: true`.
2. The UI renders the backend decision panel.
3. Press `Tab` to reach the **Review {toolName} request** button (e.g., **Review file_export request**), which has `aria-haspopup="dialog"` and `aria-expanded="false"`.
4. Press `Enter` or `Space`.
5. **Modal Opening & Focus Trap**:
   - The modal dialog layer opens (`role="dialog"`, `aria-modal="true"`, `aria-labelledby="approval-dialog-title"`, `aria-describedby="approval-dialog-description approval-dialog-warning"`).
   - Focus is automatically placed on the dialog heading (**Review tool approval**).
   - Screen readers announce the action name, risk level (Level C), and backend explanation.
   - **Focus Containment**: Press `Tab` repeatedly. Focus cycles exclusively between:
     1. **Reject action**
     2. **Approve action**
     3. **Close review**
     - Shift + `Tab` cycles in reverse. Focus cannot leave the dialog while open.
6. **Dismissal via Escape**:
   - Pressing `Escape` at any time closes the dialog immediately and returns focus directly back to the triggering **Review {toolName} request** button.

---

### Step 6: Execute the rejection path

1. Inside the open approval dialog, press `Tab` to focus the **Reject action** button (`button-outline`).
2. Press `Enter` or `Space`.
3. **Submission State**:
   - The dialog announces `"Sending reject decision to the backend."` via `aria-live="polite"`.
   - In live mode, a typed request `{ session_id, action_id, approved: false }` is sent to `POST /api/v1/approvals`.
   - Reject **never** invokes action execution in the mock client or any other client.
4. **Rejection Result & Recovery Action**:
   - Focus moves automatically to the `Rejected. No action was taken.` heading (`role="status"` `aria-live="polite"`).
   - In `Progress`, the approval step updates to `Rejected` with **no** `Executing…` or `Action completed` step.
   - An explicit disclosure reminds reviewers that local/mock rejection does not prove real backend executor enforcement.
   - Press `Tab` to activate **Start a new request** (`aria-label="Start a new request"`) to clear the rejected approval and return focus to `Text request input`, or press `Escape` / **Close review** to close the dialog and restore focus to **Review {toolName} request**.

---

### Step 7: Screen context & privacy toggle

1. Press `Tab` to reach the **Screen context** toggle switch (`role="switch"`).
2. **Default-Off Verification**:
   - Confirm the switch is not checked (`aria-checked="false"`).
   - The panel announces `"Not shared"`.
   - Verify that no screen capture or window recording occurs.
3. Press `Space` to toggle it on locally.
4. Press `Space` again to toggle it off.
5. Notice the explicit disclosure: the application excludes screen contents by default, and no screen data is sent to the backend.

---

### Step 8: Inspect API capabilities & statuses

1. Press `Tab` to navigate to the **API overview** reference panel.
2. Review the capability list and status badges:
   - **Health**: `Live` (Real FastAPI health check verified).
   - **Session retrieval**: `Live` (Session lifecycle & SSE cursor replay verified).
   - **Agent planning**: `Live` (Real pipeline reasoning and step generation verified).
   - **Voice transcription**: `Degraded` (Audio capture/upload live; backend uses mock transcription).
   - **Approvals**: `Degraded` (Typed HTTP decision submission live; executor safety unverified).
   - **Tool execution**: `Blocked` (Executor boundary and zero-rejection count unverified).
   - **Context**: `Blocked` (Screen context excluded; backend privacy route not integrated).
   - **Chat**: `Mock-only` (No standalone chat route; conversation handled via pipeline).

---

## Automated test verification

You can verify all of these keyboard, smoke, and integration behaviors using the automated test suite:

```powershell
# 1. Run live text-pipeline smoke test against http://127.0.0.1:8001
npm run test:smoke

# 2. Run full live backend integration suite (session lifecycle, SSE replay, approval decisions)
npm run test:integration

# 3. Run clean-clone-safe unit, component, and behavior journey tests (live-backend tests skip unless LIVE_BACKEND=1)
npm test -- --run

# 4. Run Playwright end-to-end keyboard and stream scenario
npm run test:e2e

# 5. Verify build, lint, and formatting
npm run build
npm run lint
npm run format:check
```
