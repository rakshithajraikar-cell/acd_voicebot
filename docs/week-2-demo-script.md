# Week 3 demo script: backend-mock live stream

## Setup

This demo exercises the session and event-stream UI against the in-memory backend mock. The
stream includes a deterministic one-time disconnect/replay. It does not connect to a real backend,
record microphone audio, capture screen contents, send approval decisions, or execute tools.

In PowerShell:

```powershell
$env:VITE_API_CLIENT_MODE = 'backend-mock'
$env:VITE_API_BASE_URL = ''
$env:VITE_API_BACKEND_MOCK_REPLAY = 'disconnect-once'
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open `http://127.0.0.1:5173/`. Point out the **BACKEND MOCK** banner: the events are simulated
in-memory and no server connection is being made. Reload to reset the demo.

## Demo

1. **Start the session.** Select **Start session**.
   - **Expected:** The session becomes active, and transcript and workflow events begin appearing
     in order. The interim assistant transcript segment is replaced by its final version in place.
2. **Show reconnect and replay.** Keep the connection status visible during the stream.
   - **Expected:** The injected interruption moves through **Offline → Reconnecting → Reconnected**.
     The mock resumes at its cursor and delivers the event queued during the interruption. Replayed
     and live events go through the same reducer and stable-ID deduplication path, so the transcript
     and workflow do not show duplicate rows.
3. **Show workflow progress.** Follow **Understand request**, **Draft agenda**, and **Review plan**.
   - **Expected:** Each step displays its streamed state and timestamps. A step becomes succeeded
     only when its own succeeded event arrives; the appearance of a later step is not treated as
     completion.
4. **Demonstrate Reject, then optionally Approve.** Select **Trigger mock tool call**, then
   **Reject**.
   - **Expected:** The local preview reports **Rejected in this local preview. No decision was
     sent; no tool was executed.** Focus returns to the trigger. Repeating the preview and choosing
     **Approve** produces an equally local result; it is not a backend decision.
   - **Evidence boundary:** The Playwright E2E asserts the local rejected copy and that no `/api/`
     or external requests were made. There is no executor in this UI preview, so this does not
     establish a server-side executor count or prove backend rejection safety. Approval integration
     remains **Blocked: backend contract required**; see
     [approval-contract-blocker.md](./approval-contract-blocker.md) for the contract and required
     backend test.
5. **Show screen-context privacy.** In **Context & Sources**, confirm **Screen context** starts
   off. Toggle it on and back off.
   - **Expected:** Off displays **Not shared**; the service's enabled-source list is empty while
     screen context is disabled. The demo has no screen-capture implementation and its mock stream
     contains no screen data.
   - **Evidence boundary:** The service test verifies disabled-source filtering, and the E2E checks
     the default-off state and that screen content does not appear in the transcript. The current
     backend contract has no preference field or route, so do not claim that a setting was sent to
     or enforced by a real server.

## Automated demo

The headless E2E runs the full backend-mock flow, including reconnect/replay, both local approval
preview choices, and turning screen context back off:

```powershell
npm run test:e2e
```

It blocks external browser requests and checks that no `/api/` requests are made. It does not
replace the missing backend approval-executor safety test. Run `npm test -- --run` and
`npm run build` for the unit/component suite and production build. On a new machine, install
Chromium once with `npx playwright install chromium`.

## Optional live-backend smoke demo

The backend implementation is on the `RADHIKA-BACKEND` branch of
[Academia-AI-Co-Pilot](https://github.com/shivaniadaragunchi-stack/Academia-AI-Co-Pilot). In that
checkout, start it with `python run.py` (the backend README serves it on port 8000). In another
PowerShell terminal, configure and start the frontend:

```powershell
$env:VITE_API_CLIENT_MODE = 'live'
$env:VITE_API_BASE_URL = 'http://127.0.0.1:8000'
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Select **New Session**, then **Start session**, and use **Run sample workflow** to submit the
fixed text prompt. The client calls the backend session create/resume/stop routes, subscribes to
the named `session_event` SSE stream, resumes from `from_seq` after disconnect, and shows
transcription/reasoning/workflow events. This smoke demo sends only the prompt text; screen
context stays off and no screen data is captured or included. Microphone capture remains
simulated, and this is not a live audio-upload integration.

The backend approval endpoint is not connected to its pending workflow/executor, and its
rejection safety is unproven. Keep the UI actions as the labeled local preview; do not present
them as real decisions. See [approval-contract-blocker.md](./approval-contract-blocker.md).
