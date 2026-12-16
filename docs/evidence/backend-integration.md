# Local backend integration evidence

## Connection setup

The frontend's existing typed `HttpApiClient` uses the session lifecycle,
session event stream, pipeline, approval-decision, and health routes exposed by
the backend at `D:\INTERNSHIP BACKEND`. The app remains in demo mode by default;
set live mode explicitly when running against the backend.

Start the backend in its safe mock mode:

```powershell
Set-Location 'D:\INTERNSHIP BACKEND'
$env:HOST = '127.0.0.1'
$env:PORT = '8000'
$env:MOCK_MODE = 'true'
python run.py
```

In another PowerShell window, start the frontend in live mode:

```powershell
Set-Location 'D:\voice Anti'
$env:VITE_API_CLIENT_MODE = 'live'
$env:VITE_API_BASE_URL = 'http://127.0.0.1:8000'
npm run dev
```

Live mode sends errors to the UI and does not fall back to frontend demo data.
The tracked `.env.example` keeps demo mode as the default and documents the
live variables.

## Verification results

**Date:** 2026-12-12

| Verification | Result |
| --- | --- |
| Backend `GET /api/v1/health` | `200`; status `ok`; `mock_mode: true` |
| Backend `GET /api/v1/health/aggregate` | Ready; all four gateway checks were healthy |
| Backend test suite (`python -m pytest`) | **65 passed** in 5.97 seconds |
| Frontend unit suite (`npm test -- --run`) | **189 passed, 5 skipped** in 52.95 seconds; the live-backend suite is run separately |
| Frontend production build (`npm run build`) | Passed |
| Frontend lint (`npm run lint`) | Passed |
| Frontend live integration (`npm run test:integration`) | **5 passed** (11.05 seconds of tests; 26.98 seconds total); the suite exercised health, create/start/stop, pipeline, SSE, approval and rejection responses, audio pipeline, and typed errors |
| Live browser flow | Session create and start succeeded; health check passed; SSE connected; pipeline returned transcript, assistant response, and workflow steps |
| Risk-C rejection in live browser | Backend returned `rejected_by_user`; UI showed “Rejected. No action was taken.” The aggregate `executed_tools_count` stayed at 5 before and after this rejection |

The browser flow used a request for exporting an assignment summary. The
backend returned a Risk C `file_export` approval request; it was rejected using
the keyboard. No approve decision was sent. The browser request was served from
`http://127.0.0.1:4173/` to the backend at `http://127.0.0.1:8000/`.

The live browser check was performed at the previously configured 200% zoom.
The browser tool's pointer click on New session was intercepted by the
responsive header/sidebar layers; keyboard navigation and Enter successfully
created and started the session, ran the pipeline, and rejected the pending
approval.

## Limits and observed issues

- The backend was explicitly run with `MOCK_MODE=true`. This verifies transport
  and frontend behavior against the supplied backend's mock gateways, not
  production AI, durable tool effects, or external executor safety.
- The backend session and workflow stores are in memory and reset on restart.
- The backend aggregate readiness response still reported
  `pending_approvals_count: 5` after the rejected action. Its
  `executed_tools_count` did not increase for this rejection; the pending count
  should not be read as a count of unresolved requests without further backend
  verification.
- A Vite hot reload during the browser check aborted the prior SSE connections;
  the frontend reconnected successfully. No persistent connection failure was
  observed.
- Frontend session creation, pipeline, and approval calls are connected. Screen
  context submission and a standalone chat route are not part of this verified
  integration.

## Rerun

With the backend running as above:

```powershell
$env:VITE_API_BASE_URL = 'http://127.0.0.1:8000'
npm run test:integration
```

The script enables the live-backend integration tests. To run the frontend in
live mode, set both `VITE_API_CLIENT_MODE=live` and
`VITE_API_BASE_URL=http://127.0.0.1:8000` before `npm run dev`.

## Fresh verification (2026-12-13)

The following commands were run against the current frontend worktree and the
backend in mock mode. Node.js was `v26.7.0`.

| Command | Result |
| --- | --- |
| `npm run lint` | Passed |
| `npm test -- --run` | **193 passed, 5 skipped**; the opt-in live-backend tests are skipped in this command |
| `npm run build` | Passed |
| `npm run test:e2e` | **22 passed**, including keyboard, responsive, rejection, timeout-recovery, and axe scenarios |
| `npm run test:integration` | **5 passed** against `http://127.0.0.1:8000`, including session idempotency, approval replay/conflict, and rejection event coverage |
| `python -m pytest tests/test_mock_gateway.py -q` | **10 passed** in the backend repository |

These are local results, not CI results. The integration run verifies the
frontend against the backend's mock implementation; it does not verify a
production executor or durable backend state. No interactive browser window
was operated for this verification.

## Latest requested verification (2026-12-13)

| Command | Result |
| --- | --- |
| `npm run lint` | Passed |
| `npm test -- --run` | **194 passed, 5 skipped** |
| `npm run test:e2e` | **22 passed** in demo mode |
| `npm run test:integration` | **5 passed** against the local mock backend |
| `npm run build` | Passed |
| `python -m pytest` | **70 passed** |
| `python -m pytest tests/test_week4_approval_rejection.py tests/test_mock_gateway.py -q` | **11 passed** |

The first full frontend test run under concurrent load reported **192 passed,
1 failed, 5 skipped** because one test timed out; that test passed in isolation
and the subsequent full suite passed with **194 passed, 5 skipped**. The first
E2E attempt could not start because a
stale Playwright Vite server occupied port 4173; after stopping that specific
process, the rerun passed all **22 tests**. These results are local only.

## Accessibility and backend verification limits

Screen reader speech is **verified with NVDA 2025.3.3 on Microsoft Edge,
Windows 11, 2026-12-13** (human-run): Completion **7/7**, Rejection **6/6**,
and Timeout recovery **6/6**, as recorded in
[`screen-reader-test-script.md`](../screen-reader-test-script.md). VoiceOver,
Firefox and Chrome with NVDA, JAWS, and mobile screen readers remain **not
verified**. Backend integration results above are from mock mode only; they
do not establish production executor safety or durable approval state. The
backend has no separate approval-timeout route; timeout recovery is handled
by frontend/client behavior.
