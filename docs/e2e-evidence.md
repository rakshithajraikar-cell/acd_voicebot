# End-to-end evidence

The latest full Playwright run passed **22 tests** on 2026-12-13. The isolated
accessibility spec also passed **3 tests**. Full console output and exit codes
for those checks, the unit suite, and the production build are in
[`evidence/test-run-2026-12-13.txt`](./evidence/test-run-2026-12-13.txt).

The focused deterministic demo journey run used `npm run test:e2e:evidence`;
its three passing results and console output are preserved in
[`evidence/e2e-run.txt`](./evidence/e2e-run.txt).

| Journey | Spec file | What it proves | Result |
| --- | --- | --- | --- |
| Normal completion | [`e2e/normal-flow.spec.ts`](../e2e/normal-flow.spec.ts) | The request reaches the transcript, plan, approval, and completed result after explicit approval; exactly one execution call is recorded. | Passed (4.0s) |
| Rejected approval | [`e2e/rejected-approval.spec.ts`](../e2e/rejected-approval.spec.ts) | Reject displays “Rejected. No action was taken.”, removes approval/execution controls, and records zero execution calls. | Passed (4.3s) |
| Timeout recovery | [`e2e/timeout-recovery.spec.ts`](../e2e/timeout-recovery.spec.ts) | The approval times out, an explicit same-key retry succeeds, duplicate retry input does not cause another execution, and reload does not execute again. | Passed (4.4s) |

## Rerun the tests

Run the three journey specs and regenerate their list, HTML, and JSON reports:

```powershell
npm run test:e2e:evidence
```

Run the complete Playwright suite, including keyboard, responsive-layout, and
live-failure UI scenarios:

```powershell
npm run test:e2e
```

The reports and failure artifacts are written under `test-evidence/`, which is
git-ignored. Open the HTML report after running the evidence command with:

```powershell
npx playwright show-report test-evidence/html-report
```

## Responsive layout verification

The responsive browser check in `e2e/w6-flow.spec.ts` exercises a complete mock
approval flow at 320, 375, 768, and 1280 CSS pixels. It checks for horizontal
scrolling, verifies visible controls meet the 24 by 24 CSS-pixel minimum (with
44-pixel approval controls on mobile), and confirms long transcript and operation
text wraps without clipping. A 640 CSS-pixel viewport is also checked as the
reflow equivalent of viewing a 1280 CSS-pixel desktop viewport at 200% browser
zoom.

Run just this check with:

```powershell
npm run test:e2e -- --grep "keeps transcript and approval usable"
```

The keyboard-responsive journey checks in
[`e2e/keyboard-responsive-journeys.spec.ts`](../e2e/keyboard-responsive-journeys.spec.ts)
complete the normal, rejected, and timeout-recovery flows using keyboard input at
375px and 1280px. They verify the tab sequence, dialog focus trap and focus
return, live-region announcements, and horizontal overflow.

Run them with:

```powershell
npm run test:e2e -- e2e/keyboard-responsive-journeys.spec.ts
```

## Automated accessibility checks

[`e2e/accessibility.spec.ts`](../e2e/accessibility.spec.ts) runs axe with the
`wcag2a`, `wcag2aa`, `wcag21aa`, and `wcag22aa` tags on idle, typing, transcript
received, processing, plan-ready, approval-open, completed, rejected, and failed
states. No axe rules are disabled, and no WCAG exceptions are currently recorded.

Run these checks with:

```powershell
npm run test:e2e -- --grep "passes axe"
```

For stage-by-stage results and manual findings, see
[accessibility-report.md](./accessibility-report.md).

## Scope and limitations

These tests prove frontend behavior against mock responses only. They do not
prove backend rejection safety, backend authorization, or that a real backend
prevents an action after rejection.

For the separate live-mode connection check against the supplied local backend,
see [backend-integration.md](./evidence/backend-integration.md). It documents
the mock-mode setup, HTTP/SSE integration results, and remaining limitations.
