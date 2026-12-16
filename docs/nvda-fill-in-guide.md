# NVDA fill-in guide

This guide documents the procedure for the 19-step NVDA walkthrough in
[`screen-reader-test-script.md`](./screen-reader-test-script.md). A human
tester has since completed that walkthrough on 2026-12-13, and the actual
Speech Viewer results are recorded in the script. This guide is procedural
reference only; do not overwrite or replace any recorded result with expected
text.

## Before the journeys

1. In PowerShell, from the repository root, start the demo:

   ```powershell
   $env:VITE_API_CLIENT_MODE = 'demo'
   $env:VITE_API_BASE_URL = ''
   npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
   ```

2. Open Firefox or Chrome, press `Ctrl+L`, type `http://127.0.0.1:5173/`, and
   press `Enter`. Start NVDA and open **NVDA menu → Tools → Speech Viewer**.
3. Keep Speech Viewer visible. For Tab navigation, press `Tab` one time at a
   time until NVDA identifies the named control below; the number of tabs
   varies with the browser's starting focus. Use `Enter` to activate a button.
   In the scenario selector, `Home` selects Completion, `Home` then
   `ArrowDown` selects Rejection, and `End` selects Timeout recovery.
4. The rows below describe the expected announcements for the recorded run.
   The actual speech is already documented in each corresponding **Heard**
   cell in the script. For any future rerun, record only what Speech Viewer
   actually displays; if it cannot be read reliably, do not claim a result.
   Do not treat visible page text as spoken text.

## Completion journey

1. **Script row 1 — launch Completion.** **Keys:** `Tab` until NVDA identifies
   **Demo scenario**; press `Home`; press `Tab` once to **Run demo scenario**;
   press `Enter`. **Expected:** the selector's accessible name and selected
   value, then `Session started.` The script does not prescribe the exact
   spoken wording or order for the selector. **Record actual Heard text in:**
   [`screen-reader-test-script.md`](./screen-reader-test-script.md), line 33,
   **Heard** cell.
2. **Script row 2 — transcript.** **Keys:** none; wait for the transcript.
   **Expected:** final transcript text prefixed by its speaker. The script's
   example is `You: Summarize the Q4 planning document and save a note.`; it
   is an example, not text to copy. **Record actual Heard text in:**
   [`screen-reader-test-script.md`](./screen-reader-test-script.md), line 34,
   **Heard** cell.
3. **Script row 3 — plan.** **Keys:** none; wait for the plan stage.
   **Expected:** `Prepare summary note: Plan ready`. **Record actual Heard
   text in:** [`screen-reader-test-script.md`](./screen-reader-test-script.md),
   line 35, **Heard** cell.
4. **Script row 4 — approval requested.** **Keys:** none; wait for the
   approval request. **Expected:** `save_note: Awaiting approval`. **Record
   actual Heard text in:**
   [`screen-reader-test-script.md`](./screen-reader-test-script.md), line 36,
   **Heard** cell.
5. **Script row 5 — open review.** **Keys:** press `Tab` one time at a time
   until NVDA identifies **Review save_note request**; press `Enter`.
   **Expected:** `Approval review opened for save_note.` The dialog name and
   its action, risk level, operation summary, and warning should be available
   when it receives focus; the script does not prescribe their exact spoken
   phrasing. **Record actual Heard text in:**
   [`screen-reader-test-script.md`](./screen-reader-test-script.md), line 37,
   **Heard** cell.
6. **Script row 6 — approve.** **Keys:** in the dialog, press `Tab` one time
   at a time until NVDA identifies **Approve action**; press `Enter`.
   **Expected:** `Sending approval decision…`. **Record actual Heard text in:**
   [`screen-reader-test-script.md`](./screen-reader-test-script.md), line 38,
   **Heard** cell.
7. **Script row 7 — completion.** **Keys:** none; wait for execution and
   completion. **Expected:** `save_note execution: Executing…`, then
   `save_note execution: Action completed`, followed by the final assistant
   transcript. The transcript wording is variable. **Record actual Heard
   text in:** [`screen-reader-test-script.md`](./screen-reader-test-script.md),
   line 39, **Heard** cell.

## Rejection journey

8. **Script row 1 — launch Rejection.** **Keys:** `Tab` until NVDA identifies
   **Demo scenario**; press `Home`, then `ArrowDown`; press `Tab` once to
   **Run demo scenario**; press `Enter`. **Expected:** the selector's
   accessible name and selected value, then `Session started.` The script
   does not prescribe the exact selector wording or order. **Record actual
   Heard text in:** [`screen-reader-test-script.md`](./screen-reader-test-script.md),
   line 45, **Heard** cell.
9. **Script row 2 — transcript, plan, approval request.** **Keys:** none; wait
   for each stage. **Expected:** final transcript text; `Propose cleanup step:
   Plan ready`; then `delete_archived_notes: Awaiting approval`. The final
   transcript wording is variable. **Record actual Heard text in:**
   [`screen-reader-test-script.md`](./screen-reader-test-script.md), line 46,
   **Heard** cell.
10. **Script row 3 — open review.** **Keys:** press `Tab` one time at a time
    until NVDA identifies **Review delete_archived_notes request**; press
    `Enter`. **Expected:** `Approval review opened for
    delete_archived_notes.` The dialog name and its action, risk level,
    operation summary, and warning should be available when it receives
    focus; exact detail phrasing is not specified. **Record actual Heard text
    in:** [`screen-reader-test-script.md`](./screen-reader-test-script.md),
    line 47, **Heard** cell.
11. **Script row 4 — reject.** **Keys:** in the dialog, press `Tab` one time
    at a time until NVDA identifies **Reject action**; press `Enter`.
    **Expected:** `Sending approval decision…`. **Record actual Heard text
    in:** [`screen-reader-test-script.md`](./screen-reader-test-script.md),
    line 48, **Heard** cell.
12. **Script row 5 — rejection result.** **Keys:** none; wait for the result.
    **Expected:** focused result heading `Rejected. No action was taken. ·
    rejected_by_user` and/or `delete_archived_notes: Rejected`. No execution
    or completion announcement should follow. **Record actual Heard text in:**
    [`screen-reader-test-script.md`](./screen-reader-test-script.md), line 49,
    **Heard** cell.
13. **Script row 6 — start a new request.** **Keys:** from the focused result,
    press `Tab` until NVDA identifies **Start a new request**; press `Enter`.
    **Expected:** `Starting a new request.` Focus should return to **Text
    request input** while the session is active. **Record actual Heard text
    in:** [`screen-reader-test-script.md`](./screen-reader-test-script.md),
    line 50, **Heard** cell.

## Timeout-recovery journey

14. **Script row 1 — launch Timeout recovery.** **Keys:** `Tab` until NVDA
    identifies **Demo scenario**; press `End`; press `Tab` once to **Run demo
    scenario**; press `Enter`. **Expected:** the selector's accessible name
    and selected value, then `Session started.` The script does not prescribe
    the exact selector wording or order. **Record actual Heard text in:**
    [`screen-reader-test-script.md`](./screen-reader-test-script.md), line 56,
    **Heard** cell.
15. **Script row 2 — transcript, plan, approval request.** **Keys:** none; wait
    for each stage. **Expected:** final transcript text; `Prepare recovery
    summary note: Plan ready`; then `save_note: Awaiting approval`. The final
    transcript wording is variable. **Record actual Heard text in:**
    [`screen-reader-test-script.md`](./screen-reader-test-script.md), line 57,
    **Heard** cell.
16. **Script row 3 — open review and approve.** **Keys:** press `Tab` until
    NVDA identifies **Review save_note request**; press `Enter`. In the dialog,
    press `Tab` until NVDA identifies **Approve action**; press `Enter`.
    **Expected:** `Approval review opened for save_note.`, followed by
    `Sending approval decision…`. **Record actual Heard text in:**
    [`screen-reader-test-script.md`](./screen-reader-test-script.md), line 58,
    **Heard** cell.
17. **Script row 4 — timeout.** **Keys:** none; wait for the first decision
    attempt to time out. **Expected:** assertive error announcement
    `Approval decision timed out. Mock request timed out. No response was
    received.` Focus should move to the error heading and **Retry** should be
    available. **Record actual Heard text in:**
    [`screen-reader-test-script.md`](./screen-reader-test-script.md), line 59,
    **Heard** cell.
18. **Script row 5 — retry.** **Keys:** from the focused error heading, press
    `Tab` once and confirm NVDA identifies **Retry**; press `Enter` once.
    **Expected:** `Retrying approval decision…`. **Record actual Heard text
    in:** [`screen-reader-test-script.md`](./screen-reader-test-script.md),
    line 60, **Heard** cell.
19. **Script row 6 — recovered completion.** **Keys:** none; wait for recovery
    and completion. **Expected:** focused decision result heading, then
    `save_note execution: Executing…` and
    `save_note execution: Action completed`, followed by the final assistant
    transcript. The script does not specify the exact decision-heading or
    transcript wording. **Record actual Heard text in:**
    [`screen-reader-test-script.md`](./screen-reader-test-script.md), line 61,
    **Heard** cell.
