# Week 4 frontend and UX demo (5 minutes)

## Before the demo

From the repository root, install dependencies and start the frontend in
explicit demo mode:

```powershell
npm ci
$env:VITE_API_CLIENT_MODE = 'demo'
$env:VITE_API_BASE_URL = ''
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open `http://127.0.0.1:5173/`. No backend URL, API key, or `.env` file is
required. Confirm the banner reads `DEMO MODE: simulated data, not real backend
enforcement`. The journeys below use the deterministic mock client; outcomes
and execution counts are frontend simulation, not proof of backend enforcement.
See the [full demo walkthrough](./demo-walkthrough.md) for all expected text.

## Run of show

| Time | Demo and presenter notes |
| --- | --- |
| **0:00-0:25** | **Set context.** Point out the persistent demo banner. Say: "This is the frontend demo using mock data; it does not demonstrate real backend enforcement." |
| **0:25-1:15** | **Completion.** In **Demo scenarios**, choose **Completion** and activate **Run demo scenario**. Show the transcript, `Plan ready · 1 step`, and the approval preview. Activate **Approve action**. Confirm `Decision recorded · approved`, `Action completed`, and `Executions: 1` (simulated). |
| **1:15-2:05** | **Rejection.** Choose **Rejection** and run it. At the approval preview, activate **Reject action**. Confirm `Rejected. No action was taken.`, workflow `Rejected`, and `Executions: 0`. Point out that `Executing…` and `Action completed` do not appear. This is a mock outcome, not proof of production rejection safety. |
| **2:05-3:15** | **Timeout recovery.** Choose **Timeout recovery** and run it. At approval, activate **Approve action**. Show the timeout alert and available **Retry**. Activate **Retry** once; confirm `Retrying…`, then `Decision recorded · approved`, `Action completed`, and `Executions: 1` (simulated). Retry is explicit, not automatic. |
| **3:15-4:10** | **Keyboard-only flow.** Without using the pointer, use `Tab` to reach the scenario selector, `ArrowDown` to choose **Rejection**, then `Tab` to **Run demo scenario** and press `Enter`. When approval appears, `Tab` to **Review delete_archived_notes request** and press `Enter`. Demonstrate that `Tab` and `Shift+Tab` stay within the review dialog; press `Escape` to close it and return focus to Review. Reopen Review, move to **Reject action**, and press `Enter`. Confirm the rejection result and zero simulated executions. |
| **4:10-4:25** | **Optional speech output.** In the completion transcript, activate **Speak assistant response** and then **Stop speaking assistant response**. This uses browser-native speech only after user activation; it is not a configured backend TTS integration and has not been manually verified across browsers. |
| **4:25-4:45** | **NVDA result.** Report the recorded human-run result: **19/19 passed** with NVDA **2025.3.3** on **Microsoft Edge 159.0.4402.55**, **Windows 11**, on **2026-12-13**. Breakdown: Completion **7/7**, Rejection **6/6**, Timeout recovery **6/6**. These are the recorded results in the [screen-reader test script](./screen-reader-test-script.md), not a new verification during this demo. |
| **4:45-5:00** | **Known limitations.** Use the slide below; do not imply that mock results establish production safety or untested screen-reader support. |

## Keyboard-only cue card

- `Tab` / `Shift+Tab`: move between controls; `ArrowDown`: change the native
  scenario selection.
- `Enter` or `Space`: activate the scenario, review, approve, or reject
  controls.
- In the Review dialog, `Tab` and `Shift+Tab` remain within the dialog;
  `Escape` closes it and returns focus to the Review control.
- In timeout recovery, move to **Retry** and activate it explicitly. The
  keyboard-only walkthrough and automated keyboard journeys are documented in
  [keyboard-only-walkthrough.md](./keyboard-only-walkthrough.md) and
  [accessibility-report.md](./accessibility-report.md).

## Known limitations slide

- The backend was tested in **mock mode only**.
- Production executor safety and durable approval state are **unverified**.
- **VoiceOver**, **JAWS**, **NVDA with Firefox or Chrome**, and **mobile screen
  readers** are **not verified**.
- Real screen/region capture and vision processing are deferred until the
  backend privacy/context contract is defined and verified.
