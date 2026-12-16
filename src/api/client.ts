import {
  API_ROUTES,
  type ApprovalDecisionRequest,
  type ApprovalDecisionResponse,
  type ApiErrorPayload,
  type ApiRequestOptions,
  type BackendSessionCreationRequest,
  type BackendSessionEvent,
  type BackendSessionResponse,
  type HealthCheckResponse,
  type IdempotencyKey,
  type PipelineRunRequest,
  type PipelineRunResponse,
  type SessionCreationRequest,
  type SessionMutationResponse,
  type SessionRetrievalRequest,
  type SessionRetrievalResponse,
} from './contracts';
import {
  createDefaultContextPanel,
  createSession,
  endSession,
  startSession,
  type Session,
} from '../models/session';
import type {
  PendingApprovalRequest,
  SessionStreamEvent,
  SessionStreamMessage,
  TranscriptEvent,
} from '../types';

// MOCK-ONLY ASSUMPTION: backend has not defined a client idempotency or request key format
export type MockExecutorCall = Readonly<{
  callCount: number;
  actionId: string;
  sessionId: string;
  idempotencyKey: IdempotencyKey | null;
}>;

// MOCK-ONLY ASSUMPTION: backend has not defined a client idempotency or request key format
let fallbackRequestKeyCounter = 0;

/**
 * Generates one stable client request / idempotency key per logical user action.
 * Callers reuse the returned key on retry of the same failed action.
 * // MOCK-ONLY ASSUMPTION: backend has not defined a client idempotency or request key format
 */
export function createActionRequestKey(scope: string, fixedSuffix?: string): IdempotencyKey {
  if (fixedSuffix) {
    return `req-${scope}-${fixedSuffix}`;
  }
  const randomUuid =
    typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : null;
  if (randomUuid) {
    return `req-${scope}-${randomUuid}`;
  }
  fallbackRequestKeyCounter += 1;
  return `req-${scope}-${fallbackRequestKeyCounter}`;
}

/**
 * Typed boundary for backend session, event, pipeline, approval-decision, and health routes.
 */
export interface ApiClient {
  createSession(
    request: SessionCreationRequest,
    options?: ApiRequestOptions,
  ): Promise<SessionMutationResponse>;
  startSession(
    request: SessionRetrievalRequest,
    options?: ApiRequestOptions,
  ): Promise<SessionMutationResponse>;
  endSession(
    request: SessionRetrievalRequest,
    options?: ApiRequestOptions,
  ): Promise<SessionMutationResponse>;
  getSession(
    request: SessionRetrievalRequest,
    options?: ApiRequestOptions,
  ): Promise<SessionRetrievalResponse>;
  subscribeToSessionEvents(
    request: SessionRetrievalRequest,
    handlers: SessionEventStreamHandlers,
  ): () => void;
  runPipeline?(
    request: SessionRetrievalRequest & PipelineRunRequest,
    options?: ApiRequestOptions,
  ): Promise<PipelineRunResponse>;
  /** Transports the published decision schema; it does not prove workflow or executor effects. */
  submitApprovalDecision?(
    request: ApprovalDecisionRequest,
    options?: ApiRequestOptions,
  ): Promise<ApprovalDecisionResponse>;
  setDemoScenario?(scenario: DemoScenario): void;
  getDemoScenario?(): DemoScenario;
  /** Demo-mode executor call counter for tests verifying at-most-once execution. */
  getExecutionCount?(): number;
  getExecutionCalls?(): readonly MockExecutorCall[];
  healthCheck(): Promise<HealthCheckResponse>;
}

export type SessionEventStreamStatus =
  'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'failed';

export type SessionEventStreamHandlers = Readonly<{
  onEvent: (message: SessionStreamMessage) => void;
  onStatusChange?: (status: SessionEventStreamStatus) => void;
  onError?: (error: ApiClientError) => void;
}>;

export type MockApiClientResponses = Readonly<{
  session: SessionRetrievalResponse;
  health: HealthCheckResponse;
}>;

export type MockApiScenario =
  'success' | 'session-not-found' | 'server-error' | 'network-failure' | 'transient-error';

export type ClientMode = 'demo' | 'live';

export type DemoScenario = 'completion' | 'rejection' | 'timeout-recovery'; // MOCK-ONLY ASSUMPTION: confirm with backend
export type MockJourneyOutcome = DemoScenario | 'timeout'; // MOCK-ONLY ASSUMPTION: confirm with backend

export type DemoScenarioDefinition = Readonly<{
  scenario: DemoScenario;
  label: string;
  description: string;
  sessionId: string;
  sessionTitle: string;
  createdAt: string;
  baseTimestampMs: number;
  actionId: string;
  toolName: string;
  riskLevel: string;
  operationSummary: string;
  affectedResource: string;
  correlationId: string;
  inputText: string;
  summaryText: string;
  approvalTimeoutDelayMs?: number;
  executionDelayMs: number;
  outcomes: readonly string[];
  eventDelaysMs: readonly number[];
  events: readonly SessionStreamMessage[];
  completionEvent?: SessionStreamMessage;
}>;

export type MockApiClientOptions = Readonly<{
  scenario?: MockApiScenario;
  demoScenario?: DemoScenario;
  journeyOutcome?: MockJourneyOutcome;
  responses?: MockApiClientResponses;
  createId?: () => string;
  traceMockExecutions?: boolean;
}>;

export type BackendMockApiClientOptions = MockApiClientOptions &
  Readonly<{
    simulateDisconnectReplay?: boolean;
    deferStreamUntilPipeline?: boolean;
    fastDemoDelays?: boolean;
  }>;

export type HttpApiClientOptions = Readonly<{
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  eventSourceFactory?: (url: string) => EventSource;
  requestTimeoutMs?: number;
}>;

export type ApiClientConfiguration =
  | Readonly<{
      mode: 'demo';
      scenario?: MockApiScenario;
      demoScenario?: DemoScenario;
      simulateDisconnectReplay?: boolean;
      streamEvents?: boolean; // MOCK-ONLY ASSUMPTION: confirm with backend
      deferStreamUntilPipeline?: boolean; // MOCK-ONLY ASSUMPTION: confirm with backend
      traceMockExecutions?: boolean;
    }>
  | Readonly<{ mode: 'live'; baseUrl: string }>;

const maxRememberedStreamEventIds = 5000;
const maxReconnectAttempts = 5;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isApiErrorPayload(value: unknown): value is ApiErrorPayload {
  if (!isRecord(value) || !isRecord(value.error)) {
    return false;
  }

  const {
    code,
    message,
    message_safe_for_user: safeMessage,
    request_id: requestId,
    correlation_id: correlationId,
    retryable,
    details_redacted: detailsRedacted,
  } = value.error;
  return (
    typeof code === 'string' &&
    typeof message === 'string' &&
    typeof safeMessage === 'string' &&
    typeof correlationId === 'string' &&
    (!('request_id' in value.error) || typeof requestId === 'string' || requestId === null) &&
    (!('retryable' in value.error) || typeof retryable === 'boolean') &&
    (!('details_redacted' in value.error) || isRecord(detailsRedacted))
  );
}

function isSession(value: unknown): value is Session {
  if (!isRecord(value) || !isRecord(value.contextPanel)) {
    return false;
  }

  const status = value.status;
  const captureState = value.captureState;
  const contextSources = value.contextPanel.sources;
  return (
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    (status === 'ready' || status === 'active' || status === 'ended') &&
    (captureState === 'idle' ||
      captureState === 'ready' ||
      captureState === 'capturing' ||
      captureState === 'paused' ||
      captureState === 'ended') &&
    typeof value.createdAt === 'string' &&
    (typeof value.startedAt === 'string' || value.startedAt === null) &&
    (typeof value.endedAt === 'string' || value.endedAt === null) &&
    (typeof value.pausedAt === 'string' || value.pausedAt === null) &&
    (typeof value.resumedAt === 'string' || value.resumedAt === null) &&
    Array.isArray(contextSources) &&
    contextSources.every(
      (source) =>
        isRecord(source) &&
        typeof source.id === 'string' &&
        typeof source.label === 'string' &&
        (source.type === 'screen' ||
          source.type === 'file' ||
          source.type === 'note' ||
          source.type === 'other') &&
        typeof source.enabled === 'boolean',
    )
  );
}

function isBackendSessionResponse(value: unknown): value is BackendSessionResponse {
  if (!isRecord(value) || !isRecord(value.metadata)) return false;
  return (
    typeof value.session_id === 'string' &&
    (value.state === 'created' ||
      value.state === 'active' ||
      value.state === 'paused' ||
      value.state === 'stopping' ||
      value.state === 'completed' ||
      value.state === 'failed' ||
      value.state === 'expired') &&
    (typeof value.user_id === 'string' || value.user_id === null) &&
    typeof value.created_at === 'string' &&
    Number.isFinite(Date.parse(value.created_at)) &&
    typeof value.updated_at === 'string' &&
    Number.isFinite(Date.parse(value.updated_at)) &&
    typeof value.expires_at === 'string' &&
    Number.isFinite(Date.parse(value.expires_at)) &&
    typeof value.event_count === 'number' &&
    Number.isSafeInteger(value.event_count) &&
    value.event_count >= 0 &&
    typeof value.is_terminal === 'boolean' &&
    typeof value.command_idempotent === 'boolean'
  );
}

function isBackendSessionEvent(value: unknown): value is BackendSessionEvent {
  return (
    isRecord(value) &&
    typeof value.event_id === 'string' &&
    value.event_id.length > 0 &&
    typeof value.seq === 'number' &&
    Number.isSafeInteger(value.seq) &&
    value.seq > 0 &&
    typeof value.session_id === 'string' &&
    typeof value.event_type === 'string' &&
    isRecord(value.payload) &&
    typeof value.timestamp === 'string' &&
    Number.isFinite(Date.parse(value.timestamp))
  );
}

function toLocalSession(response: BackendSessionResponse): Session {
  const isReady = response.state === 'created';
  const isActive = response.state === 'active';
  const title =
    typeof response.metadata.title === 'string' && response.metadata.title.trim()
      ? response.metadata.title
      : response.session_id;
  return {
    id: response.session_id,
    title,
    status: isReady ? 'ready' : isActive ? 'active' : 'ended',
    captureState: 'idle',
    createdAt: response.created_at,
    startedAt: isActive ? response.updated_at : null,
    endedAt: !isReady && !isActive ? response.updated_at : null,
    pausedAt: null,
    resumedAt: null,
    contextPanel: createDefaultContextPanel(),
  };
}

function toBackendWorkflowEvent(
  source: BackendSessionEvent,
  stepId: string,
  stepTitle: string,
  status: Extract<SessionStreamEvent, { type: 'workflow' }>['status'],
  detail: string,
  workflowId = `backend-pipeline-${source.session_id}`,
  correlationId?: string,
): Extract<SessionStreamEvent, { type: 'workflow' }> {
  return {
    type: 'workflow',
    id: source.event_id,
    workflowId,
    ...(correlationId ? { correlationId } : {}),
    stepId,
    stepTitle,
    status,
    timestamp: source.timestamp,
    detail,
  };
}

function toBackendTranscriptEvent(
  source: BackendSessionEvent,
  type: TranscriptEvent['type'],
  text: string,
): TranscriptEvent {
  const shared = {
    id: source.event_id,
    segmentId: `backend-segment-${source.event_id}`,
    isFinal: true,
    revision: 1,
    timestamp: source.timestamp,
    text,
  };
  if (type === 'user') return { ...shared, type, speaker: 'You' };
  if (type === 'assistant') return { ...shared, type, speaker: 'Co-Pilot' };
  return { ...shared, type, speaker: 'System' };
}

function toSessionStreamMessage(source: BackendSessionEvent): SessionStreamMessage {
  const { event_id: eventId, seq: sequence, event_type: eventType, payload } = source;
  const message = (
    event: SessionStreamEvent,
    relatedEvents?: readonly SessionStreamEvent[],
    approvalRequest?: PendingApprovalRequest,
  ) => ({
    eventId,
    sequence,
    event,
    ...(relatedEvents ? { relatedEvents } : {}),
    ...(approvalRequest ? { approvalRequest } : {}),
  });
  const textFrom = (key: string) => (typeof payload[key] === 'string' ? payload[key] : '');
  const transcript = (type: TranscriptEvent['type'], text: string) =>
    toBackendTranscriptEvent(source, type, text);

  if (eventType === 'audio_processed') {
    return message(
      toBackendWorkflowEvent(
        source,
        'audio',
        'Audio input',
        'succeeded',
        'The backend audio gateway processed the input.',
      ),
    );
  }
  if (eventType === 'transcription_completed') {
    const text = textFrom('transcript');
    return message(transcript('user', text || 'Transcription completed.'), [
      toBackendWorkflowEvent(
        source,
        'transcription',
        'Transcription',
        'succeeded',
        'The backend transcription gateway completed.',
      ),
    ]);
  }
  if (eventType === 'reasoning_completed') {
    const responseText = textFrom('response');
    return message(transcript('assistant', responseText || 'Reasoning completed.'), [
      toBackendWorkflowEvent(
        source,
        'reasoning',
        'Reasoning',
        'succeeded',
        'The backend reasoning gateway completed.',
      ),
    ]);
  }
  // MOCK-ONLY ASSUMPTION: confirm with backend (event_type names and payload keys below are not yet locked in backend contract)
  if (eventType === 'tool_approval_required') {
    const riskLevel = textFrom('risk_level');
    const reason = textFrom('message');
    const actionId = textFrom('action_id').trim();
    const toolName = textFrom('tool_name').trim();
    const operationSummary = textFrom('operation_summary').trim();
    const affectedResource = textFrom('affected_resource').trim();
    const preview = textFrom('preview');
    const workflowId = textFrom('workflow_id').trim();
    const stepId = textFrom('step_id').trim();
    const correlationId = textFrom('correlation_id').trim();
    const approvalRequest =
      payload.approval_required === true &&
      actionId &&
      toolName &&
      payload.session_id === source.session_id &&
      operationSummary &&
      affectedResource &&
      workflowId &&
      stepId &&
      correlationId
        ? {
            eventId,
            sessionId: source.session_id,
            actionId,
            toolName,
            riskLevel: riskLevel.trim() || 'Unspecified',
            message: reason,
            operationSummary,
            affectedResource,
            ...(preview ? { preview } : {}),
            workflowId,
            stepId,
            correlationId,
          }
        : undefined;
    return message(
      toBackendWorkflowEvent(
        source,
        actionId || 'approval',
        toolName || 'Tool approval',
        'awaiting-approval',
        [riskLevel ? `Risk level ${riskLevel}.` : '', reason].filter(Boolean).join(' '),
        workflowId || `backend-pipeline-${source.session_id}`,
        correlationId,
      ),
      undefined,
      approvalRequest,
    );
  }
  // MOCK-ONLY ASSUMPTION: confirm with backend
  if (eventType === 'tool_executing') {
    return message(
      toBackendWorkflowEvent(
        source,
        'tool-execution',
        textFrom('tool_name') ? `${textFrom('tool_name')} execution` : 'Action execution',
        'running',
        textFrom('message') || 'Executing the approved action…',
      ),
    );
  }
  // MOCK-ONLY ASSUMPTION: confirm with backend
  if (eventType === 'tool_executed') {
    const result = isRecord(payload.result) ? payload.result : {};
    return message(
      toBackendWorkflowEvent(
        source,
        'tool-execution',
        textFrom('tool_name') || 'Tool execution',
        'succeeded',
        typeof result.output === 'string' ? result.output : 'Backend tool execution completed.',
      ),
    );
  }
  // MOCK-ONLY ASSUMPTION: confirm with backend
  if (eventType === 'tool_execution_failed') {
    return message(
      toBackendWorkflowEvent(
        source,
        'tool-execution',
        textFrom('tool_name') || 'Tool execution',
        'failed',
        textFrom('message') || 'The backend tool execution failed.',
      ),
    );
  }
  // MOCK-ONLY ASSUMPTION: confirm with backend
  if (eventType === 'approval_resolved') {
    const actionId = textFrom('action_id').trim();
    const status = textFrom('status');
    const toolStatus = textFrom('tool_status');
    const toolName = textFrom('tool_name').trim();
    const workflowId = textFrom('workflow_id').trim();
    const stepId = textFrom('step_id').trim();
    const correlationId = textFrom('correlation_id').trim();
    const isRejected = status === 'rejected_by_user' && toolStatus === 'cancelled';
    const isExecuted = status === 'approved_and_executed' && toolStatus === 'executed';
    if (
      !actionId ||
      !toolName ||
      payload.session_id !== source.session_id ||
      !workflowId ||
      stepId !== actionId ||
      !correlationId ||
      (!isRejected && !isExecuted)
    ) {
      return message(transcript('system', 'Approval status could not be verified.'));
    }

    const approvalEvent = toBackendWorkflowEvent(
      source,
      actionId,
      toolName,
      isRejected ? 'rejected' : 'succeeded',
      isRejected ? 'Approval rejected; action will not execute.' : 'Approval decision recorded.',
      workflowId,
      correlationId,
    );

    if (isRejected) {
      return message(approvalEvent);
    }

    const executionEvent = toBackendWorkflowEvent(
      source,
      'tool-execution',
      `${toolName} execution`,
      'succeeded',
      textFrom('message') ||
        'The approved action completed.',
      workflowId,
      correlationId,
    );
    return message(approvalEvent, [executionEvent]);
  }
  if (eventType.startsWith('session_')) {
    const state = textFrom('to_state') || eventType.slice('session_'.length);
    return message(transcript('system', `Backend session ${state}.`));
  }

  return message(transcript('system', `Backend event: ${eventType.split('_').join(' ')}.`));
}

function extractHttpErrorMessage(payload: unknown, status: number | undefined): string {
  if (isApiErrorPayload(payload)) {
    return (
      payload.error.message_safe_for_user ?? payload.error.message ?? 'The API request failed.'
    );
  }
  if (isRecord(payload) && isRecord(payload.error)) {
    const safeMessage = payload.error.message_safe_for_user;
    const message = payload.error.message;
    if (typeof safeMessage === 'string' && safeMessage.trim()) return safeMessage;
    if (typeof message === 'string' && message.trim()) return message;
  }
  if (isRecord(payload) && typeof payload.detail === 'string' && payload.detail.trim()) {
    return payload.detail;
  }
  return status !== undefined
    ? `API request failed with status ${status}.`
    : 'The API request failed.';
}

export class ApiClientError extends Error {
  constructor(
    public readonly kind: 'http' | 'network' | 'timeout' | 'invalid-response',
    public readonly status: number | undefined,
    public readonly payload: unknown,
    message?: string,
    public readonly cause?: unknown,
  ) {
    super(message ?? extractHttpErrorMessage(payload, status));
    this.name = 'ApiClientError';
  }

  get apiError(): ApiErrorPayload | undefined {
    return isApiErrorPayload(this.payload) ? this.payload : undefined;
  }
}

const DEFAULT_DEMO_CREATED_AT = '2026-10-30T10:42:00.000Z';
const DEFAULT_DEMO_EPOCH_MS = Date.parse(DEFAULT_DEMO_CREATED_AT);

export const DEMO_SCENARIO_ORDER: readonly DemoScenario[] = [
  'completion',
  'rejection',
  'timeout-recovery',
];

function normalizeDemoScenario(value: MockJourneyOutcome | undefined): DemoScenario {
  if (value === 'timeout' || value === 'timeout-recovery') {
    return 'timeout-recovery';
  }
  if (value === 'rejection') {
    return 'rejection';
  }
  return 'completion';
}

function buildScenarioDefinition(
  spec: Readonly<{
    scenario: DemoScenario;
    label: string;
    description: string;
    sessionId: string;
    sessionTitle: string;
    createdAt: string;
    actionId: string;
    toolName: string;
    riskLevel: string;
    operationSummary: string;
    affectedResource: string;
    inputText: string;
    interimText: string;
    summaryText: string;
    planStepTitle: string;
    planDetail: string;
    approvalTimeoutDelayMs?: number;
    executionDelayMs: number;
    outcomes: readonly string[];
    completionText?: string;
    eventDelaysMs: readonly [number, number, number, number, number];
  }>,
): DemoScenarioDefinition {
  const baseTimestampMs = Date.parse(spec.createdAt);
  const ts = (stepOffset: number) => new Date(baseTimestampMs + stepOffset * 1000).toISOString();
  const workflowId = `demo-${spec.scenario}-wf`;
  const correlationId = `demo-${spec.scenario}-correlation`;
  const userSegmentId = `demo-${spec.scenario}-user-seg`;

  const events: readonly SessionStreamMessage[] = [
    {
      eventId: `demo-${spec.scenario}-evt-1`,
      sequence: 1,
      event: {
        type: 'user',
        id: `demo-${spec.scenario}-evt-1`,
        segmentId: userSegmentId,
        isFinal: false,
        revision: 1,
        timestamp: ts(1),
        speaker: 'You',
        text: spec.interimText,
      },
    },
    {
      eventId: `demo-${spec.scenario}-evt-2`,
      sequence: 2,
      event: {
        type: 'user',
        id: `demo-${spec.scenario}-evt-2`,
        segmentId: userSegmentId,
        isFinal: true,
        revision: 2,
        timestamp: ts(2),
        speaker: 'You',
        text: spec.inputText,
      },
    },
    {
      eventId: `demo-${spec.scenario}-evt-3`,
      sequence: 3,
      event: {
        type: 'workflow',
        id: `demo-${spec.scenario}-evt-3`,
        workflowId,
        stepId: 'read-document',
        stepTitle: 'Read document',
        status: 'processing',
        timestamp: ts(3),
        detail: 'Analyzing request in deterministic demo mode.',
      },
    },
    {
      eventId: `demo-${spec.scenario}-evt-4`,
      sequence: 4,
      event: {
        type: 'workflow',
        id: `demo-${spec.scenario}-evt-4`,
        workflowId,
        stepId: 'read-document',
        stepTitle: 'Read document',
        status: 'plan_ready',
        timestamp: ts(4),
        detail: spec.summaryText,
      },
      relatedEvents: [
        {
          type: 'workflow',
          id: `demo-${spec.scenario}-evt-4b`,
          workflowId,
          stepId: 'prepare-action',
          stepTitle: spec.planStepTitle,
          status: 'plan_ready',
          timestamp: ts(4),
          detail: spec.planDetail,
        },
      ],
    },
    {
      eventId: `demo-${spec.scenario}-evt-5`,
      sequence: 5,
      event: {
        type: 'workflow',
        id: `demo-${spec.scenario}-evt-5`,
        workflowId,
        stepId: spec.actionId,
        stepTitle: spec.toolName,
        status: 'awaiting-approval',
        timestamp: ts(5),
        detail: spec.operationSummary,
      },
      approvalRequest: {
        eventId: `demo-${spec.scenario}-evt-5`,
        sessionId: spec.sessionId,
        actionId: spec.actionId,
        toolName: spec.toolName,
        riskLevel: spec.riskLevel,
        message: spec.operationSummary,
        operationSummary: spec.operationSummary,
        affectedResource: spec.affectedResource,
        workflowId,
        stepId: spec.actionId,
        correlationId,
      },
    },
  ];

  const completionEvent: SessionStreamMessage | undefined = spec.completionText
    ? {
        eventId: `demo-${spec.scenario}-evt-6`,
        sequence: 6,
        event: {
          type: 'assistant',
          id: `demo-${spec.scenario}-evt-6`,
          segmentId: `demo-${spec.scenario}-assistant-seg`,
          isFinal: true,
          revision: 1,
          timestamp: ts(6),
          speaker: 'Co-Pilot',
          text: spec.completionText,
        },
      }
    : undefined;

  return {
    scenario: spec.scenario,
    label: spec.label,
    description: spec.description,
    sessionId: spec.sessionId,
    sessionTitle: spec.sessionTitle,
    createdAt: spec.createdAt,
    baseTimestampMs,
    actionId: spec.actionId,
    toolName: spec.toolName,
    riskLevel: spec.riskLevel,
    operationSummary: spec.operationSummary,
    affectedResource: spec.affectedResource,
    correlationId,
    inputText: spec.inputText,
    summaryText: spec.summaryText,
    ...(spec.approvalTimeoutDelayMs !== undefined
      ? { approvalTimeoutDelayMs: spec.approvalTimeoutDelayMs }
      : {}),
    executionDelayMs: spec.executionDelayMs,
    outcomes: spec.outcomes,
    eventDelaysMs: spec.eventDelaysMs,
    events,
    ...(completionEvent ? { completionEvent } : {}),
  };
}

const DEMO_SCENARIOS: Readonly<Record<DemoScenario, DemoScenarioDefinition>> = {
  completion: buildScenarioDefinition({
    scenario: 'completion',
    label: 'Completion',
    description:
      'Transcript, plan, approval, Approve, execution, and success. Simulated, not real backend enforcement.',
    sessionId: 'demo-session-completion',
    sessionTitle: 'Document summary — completion demo',
    createdAt: '2026-12-06T10:00:00.000Z',
    actionId: 'demo-action-completion-001',
    toolName: 'save_note',
    riskLevel: 'B',
    operationSummary: 'Save generated summary to workspace notes',
    affectedResource: 'workspace/summary-note.md',
    inputText: 'Summarize the Q4 planning document and save a note.',
    interimText: 'Summarize the Q4 planning document',
    summaryText:
      'Mock summary: Q4 priorities cover onboarding speed, accessibility audit, and reliability.',
    planStepTitle: 'Prepare summary note',
    planDetail: 'Draft structured summary ready for approval.',
    executionDelayMs: 1500,
    outcomes: ['transcript', 'plan', 'approval', 'approve', 'execution', 'success'],
    completionText: 'Summary note completed in demo mode. Simulated, not real backend enforcement.',
    eventDelaysMs: [60, 120, 120, 140, 1500],
  }),
  rejection: buildScenarioDefinition({
    scenario: 'rejection',
    label: 'Rejection',
    description:
      'Transcript, plan, approval, Reject -> "Rejected. No action was taken." with zero execution calls. Simulated, not real backend enforcement.',
    sessionId: 'demo-session-rejection',
    sessionTitle: 'Archived cleanup — rejection demo',
    createdAt: '2026-12-06T10:05:00.000Z',
    actionId: 'demo-action-rejection-001',
    toolName: 'delete_archived_notes',
    riskLevel: 'C',
    operationSummary: 'Delete archived workspace notes',
    affectedResource: 'workspace/archived-notes',
    inputText: 'Review archived notes and prepare cleanup.',
    interimText: 'Review archived notes',
    summaryText: 'Found 3 archived notes eligible for removal after explicit approval.',
    planStepTitle: 'Propose cleanup step',
    planDetail: 'Propose removing archived notes pending explicit decision.',
    executionDelayMs: 0,
    outcomes: ['transcript', 'plan', 'approval', 'reject', 'rejected'],
    eventDelaysMs: [60, 120, 120, 140, 1500],
  }),
  'timeout-recovery': buildScenarioDefinition({
    scenario: 'timeout-recovery',
    label: 'Timeout recovery',
    description:
      'The first approval attempt times out; explicit Retry with the same request key succeeds. Simulated, not real backend enforcement.',
    sessionId: 'demo-session-timeout-recovery',
    sessionTitle: 'Risk summary — timeout recovery demo',
    createdAt: '2026-12-06T10:10:00.000Z',
    actionId: 'demo-action-timeout-001',
    toolName: 'save_note',
    riskLevel: 'B',
    operationSummary: 'Save risk summary after retry recovery',
    affectedResource: 'workspace/risk-summary.md',
    inputText: 'Summarize project risks and save a recovery note.',
    interimText: 'Summarize project risks',
    summaryText:
      'Mock summary after retry: dependency freeze, SSE replay test coverage, and release sign-off.',
    planStepTitle: 'Prepare recovery summary note',
    planDetail: 'Summary note prepared after explicit retry.',
    // MOCK-ONLY ASSUMPTION: confirm with backend; the first approval timeout uses this fixed delay.
    approvalTimeoutDelayMs: 180,
    executionDelayMs: 1500,
    outcomes: [
      'transcript',
      'plan',
      'approval',
      'approve',
      'timeout',
      'retry',
      'execution',
      'success',
    ],
    completionText:
      'Recovery summary note completed in demo mode after retry. Simulated, not real backend enforcement.',
    eventDelaysMs: [60, 120, 120, 140, 1500],
  }),
};

export function getDemoScenarioDefinition(scenario: DemoScenario): DemoScenarioDefinition {
  return DEMO_SCENARIOS[scenario];
}

/**
 * Local mock implementation. Its session lifecycle is in memory; transcript fixtures
 * remain separate from the backend-mock event stream.
 */
export class MockApiClient implements ApiClient {
  private readonly scenario: MockApiScenario;
  private readonly responses: MockApiClientResponses;
  private readonly sessions = new Map<string, Session>();
  private readonly createId: () => string;
  private readonly traceMockExecutions: boolean;
  private pipelineTimeoutOnFirstAttempt: boolean;
  protected approvalTimeoutEnabled: boolean;
  private demoScenario: DemoScenario;
  private scenarioDefinition: DemoScenarioDefinition;
  private readonly usesCustomCreateId: boolean;
  protected readonly mockApprovals = new Map<
    string,
    Readonly<{ sessionId: string; status: 'pending' | 'rejected' | 'completed' }>
  >();
  protected readonly executedActionIds = new Set<string>();
  // MOCK-ONLY ASSUMPTION: confirm with backend; mock approval idempotency results are cached in memory.
  protected readonly approvalResponsesByKey = new Map<string, ApprovalDecisionResponse>();
  private mockExecutorCallCount = 0;
  private readonly mockExecutorCalls: MockExecutorCall[] = [];
  protected hasTimedOutJourneyRequest = false;
  protected hasTimedOutApprovalAttempt = false;
  private transientErrorReturned = false;
  private lifecycleTick = 0;
  private generatedCounter = 0;

  constructor(options: MockApiClientOptions = {}) {
    this.scenario = options.scenario ?? 'success';
    this.traceMockExecutions = options.traceMockExecutions ?? false;
    this.demoScenario = normalizeDemoScenario(options.journeyOutcome ?? options.demoScenario);
    this.pipelineTimeoutOnFirstAttempt = options.journeyOutcome === 'timeout';
    this.approvalTimeoutEnabled =
      options.journeyOutcome !== 'timeout' && this.demoScenario === 'timeout-recovery';
    this.scenarioDefinition = DEMO_SCENARIOS[this.demoScenario];
    this.usesCustomCreateId = Boolean(options.createId);
    this.createId =
      options.createId ??
      (() => {
        this.generatedCounter += 1;
        let candidate =
          this.generatedCounter === 1
            ? this.scenarioDefinition.sessionId
            : `${this.scenarioDefinition.sessionId}-${this.generatedCounter}`;
        while (this.sessions.has(candidate)) {
          this.generatedCounter += 1;
          candidate = `${this.scenarioDefinition.sessionId}-${this.generatedCounter}`;
        }
        return candidate;
      });
    const sampleSession = createSession(
      'session-001',
      'Product design review',
      new Date(DEFAULT_DEMO_CREATED_AT),
    );
    this.sessions.set(sampleSession.id, sampleSession);
    this.responses = options.responses ?? {
      session: sampleSession,
      health: { status: 'healthy' },
    };
  }

  async createSession(
    request: SessionCreationRequest,
    _options?: ApiRequestOptions,
  ): Promise<SessionMutationResponse> {
    void _options;
    this.raiseConfiguredError();
    const title = request.title.trim();
    if (!title) {
      throw createMockHttpError(400, 'INVALID_REQUEST', 'Enter a title before creating a session.');
    }

    const session = createSession(
      this.createId(),
      title,
      new Date(this.scenarioDefinition.baseTimestampMs),
    );
    this.sessions.set(session.id, session);
    return session;
  }

  async startSession(
    request: SessionRetrievalRequest,
    _options?: ApiRequestOptions,
  ): Promise<SessionMutationResponse> {
    void _options;
    this.raiseConfiguredError();
    const session = this.requireSession(request.session_id);
    if (session.status !== 'ready') {
      throw createMockHttpError(409, 'INVALID_SESSION_STATE', 'Only a ready session can start.');
    }

    this.lifecycleTick += 1;
    const updatedSession = startSession(
      session,
      new Date(this.scenarioDefinition.baseTimestampMs + this.lifecycleTick * 1000),
    );
    this.sessions.set(session.id, updatedSession);
    return updatedSession;
  }

  async endSession(
    request: SessionRetrievalRequest,
    _options?: ApiRequestOptions,
  ): Promise<SessionMutationResponse> {
    void _options;
    this.raiseConfiguredError();
    const session = this.requireSession(request.session_id);
    if (session.status !== 'active') {
      throw createMockHttpError(409, 'INVALID_SESSION_STATE', 'Only an active session can end.');
    }

    this.lifecycleTick += 1;
    const updatedSession = endSession(
      session,
      new Date(this.scenarioDefinition.baseTimestampMs + this.lifecycleTick * 1000),
    );
    this.sessions.set(session.id, updatedSession);
    return updatedSession;
  }

  async getSession(
    request: SessionRetrievalRequest,
    _options?: ApiRequestOptions,
  ): Promise<SessionRetrievalResponse> {
    void _options;
    this.raiseConfiguredError(request);
    return this.responses.session;
  }

  subscribeToSessionEvents(
    request: SessionRetrievalRequest,
    handlers: SessionEventStreamHandlers,
  ): () => void {
    void request;
    handlers.onStatusChange?.('connected');
    return () => handlers.onStatusChange?.('disconnected');
  }

  async healthCheck(): Promise<HealthCheckResponse> {
    this.raiseConfiguredError();
    return this.responses.health;
  }

  async runPipeline(
    request: SessionRetrievalRequest & PipelineRunRequest,
    _options?: ApiRequestOptions,
  ): Promise<PipelineRunResponse> {
    void _options;
    this.raiseConfiguredError({ session_id: request.session_id });
    const session = this.requireSession(request.session_id);
    if (session.status !== 'active') {
      throw createMockHttpError(
        409,
        'INVALID_SESSION_STATE',
        'Start the session before running a workflow.',
      );
    }

    if (this.pipelineTimeoutOnFirstAttempt && !this.hasTimedOutJourneyRequest) {
      this.hasTimedOutJourneyRequest = true;
      await new Promise<void>((resolve) => setTimeout(resolve, 180));
      throw createMockTimeoutError();
    }

    const actionId =
      this.usesCustomCreateId || session.id !== this.scenarioDefinition.sessionId
        ? `mock-action-${session.id}`
        : this.scenarioDefinition.actionId;
    this.mockApprovals.set(actionId, { sessionId: session.id, status: 'pending' });
    const transcript = request.input_text?.trim() || this.scenarioDefinition.inputText;
    const summary = this.scenarioDefinition.summaryText;

    // MOCK-ONLY ASSUMPTION: confirm with backend
    return {
      session_id: session.id,
      status: 'waiting_approval',
      correlation_id: `mock-correlation-${session.id}`,
      request_id: `mock-request-${session.id}`,
      transcript,
      ai_response: summary,
      workflow: {
        approval_required: true,
        action_id: actionId,
        outcome: this.demoScenario,
      },
      steps: [
        { module: 'audio', status: 'succeeded', output: { source: 'mock' } },
        { module: 'transcription', status: 'succeeded', output: { transcript } },
        { module: 'reasoning', status: 'succeeded', output: { summary } },
        {
          module: 'workflow',
          status: 'awaiting_approval',
          output: { approval_required: true, action_id: actionId },
        },
      ],
      total_latency_ms: 0,
    };
  }

  async submitApprovalDecision(
    request: ApprovalDecisionRequest,
    options?: ApiRequestOptions,
  ): Promise<ApprovalDecisionResponse> {
    const idempotencyKey = options?.idempotencyKey;
    if (idempotencyKey) {
      const existing = this.approvalResponsesByKey.get(idempotencyKey);
      if (existing && existing.action_id === request.action_id) {
        return existing;
      }
    }

    const approval = this.mockApprovals.get(request.action_id);
    if (!approval || (request.session_id && request.session_id !== approval.sessionId)) {
      throw createMockHttpError(404, 'APPROVAL_NOT_FOUND', 'Mock approval was not found.');
    }

    if (approval.status === 'rejected') {
      if (request.approved) {
        throw createMockHttpError(
          409,
          'APPROVAL_ALREADY_REJECTED',
          'A rejected mock approval cannot be approved.',
        );
      }
      const rejectedResponse: ApprovalDecisionResponse = {
        action_id: request.action_id,
        status: 'rejected_by_user',
        message:
          'Rejected. No action was taken. Simulated, not real backend enforcement; local rejection does not prove backend safety.',
      };
      if (idempotencyKey) this.approvalResponsesByKey.set(idempotencyKey, rejectedResponse);
      return rejectedResponse;
    }

    if (approval.status === 'completed' || this.executedActionIds.has(request.action_id)) {
      if (!request.approved) {
        throw createMockHttpError(
          409,
          'APPROVAL_ALREADY_COMPLETED',
          'The mock approval has already completed.',
        );
      }
      const completedResponse: ApprovalDecisionResponse = {
        action_id: request.action_id,
        status: 'simulated_completed',
        message:
          'Mock summary ready. No note was persisted. Simulated, not real backend enforcement.',
      };
      if (idempotencyKey) this.approvalResponsesByKey.set(idempotencyKey, completedResponse);
      return completedResponse;
    }

    // Guard: Reject (approved === false) and rejection scenarios must never call the
    // action-execution function in MockApiClient or any other client; return rejection only.
    if (!request.approved || this.demoScenario === 'rejection') {
      this.mockApprovals.set(request.action_id, {
        sessionId: approval.sessionId,
        status: 'rejected',
      });
      // MOCK-ONLY ASSUMPTION: confirm with backend
      const rejectedResponse: ApprovalDecisionResponse = {
        action_id: request.action_id,
        status: 'rejected_by_user',
        message:
          'Rejected. No action was taken. Simulated, not real backend enforcement; local rejection does not prove backend safety.',
      };
      if (idempotencyKey) this.approvalResponsesByKey.set(idempotencyKey, rejectedResponse);
      return rejectedResponse;
    }

    if (this.approvalTimeoutEnabled) {
      await this.waitForMockApprovalTimeoutRetry(request.approved);
    }

    // Execution runs at most once per approved action, after passing the rejection guard above.
    const executedResponse = await this.executeMockAction(
      request.action_id,
      approval.sessionId,
      idempotencyKey,
    );
    if (idempotencyKey) this.approvalResponsesByKey.set(idempotencyKey, executedResponse);
    return executedResponse;
  }

  setDemoScenario(scenario: DemoScenario): void {
    this.demoScenario = scenario;
    this.scenarioDefinition = DEMO_SCENARIOS[scenario];
    this.pipelineTimeoutOnFirstAttempt = false;
    this.approvalTimeoutEnabled = scenario === 'timeout-recovery';
    this.hasTimedOutJourneyRequest = false;
    this.hasTimedOutApprovalAttempt = false;
    this.mockApprovals.clear();
    this.executedActionIds.clear();
    this.approvalResponsesByKey.clear();
    this.mockExecutorCallCount = 0;
    this.mockExecutorCalls.length = 0;
    this.lifecycleTick = 0;
    this.generatedCounter = 0;
    this.prepareDemoScenarioApproval();
  }

  getExecutionCount(): number {
    return this.mockExecutorCallCount;
  }

  getExecutionCalls(): readonly MockExecutorCall[] {
    return [...this.mockExecutorCalls];
  }

  getDemoScenario(): DemoScenario {
    return this.demoScenario;
  }

  protected getScenarioDefinition(): DemoScenarioDefinition {
    return this.scenarioDefinition;
  }

  protected async waitForMockApprovalTimeoutRetry(approved: boolean): Promise<void> {
    if (!approved || !this.approvalTimeoutEnabled) return;
    const delayMs = this.scenarioDefinition.approvalTimeoutDelayMs;
    if (delayMs === undefined) return;

    const firstAttempt = !this.hasTimedOutApprovalAttempt;
    this.hasTimedOutApprovalAttempt = true;
    await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    if (firstAttempt) throw createMockTimeoutError();
  }

  protected getMockActionId(sessionId: string): string {
    return this.usesCustomCreateId || sessionId !== this.scenarioDefinition.sessionId
      ? `mock-action-${sessionId}`
      : this.scenarioDefinition.actionId;
  }

  /** Synchronously seeds the deterministic scenario session and pending approval for demo playback. */
  prepareDemoScenarioApproval(): void {
    const scenarioSession = createSession(
      this.scenarioDefinition.sessionId,
      this.scenarioDefinition.sessionTitle,
      new Date(this.scenarioDefinition.createdAt),
    );
    const activeScenarioSession = startSession(
      scenarioSession,
      new Date(this.scenarioDefinition.baseTimestampMs + 1000),
    );
    this.sessions.set(activeScenarioSession.id, activeScenarioSession);
    this.mockApprovals.set(this.scenarioDefinition.actionId, {
      sessionId: activeScenarioSession.id,
      status: 'pending',
    });
  }

  protected async executeMockAction(
    actionId: string,
    sessionId: string,
    idempotencyKey?: IdempotencyKey,
  ): Promise<ApprovalDecisionResponse> {
    const executionCall: MockExecutorCall = {
      callCount: this.mockExecutorCallCount + 1,
      actionId,
      sessionId,
      idempotencyKey: idempotencyKey ?? null,
    };

    if (this.traceMockExecutions && import.meta.env.DEV) {
      let traceResponse: Response;
      try {
        traceResponse = await globalThis.fetch('/__test__/mock-executions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(executionCall),
        });
      } catch (error) {
        throw new ApiClientError(
          'network',
          undefined,
          undefined,
          'Trace unavailable: the mock execution could not be recorded. The action was not marked complete.',
          error,
        );
      }
      if (!traceResponse.ok) {
        throw new ApiClientError(
          'http',
          traceResponse.status,
          undefined,
          `Trace unavailable: the mock execution could not be recorded (HTTP ${traceResponse.status}). The action was not marked complete.`,
        );
      }
    }

    this.mockExecutorCallCount += 1;
    this.mockExecutorCalls.push(executionCall);

    const completionResponse: ApprovalDecisionResponse = {
      action_id: actionId,
      status: 'simulated_completed',
      message:
        'Mock summary ready. No note was persisted. Simulated, not real backend enforcement.',
    };
    if (this.executedActionIds.has(actionId)) {
      return completionResponse;
    }
    this.executedActionIds.add(actionId);
    this.mockApprovals.set(actionId, {
      sessionId,
      status: 'completed',
    });
    // MOCK-ONLY ASSUMPTION: confirm with backend
    return completionResponse;
  }

  protected requireSession(sessionId: string): Session {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw createMockHttpError(404, 'SESSION_NOT_FOUND', `Session '${sessionId}' not found.`);
    }
    return session;
  }

  protected emitSessionEvent(sessionId: string, event: SessionStreamEvent): void {
    void sessionId;
    void event;
  }

  protected getStoredSession(sessionId: string): Session | undefined {
    return this.sessions.get(sessionId);
  }

  protected storeSession(session: Session): void {
    this.sessions.set(session.id, session);
  }

  protected raiseConfiguredError(request?: SessionRetrievalRequest): void {
    if (this.scenario === 'transient-error' && !this.transientErrorReturned) {
      this.transientErrorReturned = true;
      throw createMockHttpError(500, 'TEMPORARY_SERVER_ERROR', 'Temporary mock server failure.');
    }
    if (this.scenario === 'session-not-found' && request) {
      throw createMockHttpError(
        404,
        'SESSION_NOT_FOUND',
        `Session '${request.session_id}' not found.`,
      );
    }
    if (this.scenario === 'server-error') {
      throw createMockHttpError(500, 'INTERNAL_SERVER_ERROR', 'The mock server failed.');
    }
    if (this.scenario === 'network-failure') {
      throw createMockNetworkError();
    }
  }
}

type BackendMockStreamRun = {
  eventIndex: number;
  timer: ReturnType<typeof setTimeout> | null;
  completed: boolean;
  reconnectSimulated: boolean;
};

/**
 * In-memory backend mock. It exercises lifecycle and SSE-shaped event behavior
 * without making network requests.
 */
export class BackendMockApiClient extends MockApiClient {
  private readonly eventListeners = new Map<string, Set<SessionEventStreamHandlers>>();
  private readonly streamRuns = new Map<string, BackendMockStreamRun>();
  private readonly pendingPipelineStreams = new Map<
    string,
    { actionId: string; transcript: string }
  >();
  private readonly executionTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private nextEventId = 1;
  private readonly nextSequenceBySession = new Map<string, number>();
  private readonly streamDelayMs = 180;
  private readonly simulateDisconnectReplay: boolean;
  private readonly deferStreamUntilPipeline: boolean;
  private readonly fastDemoDelays: boolean;
  private explicitDemoScenario: DemoScenario | null;

  constructor(options: BackendMockApiClientOptions = {}) {
    super(options);
    this.simulateDisconnectReplay = options.simulateDisconnectReplay ?? false;
    this.deferStreamUntilPipeline = options.deferStreamUntilPipeline ?? false;
    this.fastDemoDelays = options.fastDemoDelays ?? import.meta.env.MODE === 'test';
    this.explicitDemoScenario = options.demoScenario ?? null;
    this.storeSession(
      startSession(
        createSession('session-demo', 'Product design review', new Date(DEFAULT_DEMO_CREATED_AT)),
        new Date(DEFAULT_DEMO_EPOCH_MS + 1000),
      ),
    );
  }

  override setDemoScenario(scenario: DemoScenario): void {
    for (const sessionId of this.streamRuns.keys()) {
      this.stopDemoStream(sessionId);
    }
    for (const timer of this.executionTimers.values()) {
      clearTimeout(timer);
    }
    this.executionTimers.clear();
    this.pendingPipelineStreams.clear();
    this.nextSequenceBySession.clear();
    this.explicitDemoScenario = scenario;
    super.setDemoScenario(scenario);
  }

  override async startSession(
    request: SessionRetrievalRequest,
    options?: ApiRequestOptions,
  ): Promise<SessionMutationResponse> {
    const session = await super.startSession(request, options);
    if (!this.deferStreamUntilPipeline) {
      this.startDemoStream(session.id, session.title);
    }
    return session;
  }

  override async endSession(
    request: SessionRetrievalRequest,
    options?: ApiRequestOptions,
  ): Promise<SessionMutationResponse> {
    const session = await super.endSession(request, options);
    this.publishLifecycleEvent(session.id, `Session "${session.title}" ended.`);
    this.stopDemoStream(session.id);
    return session;
  }

  override async getSession(
    request: SessionRetrievalRequest,
    _options?: ApiRequestOptions,
  ): Promise<SessionRetrievalResponse> {
    void _options;
    this.raiseConfiguredError(request);
    const session = this.getStoredSession(request.session_id);
    if (!session) {
      throw createMockHttpError(
        404,
        'SESSION_NOT_FOUND',
        `Session '${request.session_id}' not found.`,
      );
    }
    return session;
  }

  override async runPipeline(
    request: SessionRetrievalRequest & PipelineRunRequest,
    options?: ApiRequestOptions,
  ): Promise<PipelineRunResponse> {
    const response = await super.runPipeline(request, options);
    const definition = this.getScenarioDefinition();
    const actionId = String(response.workflow.action_id);
    if (this.eventListeners.get(request.session_id)?.size) {
      this.emitScenarioEventsForSession(
        request.session_id,
        actionId,
        definition,
        response.transcript,
      );
    } else {
      this.pendingPipelineStreams.set(request.session_id, {
        actionId,
        transcript: response.transcript,
      });
    }
    return response;
  }

  override async submitApprovalDecision(
    request: ApprovalDecisionRequest,
    options?: ApiRequestOptions,
  ): Promise<ApprovalDecisionResponse> {
    const idempotencyKey = options?.idempotencyKey;
    if (idempotencyKey) {
      const existing = this.approvalResponsesByKey.get(idempotencyKey);
      if (existing && existing.action_id === request.action_id) {
        return existing;
      }
    }

    const approval = this.mockApprovals.get(request.action_id);
    const listeners = approval ? this.eventListeners.get(approval.sessionId) : undefined;
    const isRejected = !request.approved || this.getDemoScenario() === 'rejection';

    if (
      !listeners?.size ||
      !approval ||
      isRejected ||
      approval.status !== 'pending' ||
      this.executionTimers.has(request.action_id) ||
      this.executedActionIds.has(request.action_id)
    ) {
      if (approval && !isRejected && this.executionTimers.has(request.action_id)) {
        const inFlightResponse: ApprovalDecisionResponse = {
          action_id: request.action_id,
          status: 'approved_and_executed',
          tool_status: 'executed',
          session_id: request.session_id,
          workflow_id: `demo-${this.getDemoScenario()}-wf`,
          step_id: request.action_id,
          correlation_id: `demo-${this.getDemoScenario()}-correlation`,
          message: 'Approval decision recorded. Simulated, not real backend enforcement.',
        };
        if (idempotencyKey) this.approvalResponsesByKey.set(idempotencyKey, inFlightResponse);
        return inFlightResponse;
      }
      const baseResponse = await super.submitApprovalDecision(request, options);
      if (listeners?.size && approval && isRejected) {
        const def = this.getScenarioDefinition();
        this.emitSessionEvent(approval.sessionId, {
          type: 'workflow',
          id: `demo-${def.scenario}-rejected-${request.action_id}`,
          workflowId: `demo-${def.scenario}-wf`,
          stepId: request.action_id,
          stepTitle: def.toolName,
          status: 'rejected',
          timestamp: new Date(def.baseTimestampMs + 6000).toISOString(),
          detail: 'Rejected. No action was taken.',
        });
      }
      const response = this.withBackendApprovalOutcome(request, baseResponse);
      if (idempotencyKey) this.approvalResponsesByKey.set(idempotencyKey, response);
      return response;
    }

    if (this.approvalTimeoutEnabled) {
      await this.waitForMockApprovalTimeoutRetry(request.approved);
    }

    const definition = this.getScenarioDefinition();
    const executionStartTime = new Date(definition.baseTimestampMs + 6000).toISOString();
    const executionCompleteTime = new Date(definition.baseTimestampMs + 7000).toISOString();
    this.emitSessionEvent(approval.sessionId, {
      type: 'workflow',
      id: `demo-${definition.scenario}-approved-${request.action_id}`,
      workflowId: `demo-${definition.scenario}-wf`,
      stepId: request.action_id,
      stepTitle: definition.toolName,
      status: 'succeeded',
      timestamp: executionStartTime,
      detail: 'Approval decision recorded.',
    });
    const emitExecutionStart = () => {
      if (!this.eventListeners.get(approval.sessionId)?.size) return;
      this.emitSessionEvent(approval.sessionId, {
        type: 'workflow',
        id: `demo-${definition.scenario}-exec-start-${request.action_id}`,
        workflowId: `demo-${definition.scenario}-wf`,
        stepId: 'tool-execution',
        stepTitle: `${definition.toolName} execution`,
        status: 'running',
        timestamp: executionStartTime,
        detail: 'Executing the approved action…',
      });
    };

    const startOffsetMs = this.fastDemoDelays ? 0 : 350;
    const completionOffsetMs = startOffsetMs + (this.fastDemoDelays ? 120 : definition.executionDelayMs);
    if (startOffsetMs === 0) {
      emitExecutionStart();
    } else {
      setTimeout(emitExecutionStart, startOffsetMs);
    }

    let execResult: ApprovalDecisionResponse;
    try {
      execResult = await this.executeMockAction(
        request.action_id,
        approval.sessionId,
        idempotencyKey,
      );
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Trace unavailable: mock execution trace failed.';
      this.emitSessionEvent(approval.sessionId, {
        type: 'workflow',
        id: `demo-${definition.scenario}-exec-failed-${request.action_id}`,
        workflowId: `demo-${definition.scenario}-wf`,
        stepId: 'tool-execution',
        stepTitle: `${definition.toolName} execution`,
        status: 'failed',
        timestamp: executionStartTime,
        detail: errorMessage,
      });
      throw error;
    }
    const timer = setTimeout(() => {
      this.executionTimers.delete(request.action_id);
      if (!this.eventListeners.get(approval.sessionId)?.size) return;
      this.emitSessionEvent(approval.sessionId, {
        type: 'workflow',
        id: `demo-${definition.scenario}-exec-done-${request.action_id}`,
        workflowId: `demo-${definition.scenario}-wf`,
        stepId: 'tool-execution',
        stepTitle: `${definition.toolName} execution`,
        status: 'succeeded',
        timestamp: executionCompleteTime,
        detail: execResult.message,
      });
      if (definition.completionEvent) {
        this.deliverStreamMessage(
          approval.sessionId,
          this.createStreamMessage(approval.sessionId, definition.completionEvent.event),
        );
      }
    }, completionOffsetMs);
    this.executionTimers.set(request.action_id, timer);

    const approvedResponse: ApprovalDecisionResponse = {
      action_id: request.action_id,
      status: 'approved_and_executed',
      tool_status: 'executed',
      session_id: request.session_id,
      workflow_id: `demo-${this.getDemoScenario()}-wf`,
      step_id: request.action_id,
      correlation_id: `demo-${this.getDemoScenario()}-correlation`,
      message: 'Approval decision recorded. Simulated, not real backend enforcement.',
    };
    if (idempotencyKey) this.approvalResponsesByKey.set(idempotencyKey, approvedResponse);
    return approvedResponse;
  }

  private withBackendApprovalOutcome(
    request: ApprovalDecisionRequest,
    response: ApprovalDecisionResponse,
  ): ApprovalDecisionResponse {
    const definition = this.getScenarioDefinition();
    const rejected = response.status.includes('reject');
    return {
      ...response,
      status: rejected ? 'rejected_by_user' : 'approved_and_executed',
      tool_status: rejected ? 'cancelled' : 'executed',
      session_id: request.session_id,
      workflow_id: `demo-${definition.scenario}-wf`,
      step_id: request.action_id,
      correlation_id: `demo-${definition.scenario}-correlation`,
    };
  }

  override subscribeToSessionEvents(
    request: SessionRetrievalRequest,
    handlers: SessionEventStreamHandlers,
  ): () => void {
    const listeners = this.eventListeners.get(request.session_id) ?? new Set();
    listeners.add(handlers);
    this.eventListeners.set(request.session_id, listeners);
    handlers.onStatusChange?.('connected');
    const pendingPipeline = this.pendingPipelineStreams.get(request.session_id);
    if (pendingPipeline) {
      this.pendingPipelineStreams.delete(request.session_id);
      this.emitScenarioEventsForSession(
        request.session_id,
        pendingPipeline.actionId,
        this.getScenarioDefinition(),
        pendingPipeline.transcript,
      );
    } else if (!this.deferStreamUntilPipeline) {
      this.startDemoStream(request.session_id, this.getStoredSession(request.session_id)?.title);
    }
    return () => {
      listeners.delete(handlers);
      if (listeners.size === 0) {
        this.eventListeners.delete(request.session_id);
        this.pauseDemoStream(request.session_id);
      }
      handlers.onStatusChange?.('disconnected');
    };
  }

  private emitScenarioEventsForSession(
    sessionId: string,
    actionId: string,
    definition: DemoScenarioDefinition,
    transcript: string,
  ): void {
    this.stopDemoStream(sessionId);
    const run: BackendMockStreamRun = {
      eventIndex: 0,
      timer: null,
      completed: false,
      reconnectSimulated: false,
    };
    this.streamRuns.set(sessionId, run);

    const emitNextScenarioEvent = () => {
      if (run.eventIndex >= definition.events.length) {
        run.timer = null;
        run.completed = true;
        return;
      }
      const template = definition.events[run.eventIndex];
      run.eventIndex += 1;
      const event =
        template.event.type === 'workflow' && template.approvalRequest
          ? {
              ...template.event,
              stepId: actionId,
            }
          : template.event.type === 'user' && template.event.isFinal
            ? {
                ...template.event,
                text: transcript,
              }
          : template.event;
      const approvalRequest = template.approvalRequest
        ? {
            ...template.approvalRequest,
            sessionId,
            actionId,
          }
        : undefined;
      const msg: SessionStreamMessage = {
        ...this.createStreamMessage(sessionId, event),
        eventId: `${template.eventId}-${sessionId}`,
        ...(template.relatedEvents ? { relatedEvents: template.relatedEvents } : {}),
        ...(approvalRequest ? { approvalRequest } : {}),
      };
      this.deliverStreamMessage(sessionId, msg);
      if (run.eventIndex < definition.events.length && this.eventListeners.get(sessionId)?.size) {
        const rawDelay = definition.eventDelaysMs[run.eventIndex] ?? this.streamDelayMs;
        const delay = this.fastDemoDelays && rawDelay > 200 ? 140 : rawDelay;
        run.timer = setTimeout(emitNextScenarioEvent, delay);
      } else {
        run.timer = null;
        run.completed = run.eventIndex >= definition.events.length;
      }
    };

    const initialDelay = definition.eventDelaysMs[0] ?? this.streamDelayMs;
    run.timer = setTimeout(emitNextScenarioEvent, initialDelay);
  }

  protected override emitSessionEvent(sessionId: string, event: SessionStreamEvent): void {
    this.deliverStreamMessage(sessionId, this.createStreamMessage(sessionId, event));
  }

  private createStreamMessage(sessionId: string, event: SessionStreamEvent): SessionStreamMessage {
    const sequence = (this.nextSequenceBySession.get(sessionId) ?? 0) + 1;
    this.nextSequenceBySession.set(sessionId, sequence);
    return { eventId: event.id, sequence, event };
  }

  private deliverStreamMessage(sessionId: string, message: SessionStreamMessage): void {
    const listeners = this.eventListeners.get(sessionId);
    if (!listeners?.size) return;
    listeners.forEach((handlers) => handlers.onEvent(message));
  }

  private startDemoStream(sessionId: string, title?: string): void {
    let run = this.streamRuns.get(sessionId);
    if (!run) {
      run = { eventIndex: 0, timer: null, completed: false, reconnectSimulated: false };
      this.streamRuns.set(sessionId, run);
    }
    if (run.timer || run.completed) return;

    const streamStartedAt = DEFAULT_DEMO_EPOCH_MS;
    if (this.explicitDemoScenario) {
      const definition = getDemoScenarioDefinition(this.explicitDemoScenario);
      const emitScenarioNext = () => {
        if (!run || run.eventIndex >= definition.events.length) {
          if (run) {
            run.timer = null;
            run.completed = true;
          }
          return;
        }
        const message = definition.events[run.eventIndex];
        run.eventIndex += 1;
        this.deliverStreamMessage(sessionId, message);
        if (run.eventIndex < definition.events.length && this.eventListeners.has(sessionId)) {
          const rawDelay = definition.eventDelaysMs[run.eventIndex] ?? this.streamDelayMs;
          const delay = this.fastDemoDelays && rawDelay > 200 ? 140 : rawDelay;
          run.timer = setTimeout(emitScenarioNext, delay);
        } else {
          run.timer = null;
          run.completed = run.eventIndex >= definition.events.length;
        }
      };
      if (this.eventListeners.has(sessionId)) emitScenarioNext();
      return;
    }

    const sessionTitle = title?.trim() || 'Product design review';
    const userSegmentId = `backend-mock-${sessionId}-user`;
    const assistantSegmentId = `backend-mock-${sessionId}-assistant`;
    const workflowId = `backend-mock-${sessionId}-workflow`;
    const events: SessionStreamEvent[] = [
      this.createTranscriptEvent(sessionId, 'system', `Session "${sessionTitle}" started.`, 1),
      this.createTranscriptEvent(
        sessionId,
        'user',
        'Help me plan a focused product design review.',
        1,
        { segmentId: userSegmentId, isFinal: false, confidence: 0.72 },
      ),
      this.createTranscriptEvent(
        sessionId,
        'user',
        'Help me plan a focused product design review.',
        2,
        { segmentId: userSegmentId, isFinal: true, confidence: 0.96 },
      ),
      this.createWorkflowEvent(
        workflowId,
        'understand-request',
        'Understand request',
        'running',
        'Identifying the meeting goal and constraints.',
      ),
      this.createWorkflowEvent(
        workflowId,
        'understand-request',
        'Understand request',
        'succeeded',
        'Goal and constraints are clear.',
      ),
      this.createWorkflowEvent(
        workflowId,
        'draft-agenda',
        'Draft agenda',
        'running',
        'Organizing the discussion into focused sections.',
      ),
      this.createTranscriptEvent(
        sessionId,
        'assistant',
        'I’ll shape a 45-minute agenda around the key decisions and clear owners.',
        1,
        { segmentId: assistantSegmentId, isFinal: false },
      ),
      this.createTranscriptEvent(
        sessionId,
        'assistant',
        'I’ll shape a 45-minute agenda around the key decisions and clear owners.',
        2,
        { segmentId: assistantSegmentId, isFinal: true, confidence: 0.91 },
      ),
      this.createWorkflowEvent(
        workflowId,
        'draft-agenda',
        'Draft agenda',
        'succeeded',
        'A focused agenda is ready.',
      ),
      this.createWorkflowEvent(
        workflowId,
        'review-plan',
        'Review plan',
        'running',
        'Checking the plan for timing and actionable next steps.',
      ),
      this.createTranscriptEvent(
        sessionId,
        'assistant',
        'The plan leaves time for decisions, follow-ups, and assigning owners.',
        1,
        { segmentId: `${assistantSegmentId}-summary`, isFinal: true, confidence: 0.94 },
      ),
      this.createWorkflowEvent(
        workflowId,
        'review-plan',
        'Review plan',
        'succeeded',
        'Timing and next steps have been checked.',
      ),
      this.createTranscriptEvent(
        sessionId,
        'system',
        'Workflow complete. Agenda ready to review.',
        1,
      ),
    ];

    const emitNext = () => {
      if (!run || run.eventIndex >= events.length) {
        if (run) {
          run.timer = null;
          run.completed = true;
        }
        return;
      }

      const event = events[run.eventIndex];
      run.eventIndex += 1;
      this.emitSessionEvent(sessionId, {
        ...event,
        timestamp: new Date(streamStartedAt + (run.eventIndex - 1) * 1000).toISOString(),
      });
      if (this.simulateDisconnectReplay && !run.reconnectSimulated && run.eventIndex === 3) {
        run.reconnectSimulated = true;
        const replayIndex = run.eventIndex;
        const replayEvent = events[replayIndex];
        run.eventIndex += 1;
        const replayMessage = this.createStreamMessage(sessionId, {
          ...replayEvent,
          timestamp: new Date(streamStartedAt + replayIndex * 1000).toISOString(),
        });
        this.simulateDisconnectReplayOnce(sessionId, run, replayMessage, emitNext);
        return;
      }
      if (run.eventIndex < events.length && this.eventListeners.has(sessionId)) {
        run.timer = setTimeout(emitNext, this.streamDelayMs);
      } else {
        run.timer = null;
        run.completed = run.eventIndex >= events.length;
      }
    };

    if (this.eventListeners.has(sessionId)) emitNext();
  }

  private simulateDisconnectReplayOnce(
    sessionId: string,
    run: BackendMockStreamRun,
    replayMessage: SessionStreamMessage,
    resumeStream: () => void,
  ): void {
    this.eventListeners
      .get(sessionId)
      ?.forEach((handlers) => handlers.onStatusChange?.('disconnected'));
    run.timer = setTimeout(() => {
      run.timer = null;
      const reconnectingListeners = this.eventListeners.get(sessionId);
      if (!reconnectingListeners?.size) return;
      reconnectingListeners.forEach((handlers) => handlers.onStatusChange?.('reconnecting'));
      run.timer = setTimeout(() => {
        run.timer = null;
        const connectedListeners = this.eventListeners.get(sessionId);
        if (!connectedListeners?.size) return;
        connectedListeners.forEach((handlers) => handlers.onStatusChange?.('connected'));
        this.deliverStreamMessage(sessionId, replayMessage);
        run.timer = setTimeout(resumeStream, this.streamDelayMs);
      }, this.streamDelayMs);
    }, this.streamDelayMs);
  }

  private pauseDemoStream(sessionId: string): void {
    const run = this.streamRuns.get(sessionId);
    if (run?.timer) {
      clearTimeout(run.timer);
      run.timer = null;
    }
  }

  private stopDemoStream(sessionId: string): void {
    this.pauseDemoStream(sessionId);
    this.streamRuns.delete(sessionId);
  }

  private createTranscriptEvent(
    sessionId: string,
    type: TranscriptEvent['type'],
    text: string,
    revision: number,
    options: Readonly<{
      segmentId?: string;
      isFinal?: boolean;
      confidence?: number;
    }> = {},
  ): TranscriptEvent {
    const id = this.nextEventId++;
    const segmentId = options.segmentId ?? `backend-mock-${sessionId}-segment-${id}`;
    const shared = {
      id: `backend-mock-event-${id}`,
      segmentId,
      isFinal: options.isFinal ?? true,
      revision,
      timestamp: new Date(DEFAULT_DEMO_EPOCH_MS + id * 1000).toISOString(),
      text,
      ...(options.confidence !== undefined ? { confidence: options.confidence } : {}),
    };
    if (type === 'user') return { ...shared, type, speaker: 'You' };
    if (type === 'assistant') return { ...shared, type, speaker: 'Co-Pilot' };
    return { ...shared, type, speaker: 'System' };
  }

  private createWorkflowEvent(
    workflowId: string,
    stepId: string,
    stepTitle: string,
    status: Extract<SessionStreamEvent, { type: 'workflow' }>['status'],
    detail: string,
  ): SessionStreamEvent {
    const id = this.nextEventId++;
    return {
      type: 'workflow',
      id: `backend-mock-event-${id}`,
      workflowId,
      stepId,
      stepTitle,
      status,
      timestamp: new Date(DEFAULT_DEMO_EPOCH_MS + id * 1000).toISOString(),
      detail,
    };
  }

  private publishLifecycleEvent(sessionId: string, text: string): void {
    this.emitSessionEvent(sessionId, this.createTranscriptEvent(sessionId, 'system', text, 1));
  }
}

function createMockHttpError(status: number, code: string, message: string): ApiClientError {
  const payload: ApiErrorPayload = {
    error: {
      code,
      message,
      message_safe_for_user: message,
      retryable: status >= 500,
      correlation_id: `mock-correlation-${status}`,
      request_id: `mock-request-${status}`,
      details_redacted: {},
    },
  };
  return new ApiClientError('http', status, payload);
}

function createMockNetworkError(): ApiClientError {
  return new ApiClientError('network', undefined, undefined, 'Mock network failure.');
}

function createMockTimeoutError(): ApiClientError {
  return new ApiClientError(
    'timeout',
    undefined,
    undefined,
    'Mock request timed out. No response was received.',
  );
}
function sessionRoute(template: string, sessionId: string): string {
  return template.replace('{session_id}', encodeURIComponent(sessionId));
}

function parseSessionResponse(payload: unknown, status: number): SessionMutationResponse {
  // MOCK-ONLY ASSUMPTION: confirm with backend (live backend returns BackendSessionResponse; Session branch supports mock fixtures)
  if (isSession(payload)) return payload;
  if (isBackendSessionResponse(payload)) return toLocalSession(payload);
  throw new ApiClientError(
    'invalid-response',
    status,
    payload,
    'API returned an invalid session response.',
  );
}

function parseSessionRetrievalResponse(payload: unknown, status: number): SessionRetrievalResponse {
  return parseSessionResponse(payload, status);
}

function isHealthCheckResponse(value: unknown): value is HealthCheckResponse {
  return isRecord(value) && typeof value.status === 'string';
}

function isPipelineRunResponse(value: unknown): value is PipelineRunResponse {
  return (
    isRecord(value) &&
    typeof value.session_id === 'string' &&
    typeof value.status === 'string' &&
    (typeof value.correlation_id === 'string' || value.correlation_id === null) &&
    (typeof value.request_id === 'string' || value.request_id === null) &&
    typeof value.transcript === 'string' &&
    typeof value.ai_response === 'string' &&
    isRecord(value.workflow) &&
    Array.isArray(value.steps) &&
    value.steps.every(
      (step) =>
        isRecord(step) &&
        typeof step.module === 'string' &&
        typeof step.status === 'string' &&
        isRecord(step.output),
    ) &&
    typeof value.total_latency_ms === 'number' &&
    Number.isFinite(value.total_latency_ms)
  );
}

function parsePipelineRunResponse(payload: unknown, status: number): PipelineRunResponse {
  if (!isPipelineRunResponse(payload)) {
    throw new ApiClientError(
      'invalid-response',
      status,
      payload,
      'API returned an invalid pipeline response.',
    );
  }
  return payload;
}

function isApprovalDecisionResponse(value: unknown): value is ApprovalDecisionResponse {
  return (
    isRecord(value) &&
    typeof value.action_id === 'string' &&
    typeof value.status === 'string' &&
    typeof value.message === 'string' &&
    (value.result === undefined || value.result === null || isRecord(value.result)) &&
    (value.tool_status === undefined || typeof value.tool_status === 'string') &&
    (value.session_id === undefined || typeof value.session_id === 'string') &&
    (value.workflow_id === undefined || typeof value.workflow_id === 'string') &&
    (value.step_id === undefined || typeof value.step_id === 'string') &&
    (value.correlation_id === undefined ||
      value.correlation_id === null ||
      typeof value.correlation_id === 'string')
  );
}

function parseApprovalDecisionResponse(payload: unknown, status: number): ApprovalDecisionResponse {
  if (!isApprovalDecisionResponse(payload)) {
    throw new ApiClientError(
      'invalid-response',
      status,
      payload,
      'API returned an invalid approval decision response.',
    );
  }
  return payload;
}

function parseHealthCheckResponse(payload: unknown, status: number): HealthCheckResponse {
  if (!isHealthCheckResponse(payload)) {
    throw new ApiClientError(
      'invalid-response',
      status,
      payload,
      'API returned an invalid health response.',
    );
  }
  return payload;
}

/**
 * HTTP/SSE implementation for the versioned backend API.
 * The event endpoint uses SSE with replay from the last acknowledged message.
 */
export class HttpApiClient implements ApiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly eventSourceFactory: ((url: string) => EventSource) | undefined;
  private readonly requestTimeoutMs: number | undefined;
  private readonly acknowledgedCursors = new Map<string, { eventId: string; sequence: number }>();

  constructor(options: HttpApiClientOptions = {}) {
    this.baseUrl = options.baseUrl?.replace(/\/+$/, '') ?? '';
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.eventSourceFactory = options.eventSourceFactory;
    this.requestTimeoutMs = options.requestTimeoutMs;
  }

  async createSession(
    request: SessionCreationRequest,
    options?: ApiRequestOptions,
  ): Promise<SessionMutationResponse> {
    const body: BackendSessionCreationRequest = { metadata: { title: request.title.trim() } };
    const payload = await requestJson(
      this.fetchImpl,
      this.baseUrl,
      API_ROUTES.sessions,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(options?.idempotencyKey ? { 'X-Idempotency-Key': options.idempotencyKey } : {}),
        },
        body: JSON.stringify(body),
      },
      this.requestTimeoutMs,
    );
    return parseSessionResponse(payload.body, payload.status);
  }

  async startSession(
    request: SessionRetrievalRequest,
    options?: ApiRequestOptions,
  ): Promise<SessionMutationResponse> {
    const payload = await requestJson(
      this.fetchImpl,
      this.baseUrl,
      sessionRoute(API_ROUTES.sessionStart, request.session_id),
      {
        method: 'POST',
        ...(options?.idempotencyKey
          ? { headers: { 'X-Idempotency-Key': options.idempotencyKey } }
          : {}),
      },
      this.requestTimeoutMs,
    );
    return parseSessionResponse(payload.body, payload.status);
  }

  async endSession(
    request: SessionRetrievalRequest,
    options?: ApiRequestOptions,
  ): Promise<SessionMutationResponse> {
    const payload = await requestJson(
      this.fetchImpl,
      this.baseUrl,
      sessionRoute(API_ROUTES.sessionEnd, request.session_id),
      {
        method: 'POST',
        ...(options?.idempotencyKey
          ? { headers: { 'X-Idempotency-Key': options.idempotencyKey } }
          : {}),
      },
      this.requestTimeoutMs,
    );
    return parseSessionResponse(payload.body, payload.status);
  }

  async getSession(
    request: SessionRetrievalRequest,
    options?: ApiRequestOptions,
  ): Promise<SessionRetrievalResponse> {
    // The read route has no idempotency header; keep the shared option for mock-client parity.
    void options;
    const path = sessionRoute(API_ROUTES.session, request.session_id);
    const response = await requestJson(
      this.fetchImpl,
      this.baseUrl,
      path,
      {},
      this.requestTimeoutMs,
    );
    return parseSessionRetrievalResponse(response.body, response.status);
  }

  async runPipeline(
    request: SessionRetrievalRequest & PipelineRunRequest,
    options?: ApiRequestOptions,
  ): Promise<PipelineRunResponse> {
    // The backend pipeline route does not define a request idempotency header.
    void options;
    const { session_id: sessionId, ...body } = request;
    const response = await requestJson(
      this.fetchImpl,
      this.baseUrl,
      sessionRoute(API_ROUTES.sessionPipeline, sessionId),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      this.requestTimeoutMs,
    );
    return parsePipelineRunResponse(response.body, response.status);
  }

  async submitApprovalDecision(
    request: ApprovalDecisionRequest,
    options?: ApiRequestOptions,
  ): Promise<ApprovalDecisionResponse> {
    // The backend deduplicates decisions by action and decision, not a request key.
    void options;
    const response = await requestJson(
      this.fetchImpl,
      this.baseUrl,
      API_ROUTES.approvalDecision,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(request),
      },
      this.requestTimeoutMs,
    );
    return parseApprovalDecisionResponse(response.body, response.status);
  }

  subscribeToSessionEvents(
    request: SessionRetrievalRequest,
    handlers: SessionEventStreamHandlers,
  ): () => void {
    const streamPath = `${this.baseUrl}${sessionRoute(API_ROUTES.sessionEvents, request.session_id)}`;
    const eventSourceFactory = this.eventSourceFactory;
    const acknowledgedCursors = this.acknowledgedCursors;
    const appliedEventIds = new Set<string>();
    const appliedEventIdOrder: string[] = [];
    const pendingEvents = new Map<number, SessionStreamMessage>();
    const sessionId = request.session_id;
    let eventSource: EventSource | null = null;
    let streamEventHandler: ((event: Event) => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryAttempt = 0;
    let cursor = this.acknowledgedCursors.get(sessionId) ?? null;
    let closed = false;

    function reportError(error: ApiClientError): void {
      if (!closed) handlers.onError?.(error);
    }

    function closeEventSource(): void {
      if (!eventSource) return;
      const current = eventSource;
      eventSource = null;
      current.onopen = null;
      current.onerror = null;
      if (streamEventHandler) current.removeEventListener('session_event', streamEventHandler);
      streamEventHandler = null;
      current.close();
    }

    function streamUrl(): string {
      if (!cursor) return streamPath;
      const cursorParams = new URLSearchParams({ from_seq: String(cursor.sequence + 1) });
      return `${streamPath}?${cursorParams.toString()}`;
    }

    function applyInSequence(): void {
      let nextMessage = pendingEvents.get((cursor?.sequence ?? 0) + 1);
      while (nextMessage) {
        pendingEvents.delete(nextMessage.sequence);
        if (!appliedEventIds.has(nextMessage.eventId)) {
          try {
            handlers.onEvent(nextMessage);
          } catch (error) {
            reportError(
              new ApiClientError(
                'invalid-response',
                undefined,
                nextMessage,
                'Could not apply a session stream event.',
                error,
              ),
            );
            pendingEvents.set(nextMessage.sequence, nextMessage);
            closeEventSource();
            scheduleReconnect();
            return;
          }
          appliedEventIds.add(nextMessage.eventId);
          appliedEventIdOrder.push(nextMessage.eventId);
          if (appliedEventIdOrder.length > maxRememberedStreamEventIds) {
            const oldestEventId = appliedEventIdOrder.shift();
            if (oldestEventId !== undefined) appliedEventIds.delete(oldestEventId);
          }
        }
        cursor = { eventId: nextMessage.eventId, sequence: nextMessage.sequence };
        acknowledgedCursors.set(sessionId, cursor);
        retryAttempt = 0;
        nextMessage = pendingEvents.get((cursor?.sequence ?? 0) + 1);
      }
    }

    function scheduleReconnect(): void {
      if (closed || retryTimer) return;
      if (retryAttempt >= maxReconnectAttempts) {
        handlers.onStatusChange?.('failed');
        reportError(
          new ApiClientError(
            'network',
            undefined,
            undefined,
            `Session event stream failed after ${maxReconnectAttempts} reconnect attempts. Choose Reconnect to try again.`,
          ),
        );
        return;
      }
      handlers.onStatusChange?.('reconnecting');
      const retryDelay = Math.min(250 * 2 ** retryAttempt, 8000);
      retryAttempt += 1;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect(true);
      }, retryDelay);
    }

    function connect(isRetry = false): void {
      if (closed) return;
      if (!isRetry) handlers.onStatusChange?.('connecting');

      try {
        if (eventSourceFactory) {
          eventSource = eventSourceFactory(streamUrl());
        } else if (typeof EventSource !== 'undefined') {
          eventSource = new EventSource(streamUrl());
        } else {
          throw new Error('EventSource is not available in this environment.');
        }
      } catch (error) {
        reportError(
          new ApiClientError(
            'network',
            undefined,
            undefined,
            error instanceof Error ? error.message : 'Could not open the session event stream.',
            error,
          ),
        );
        scheduleReconnect();
        return;
      }

      const source = eventSource;
      source.onopen = () => {
        if (closed || eventSource !== source) return;
        handlers.onStatusChange?.('connected');
      };
      streamEventHandler = (event: Event) => {
        if (closed || eventSource !== source) return;
        const message = event as MessageEvent<string>;
        let payload: unknown;
        try {
          payload = JSON.parse(message.data);
        } catch (error) {
          reportError(
            new ApiClientError(
              'invalid-response',
              undefined,
              message.data,
              'Event stream returned invalid JSON.',
              error,
            ),
          );
          return;
        }

        if (!isBackendSessionEvent(payload) || payload.session_id !== sessionId) {
          reportError(
            new ApiClientError(
              'invalid-response',
              undefined,
              payload,
              'Event stream returned an invalid backend event or session ID.',
            ),
          );
          return;
        }
        if (message.lastEventId && message.lastEventId !== String(payload.seq)) {
          reportError(
            new ApiClientError(
              'invalid-response',
              undefined,
              payload,
              'SSE event ID did not match the backend event sequence.',
            ),
          );
          return;
        }
        const normalizedMessage = toSessionStreamMessage(payload);
        if (normalizedMessage.sequence <= (cursor?.sequence ?? 0)) return;

        const queuedMessage = pendingEvents.get(normalizedMessage.sequence);
        if (queuedMessage && queuedMessage.eventId !== normalizedMessage.eventId) {
          reportError(
            new ApiClientError(
              'invalid-response',
              undefined,
              normalizedMessage,
              `Conflicting session events used sequence ${normalizedMessage.sequence}.`,
            ),
          );
          return;
        }
        pendingEvents.set(normalizedMessage.sequence, normalizedMessage);
        if (normalizedMessage.sequence > (cursor?.sequence ?? 0) + 1) {
          closeEventSource();
          reportError(
            new ApiClientError(
              'network',
              undefined,
              normalizedMessage,
              `Session event stream has a sequence gap; replay requested after sequence ${cursor?.sequence ?? 0}.`,
            ),
          );
          scheduleReconnect();
          return;
        }
        applyInSequence();
      };
      source.addEventListener('session_event', streamEventHandler);
      source.onerror = (error) => {
        if (closed || eventSource !== source) return;
        closeEventSource();
        reportError(
          new ApiClientError(
            'network',
            undefined,
            undefined,
            `Session event stream disconnected; replay will resume after sequence ${cursor?.sequence ?? 0}.`,
            error,
          ),
        );
        scheduleReconnect();
      };
    }

    connect();
    return () => {
      if (closed) return;
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      closeEventSource();
      pendingEvents.clear();
      handlers.onStatusChange?.('disconnected');
    };
  }

  async healthCheck(): Promise<HealthCheckResponse> {
    const response = await requestJson(
      this.fetchImpl,
      this.baseUrl,
      API_ROUTES.health,
      {},
      this.requestTimeoutMs,
    );
    return parseHealthCheckResponse(response.body, response.status);
  }
}

type JsonResponse = Readonly<{ body: unknown; status: number }>;

function isTimeoutError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  );
}

async function requestJson(
  fetchImpl: typeof fetch,
  baseUrl: string,
  path: string,
  init: RequestInit = {},
  timeoutMs?: number,
): Promise<JsonResponse> {
  const controller =
    timeoutMs !== undefined && timeoutMs > 0 && !init.signal ? new AbortController() : null;
  const timeoutId = controller !== null ? setTimeout(() => controller.abort(), timeoutMs) : null;

  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}${path}`, {
      method: 'GET',
      ...init,
      signal: init.signal ?? controller?.signal,
      headers: { Accept: 'application/json', ...init.headers },
    });
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new ApiClientError(
        'timeout',
        undefined,
        undefined,
        'Request timed out. No response was received.',
        error,
      );
    }
    throw new ApiClientError(
      'network',
      undefined,
      undefined,
      error instanceof Error ? error.message : 'Network request failed.',
      error,
    );
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new ApiClientError(
      'invalid-response',
      response.status,
      undefined,
      `API returned an invalid JSON response for status ${response.status}.`,
      error,
    );
  }

  if (!response.ok) {
    throw new ApiClientError('http', response.status, payload);
  }

  return { body: payload, status: response.status };
}

export function createHttpApiClient(options: HttpApiClientOptions = {}): ApiClient {
  return new HttpApiClient(options);
}

export function createApiClient(configuration: ApiClientConfiguration): ApiClient {
  if (configuration.mode === 'demo') {
    const shouldStreamImmediately =
      Boolean(configuration.streamEvents) || Boolean(configuration.simulateDisconnectReplay);
    return new BackendMockApiClient({
      scenario: configuration.scenario,
      demoScenario: configuration.demoScenario,
      simulateDisconnectReplay: configuration.simulateDisconnectReplay,
      deferStreamUntilPipeline: configuration.deferStreamUntilPipeline ?? !shouldStreamImmediately,
      traceMockExecutions: configuration.traceMockExecutions,
    });
  }
  // Guard: Live mode must always construct HttpApiClient and never fall back to mock clients.
  return new HttpApiClient({ baseUrl: configuration.baseUrl });
}
