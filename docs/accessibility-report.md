# Accessibility report

## Summary

Latest closeout verification on **2026-12-13** passed: the unit suite reported **196
passed, 5 skipped**, the full Playwright suite reported **22 passed**, the
isolated accessibility spec reported **3 passed**, and `npm run build` passed.
The final closeout command results are listed in
[`week4-completion-check.md`](./week4-completion-check.md). The earlier full
console output and exit codes are recorded in
[`test-run-2026-12-13.txt`](./evidence/test-run-2026-12-13.txt). The older
[`a11y-run.txt`](./evidence/a11y-run.txt) is historical and includes an initial
build failure that was resolved before this latest verification.

An earlier targeted accessibility, keyboard, and responsive run passed
**12/12** tests; axe reported zero violations at each of the nine tested
journey stages.

Manual review and human-run screen-reader verification were completed in Microsoft
Edge on **2026-12-13**: screen reader speech is **verified with NVDA 2025.3.3 on
Microsoft Edge, Windows 11, 2026-12-13** for **Completion (7/7)**, **Rejection
(6/6)**, and **Timeout recovery (6/6)** (see
[`screen-reader-test-script.md`](./screen-reader-test-script.md), commit
`df85d7b`). VoiceOver, Firefox and Chrome with NVDA, JAWS, and mobile screen
readers remain **not verified**.

Automated checks supplement and do not replace manual accessibility review.

The transcript includes a user-activated browser speech control for final
assistant responses, with a matching stop control and visible text fallback.
Speech never starts automatically. Focused unit tests exercise the browser
speech API through a mock; real-browser speech and additional assistive
technology combinations have not been manually verified.

## Axe results

[`accessibility.spec.ts`](../e2e/accessibility.spec.ts) runs axe with the
`wcag2a`, `wcag2aa`, `wcag21aa`, and `wcag22aa` tags. The final targeted run
found zero violations at every stage below. No axe rules are disabled, and no
exceptions are recorded.

| Journey stage | Result |
| --- | --- |
| Idle | Pass - 0 violations |
| Typing | Pass - 0 violations |
| Transcript received | Pass - 0 violations |
| Processing | Pass - 0 violations |
| Plan ready | Pass - 0 violations |
| Approval open | Pass - 0 violations |
| Completed | Pass - 0 violations |
| Rejected | Pass - 0 violations |
| Failed | Pass - 0 violations |

The first run caught a transient contrast violation on the New session button:
its white text appeared over an intermediate light-purple background while the
button changed from disabled to enabled. The background transition was removed
for that button in [`styles.css`](../src/styles.css); the final axe run passed
all stages.

## Keyboard walkthrough

[`keyboard-responsive-journeys.spec.ts`](../e2e/keyboard-responsive-journeys.spec.ts)
passes the normal, rejected, and timeout-recovery journeys using keyboard
input at **375px** and **1280px**. The checks cover:

- The skip link, main-content focus, scenario selector, and Run demo scenario
  control.
- The approval control order: Reject, Approve, then Review. Opening Review
  moves focus to the dialog heading.
- Tab and Shift+Tab containment within the pending-approval dialog, Escape
  cancellation, and focus return to the Review control.
- Approval with Space, rejection with Enter and zero mock execution calls, and
  timeout recovery by retry.
- Status or alert content for the journey outcome and no horizontal overflow.

An earlier manual run found that Escape could leave focus outside the
completed approval dialog, and that Tab changed the native scenario selection.
The fixes have automated coverage. The targeted manual review below verified
Escape closure and focus return for the pending dialog, and confirmed that Tab
preserved the selector value while ArrowDown changed it.

## Manual review: approval dialog and scenario selector

**Date:** 2026-12-13

**Environment:** Microsoft Edge on Windows, local demo, browser zoom 80%.

**Scope:** Keyboard behavior of the existing approval dialog and native demo
scenario selector only. This was not a full manual accessibility pass.

### Approval dialog

- Opened the existing “Review tool approval” dialog for the simulated
  `delete_archived_notes` request.
- Shift+Tab from the dialog heading moved focus to **Close review**; Tab from
  that last control wrapped to **Reject action**. The visible focus ring stayed
  on controls inside the dialog.
- Escape closed the dialog. The visible focus ring returned to the
  **Review delete_archived_notes request** control that opened it.
- The request remained awaiting approval; no decision was submitted during
  this review.

### Native scenario selector

- Started with **Completion** selected. Tab closed the native option popup;
  after another Tab, focus visibly moved to **Run demo scenario** and the
  selected value remained **Completion**.
- Shift+Tab returned focus to the selector. ArrowDown changed the selection to
  **Rejection**, and the displayed scenario metadata changed to
  `demo-session-rejection`.
- No execution or approval decision was performed as part of this selector
  check.

These are direct browser observations, not screen-reader results. Automated
checks supplement manual review and do not replace it.

## Responsive results

The responsive test in [`w6-flow.spec.ts`](../e2e/w6-flow.spec.ts) passed at
each listed width. In the exercised mock flow it checks document/body horizontal
overflow, transcript and long operation-name wrapping without clipping, and
visible target sizes. Its target-size selector covers buttons, links, non-
checkbox inputs, selects, textareas, summaries, and the custom context switch;
approval controls are checked for the preferred 44px size at widths up to
640px.

| CSS viewport width | Automated result |
| --- | --- |
| 320px | Pass - no horizontal overflow; tested text wraps; measured targets meet 24px minimum; approval controls meet 44px preferred size |
| 375px | Pass - same responsive checks; all three keyboard journeys also pass |
| 640px | Pass - responsive checks at a narrow reflow width used as the equivalent of a 1280px layout at 200% zoom; this is not browser zoom |
| 768px | Pass - no horizontal overflow and tested content remains readable |
| 1280px | Pass - no horizontal overflow; all three keyboard journeys also pass |

Manual browser zoom was separately set to **200%** in integrated Chromium. The
recorded CSS viewport was 361 by 221px; no horizontal overflow was observed.
The approval dialog required its own vertical scrolling. This manual result is
recorded in [`manual-review.md`](./evidence/manual-review.md).

## Screen-reader notes

Screen reader speech is **verified with NVDA 2025.3.3 on Microsoft Edge, Windows
11, 2026-12-13** (human-run test using NVDA Speech Viewer at 80% browser zoom)
for all 19 rows in [`screen-reader-test-script.md`](./screen-reader-test-script.md)
(commit `df85d7b`):

- **Completion**: **7/7** passed.
- **Rejection**: **6/6** passed.
- **Timeout recovery**: **6/6** passed.

Earlier manual runs uncovered three issues that were fixed before the final
19/19 pass:
1. `Prepare summary note: Plan ready` was overwritten too quickly before NVDA
   spoke it; fixed by increasing demo-mode delays before `Awaiting approval` to
   `1500 ms` in `DEMO_SCENARIOS`.
2. `save_note execution: Executing…` was interrupted by `Decision recorded ·
   approved` focus movement; fixed by delaying the demo-mode `Executing…` event
   by `350 ms` and keeping `1500 ms` before `Action completed`.
3. Inline `Approve action` appeared before `Review {toolName} request` in Tab
   order; fixed by moving `Review {toolName} request` first in Tab order.

VoiceOver, Firefox and Chrome with NVDA, JAWS, and mobile screen readers have not
been tested and remain **not verified**.

The app has a persistent polite `role="status"` region for updates and an
assertive alert region for errors. Automated assertions verify DOM content and
roles, and the human-run NVDA walkthrough above verifies spoken output in Edge
on Windows 11.

## Fixes recorded

- Added a skip-to-main-content link, semantic controls, accessible names, and
  visible keyboard focus styling.
- Added dialog semantics and labeling, initial focus, keyboard containment, and
  focus return for the pending approval flow.
- Added linked input errors and invalid-state attributes.
- Added persistent status/error live regions with debounced, deduplicated
  status updates.
- Added text and icon cues for statuses, plus forced-colors and reduced-motion
  handling.
- Added responsive wrapping and measured touch-target checks for the tested
  transcript, operation details, and approval controls.
- Removed the New session button's background-color transition after axe
  identified a low-contrast intermediate color during its disabled-to-enabled
  change.

## Limitations and evidence scope

- Automated UI tests exercise frontend behavior with mock responses. They do
  **not** prove backend rejection safety, authorization, or that a real backend
  prevents execution after rejection.
- An earlier manual run logged HTTP 404 for `POST /__test__/mock-executions` and
  displayed simulated completion despite the trace failure. The dev-only mock
  handler and failure-state guard have since been added; automated tests cover
  the real 204 route and an injected 404. The earlier run remains historical
  evidence and does not prove backend execution.
- The 2026-12-13 manual review verified Escape focus return and selector
  Tab/ArrowDown behavior in Edge at 80% browser zoom. Other browsers, zoom
  levels, and the remaining end-to-end journey were not part of this retest.
- VoiceOver, Firefox and Chrome with NVDA, JAWS, and mobile screen readers
  remain **not verified**.

For the separate live-mode integration exercise and its limitations, see
[`backend-integration.md`](./evidence/backend-integration.md).

## Rerun

Run the axe, keyboard, and responsive specs covered by the final verification:

```powershell
npm run test:e2e -- e2e/accessibility.spec.ts e2e/keyboard-responsive-journeys.spec.ts e2e/w6-flow.spec.ts
```

The HTML report is generated under the git-ignored `test-evidence/` folder.
Open it with:

```powershell
npx playwright show-report test-evidence/html-report
```
