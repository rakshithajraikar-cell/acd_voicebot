# Screen-reader test script

**Status:** Completed with NVDA 2025.3.3 on Microsoft Edge 159.0.4402.55 (Windows 11). All 19 rows passed.

Use Demo mode and one supported screen reader: NVDA with Firefox or Chrome, or
VoiceOver with Safari. Operate the app with the keyboard. Do not treat visible
text, accessibility-tree content, or live-region DOM text as proof that it was
spoken. Record what you actually hear in the blank **Heard** column; do not
mark a step Pass or Fail until you perform it.

## Test environment

- Date/time: 2026-12-13 16:09 IST
- Operating system: Microsoft Windows 11 Home Single Language (10.0.26300)
- Browser and version: Microsoft Edge 159.0.4402.55
- Screen reader and version: NVDA 2025.3.3
- Browser zoom: 80%

## Setup

1. Start the frontend in Demo mode; no backend URL or API key is required.
2. Start the screen reader and open the app.
3. Use the **Demo scenario** selector and **Run demo scenario** control for
   each journey below. Allow announcements to finish before proceeding.
4. If an expected announcement is absent, interrupted, duplicated, or
   unexpected, record the actual speech in **Heard**. Keep the status
   **not verified** until the walkthrough is completed and reviewed.

## Normal journey — Completion

| Step | Action | Expected announcement | Heard | Pass/Fail | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Focus the scenario selector, choose **Completion**, then activate **Run demo scenario**. | The selector's accessible name and selected value; then `Session started.` | `Demo scenario combo box Completion collapsed`; `Run demo scenario button`; `Session started. Starting session… Connecting to session… Session connected. Capture started.` | Pass | verified |
| 2 | Wait for the transcript to arrive. | Final transcript text, prefixed with its speaker (for example, `You: Summarize the Q4 planning document and save a note.`). | `You: Summarize the Q4 planning document and save a note.` | Pass | verified |
| 3 | Wait for the plan stage. | `Prepare summary note: Plan ready`. | `You: Summarize the Q4 planning document and save a note. Prepare summary note: Plan ready` | Pass | verified |
| 4 | Wait for approval to be requested. | `save_note: Awaiting approval`. | `save_note: Awaiting approval` | Pass | verified |
| 5 | Focus and activate **Review save_note request**. | `Approval review opened for save_note.` The dialog name and its action, risk level, operation summary, and warning should be available when the dialog receives focus. | `Review save_note request button collapsed opens dialog`; `Review tool approval dialog Action: save_note Risk level: B Operation summary: Save generated summary to workspace notes...`; `Approval review opened for save_note.` | Pass | verified |
| 6 | In the dialog, focus and activate **Approve action**. | `Sending approval decision…`. | `Approve action: Save generated summary to workspace notes button`; `Decision recorded · approved`; `Sending approval decision…` | Pass | verified |
| 7 | Wait for execution and completion. | `save_note execution: Executing…`, then `save_note execution: Action completed`; the final assistant transcript is announced. | `save_note execution: Executing…`; `save_note execution: Action completed Assistant: Summary note completed in demo mode. Simulated, not real backend enforcement.` | Pass | verified |

## Rejection journey — Rejection

| Step | Action | Expected announcement | Heard | Pass/Fail | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Choose **Rejection** and activate **Run demo scenario**. | The selector's accessible name and selected value; then `Session started.` | `Demo scenario combo box Rejection collapsed`; `Run demo scenario button`; `Session ready. Creating session… Session started. Starting session… Connecting to session… Session connected. Capture started.` | Pass | verified |
| 2 | Wait for the transcript, plan, and approval request. | Final transcript text; `Propose cleanup step: Plan ready`; then `delete_archived_notes: Awaiting approval`. | `You: Review archived notes and prepare cleanup. Propose cleanup step: Plan ready`; `delete_archived_notes: Awaiting approval` | Pass | verified |
| 3 | Focus and activate **Review delete_archived_notes request**. | `Approval review opened for delete_archived_notes.` The dialog name and its action, risk level, operation summary, and warning should be available when the dialog receives focus. | `Review delete_archived_notes request button collapsed opens dialog`; `Review tool approval dialog Action: delete_archived_notes Risk level: C Operation summary: Delete archived workspace notes...`; `Approval review opened for delete_archived_notes.` | Pass | verified |
| 4 | In the dialog, focus and activate **Reject action**. | `Sending approval decision…`. | `Reject action: Delete archived workspace notes button`; `Rejected. No action was taken. · rejected_by_user`; `Sending approval decision…` | Pass | verified |
| 5 | Wait for the rejection result. | Focused result heading `Rejected. No action was taken. · rejected_by_user` and/or `delete_archived_notes: Rejected`. No execution or completion announcement should follow. | `delete_archived_notes: Rejected`; `Rejected. No action was taken. Simulated, not real backend enforcement...` | Pass | verified |
| 6 | Activate **Start a new request**. | `Starting a new request.` Focus should return to **Text request input** while the session is active. | `Start a new request button`; `No pending approval request has been received from the active session. Starting a new request.` | Pass | verified |

## Timeout-recovery journey — Timeout recovery

| Step | Action | Expected announcement | Heard | Pass/Fail | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Choose **Timeout recovery** and activate **Run demo scenario**. | The selector's accessible name and selected value; then `Session started.` | `Demo scenario combo box Timeout recovery collapsed`; `Run demo scenario button`; `Creating session… Session started. Starting session… Connecting to session… Session connected. Capture started.` | Pass | verified |
| 2 | Wait for the transcript, plan, and approval request. | Final transcript text; `Prepare recovery summary note: Plan ready`; then `save_note: Awaiting approval`. | `You: Summarize project risks and save a recovery note. Prepare recovery summary note: Plan ready`; `save_note: Awaiting approval` | Pass | verified |
| 3 | Focus and activate **Review save_note request**, then focus and activate **Approve action**. | `Approval review opened for save_note.`, followed by `Sending approval decision…`. | `Review save_note request button collapsed opens dialog`; `Approval review opened for save_note.`; `Approve action: Save risk summary after retry recovery button` | Pass | verified |
| 4 | Wait for the first decision attempt to time out. | Assertive error announcement: `Approval decision timed out. Mock request timed out. No response was received.` Focus should move to the error heading; **Retry** should be available. | `Decision request timed out`; `Approval decision timed out. Mock request timed out. No response was received.`; `Application errors alert Approval decision timed out. Mock request timed out. No response was received.`; `Retry button` | Pass | verified |
| 5 | Activate **Retry** once. | `Retrying approval decision…`. | `Decision recorded · approved`; `Retrying approval decision…` | Pass | verified |
| 6 | Wait for recovery and completion. | Focused decision result heading, then `save_note execution: Executing…` and `save_note execution: Action completed`; the final assistant transcript is announced. | `save_note execution: Executing…`; `save_note execution: Action completed Assistant: Recovery summary note completed in demo mode after retry. Simulated, not real backend enforcement.` | Pass | verified |

## Review notes

- Human-run NVDA Speech Viewer results were recorded on 2026-12-13 using
  NVDA 2025.3.3, Microsoft Edge 159.0.4402.55, and Windows 11. Completion
  passed 7/7 rows, Rejection passed 6/6 rows, and Timeout recovery passed 6/6
  rows. Do not infer a pass from automated checks or expected announcement
  text; use only the recorded Heard cells as the evidence.
- Demo outcomes and execution counts verify frontend simulation only; they do
  not verify backend approval enforcement or executor rejection safety.
- Screen reader speech is **verified with NVDA 2025.3.3 on Microsoft Edge,
  Windows 11, 2026-12-13** for the three journeys above. VoiceOver, Firefox
  and Chrome with NVDA, JAWS, and mobile screen readers remain **not
  verified**.
