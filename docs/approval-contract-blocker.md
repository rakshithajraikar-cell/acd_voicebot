# Approval integration blocker

**Status: Blocked: backend workflow integration, sufficient consent details, and safety proof required.**

Mock and backend-mock modes retain a clearly labeled local approval preview; those controls update
local preview text and send no decision. In live mode, a verified pending-approval stream event can
open an accessible dialog that sends the published `{ session_id?, action_id, approved, reason? }`
request through the typed API client. It shows the HTTP response or error, but does not update
workflow state from that response. The current backend route is a mock handler, so this UI/client
test path does not prove a persisted decision, execution behavior, or rejection safety.

## Contract gaps

The backend pipeline can emit a `tool_approval_required` event with an action ID, tool name, risk
level, and message. It does not provide the affected resource or operation parameters required
for an informed user decision. The backend must publish those details, define allowed risk-level
values, and correlate the approval to its session and workflow step.

There is a `POST /api/v1/approvals` endpoint with the current request shape
`{ session_id?, action_id, approved, reason? }` and response shape
`{ action_id, status, message }`. However, the route currently returns a mock status and is not
connected to the workflow gateway's pending approval or executor. It does not establish a
persisted decision or provide the safety guarantees required for real approval controls.

Before a decision can be treated as authoritative or safe, backend owners must:

- Connect the endpoint to the authoritative pending approval and execution boundary.
- Publish required versus optional request fields, allowed values, response schema, status codes,
  and errors for stale, duplicate, invalid, or unauthorized decisions.
- Define idempotency and persisted decision semantics, including what happens if a request is
  retried.
- Supply the missing operation/resource details in the approval event or a typed lookup response.

## Post-decision workflow events

The route currently emits no authoritative post-decision workflow event. Backend owners must
specify the exact event names and schemas emitted after approval and rejection, including:

- Correlation identifiers linking the approval, workflow step, and any execution.
- The allowed workflow status transitions and the event that authoritatively means completion.
- Ordering, sequence/cursor, and replay behavior for these events.

The UI must use verified backend events as the source of truth for decided and completed states.
Do not infer completion from an HTTP decision response or from a later workflow step. Live UI
announcements for approval opened, decided, and completed must correspond to their respective
verified events.

## Required backend rejection-safety test

Add an integration test against the actual `POST /api/v1/approvals` handler and executor boundary.
It must submit a valid approval, then reject it. Assert that:

1. The response and persisted approval state unambiguously report rejection.
2. The executor invocation count remains zero, and no execution job is scheduled, before or after
   the rejection response.
3. Replaying the same rejection request/event cannot execute the operation or change the decision
   to approved.
4. The response matches the published status code and schema.

The test must exercise the real decision handler and execution boundary, not a UI mock or a
client-only assertion. Until this test passes and the event/payload contract is complete, the live dialog must continue
to label the backend response as unverified, warn that rejection safety is not established, and
avoid presenting a decision response as workflow completion. The mock-mode preview must remain
explicitly local.
