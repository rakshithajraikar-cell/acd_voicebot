# Week 4 status

**Updated:** 2026-12-13

## Verified

- **Clean-clone setup — verified locally, not on CI (2026-12-13).** Tested
  from a temporary clone with Node.js `v26.7.0`. All commands exited
  successfully:
  - `npm ci`: passed; npm reported 15 audit findings (10 moderate, 2 high,
    3 critical).
  - `npm test -- --run`: **193 passed, 5 skipped** (the opt-in live-backend
    integration tests).
  - `npm run build`: passed.
  - `npm run test:e2e`: **22 passed** in demo mode.
  The full clean-clone output and documentation gaps found/fixed are recorded
  in [clean-clone-setup-2026-12-13.txt](./evidence/clean-clone-setup-2026-12-13.txt).
- Local validation passed: `npm test -- --run` reported **193 passed, 5
  skipped**; `npm run test:e2e` reported **22 passed**; the isolated
  accessibility spec reported **3 passed**; and `npm run build` succeeded.
  The full console output and exit codes are in
  [test-run-2026-12-13.txt](./evidence/test-run-2026-12-13.txt). The five
  skipped unit tests are the opt-in live-backend integration tests.
- **Backend mock integration — verified locally (2026-12-13).** `npm run
  lint` and `npm run build` passed; `npm test -- --run` reported **193
  passed, 5 skipped**; `npm run test:e2e` reported **22 passed**; and
  `npm run test:integration` reported **5 passed** against the supplied
  backend in mock mode. The backend approval-route tests reported **11
  passed**, and the full backend suite reported **70 passed**. See
  [backend-integration.md](./evidence/backend-integration.md). This does not
  verify production executor safety or CI.
- **Final closeout rerun — verified locally (2026-12-13).** `npm run lint`,
  `npm run build`, and `npm run test:integration` passed;
  `npm test -- --run` reported **194 passed, 5 skipped**;
  `npm run test:e2e` reported **22 passed**; and `python -m pytest` reported
  **70 passed** in `D:\INTERNSHIP BACKEND`. The integration tests used the
  backend in mock mode. These are local results, not a remote CI run.
- Automated journeys cover normal completion, rejected approval, timeout
  recovery, keyboard operation, responsive layouts, and the mock execution
  trace failure path. The full suite includes a 200% zoom scenario. See
  [e2e-evidence.md](./e2e-evidence.md) and
  [accessibility-report.md](./accessibility-report.md).
- The isolated axe spec passed with zero violations across the nine documented
  journey stages. Automated checks supplement—but do not replace—manual review.
- The focused manual keyboard retest verified the approval dialog keeps focus
  inside while open, Escape returns focus to its opener, and Tab does not
  change the selected demo scenario; ArrowDown does. This was a limited review
  in Edge at 80% zoom, not a complete manual accessibility pass.
- A prior live-mode integration exercise against the supplied backend in mock
  mode is documented in [backend-integration.md](./evidence/backend-integration.md).
  It verifies the recorded HTTP/SSE integration only, not production executor
  safety.

## Open verification and release gates

- **Other screen-reader combinations remain not verified:** Human-run speech
  is **verified with NVDA 2025.3.3 on Microsoft Edge, Windows 11, 2026-12-13**
  for **Completion (7/7)**, **Rejection (6/6)**, and **Timeout recovery
  (6/6)** in [`screen-reader-test-script.md`](./screen-reader-test-script.md)
  (commit `df85d7b`). Earlier runs exposed failures in `Plan ready` timing,
  the `Executing…` announcement after approval focus, and the Review dialog
  Tab order. The fixes (`1500 ms` demo delays, a `350 ms` `Executing…` delay,
  and Review first in Tab order) were re-verified. VoiceOver, NVDA with
  Firefox or Chrome, JAWS, and mobile screen readers remain **not verified**.
- **Open item — support contact:** no team-confirmed issue-tracker URL or
  support contact was provided. The TODO remains in
  [troubleshooting.md](./troubleshooting.md) and is tracked in
  [week3-completion.md](./week3-completion.md). Do not substitute the
  repository's Issues page unless the team confirms that Issues is enabled and
  approves it for support.
- The non-screen-reader manual review was limited to the approval dialog and
  scenario selector. A minimal secret-free workflow is configured at
  `.github/workflows/ci.yml` for install, lint, unit tests, build, and demo-mode
  E2E; it has not run remotely. PR merge and demo delivery are also not
  established by these local checks.

## Blocked on backend

- **Production approval/executor behavior:** the frontend is connected to and
  tested against the supplied backend's mock approval route. The backend
  keeps pending state in memory; the production workflow/executor boundary,
  durable decision state, and production-side rejection guarantee remain
  unverified.
- **Event contract gaps:** the basic approval request/response and mock
  resolution event are exercised. The backend contract still lacks operation
  parameters, affected-resource details, workflow/step correlation, and a
  defined durable post-decision/completion event ordering and replay contract.
- **Executor rejection safety:** mock-mode zero-execution checks do not prove
  that a real executor, queue, scheduler, or dispatcher cannot run after
  rejection. Instrument and test the actual execution boundary, including
  duplicate decisions and replay, and verify zero executor calls, scheduled
  jobs, dispatches, and protected side effects.

## Demo-mode scope

Demo mode proves **frontend behavior only**. Its approvals, rejections,
timeouts, and execution counts are simulated locally; they do not prove
backend authentication, persistence, workflow enforcement, or executor
rejection safety.
