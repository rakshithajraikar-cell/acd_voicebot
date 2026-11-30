# Week 3 completion checklist

**Overall status: OPEN — the Week 3 acceptance gate has not been demonstrated end to end.**

Use this checklist to track remaining work. Do not check an item until its stated evidence exists
and has been reviewed.

## Evidence currently available

These are observed results, not a claim that the full Week 3 gate is complete:

- The backend session/SSE and pipeline implementations were inspected on `RADHIKA-BACKEND` at
  commit `e10240f51d373c2fc429ef355ca94835ef33d056` in both
  [Academia-AI-Co-Pilot](https://github.com/shivaniadaragunchi-stack/Academia-AI-Co-Pilot/tree/RADHIKA-BACKEND)
  and [acd_voicebot](https://github.com/rakshithajraikar-cell/acd_voicebot/tree/RADHIKA-BACKEND).
  The inspected session, pipeline, and mock approval route files had matching content in both
  repositories.
- The frontend has a typed session client and SSE handling for the backend's `session_event`
  event and `from_seq` replay cursor in [client.ts](../src/api/client.ts).
- The existing typed contracts/client now include the backend-published approval request,
  response, unrestricted string status, shared error envelope, and optional HTTP submission method.
  Focused API, contract, and app tests passed (52 tests), as did `npm run build`. This proves only
  request/response transport and validation; it does not connect approval to workflow execution or
  prove rejection safety.
- In live mode, a `tool_approval_required` stream event with `approval_required: true` and a usable
  action/tool identifier now opens an accessible review dialog. Approve and Reject submit the
  contract-required decision through the typed client; the dialog displays the HTTP result/error,
  keeps focus contained, and explicitly warns that the route is not verified at the executor
  boundary. Component and App-level tests exercise this path with a test client, not a started
  backend.
- The frontend validation run for this checklist update passed: 164 unit/component/integration tests
  across 23 test files (`npm test -- --run`), 4 live text-pipeline smoke tests (`npm run test:smoke`),
  5 live started-backend tests (`npm run test:integration`), 2 Playwright tests in `backend-mock` mode
  (`npm run test:e2e`), production build (`npm run build`), linting (`npm run lint`), formatting
  (`npm run format:check`), and `git diff --check`. These prove client transport and running-backend
  endpoint execution; they do not prove backend executor wiring or rejection safety.
- The backend exposes `POST /api/v1/approvals`, but its current handler returns a mock status and
  is not connected to the workflow gateway's pending approval or executor. The inspected backend
  test approves an action and checks that mock response; it does not test rejection or assert an
  executor count of zero.
- In mock and backend-mock modes, the UI microphone remains explicitly simulated. In live mode, actual voice capture and audio upload are implemented in LiveVoiceCapturePanel and audioCaptureService. Microphone permission is requested only on explicit user action, audio is reviewed locally and never transmitted without clear consent, recording buffers are zeroed upon discard, upload, or teardown, and no screen data is sent. The UI discloses that the inspected backend uses a mock transcription gateway returning canned text.

## API capability status matrix

The table below reflects the verified state of each backend integration capability, categorized as **Live**, **Mock-only**, **Blocked**, or **Degraded** with explicit technical reasons:

| Capability                        | Status      | Endpoint / Boundary                                                                                           | Reason                                                                                                                                                                   |
| :-------------------------------- | :---------- | :------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Health Check**                  | `Live`      | `GET /api/v1/health`                                                                                          | Real FastAPI endpoint running; returns operational service status and mock mode flag.                                                                                    |
| **Session Lifecycle & Retrieval** | `Live`      | `POST /api/v1/sessions`<br>`POST /sessions/{id}/resume`<br>`POST /sessions/{id}/stop`<br>`GET /sessions/{id}` | Real repository creates, resumes, retrieves, and cleanly ends sessions with typed ErrorEnvelope 404s.                                                                    |
| **Session Event Stream (SSE)**    | `Live`      | `GET /sessions/{id}/events/stream`                                                                            | Real SSE stream emits ordered `session_event` messages and supports replay cursor `from_seq`.                                                                            |
| **Agent Planning & Reasoning**    | `Live`      | `POST /sessions/{id}/pipeline/run`                                                                            | Orchestrator pipeline executes reasoning gateway, returns structured AI responses, tool suggestions, and latency metrics.                                                |
| **Voice Transcription**           | `Degraded`  | `POST /sessions/{id}/pipeline/run` _(audio payload)_                                                          | Frontend audio capture (16 kHz PCM) and explicit-consent upload are live, but backend transcription gateway runs in mock mode returning canned text.                     |
| **Approvals / Human Decision**    | `Degraded`  | `POST /api/v1/approvals`                                                                                      | Typed decision submission (Approve/Reject) is live over HTTP with an accessible UI dialog, but the backend route returns mock response without workflow executor wiring. |
| **Tool Execution**                | `Blocked`   | Backend executor boundary                                                                                     | Blocked on approval contract completion and real executor integration; no verification of zero execution count on user rejection.                                        |
| **Context & Screen Privacy**      | `Blocked`   | Backend privacy policy route                                                                                  | Screen context is excluded by default in the frontend for user privacy; backend privacy contract and server-side preference enforcement are not implemented.             |
| **Chat (Standalone)**             | `Mock-only` | N/A                                                                                                           | No dedicated standalone chat endpoint exists on the backend; conversational interactions flow exclusively through the pipeline reasoning gateway.                        |

## API capability status matrix

The table below reflects the verified state of each backend integration capability, categorized as **Live**, **Mock-only**, **Blocked**, or **Degraded** with explicit technical reasons:

| Capability                        | Status      | Endpoint / Boundary                                                                                           | Reason                                                                                                                                                                   |
| :-------------------------------- | :---------- | :------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Health Check**                  | `Live`      | `GET /api/v1/health`                                                                                          | Real FastAPI endpoint running; returns operational service status and mock mode flag.                                                                                    |
| **Session Lifecycle & Retrieval** | `Live`      | `POST /api/v1/sessions`<br>`POST /sessions/{id}/resume`<br>`POST /sessions/{id}/stop`<br>`GET /sessions/{id}` | Real repository creates, resumes, retrieves, and cleanly ends sessions with typed ErrorEnvelope 404s.                                                                    |
| **Session Event Stream (SSE)**    | `Live`      | `GET /sessions/{id}/events/stream`                                                                            | Real SSE stream emits ordered `session_event` messages and supports replay cursor `from_seq`.                                                                            |
| **Agent Planning & Reasoning**    | `Live`      | `POST /sessions/{id}/pipeline/run`                                                                            | Orchestrator pipeline executes reasoning gateway, returns structured AI responses, tool suggestions, and latency metrics.                                                |
| **Voice Transcription**           | `Degraded`  | `POST /sessions/{id}/pipeline/run` _(audio payload)_                                                          | Frontend audio capture (16 kHz PCM) and explicit-consent upload are live, but backend transcription gateway runs in mock mode returning canned text.                     |
| **Approvals / Human Decision**    | `Degraded`  | `POST /api/v1/approvals`                                                                                      | Typed decision submission (Approve/Reject) is live over HTTP with an accessible UI dialog, but the backend route returns mock response without workflow executor wiring. |
| **Tool Execution**                | `Blocked`   | Backend executor boundary                                                                                     | Blocked on approval contract completion and real executor integration; no verification of zero execution count on user rejection.                                        |
| **Context & Screen Privacy**      | `Blocked`   | Backend privacy policy route                                                                                  | Screen context is excluded by default in the frontend for user privacy; backend privacy contract and server-side preference enforcement are not implemented.             |
| **Chat (Standalone)**             | `Mock-only` | N/A                                                                                                           | No dedicated standalone chat endpoint exists on the backend; conversational interactions flow exclusively through the pipeline reasoning gateway.                        |

## Exact approval blockers found in backend source

- The pipeline's `tool_approval_required` event currently uses the workflow result payload:
  `action_id`, `tool_name`, `risk_level`, `approval_required`, and `message`. The SSE envelope
  supplies `session_id`, sequence, and event ID. The approval event does not include operation
  parameters, a separately identified affected resource, or a workflow-step correlation field.
- `POST /api/v1/approvals` accepts `{ session_id?, action_id, approved, reason? }` and returns
  `{ action_id, status, message }`. Its handler returns `approved_and_executed` or
  `rejected_by_user` directly; it does **not** call `WorkflowGateway.resolve_approval`, resolve the
  pending workflow action, invoke or cancel the executor, persist an authoritative decision, or
  emit a post-decision session/workflow event.
- `WorkflowGateway.resolve_approval` is not wired to that route. Its current behavior also does
  not demonstrate an actual executor invocation for approval. Therefore the route's
  `approved_and_executed` response text is not proof of execution or authoritative workflow state.
- The existing backend test
  [`test_pipeline_approval_gate_on_risk_level_c`](https://github.com/shivaniadaragunchi-stack/Academia-AI-Co-Pilot/blob/RADHIKA-BACKEND/tests/test_week3_gateways_and_security.py)
  submits **approval** and asserts the route's mock `approved_and_executed` status. No inspected
  backend test rejects an action and asserts zero executor calls or no scheduled job.
- The frontend approval preview and backend-mock E2E only exercise local preview behavior; the
  preview sends no decision and has no backend executor. **They do not prove backend rejection
  safety.**

## Remaining backend blockers

- [ ] **Complete the approval event/decision contract.** Add operation parameters and the affected
      resource needed for informed consent; define session/workflow/step correlation, rationale and
      risk semantics, allowed decision values, exact request/response/error schemas, status codes, and
      retry/idempotency behavior.
- [ ] **Connect the decision route to the real workflow/execution boundary.** Resolve the actual
      pending action, persist the decision, execute only after a valid approval, and ensure rejection
      cancels/never schedules execution. Define authoritative post-approve/reject event names,
      payloads, ordering, replay behavior, and valid workflow status transitions. No such
      post-decision events are currently emitted by the route.
- [ ] **BLOCKED — add backend rejection-safety coverage.** Do not implement this as a route-only or
      mocked assertion. It is blocked until the approval contract is agreed and the real executor
      boundary (including any queue/scheduler/dispatcher) is available to instrument. Then exercise
      the real decision handler with a valid pending action, reject it through the documented route,
      and verify: - The persisted decision is rejected and the response matches the agreed schema/status. - Executor invocation count is exactly zero. - No execution job is queued or scheduled, no dispatch/commit occurs, and no protected
      resource or external state changes. - Duplicate rejection requests and replayed events still produce zero executor calls and no
      executor-boundary side effects. - These assertions are made at the actual execution boundary, not inferred from UI state,
      response text, or the absence of a client request.
- [ ] **Clarify privacy enforcement.** Define whether the screen-context preference is represented
      in a typed backend request and how the server enforces `off`. Until then, the frontend must keep
      excluding screen contents and must not claim server-side preference enforcement.
- [x] **Confirm whether live microphone audio is required for the Week 3 gate.** The gate notes audio 'if required'. The live microphone capture, 16 kHz PCM encoding, local review, explicit-consent upload, and transcription-response display paths are implemented and covered by unit/component/App tests. The inspected backend provides an audio pipeline endpoint accepting base64 PCM but uses a mock transcription service.

## Remaining frontend integration

- [x] **Typed approval transport.** The current published request, response, unrestricted status,
      and shared backend error envelope are represented in the existing contracts/client; the HTTP
      method and response/error handling have focused tests. This is not a verified authoritative
      workflow contract and is not connected to the UI.
- [ ] **Complete approval integration.** After the backend workflow/executor contract and safety
      test pass, connect the existing typed transport to authoritative pending actions. Validate
      retries, duplicate decisions, and event correlation against the backend; do not infer safety
      from the current mock route.
- [ ] **Accessible approval dialog.** Open it only for a verified pending-approval event. Explain
      the proposed action and risk from backend data. The current event omits affected-resource and
      operation details, so informed-consent acceptance remains blocked. The live dialog has
      keyboard focus containment/restoration, labeled controls, visible focus, and polite opened/
      response announcements; final decision/completion must still be driven by authoritative
      backend events.
- [x] **Typed decision submission UX.** The live dialog sends the schema-required `approved` value
      for both Approve and Reject and shows the typed backend response or error. This is verified
      with client/component tests only; neither a response nor a local reject proves backend
      rejection safety.
- [ ] **Authoritative rejection behavior.** Verify the decision against the started backend and
      pair it with the backend zero-execution test. A UI-only or mocked assertion is insufficient.
- [x] **Live microphone path, if required.** Implemented the capture/upload/transcription
      flow in LiveVoiceCapturePanel and audioCaptureService with explicit permission handling,
      local review before upload, memory zeroing on discard/unmount, and screen-context exclusion.
      Unit, component, and App tests verify that permission is requested only on user action,
      audio is never transmitted without clear consent, and mock backend transcription responses
      are displayed with truthful disclaimers.
- [x] **Started-backend integration test.** Implemented and ran live integration test
      in `src/api/liveBackend.integration.test.ts` against the started FastAPI/Uvicorn backend
      using the real `HttpApiClient`. Verified: health check -> session create (POST
      /api/v1/sessions) -> session resume/active (POST /api/v1/sessions/{id}/resume) -> live
      SSE event streaming (/api/v1/sessions/{id}/events/stream) -> pipeline workflow execution
      with audio, transcription, reasoning, and level C workflow policy gating -> approval
      decision submission (Approve & Reject on POST /api/v1/approvals) -> audio base64 upload ->
      typed error failure handling (404 SESSION_NOT_FOUND error envelope) -> session stop/cleanup
      (POST /api/v1/sessions/{id}/stop).
- [x] **Live text-pipeline action smoke test.** Added dedicated smoke test suite and `npm run test:smoke`
      script in `src/api/liveBackend.integration.test.ts`. Verifies that the live text-pipeline action
      calls the running backend (`POST /api/v1/sessions/{id}/pipeline/run`) and returns clear success
      (completed status, transcript match, AI reasoning response, and 4 completed module steps) for
      valid sessions, and returns clear error (`ApiClientError` with HTTP 404, `SESSION_NOT_FOUND`, and
      safe error message) for non-existent sessions. Also verifies that the live UI text-pipeline action
      updates UI status indicators on both success and failure without adding extraneous product features.

## Week 3 acceptance gate

The team gate remains open until all applicable items are checked with linked test output or other
reviewable evidence:

- [ ] A real session flows through the required audio (if required), transcription, reasoning,
      workflow policy, backend, and UI path.
- [ ] Reconnect/replay recovers missed events without duplicates against the started backend.
- [ ] Workflow statuses change only from their corresponding backend events.
- [ ] The approval experience has the agreed risk/resource explanation and is accessible by
      keyboard and assistive technology.
- [ ] Rejecting cannot invoke the executor; the backend integration test proves an execution count
      of zero.
- [ ] Screen context is off by default, no screen data is captured or sent while off, and any
      server-side preference behavior matches the confirmed contract.
- [x] Keyboard navigation, focus restoration, and `aria-live` announcements are verified.
- [x] The full started-backend integration test passes, in addition to
      `npm test -- --run`, `npm run build`, `npm run test:e2e`, `npm run lint`,
      `npm run format:check`, and `git diff --check`.
- [ ] Demo and handoff describe what is live, what is mocked, and any remaining backend dependency
      without overstating completion.

## Completion evidence to attach

When closing the gate, add links or identifiers for the backend contract/version, backend
rejection-safety test run, started-backend integration test run, frontend CI run, and demo
recording. Do not change the overall status to complete based only on the backend-mock E2E or
client-level tests.
