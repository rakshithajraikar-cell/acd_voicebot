# Manual accessibility review

**Date:** 2026-12-12

**Result:** Partial; issues and unverified checks are listed below.

## Environment and method

- Local demo at `http://127.0.0.1:4173/`, configured for the completion scenario.
- VS Code integrated Chromium (`Chrome/150.0.7871.250`, Electron `43.8.13`).
- Browser zoom was increased from 100% to 200% with the browser keyboard shortcut. `devicePixelRatio` changed from 1.25 to 2.5; the resulting CSS viewport was 361 by 221 px.
- Journey controls were operated with keyboard input only (Tab, Shift+Tab, ArrowUp, Enter, and Escape); no page controls were clicked.
- At the time of this earlier manual-review session, NVDA was not available in
  the app inventory and VoiceOver was not available on this Windows
  environment. A later human-run NVDA Speech Viewer session completed all 19
  documented journey rows; see
  [`screen-reader-test-script.md`](../screen-reader-test-script.md).

## Keyboard journey and zoom findings

| Check | Observation | Result |
| --- | --- | --- |
| Start the main demo journey | Focus reached the Completion scenario and Run demo scenario; Enter started the simulated workflow. The transcript and approval request appeared. | Completed by keyboard |
| Reach approval | Tab reached Reject, Approve, and Review controls in that order. Enter opened the review dialog and initially focused its heading. | Completed by keyboard |
| Modal tab containment | Tab moved through Reject, Approve, and Close review; Tab wrapped to Reject and Shift+Tab wrapped back to Close review. The dialog had `aria-modal="true"`, a title reference, and description references. | Passed for Tab/Shift+Tab |
| Approve and finish | Tab reached Approve action and Enter recorded the demo decision. The UI showed a simulated completion and one local mock execution entry. No note was persisted. | UI flow completed; see console issue below |
| Escape behavior | After approval, Escape left the dialog open and moved DOM focus to the main element outside it. | **Failed at the time of this manual run.** Follow-up automated fix and coverage are recorded below; manual retest remains outstanding. |
| 200% reflow | At 200%, document scroll width and client width were both 354 px; no horizontal overflow was observed. The approval dialog fit within the 361 by 221 px viewport, with its own vertical scrolling. | Passed for horizontal overflow; vertical scrolling required |
| Scenario selector | On one Tab from the focused native select, the selected option changed from Completion to Rejection instead of focus advancing. ArrowUp restored Completion and a subsequent Tab advanced to Run demo scenario. | **Failed at the time of this manual run.** A follow-up change and automated coverage are recorded below; manual retest remains outstanding. |

## Screen-reader announcement record

The strings below are the observed live-region DOM values from this earlier
manual-review session, **not spoken-announcement evidence**. At that time,
actual speech was not verified because no supported screen reader was
available. The later NVDA results are recorded separately in
[`screen-reader-test-script.md`](../screen-reader-test-script.md).

| Journey stage | Observed live-region content | Screen-reader announcement |
| --- | --- | --- |
| Idle | `Application updates` status region was empty. No alert region was present. | **Not verified** |
| Session start / transcript received | The UI briefly showed `Creating session…`; the transcript displayed “Summarize the Q4 planning document and save a note.” No distinct spoken output was captured. | **Not verified** |
| Plan ready / awaiting approval | Status text: `save_note: Awaiting approval`. Progress text: `Plan ready · 3 steps`. | **Not verified** |
| Approval review opened | Status text: `Approval review opened for save_note.` | **Not verified** |
| Decision / completion | Status text: `save_note execution: Action completed Assistant: Summary note completed in demo mode. Simulated, not real backend enforcement.` | **Not verified** |
| Failure announcement | No `role="alert"` was present during this run. The browser console did report the trace-route failure below. | **Not verified** |

## Issues and limitations

- In the earlier manual run, Escape did not close the completed review dialog and focus moved outside the still-open modal. The dialog was subsequently fixed and covered by automated regression tests; manual retesting remains outstanding.
- The earlier raw Vite dev-server run returned HTTP 404 for `POST /__test__/mock-executions` (`Mock execution trace route returned HTTP 404`) and displayed simulated completion. A dev-only Vite handler and trace-failure guard have since been added. Automated follow-up verifies the live dev handler returns 204 and an injected 404 does not display completion; this historical manual run does not prove backend execution or rejection safety.
- At the time of this earlier manual browser review, screen-reader speech was
  **not verified**. A later human-run NVDA Speech Viewer session on
  2026-12-13 verified all 19 documented journey rows; see
  [`screen-reader-test-script.md`](../screen-reader-test-script.md). VoiceOver,
  NVDA with Firefox or Chrome, JAWS, and mobile screen readers remain
  **not verified**.

## Automated follow-up: approval-dialog focus

The Escape/focus issue above was reproduced in component tests: an outside
element could take focus while the dialog was open, and closing with a removed
opener left focus on the document body. The dialog now redirects outside focus
back inside while open. On close, it restores focus to the opener when that
element remains connected; otherwise it focuses the decision result heading.

Verification after the fix:

- `npm test -- --run src/components/ApprovalDecisionDialog.test.tsx` — 11 passed.
- `npm run test:e2e -- e2e/keyboard-responsive-journeys.spec.ts` — 6 passed,
  including normal completion, rejection, and timeout recovery at 375px and
  1280px.
- `npm run build` — passed.

These automated checks do not replace manual review. The later human-run NVDA
walkthrough verified screen-reader speech in Edge on Windows 11; see the
recorded 19 rows in
[`screen-reader-test-script.md`](../screen-reader-test-script.md). Other
screen-reader/browser combinations remain **not verified**.

## Automated follow-up: mock execution trace

The test-only `/__test__/mock-executions` route is now served by in-memory Vite
middleware in development. Mock approval waits for a successful trace response
before incrementing the mock execution count or emitting execution completion.
If trace recording fails, the UI reports that the trace is unavailable and the
workflow fails rather than displaying a completed action.

The focused normal, rejection, timeout-recovery, keyboard, responsive, and W6
journey tests observe the real route response instead of intercepting it. They
require HTTP 204 for executed actions and no trace request for rejected actions.
An injected 404 regression test verifies that completion is not displayed.
These automated checks do not replace manual review, and do not prove backend
execution or rejection safety.

## Automated follow-up: scenario selector

The selector now ignores a native change event that occurs during Tab traversal,
without preventing Tab from moving focus. A subsequent ArrowDown change is
still committed to the selected scenario and mock client. The regression test
was first run without the guard and failed with the selection changed to
`rejection`; after the guard, it passed. The browser test also confirms Tab
advances focus to **Run demo scenario** while retaining **Completion**.

The separate live-mode connection and rejection check is recorded in
[`backend-integration.md`](./backend-integration.md); it does not change the
screen-reader findings above.
