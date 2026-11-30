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

You can run this walkthrough in either **Live mode** (connecting to the started backend) or **Backend-mock mode** (simulated in-memory stream):

### Option A: Live backend mode (Port 8001)

Ensure the Voice Co-Pilot FastAPI backend is running on `http://127.0.0.1:8001`:

```powershell
$env:VITE_API_CLIENT_MODE = 'live'
$env:VITE_API_BASE_URL = 'http://127.0.0.1:8001'
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

### Option B: Backend-mock mode with simulated disconnect/replay

```powershell
$env:VITE_API_CLIENT_MODE = 'backend-mock'
$env:VITE_API_BASE_URL = ''
$env:VITE_API_BACKEND_MOCK_REPLAY = 'disconnect-once'
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open `http://127.0.0.1:5173/` in your browser.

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
4. **In-Flight State**:
   - The button becomes disabled and displays a spinning `<LoaderCircle>` icon (`aria-busy="true"`).
   - In live mode, the client dispatches `POST /api/v1/sessions/{id}/pipeline/run` with `{ input_text: "Help me plan a focused product design review." }` to the real backend.
5. **Success Announcement**:
   - When the backend returns the pipeline response, the status region announces via `aria-live="polite"` (`role="status"`):
     `"Sample workflow submitted. Progress will appear from backend events."`
   - Progress events for Audio, Transcription, Reasoning, and Workflow steps stream into the UI.
6. **Error Path (if backend is offline or session is invalid)**:
   - If the request fails, the error region announces via `role="alert"` / `aria-live="assertive"`:
     `"Could not run the sample workflow. ..."`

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
   - The dialog announces `"Sending reject decision to the backend"` via `aria-live="polite"`.
   - In live mode, a typed request `{ session_id, action_id, approved: false }` is sent to `POST /api/v1/approvals`.
4. **Backend Response & Rejection Safety Disclosure**:
   - The dialog displays the typed response: `Backend response · rejected_by_user`.
   - The dialog renders an explicit warning:
     _"The current backend route is not verified at the workflow/executor boundary. Rejecting here does not prove that execution was prevented."_
   - Once submitted, the decision buttons are replaced with a status notice to prevent unverified duplicate submissions.
5. Press `Tab` to **Close review** and press `Enter` (or press `Escape`). The dialog closes and focus restores to the review button.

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

# 3. Run all unit and component accessibility tests (focus trap, tab orders, aria-live)
npm test

# 4. Run Playwright end-to-end keyboard and stream scenario
npm run test:e2e

# 5. Verify build, lint, and formatting
npm run build
npm run lint
npm run format:check
```
