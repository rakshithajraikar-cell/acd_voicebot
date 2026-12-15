# Troubleshooting Guide

> Checked against `academia-ai-voice-copilot` v0.1.0 (commit `1e19a02`).

Use this guide when something goes wrong while using the Academia AI Voice Co-Pilot. Quoted labels match the current UI; where a button has a different accessible name, that is called out explicitly.

## Table of Contents

1. [Microphone permission denied or unavailable](#1-microphone-permission-denied-or-unavailable)
2. [Audio recording or upload failed](#2-audio-recording-or-upload-failed)
3. [Network timeout and recovery](#3-network-timeout-and-recovery)
4. [Backend offline, unhealthy, or network errors](#4-backend-offline-unhealthy-or-network-errors)
5. [Live event stream disconnected](#5-live-event-stream-disconnected)
6. [Processing or backend request errors](#6-processing-or-backend-request-errors)
7. [What happens when an approval is rejected](#7-what-happens-when-an-approval-is-rejected)
8. [Reconnecting, refreshing, and switching between Demo and Live mode](#8-reconnecting-refreshing-and-switching-between-demo-and-live-mode)
9. [Known limitations and where to report a problem](#9-known-limitations-and-where-to-report-a-problem)

---

## 1. Microphone permission denied or unavailable

The app does **not** access your microphone when a session starts—it only asks for permission after you click `"Start recording · request microphone"`. When the microphone is off, no audio is recorded or sent (`"Microphone off. No audio is being recorded or transmitted."`).

In the **Voice input** panel:
- **Permission denied** (`NotAllowedError`): shows `"Microphone permission was denied. Allow access in your browser settings, then try again."`
- **No device found / in use by another app / other browser errors**: the app does **not** distinguish `"no device found"` or `"in use by another app"` with separate messages—it shows the browser's error message (or `"The audio request failed. No automatic retry was made."`) along with `"No audio was uploaded. Check microphone permission and try again."`

To fix this:
1. Open your browser's site settings (lock/site-info icon in the address bar) and set **Microphone** to **Allow**.
2. Reload the page, create and start a session (`"New Session"`, then `"Start"`; the Start control's accessible name is `"Start session"`).
3. If another app is using your microphone or no microphone is connected, close the other app or connect a mic, then click `"Start recording · request microphone"`.
4. **Typed-input alternative**: While a session is active, type your request into `"Text request input"` and activate the send control (accessible name `"Send request"`). It has an icon rather than visible button text.

---

## 2. Audio recording or upload failed

In the **Voice input** panel, you may see:
- `"20-second limit reached. Audio is ready for your review."` (recordings stop automatically at 20 seconds).
- `"The upload may have reached the backend; review the session before trying another recording."`

1. If you are reviewing a recording, choose `"Upload audio for transcription"` to send it, or `"Discard audio"` to clear it. While recording, the discard control is `"Discard recording"`.
2. If an upload fails, the app does not retry automatically and clears the local audio buffer. The error says the upload may have reached the backend; do not assume it was not received before trying again.
3. Click `"Start recording · request microphone"` to record a new clip, or `"Clear voice result"` after a completed transcription.

---

## 3. Network timeout and recovery

When a request times out, the relevant panel shows `"Request timed out"` or, in **Tool approval**, `"Decision request timed out"`. The failed request is not automatically resubmitted. Event-stream reconnection is separate and retries automatically.

1. Use the visible `"Retry"` button in the relevant error panel. In the conversation pipeline panel its accessible name is `"Retry request"`; in **Demo API** it is `"Retry session creation"` or `"Retry session load"`; in **Session controls** it is `"Retry session request"`. Demo-mode approval timeouts also offer `"Retry"`. Live-mode approval errors do not offer a retry.
2. Wait for `"Retrying…"` to finish—the `"Retry"` button is disabled while the retry is in flight.
3. Some retries reuse an idempotency key, but that alone does not guarantee at-most-once effects. The demo approval retry reuses its key under a mock-only assumption. In `"LIVE"` mode, duplicate prevention depends on backend enforcement; approval retry is withheld because duplicate handling is unverified.

---

## 4. Backend offline, unhealthy, or network errors

In `"LIVE"` mode, the app **never silently falls back to mock data** (the mode disclosure says `"errors never fall back to demo."`).

What you see on screen:
- **Top banner**: `"Offline"` — `"You’re offline. Session actions will resume when the connection returns."`
- **Demo API panel**:
  - Browser offline: `"Offline"`. If the browser is online but the live backend cannot be reached: `"Network error"` followed by the client/backend error detail.
  - Failed session/API request: `"Request failed"` with the HTTP status (for example, `HTTP 500 — ...`).
- **Conversation pipeline panel**: Demo-mode errors use `"Check connection"` (offline) or `"Processing error"` (other request failure). Live-mode errors show a specific heading such as `"Network connection failed — Check connection"`, `"Connection refused"`, `"Request timed out"`, or `"HTTP error 500"`.

To recover:
1. Check your network connection and verify that the backend server is running and reachable at the configured `VITE_API_BASE_URL`.
2. Restore the browser connection first if it is offline. Then use `"Retry"` in the Demo-mode conversation pipeline or the **Demo API** panel. In Live mode, use `"Retry live connection"` in the live-backend error panel, or `"Retry"` in **Demo API** for session loading.
3. A live-backend error panel also offers `"Switch to demo mode"`. To return to Live mode, restart with `VITE_API_CLIENT_MODE=live` and a valid `VITE_API_BASE_URL`.
4. When the browser itself is offline and the top banner shows `"Offline"`, the visible session controls (`"Start"`, `"Pause"`, `"Resume"`, and `"End / Stop"`) are disabled and re-enable when the connection returns. The Start and End / Stop controls have accessible names `"Start session"` and `"End or stop session"`.

The API overview statuses are `Health` (`"Live"`), `Session retrieval` (`"Live"`), `Agent planning` (`"Live"`), `Voice transcription` (`"Degraded"`), `Approvals` (`"Degraded"`), `Tool execution` (`"Mock-only"`), `Context` (`"Blocked"`), and `Chat` (`"Mock-only"`).

---

## 5. Live event stream disconnected

Look at the `"Session connection status"` indicator in the **Conversation** toolbar. Depending on session and stream state, it shows `"Not connected"`, `"Connecting"`, `"Connected"`, `"Reconnecting"`, `"Offline"`, `"Reconnected"`, or `"Connection failed"`.

1. If the status says `"Reconnecting"` or `"Offline"`, wait a moment for automatic reconnection.
2. If it reaches `"Connection failed"`, click `"Reconnect"` next to the error message in the **Conversation** toolbar.

---

## 6. Processing or backend request errors

In Demo mode, a failed pipeline request appears as `"Processing error"` (with an optional HTTP status such as `HTTP 404` or `HTTP 500`). In Live mode, the conversation area shows a live-backend error heading such as `"HTTP error 500"`; the **Demo API** panel can show `"Request failed"` for a failed session load.

1. Read the error message shown below the heading.
2. In Demo mode, use `"Retry"` to retry the pipeline request. In Live mode, use `"Retry live connection"` in the live-backend error panel.
3. In Demo mode, `"Edit request"` puts the failed text back into `"Text request input"`. In Live mode there is no Edit request button; enter the changed request directly in `"Text request input"` and activate the send control (accessible name `"Send request"`).

---

## 7. What happens when an approval is rejected

When you click `"Reject action"` in **Tool approval** or in the `"Review tool approval"` dialog:
- The UI records a rejection and does not add a separate frontend execution step. **Progress** can show `"Rejected"` and `"Rejected. No action was taken."`; this UI state and response text do **not** prove that the backend prevented execution or side effects.
- If a decision was already attempted in the current session, you will see `"A decision request for this action was already attempted in this session. Duplicate handling is not verified, so it cannot be resubmitted."`
- In `"DEMO MODE"`, the rejection is simulated and is **not proof of real backend enforcement**. In `"LIVE"` mode, backend rejection safety is also unverified.

To continue:
1. Click `"Start a new request"` to clear the rejected approval. Focus returns to `"Text request input"` while the session is active; otherwise it returns to the new-session control.
2. If the `"Review tool approval"` modal is open, click `"Close review"` or press `Escape` to close it.

---

## 8. Reconnecting, refreshing, and switching between Demo and Live mode

### What happens on Reconnect vs. Page Refresh

- **After clicking `"Reconnect"`** (or after automatic `"Reconnecting"` → `"Reconnected"`):
  - **Session**: stays active.
  - **Transcript**: existing messages remain visible, and the stream resumes from the last received event sequence (`from_seq`) without duplicating earlier events.
  - **Pending approval**: the request remains or appears in **Tool approval**. A replayed request does not automatically open the dialog; activate its `"Review … request"` button to inspect it.
- **After a browser page refresh**:
  - **Session**: the previous session is not restored. Live mode starts with `"No session"`; Demo mode initializes its local `"Product design review"` session.
  - **Transcript**: cleared (`"No transcript yet"`).
  - **Pending approval**: cleared (`"No pending approval request has been received from the active session."`).

### Entering Demo mode, recognizing it, and returning to Live mode

Mode is normally selected when the app starts, with one recovery exception:

1. **Enter Demo mode**: start the app with `VITE_API_CLIENT_MODE=demo` (or omit `VITE_API_CLIENT_MODE`, which defaults to `"demo"` and needs no backend URL or API keys).
2. **Recognize Demo mode**:
   - The top banner displays `"DEMO MODE"` (`"DEMO MODE: simulated data, not real backend enforcement"`).
   - **Tool approval** displays the demo-mode disclosure. **Progress** and **Context & Sources** disclose `"Simulated, not real backend enforcement"`.
   - The **Demo scenarios** panel (`"Demo scenario"` selector and `"Run demo scenario"` button) is visible.
3. **Switch from Live to Demo after a backend failure**: the live-backend failure panel offers `"Switch to demo mode"`.
4. **Return to Live mode**: restart the app with `VITE_API_CLIENT_MODE=live` and a valid `VITE_API_BASE_URL` (for example, `http://127.0.0.1:8001`). There is no in-app Demo-to-Live switch. The `"DEMO MODE"` banner and **Demo scenarios** panel disappear, and `"LIVE"` indicators appear instead.

---

## 9. Known limitations and where to report a problem

### Known limitations
- **Demo outcomes are simulated**: Everything in `"DEMO MODE"` (`"DEMO MODE: simulated data, not real backend enforcement"`) runs locally in memory and does not prove backend authentication, persistence, or tool enforcement.
- **Backend approval & executor rejection safety pending**: `POST /api/v1/approvals` is not yet verified end-to-end at the real workflow/executor boundary, and zero-execution safety on rejection is still pending.
- **Voice & browser limits**:
  - Microphone recordings are capped at 20 seconds, and the inspected backend transcription gateway returns canned text rather than transcribing recorded speech.
  - Failed audio uploads are not retried automatically and clear the local audio buffer.
  - The UI does not distinguish `"no device found"` or `"in use by another app"` with separate error messages.
  - Screen context is excluded by default (`"Not shared"`) with no server-side privacy enforcement.
  - Refreshing does not restore the previous session, transcript, or pending approval. Live mode starts with no session; Demo mode initializes its local `"Product design review"` session.

### Where to report a problem
- **TODO**: Add the team-confirmed issue tracker URL or support contact here before release.
  Do not substitute the repository's Issues page unless the team confirms that
  Issues is enabled and approves it for support.

### What to include in a report
- **Browser and version** (for example, Chrome 131 or Edge 131)
- **Mode**: `"DEMO MODE"` or `"LIVE"`
- **Scenario**: which `"Demo scenario"` was selected (`"Completion"`, `"Rejection"`, `"Timeout recovery"`), if applicable
- **Exact message shown** on screen (copy the heading and error/status text)
- **Steps to reproduce** the issue
- **Time** the issue occurred (with timezone)

> **Privacy reminder:** Do **not** paste secrets (API keys, tokens, or credentials) or private audio recordings into a bug report.
