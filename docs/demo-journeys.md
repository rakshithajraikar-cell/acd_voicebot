# Week 4 demo journey: summarize a selected document

## Scenario

The user asks: **“Summarize the selected document and save the summary as a note.”**

The demo should show the complete request-to-result journey and the approval and failure
branches. In mock mode, “save” is a simulated result only: no document is uploaded, no note is
persisted, and no external action is executed.

## Journey 1: normal completion

This is the expected successful demo path. Use a bundled sample named **Project brief.pdf**.
All workflow and save outcomes are deterministic mock data; a mock success must never be
described as a real persisted note.

| Step                   | Expected UI state and component                                                                                                                                                                                                           | Visible status text                                                                                                     | Expected `aria-live` announcement                                                                                                                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Request             | The selected sample is identified in `ContextSourcesPanel`. A task request control accepts the user's request; `SessionControls` starts the session.                                                                                      | `Selected document: Project brief.pdf` and `Request submitted`                                                          | A polite status announces: `Request submitted: Summarize the selected document and save the summary as a note.`                                                                                                                   |
| 2. Interim transcript  | `TranscriptTimeline` shows the user's partial transcript with its interim indicator.                                                                                                                                                      | `Listening · interim`                                                                                                   | Polite live announcement, after the timeline's interim debounce: `You, interim transcript: Summarize the selected document`                                                                                                       |
| 3. Final transcript    | `TranscriptTimeline` replaces the interim text with the finalized request and removes the interim indicator.                                                                                                                              | `Transcript ready`                                                                                                      | Polite live announcement: `You, transcript revised: Summarize the selected document and save the summary as a note.` The “revised” wording reflects the current timeline behavior when a final revision follows an interim event. |
| 4a. Understand request | `WorkflowProgress` shows the first workflow step complete.                                                                                                                                                                                | `Understand request` — `Succeeded`; detail: `Selected Project brief.pdf and identified the requested summary and note.` | Polite workflow status announcement: `Workflow update: Understand request — Succeeded.`                                                                                                                                           |
| 4b. Read document      | `WorkflowProgress` shows the mock source-reading step complete. No document contents are exposed beyond the sample needed for the summary.                                                                                                | `Read selected document` — `Succeeded`; detail: `Sample document read locally.`                                         | Polite workflow status announcement: `Workflow update: Read selected document — Succeeded.`                                                                                                                                       |
| 4c. Draft summary      | `WorkflowProgress` shows summary preparation complete; `TranscriptTimeline` shows the proposed summary.                                                                                                                                   | `Draft summary` — `Succeeded`; detail: `Summary prepared for your review.`                                              | Polite workflow status announcement: `Workflow update: Draft summary — Succeeded.` The assistant's summary is announced separately by `TranscriptTimeline`.                                                                       |
| 4d. Prepare note       | `WorkflowProgress` pauses at the save step and marks it as awaiting approval.                                                                                                                                                             | `Save summary as note` — `Awaiting approval`; detail: `Review the proposed note before saving.`                         | Polite workflow status announcement: `Approval required before saving the summary as a note.`                                                                                                                                     |
| 5. Approval preview    | An accessible approval dialog previews the note title, summary, and the effect of saving. Focus stays in the dialog; both Approve and Reject are available. The current `ToolApprovalDemo` must be adapted and connected to this journey. | `Awaiting your approval. Nothing has been saved.`                                                                       | Polite announcement: `Review the proposed note. Nothing has been saved.`                                                                                                                                                          |
| 6. Approve             | The user activates **Approve**. The decision is recorded by the demo flow, and the save step starts only after this action.                                                                                                               | `Approved. Saving note…`                                                                                                | Polite announcement: `Approval accepted. Saving the summary as a note.`                                                                                                                                                           |
| 7. Mock execution      | `WorkflowProgress` marks `Save summary as note` as running, then succeeded when the mock executor returns. The mock action has no external side effect or persistence.                                                                    | `Saving note…`, then `Save summary as note` — `Succeeded`                                                               | Polite status announcement: `Saving the summary as a note.` On completion: `Demo note created. No note was persisted.`                                                                                                            |
| 8. Success result      | `TranscriptTimeline` shows the final summary and an explicit demo-only result. `WorkflowProgress` shows all steps succeeded.                                                                                                              | `Summary ready — saved in demo only. No note was persisted.`                                                            | Polite completion announcement: `Summary ready. Saved in demo only; no note was persisted.`                                                                                                                                       |

The app now keeps one shared `Application updates` polite status region and one
`Application errors` assertive alert region mounted at the application root. The transcript
announces only newly finalized or revised user/assistant segments; interim speech is silent.
Workflow updates are announced on step-status changes, not detail-text changes. Both channels
debounce rapid updates and suppress immediate duplicates. Visible component status text remains
available without adding more live regions.

### Journey 1 implementation notes

- The interim and final transcript wording above is chosen to match `TranscriptTimeline`'s current
  live-announcement behavior. Final text following an interim revision is announced as a
  transcript revision.
- `WorkflowProgress` announces step-status changes through the shared polite region rather than
  placing `aria-live` on the whole list.
- The current approval preview is not a dialog, is not connected to the workflow, and explicitly
  sends no decision and executes no tool. The demo path needs a clearly isolated mock executor;
  it must not be presented as backend approval or real note persistence.
- The current composer is disabled and the existing mock stream uses an unrelated agenda request.
  Add this journey's request and deterministic transcript/workflow fixtures before treating the
  path as implemented.
- The request input has an accessible name; an empty send attempt displays a field-level error,
  links it with `aria-describedby`, marks the field invalid, and returns focus to the input.
- Approval controls expose action-specific accessible names, including the operation summary (for
  example, `Approve action: Save the summary as a note.`).
- Session, capture, connection, API, workflow, and capability statuses use visible text and an icon;
  color is supplementary. The browser check measures status and risk text at 4.5:1 or higher and
  their component boundaries at 3:1 or higher, including disabled controls and the demo banner.
- Forced-colors mode uses system colors and a visible focus outline. Reduced-motion mode disables
  animations, including loading spinners.

## Journey 2: rejected approval

Use the same bundled **Project brief.pdf** and request as Journey 1. This path ends when the user
rejects the proposed note save. No mock save action should be invoked.

| Step               | Expected UI state and component                                                                                                                                                                                                             | Visible status text                                                                             | Expected `aria-live` announcement                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1. Request         | The selected sample and request are shown through `ContextSourcesPanel` and the task request control. `TranscriptTimeline` shows the finalized request.                                                                                     | `Selected document: Project brief.pdf`; `Request submitted`                                     | Polite status announcement: `Request submitted: Summarize the selected document and save the summary as a note.` |
| 2. Plan            | `WorkflowProgress` displays the mock understand, read, and draft steps as succeeded, then pauses at the proposed note-save step.                                                                                                            | `Save summary as note` — `Awaiting approval`; detail: `Review the proposed note before saving.` | Polite workflow announcement: `Approval required before saving the summary as a note.`                           |
| 3. Approval        | The approval UI previews the proposed note and explains that approval would save it. Nothing has been saved yet.                                                                                                                            | `Awaiting your approval. Nothing has been saved.`                                               | Polite announcement: `Review the proposed note. Nothing has been saved.`                                         |
| 4. Reject          | The user activates **Reject**. The local preview records only a local rejection; no backend decision or mock save action is sent.                                                                                                           | `Rejected, no action taken. No note was saved.`                                                 | Polite announcement: `Rejected, no action taken. No note was saved.`                                             |
| 5. Rejected result | `TranscriptTimeline` shows the rejection result. The UI must not show a successful save or claim the workflow completed. `WorkflowProgress` remains at the approval boundary unless a separately defined local presentation state is added. | `Rejected, no action taken`                                                                     | Polite completion announcement: `Request rejected. No action was taken and no note was saved.`                   |

### Rejection safety boundary

`ToolApprovalDemo` is a **non-executing local preview**: its Approve and Reject buttons only update
local component state. It sends no decision and invokes no tool. A test of this preview can verify
that this UI component did not call an executor, but it **does not prove backend zero-execution
safety**. It is not connected to a backend approval decision or execution boundary.

Backend zero-execution safety can only be established after the backend contract and implementation
exist, with an integration test that submits a valid approval and rejects it, then verifies that no
tool executor was invoked or job scheduled—including after replay. See
[approval-contract-blocker.md](./approval-contract-blocker.md). Do not describe the local preview
as proof of that backend guarantee.

## Journey 3: timeout recovery

Exercise a timeout on a request or workflow step in the same document-summary journey. The
timeout is a failed attempt with no usable response; it is not an offline indication and must
never be converted into a successful-looking summary or note.

| Step                       | Expected UI state and component                                                                                                                                                           | Visible status text                                                                                             | Expected `aria-live` announcement                                                                                         |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1. Request times out       | Keep the request and selected document visible. Show an error near the affected request or workflow step, focus the Retry control, and do not render a success result from fallback data. | `Request timed out. No result was received.`; `Retry`                                                           | Assertive announcement: `Request timed out. No result was received. Retry is available.`                                  |
| 2. Retry starts            | The user activates Retry. Disable that button while the same request is in flight; retain the request context and show progress.                                                          | `Retrying…`                                                                                                     | Polite announcement: `Retrying the request.`                                                                              |
| 3a. Retry succeeds         | Show success only after the retry returns an actual successful result. In mock mode, use a configured successful response; clearly mark any note save as demo-only.                       | `Retry succeeded`; then the actual result, such as `Summary ready — saved in demo only. No note was persisted.` | Polite announcement: `Retry succeeded.` Then announce the actual result.                                                  |
| 3b. Retry fails            | Keep the error state and request details. Do not show a summary or saved-note success. Leave Retry available if the connection is online and the operation is safe to repeat.             | `Retry failed: request timed out.` or the specific returned error; `Retry`                                      | Assertive announcement states the actual failure, for example: `Retry failed: request timed out. No result was received.` |
| Offline instead of timeout | If network monitoring confirms the connection is offline, show the distinct offline state and offer reconnect behavior; do not label it a request timeout.                                | `Offline. Network unavailable.`; retry remains unavailable until online.                                        | Assertive announcement: `Offline. Network unavailable. Reconnect before retrying.`                                        |

`SessionControls` currently displays and focuses retry for session lifecycle errors. Use the relevant
request/workflow error UI for this journey; do not imply that the session retry control retries a
document operation unless it is explicitly wired to that request. Keep connection status separate
from request outcome: a timed-out request can occur while the network is still online.

### Timeout and retry safety

- The mock scenario must inject a timeout as an error before returning any result. A successful
  retry must use a later, explicit successful mock response—not timeout-shaped or empty success
  data.
- Do not silently substitute fixture data, a cached result, or a previous response for a timed-out
  request. Preserve prior content only if it is visibly labeled as previously loaded, not as the
  result of the retry.
- A timeout during a state-changing save can leave the outcome unknown if the backend may have
  executed the action before the response was lost. Do not claim “nothing was saved” or blindly
  retry such an operation until the backend defines an idempotency or operation-status strategy.
- The current client error kinds do not include a dedicated timeout kind. Keep timeout classification
  distinct from network-offline detection; agree on the live API representation with the backend
  rather than inventing a wire error code.

## Stage map

| Stage             | What happens                                                                                                                                                                                  | UI component                                                                                                                                                                                        | Demo status                                                                                                                                     | Live status                                                                                                                                                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Request           | The user chooses a sample document and asks for a summary and note.                                                                                                                           | `ContextSourcesPanel` can show the available source; `SessionControls` starts the session. A task-specific request control still needs to be added: the current composer is disabled.               | **mock** — use a bundled sample document and fixed request.                                                                                     | **needs backend** — document selection/context and request submission need an agreed contract and implementation.                                                                                                                                |
| Transcript        | The request is represented as finalized user speech/text, with the selected document identified without exposing its contents unnecessarily.                                                  | `TranscriptTimeline`                                                                                                                                                                                | **mock** — supply task-specific transcript events. Existing mock streams currently use a product-design-review request, not this document task. | **needs backend** — real transcription and session event delivery require backend support.                                                                                                                                                       |
| Plan              | The assistant proposes reading the selected document, preparing a summary, and saving it as a note.                                                                                           | `WorkflowProgress` shows workflow steps and statuses; `TranscriptTimeline` can show the user-facing explanation.                                                                                    | **mock** — provide fixed plan and workflow events. The current backend-mock stream demonstrates a different agenda workflow.                    | **needs backend** — real planning and authoritative workflow events require backend support.                                                                                                                                                     |
| Approval          | Before the note is saved, the user reviews the proposed note action and approves or rejects it.                                                                                               | `ToolApprovalDemo` is the local preview. The live `ApprovalDecisionDialog` submits a typed decision for a streamed pending action but lacks note-specific details and authoritative outcome events. | **mock** — record an in-memory decision only; clearly state that no note is saved and no tool runs.                                             | **partial** — a pending-action event and decision route exist, but affected-resource/operation details, workflow/executor integration, and post-decision events are missing. See [approval-contract-blocker.md](./approval-contract-blocker.md). |
| Result or failure | On mock approval, show the summary and a clear “saved in demo only” result. On rejection, show that nothing was saved. On timeout, explain the failure and offer a safe retry/reconnect path. | `TranscriptTimeline` shows user-facing result or failure messages; `WorkflowProgress` shows step status; `SessionControls` can show session request errors and retry.                               | **mock** — use deterministic success, rejection, and timeout outcomes; retry must not duplicate a simulated save.                               | **needs backend** — summary generation, note persistence, timeout semantics, and safe retry behavior need backend implementation and contract verification.                                                                                      |

## Required behavior for the demo

1. Use a bundled sample document with a visible title. Do not imply that the demo reads an
   arbitrary local file or captures screen contents.
2. Show the request and a task-specific transcript in `TranscriptTimeline`.
3. Show the plan progressing in `WorkflowProgress`.
4. Require an explicit decision before the simulated note-save step.
5. If rejected, show the rejection and assert that the mock save action was not invoked.
6. If approved, show the generated sample summary and label the note as **saved in demo only**.
   Do not claim persistence.
7. For timeout recovery, show the timeout, provide a recovery action, and assert that retrying
   cannot result in duplicate saves.
8. Keep the demo visibly in mock mode. Do not silently substitute mock success for a failed live
   backend request.

## Current implementation boundary

The current UI provides the named display components, but this journey is not yet wired end to
end. The composer in `App` is disabled, the existing backend-mock stream is a product-design
review/agenda example, and `ToolApprovalDemo` is a disconnected local preview for a different
mock request. The live `ApprovalDecisionDialog` can submit the current typed decision request, but
its response does not prove execution or authoritative workflow state. The local preview
explicitly sends no approval decision and executes no tool. Replace or extend these fixtures and
connect the stages before presenting this as the document-summary demo.

Live approval and note persistence remain blocked until the backend publishes and implements the
required contracts. Do not invent approval route names, event fields, or persistence guarantees in
the frontend.

## Backend confirmation checklist

The following items must be confirmed before provisional mock assumptions are treated as live API
contracts:

- **Session shapes:** confirm whether create/start/end responses and session retrieval use the
  local `Session` shape, including lifecycle statuses, capture state, timestamp format, and context
  sources.
- **Event and workflow shapes:** confirm the transcript and workflow event fields, allowed workflow
  statuses, sequence guarantees, and whether workflow results are authoritative.
- **Approval fields:** define the stable approval identifier; session/workflow correlation; proposed
  operation and consent-relevant arguments; reason for approval; risk level and allowed values; and
  affected-resource identity and user-facing description.
- **Decision route:** publish the HTTP method and path, where the approval identifier is supplied,
  allowed approve/reject values, exact request and success-response schemas, status codes, and
  stale, duplicate, invalid, or conflicting-decision errors.
- **Replay cursor:** confirm whether the SSE `id` equals `eventId`, the cursor fields and resume
  parameters, ordering and sequence behavior, duplicate suppression, and replay/reset behavior
  after reconnect.
- **Timeout and error codes:** enumerate standard error codes and HTTP statuses, including timeout
  representation; distinguish request timeout from confirmed offline/network failure; define retry
  rules and how the client knows whether a timed-out operation completed.
- **Post-decision events and results:** define events emitted after approval/rejection, their
  correlation to approval/workflow/execution, allowed status transitions, ordering and replay, and
  the authoritative completion/failure event and user-facing result/error schema.
- **Retry safety:** specify idempotency or operation-status lookup for state-changing requests so a
  timeout and retry cannot execute a save twice.
