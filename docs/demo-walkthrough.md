# Demo walkthrough

This guide lets a reviewer run the frontend demo and verify the three deterministic journeys
without backend credentials, API keys, or a backend service.

> **Important:** Demo outcomes prove nothing about real backend enforcement. The demo uses an
> in-memory mock client. Its approvals, rejections, timeouts, and execution counts are simulated;
> they do not prove real authentication, authorization, persistence, audit logging, or tool safety.

## Install and start in demo mode

From the repository root, install the locked dependencies:

```powershell
npm ci
```

For a clean-clone verification run, set demo mode and run the unit tests,
production build, and end-to-end suite:

```powershell
$env:VITE_API_CLIENT_MODE = 'demo'
$env:VITE_API_BASE_URL = ''
npm test -- --run
npm run build
npm run test:e2e
```

Set demo mode explicitly and start the frontend:

```powershell
$env:VITE_API_CLIENT_MODE = 'demo'
$env:VITE_API_BASE_URL = ''
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open `http://127.0.0.1:5173/`. No backend URL, API key, or `.env` file is required. The persistent
banner should read:

```text
DEMO MODE: simulated data, not real backend enforcement
```

If Playwright's Chromium browser is not installed yet, install it once with
`npx playwright install chromium`.

## Pick a scenario

In the **Demo scenarios** panel:

1. Choose **Completion**, **Rejection**, or **Timeout recovery** from the **Demo scenario**
   selector.
2. Click **Run demo scenario**. This creates and starts the scenario session; a separate
   **New session** or **Start session** action is not needed.
3. Follow the journey below. The completion and timeout-recovery scenarios require you to click
   **Approve action**. Timeout recovery also requires an explicit **Retry**.

The scenarios use fixed IDs, text, event order, and delays. Their selector values are
`completion`, `rejection`, and `timeout-recovery`.

## Journey 1: Completion

Choose **Completion** and click **Run demo scenario**.

| Stage                    | Expected visible text                                                                                             |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Interim transcript       | `Summarize the Q4 planning document`                                                                              |
| Final transcript         | `Summarize the Q4 planning document and save a note.` and `Transcript received`                                   |
| Mock summary             | `Mock summary: Q4 priorities cover onboarding speed, accessibility audit, and reliability.`                       |
| Plan                     | `Plan ready · 1 step`; step `Prepare summary note`; detail `Draft structured summary ready for approval.`         |
| Approval preview         | `Approval requested`; `Operation summary: save_note — Save generated summary to workspace notes`; `Risk level: B` |
| After **Approve action** | `Decision recorded · approved`, then `Action completed`                                                           |
| Final transcript result  | `Summary note completed in demo mode. Simulated, not real backend enforcement.`                                   |

The mock executor is called once for this scenario. That count is checked by automated tests; it
does not represent a real save or persisted note. The demo panel displays `Executions: 1` and the
recorded action ID and request key for the current scenario.

## Journey 2: Rejection

Choose **Rejection** and click **Run demo scenario**. When the approval preview appears, click
**Reject action**.

| Stage                 | Expected visible text                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Interim transcript    | `Review archived notes`                                                                                                  |
| Final transcript      | `Review archived notes and prepare cleanup.` and `Transcript received`                                                   |
| Mock summary          | `Found 3 archived notes eligible for removal after explicit approval.`                                                   |
| Plan                  | `Plan ready · 1 step`; step `Propose cleanup step`; detail `Propose removing archived notes pending explicit decision.`  |
| Approval preview      | `Approval requested`; `Operation summary: delete_archived_notes — Delete archived workspace notes`; `Risk level: C`      |
| Rejection result      | `Rejected. No action was taken. · rejected_by_user`                                                                      |
| Rejection explanation | `Rejected. No action was taken. Simulated, not real backend enforcement; local rejection does not prove backend safety.` |
| Workflow              | `Rejected`; it must not show `Executing…` or `Action completed`                                                          |
| Mock execution log    | `Executions: 0`                                                                                                          |

The mock executor is called zero times. The local preview is not evidence that a real backend
would prevent execution.

## Journey 3: Timeout recovery

Choose **Timeout recovery** and click **Run demo scenario**.

1. Submit the request and verify `Transcript received`, `Plan ready · 1 step`, and
   `Approval requested`. The plan step is `Prepare recovery summary note`; its detail is
   `Summary note prepared after explicit retry.`
2. Click **Approve action**. After the fixed 180 ms mock delay, the alert says
   `Decision request timed out` and `Mock request timed out. No response was received.` The
   transcript and plan remain visible, and **Retry** is enabled and keyboard reachable.
3. Click **Retry** once. It reuses the same approval request key; while the retry is in flight the
   UI shows `Retrying…`. Retry is never automatic.
4. The retry completes and the UI shows `Decision recorded · approved`, followed by
   `Action completed`. The final transcript result is
   `Recovery summary note completed in demo mode after retry. Simulated, not real backend enforcement.`

The first approval attempt has no execution. After the explicit retry, the mock executor is called
exactly once; the demo panel displays `Executions: 1` and its recorded action ID and request key.
Replaying the same approval request key returns the cached mock result and does not execute the
action a second time.

> **MOCK-ONLY ASSUMPTION: confirm with backend.** The 180 ms timeout, request-key reuse, and
> in-memory idempotency behavior are frontend fixtures, not a confirmed backend contract.

## Run the Playwright specs

From the repository root:

```powershell
npm run test:e2e
```

Playwright starts and stops its local Vite servers automatically. The normal journeys use the
demo-mode server. The separate live-failure case uses a local LIVE-mode frontend, with its API
request intercepted by Playwright and answered with a failing HTTP response; no real backend is
contacted. External browser requests are blocked, and no credentials or secrets are needed.

The focused deterministic journey command is `npm run test:e2e:evidence`:

```text
Running 3 tests using 1 worker
3 passed
```

The latest full `npm run test:e2e` run passed **22 tests**, including the accessibility,
keyboard, responsive-layout, and live-failure UI scenarios. The full run, isolated accessibility
spec, unit suite, and production build are recorded in
[`evidence/test-run-2026-12-13.txt`](./evidence/test-run-2026-12-13.txt).
The live-failure case remains in LIVE mode until the user chooses the explicit demo-switch action.

The demo Playwright server alone enables `VITE_API_DEMO_EXECUTION_TRACE=1`. For each mock executor
call, the adapter posts its record to the test-only `/__test__/mock-executions` route, handled by
in-memory Vite middleware in development. Playwright verifies the actual response and the recorded
call count, action ID, and request key. This route is not a backend endpoint, and tracing is disabled
in ordinary demo runs. A trace failure is shown as unavailable and does not produce a completed action.

> Demo outcomes prove nothing about real backend enforcement. Passing these walkthroughs or tests
> validates the simulated frontend behavior only.

For help with microphone permissions, timeouts, offline errors, or rejected approvals, see the [Troubleshooting Guide](./troubleshooting.md).
