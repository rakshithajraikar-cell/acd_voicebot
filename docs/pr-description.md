# PR: Week 4 frontend and UX readiness

## Summary

Completes the Week 4 frontend/UX work for the normal, rejected-approval, and
timeout-recovery journeys. The demo runs on deterministic mock data without
backend keys. **Demo mode demonstrates frontend behavior only; it does not
prove backend approval enforcement or executor safety.**

## Completed frontend work

- Added automated end-to-end coverage for normal completion, rejected approval,
  and timeout recovery, including duplicate retry behavior and execution-trace
  failure handling.
- Improved keyboard support, including approval-dialog focus containment and
  focus return, and ensured Tab moves focus without changing the native demo
  scenario selection.
- Added live-region status and error handling, responsive layouts, and
  automated accessibility checks.
- Added deterministic demo scenarios and documented setup, walkthrough,
  troubleshooting, accessibility findings, screen-reader test steps, and
  backend handoff requirements.
- A failed mock execution-trace request is reported as unavailable; it cannot
  produce an “Action completed” result.

## Verification

Final local closeout run on **2026-12-13**:

- `npm run lint`: **passed**.
- `npm test -- --run`: **194 passed, 0 failed, 5 skipped**. The skipped tests
  are opt-in live-backend integration tests.
- `npm run test:e2e`: **22 passed, 0 failed** in demo mode.
- `npm run test:integration`: **5 passed, 0 failed** against the supplied
  backend running in mock mode.
- `npm run build`: **passed**.
- Backend `python -m pytest`: **70 passed, 0 failed**.
- Axe coverage is included in the E2E run; the three accessibility journey
  specs passed.

Human-run screen-reader speech is **verified with NVDA 2025.3.3 on Microsoft
Edge, Windows 11, 2026-12-13** (Microsoft Edge 159.0.4402.55; 80% browser
zoom): **Completion (7/7)**, **Rejection (6/6)**, and **Timeout recovery
(6/6)**. The actual Speech Viewer text and row results are in
[`screen-reader-test-script.md`](./screen-reader-test-script.md), recorded in
commit `df85d7b`.

### Accessibility fixes made

- **Status-message timing:** increased the demo delay before `Awaiting
  approval` to **1500 ms**, allowing NVDA to announce `Prepare summary note:
  Plan ready` first.
- **Executing announcement:** delayed demo `Executing…` by **350 ms** and kept
  the **1500 ms** interval before `Action completed`, so the approval-result
  focus announcement no longer interrupts it.
- **Review dialog Tab order:** moved **Review {toolName} request** before the
  inline **Reject action** and **Approve action** controls.

## Open items

- **Remote CI result:** `.github/workflows/ci.yml` is configured locally and has
  not run remotely yet.
- **Production backend readiness:** Real executor wiring, durable approval
  state, and rejection safety at the production boundary remain pending (the
  frontend currently tests against the supplied backend's in-memory mock
  approval route; see [`backend-handoff.md`](./backend-handoff.md)).
- **Support contact: TODO.** No confirmed issue-tracker URL or support contact
  has been supplied; update [`troubleshooting.md`](./troubleshooting.md) when
  one is confirmed. Do not substitute the repository's Issues page unless the
  team confirms that Issues is enabled and approves it for support.
- **Unverified screen-reader combinations:** **VoiceOver**, **Firefox and Chrome
  with NVDA**, **JAWS**, and **mobile screen readers** remain **not verified**.
- **PR/release:** the workflow has not run remotely; the PR is not merged and
  final demo delivery is not established by these local results.

## Demo script: three journeys

Follow the full setup in [`demo-walkthrough.md`](./demo-walkthrough.md). From
the repository root:

```powershell
npm ci
$env:VITE_API_CLIENT_MODE = 'demo'
$env:VITE_API_BASE_URL = ''
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open `http://127.0.0.1:5173/`. Confirm the banner says
`DEMO MODE: simulated data, not real backend enforcement`. In **Demo
scenarios**, choose the named scenario and click **Run demo scenario**.

1. **Normal completion**
   - Choose **Completion**.
   - Confirm the transcript, summary, plan, and approval preview appear.
   - Click **Approve action**.
   - Confirm `Decision recorded · approved` and `Action completed`; the demo
     shows one simulated execution.

2. **Rejected approval**
   - Choose **Rejection**.
   - Wait for the approval preview, then click **Reject action**.
   - Confirm the rejection explanation, `Rejected` workflow state, and
     `Executions: 0`. Confirm neither `Executing…` nor `Action completed`
     appears.
   - This is a mock result, not proof of backend rejection safety.

3. **Timeout recovery**
   - Choose **Timeout recovery**.
   - When the approval preview appears, click **Approve action**.
   - Confirm the timeout message appears and **Retry** is available; no
     automatic retry occurs.
   - Click **Retry** once. Confirm `Retrying…`, then the approved/completed
     result and one simulated execution.

All three journeys are local mock scenarios. They require no backend URL, API
key, or `.env` file and do not prove real backend enforcement.
