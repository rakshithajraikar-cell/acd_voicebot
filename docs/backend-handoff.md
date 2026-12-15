# Backend handoff: approvals and executor safety

**Backend location inspected:** `D:\INTERNSHIP BACKEND`

The backend worktree was already dirty before this task. No existing backend
changes were overwritten or staged. The only backend file added for this task
is `D:\INTERNSHIP BACKEND\tests\test_week4_approval_rejection.py`, which
asserts that a rejected action produces zero dispatcher calls. The focused
approval tests passed: **11 passed** on 2026-12-13.

The complete backend suite also passed: **70 passed** on 2026-12-13.

The backend worktree was dirty on branch `RADHIKA-BACKEND` when inspected.
These findings describe the files in that working-tree snapshot, not
necessarily the committed branch.

1. **Approval event schema — Status: found at**
   `D:\INTERNSHIP BACKEND\app\gateways\workflow.py`,
   `D:\INTERNSHIP BACKEND\app\gateways\pipeline.py`, and
   `D:\INTERNSHIP BACKEND\app\models\events.py` (partial).
   - `WorkflowGateway.execute_or_gate` creates an `action_id` in the
     in-memory pending record and returns an approval payload with
     `action_id`, `tool_name`, `risk_level`, `approval_required`, and
     `message`. The pipeline emits that payload as
     `tool_approval_required`.
   - The generic event envelope has `event_id`, `seq`, `session_id`,
     `event_type`, `payload`, and `timestamp`. The action ID is generated
     from eight UUID hex characters; the event ID is likewise generated from
     eight UUID hex characters. No persistence or stable-across-restart
     guarantee is defined.
   - Missing from the approval payload: operation parameters and an explicit
     affected-resource field. `tool_name` identifies the tool, and `message`
     is a generic approval rationale; neither defines those missing details.
     There is no approval-specific typed event payload. The event model has a
     `TOOL_APPROVAL = "tool_approval"` constant, while the pipeline emits
     `"tool_approval_required"`.

2. **Decision route and schemas — Status: found at**
   `D:\INTERNSHIP BACKEND\app\routes\mock_gateway.py` and
   `D:\INTERNSHIP BACKEND\app\gateways\workflow.py`.
   - The router prefix and route define `POST /api/v1/approvals`.
   - `ApprovalSubmitRequest` fields are optional `session_id`, required
     `action_id`, required boolean `approved`, and optional `reason`.
   - `ApprovalSubmitResponse` fields are `action_id`, string `status`, and
     `message`. The implementation returns `approved_and_executed` or
     `rejected_by_user`.
   - The route declares `200` and shared error responses `403`, `422`, and
     `429`. It defines no decision-specific duplicate or stale status.
   - In the inspected working tree, an unknown action returns `404`; a
     repeated decision with the same decision does not redispatch; an
     opposite decision for an already-resolved action returns `409
     STALE_APPROVAL_DECISION`. These protections use in-memory state and do
     not establish persistence or restart-safe idempotency.
   - The frontend integration test covers same-decision replay and a
     conflicting decision. Backend route tests are in
     `D:\INTERNSHIP BACKEND\tests\test_mock_gateway.py`.

3. **Post-decision and completion events — Status: found at**
   `D:\INTERNSHIP BACKEND\app\routes\mock_gateway.py`,
   `D:\INTERNSHIP BACKEND\app\gateways\pipeline.py`,
   `D:\INTERNSHIP BACKEND\app\repositories\session_repo.py`, and
   `D:\INTERNSHIP BACKEND\app\models\events.py` (partial).
   - The pipeline emits `tool_approval_required` before a decision. After
     `resolve_approval` returns, the route conditionally emits
     `approval_resolved` only when the request includes `session_id`.
   - Session events receive a per-session sequence number. The approval
     resolution result is the event payload; the event envelope contains
     `session_id`, `seq`, and `event_id`.
   - The resolution event payload includes `action_id`, `status`,
     `tool_status`, and `message`; it does not include `tool_name`. The
     frontend uses a generic tool label when that field is absent. The
     integration test verifies a rejection resolution event.
   - No separate post-approval tool-completion event was found. Ordering,
     replay, and correlation across approval and completion events remain
     unspecified; the envelope has no `correlation_id`, workflow ID, or step
     ID. The route's best-effort event append is not a durable delivery
     guarantee.

4. **Real executor wiring — Status: missing.**
   - `POST /api/v1/approvals` in
     `D:\INTERNSHIP BACKEND\app\routes\mock_gateway.py` calls
     `WorkflowGateway.resolve_approval` in
     `D:\INTERNSHIP BACKEND\app\gateways\workflow.py`.
   - The workflow has a mock dispatch boundary and in-memory counters/state.
     No real executor, queue, scheduler, or external side-effect integration
     was found. Production executor wiring remains **missing**.

5. **Backend rejection test — Status: found at**
   `D:\INTERNSHIP BACKEND\tests\test_week3_gateways_and_security.py`,
   `test_pipeline_rejection_safety_yields_zero_execution`.
   - `D:\INTERNSHIP BACKEND\tests\test_week4_approval_rejection.py` asserts
     `dispatcher.call_count == 0` and `dispatcher.await_count == 0` after
     rejection. The existing
     `D:\INTERNSHIP BACKEND\tests\test_mock_gateway.py` also tests approval,
     rejection, same-decision replay, stale opposite decisions, and unknown
     actions in the inspected worktree.
   - This verifies the mock dispatch boundary only. It does not prove that a
     production executor, queue, scheduler, or external side effect cannot
     run after rejection. A real-executor rejection-safety test remains
     missing.

Mock results and the existing mock-counter test do not prove backend safety
at a real executor boundary.

6. **Timeout recovery — Status: no backend approval-timeout route found.**
   - The backend exposes `POST /api/v1/approvals`; it has no separate
     approval-timeout endpoint. The frontend's HTTP client reports transport
     timeouts, while its retry journey is simulated in demo mode. The live
     frontend does not automatically retry an approval after a timeout.
   - The backend's same-decision replay behavior is exercised by the existing
     approval tests, but depends on in-memory state and is not durable across
     backend restarts. No backend timeout-specific change was made.
