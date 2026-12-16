# Approval integration status

**Scoped local executors are implemented; production-wide integration remains limited.**

The frontend live approval flow consumes session-bound approval events, displays operation and
affected-resource details, requires the typed decision response to confirm its action/session and
tool outcome, and uses correlated session events as the workflow-progress source of truth. Demo
mode remains a clearly labeled local simulation.

## Implemented workflow contract

- `tool_approval_required` events include session, action, tool, risk, operation summary, affected
  resource, workflow/step, and correlation identifiers.
- Approval-gated tools are allowlisted, minimum risk is enforced, and the affected resource and
  preview are shown before a decision.
- `POST /api/v1/approvals` verifies session ownership. Same-decision retries do not dispatch twice;
  opposite stale decisions return `409`, unknown actions return `404`, and cross-session resolution
  returns `404`.
- In non-demo mode, approved note saves, DOCX exports, and exact unique DOCX text replacements have
  local filesystem handlers. DOCX exports cannot overwrite existing files; edits are constrained
  to the configured workspace, reject symbolic links and path traversal, and fail if the file
  changed after preview. Both actions require explicit approval.
- Rejection and stale-preview tests verify that rejected work is not dispatched and changed files
  are not overwritten. Demo mode continues to simulate actions.

## Production limitations

- Pending approvals, sessions, events, and idempotency state are in memory. Restart-safe durable
  decisions and event delivery are not implemented.
- These are scoped local tools, not external service integrations. Other actions such as arbitrary
  file export, deletion, and general file modification remain unavailable.
- Live provider connectivity depends on private local configuration and is not established by
  mock-provider tests.
- Production-grade multi-user authorization, durable persistence, and durable event ordering/replay
  remain unspecified and unverified.
- Correlated session events remain the source of truth for live UI workflow progress.

Do not represent the backend as production-ready until durable persistence and production
authorization are implemented and verified.
