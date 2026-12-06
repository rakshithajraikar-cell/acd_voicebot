import {
  API_ROUTES,
  type ApprovalDecisionRequest,
  type ApprovalDecisionResponse,
  type ApiErrorPayload,
  type BackendSessionCreationRequest,
  type BackendSessionEvent,
  type BackendSessionResponse,
  type HealthCheckResponse,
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

/**
 * Typed boundary for backend session, event, pipeline, approval-decision, and health routes.
 */
export interface ApiClient {
  createSession(request: SessionCreationRequest): Promise<SessionMutationResponse>;
  startSession(request: SessionRetrievalRequest): Promise<SessionMutationResponse>;
  endSession(request: SessionRetrievalRequest): Promise<SessionMutationResponse>;
  getSession(request: SessionRetrievalRequest): Promise<SessionRetrievalResponse>;
  subscribeToSessionEvents(
    request: SessionRetrievalRequest,
    handlers: SessionEventStreamHandlers,
  ): () => void;
  runPipeline?(request: SessionRetrievalRequest & PipelineRunRequest): Promise<PipelineRunResponse>;
  /** Transports the published decision schema; it does not prove workflow or executor effects. */
  submitApprovalDecision?(request: ApprovalDecisionRequest): Promise<ApprovalDecisionResponse>;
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

export type MockJourneyOutcome = 'completion' | 'rejection' | 'timeout';

export type MockApiClientOptions = Readonly<{
  scenario?: MockApiScenario;
  journeyOutcome?: MockJourneyOutcome;
  responses?: MockApiClientResponses;
  createId?: () => string;
}>;

export type BackendMockApiClientOptions = MockApiClientOptions &
  Readonly<{ simulateDisconnectReplay?: boolean }>;

export type HttpApiClientOptions = Readonly<{
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  eventSourceFactory?: (url: string) => EventSource;
}>;

export type ApiClientConfiguration =
  | Readonly<{ mode: 'mock'; scenario?: MockApiScenario }>
  | Readonly<{ mode: 'backend-mock'; simulateDisconnectReplay?: boolean }>
  | Readonly<{ mode: 'live'; baseUrl?: string }>;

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
): Extract<SessionStreamEvent, { type: 'workflow' }> {
  return {
    type: 'workflow',
    id: source.event_id,
    workflowId: `backend-pipeline-${source.session_id}`,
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
  if (eventType === 'tool_approval_required') {
    const riskLevel = textFrom('risk_level');
    const reason = textFrom('message');
    const actionId = textFrom('action_id').trim();
    const toolName = textFrom('tool_name').trim();
    const approvalRequest =
      payload.approval_required === true && actionId && toolName
        ? {
            eventId,
            sessionId: source.session_id,
            actionId,
            toolName,
            riskLevel: riskLevel.trim() || 'Unspecified',
            message: reason,
          }
        : undefined;
    return message(
      toBackendWorkflowEvent(
        source,
        actionId || 'approval',
        toolName || 'Tool approval',
        'awaiting-approval',
        [riskLevel ? `Risk level ${riskLevel}.` : '', reason].filter(Boolean).join(' '),
      ),
      undefined,
      approvalRequest,
    );
  }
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
  if (eventType.startsWith('session_')) {
    const state = textFrom('to_state') || eventType.slice('session_'.length);
    return message(transcript('system', `Backend session ${state}.`));
  }

  return message(transcript('system', `Backend event: ${eventType.split('_').join(' ')}.`));
}

export class ApiClientError extends Error {
  constructor(
    public readonly kind: 'http' | 'network' | 'timeout' | 'invalid-response',
    public readonly status: number | undefined,
    public readonly payload: unknown,
    message?: string,
    public readonly cause?: unknown,
  ) {
    const errorMessage = isApiErrorPayload(payload)
      ? (payload.error.message_safe_for_user ?? payload.error.message ?? 'The API request failed.')
      : `API request failed with status ${status}.`;
    super(message ?? errorMessage);
    this.name = 'ApiClientError';
  }

  get apiError(): ApiErrorPayload | undefined {
    return isApiErrorPayload(this.payload) ? this.payload : undefined;
  }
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
  private readonly journeyOutcome: MockJourneyOutcome;
  private readonly mockApprovals = new Map<
    string,
    Readonly<{ sessionId: string; status: 'pending' | 'rejected' | 'completed' }>
  >();
  private hasTimedOutJourneyRequest = false;
  private transientErrorReturned = false;

  constructor(options: MockApiClientOptions = {}) {
    this.scenario = options.scenario ?? 'success';
    this.journeyOutcome = options.journeyOutcome ?? 'completion';
    this.createId = options.createId ?? (() => globalThis.crypto.randomUUID());
    const sampleSession = createSession(
      'session-001',
      'Product design review',
      new Date('2026-10-30T10:42:00.000Z'),
    );
    this.sessions.set(sampleSession.id, sampleSession);
    this.responses = options.responses ?? {
      session: sampleSession,
      health: { status: 'healthy' },
    };
  }

  async createSession(request: SessionCreationRequest): Promise<SessionMutationResponse> {
    this.raiseConfiguredError();
    const title = request.title.trim();
    if (!title) {
      throw createMockHttpError(400, 'INVALID_REQUEST', 'Enter a title before creating a session.');
    }

    const session = createSession(this.createId(), title);
    this.sessions.set(session.id, session);
    return session;
  }

  async startSession(request: SessionRetrievalRequest): Promise<SessionMutationResponse> {
    this.raiseConfiguredError();
    const session = this.requireSession(request.session_id);
    if (session.status !== 'ready') {
      throw createMockHttpError(409, 'INVALID_SESSION_STATE', 'Only a ready session can start.');
    }

    const updatedSession = startSession(session);
    this.sessions.set(session.id, updatedSession);
    return updatedSession;
  }

  async endSession(request: SessionRetrievalRequest): Promise<SessionMutationResponse> {
    this.raiseConfiguredError();
    const session = this.requireSession(request.session_id);
    if (session.status !== 'active') {
      throw createMockHttpError(409, 'INVALID_SESSION_STATE', 'Only an active session can end.');
    }

    const updatedSession = endSession(session);
    this.sessions.set(session.id, updatedSession);
    return updatedSession;
  }

  async getSession(request: SessionRetrievalRequest): Promise<SessionRetrievalResponse> {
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
  ): Promise<PipelineRunResponse> {
    this.raiseConfiguredError({ session_id: request.session_id });
    const session = this.requireSession(request.session_id);
    if (session.status !== 'active') {
      throw createMockHttpError(
        409,
        'INVALID_SESSION_STATE',
        'Start the session before running a workflow.',
      );
    }

    if (this.journeyOutcome === 'timeout' && !this.hasTimedOutJourneyRequest) {
      this.hasTimedOutJourneyRequest = true;
      throw createMockTimeoutError();
    }

    const actionId = `mock-action-${session.id}`;
    this.mockApprovals.set(actionId, { sessionId: session.id, status: 'pending' });
    const transcript = request.input_text?.trim() || 'Summarize the selected document.';
    const summary =
      'Mock summary: the document outlines the project goals, key milestones, and next steps.';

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
        outcome: this.journeyOutcome,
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
  ): Promise<ApprovalDecisionResponse> {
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
      return {
        action_id: request.action_id,
        status: 'rejected_by_user',
        message:
          'Rejected, no action taken. No tool was executed; simulated, not real backend enforcement.',
      };
    }

    if (approval.status === 'completed') {
      if (!request.approved) {
        throw createMockHttpError(
          409,
          'APPROVAL_ALREADY_COMPLETED',
          'The mock approval has already completed.',
        );
      }
      return {
        action_id: request.action_id,
        status: 'simulated_completed',
        message:
          'Mock summary ready. No note was persisted; simulated, not real backend enforcement.',
      };
    }

    if (!request.approved || this.journeyOutcome === 'rejection') {
      this.mockApprovals.set(request.action_id, {
        sessionId: approval.sessionId,
        status: 'rejected',
      });
      return {
        action_id: request.action_id,
        status: 'rejected_by_user',
        message:
          'Rejected, no action taken. No tool was executed; simulated, not real backend enforcement.',
      };
    }

    this.mockApprovals.set(request.action_id, {
      sessionId: approval.sessionId,
      status: 'completed',
    });
    return {
      action_id: request.action_id,
      status: 'simulated_completed',
      message:
        'Mock summary ready. No note was persisted; simulated, not real backend enforcement.',
    };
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

  private raiseConfiguredError(request?: SessionRetrievalRequest): void {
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
  private nextEventId = 1;
  private readonly nextSequenceBySession = new Map<string, number>();
  private readonly streamDelayMs = 180;
  private readonly simulateDisconnectReplay: boolean;

  constructor(options: BackendMockApiClientOptions = {}) {
    super(options);
    this.simulateDisconnectReplay = options.simulateDisconnectReplay ?? false;
    this.storeSession(startSession(createSession('session-demo', 'Product design review')));
  }

  override async startSession(request: SessionRetrievalRequest): Promise<SessionMutationResponse> {
    const session = await super.startSession(request);
    this.startDemoStream(session.id, session.title);
    return session;
  }

  override async endSession(request: SessionRetrievalRequest): Promise<SessionMutationResponse> {
    const session = await super.endSession(request);
    this.publishLifecycleEvent(session.id, `Session "${session.title}" ended.`);
    this.stopDemoStream(session.id);
    return session;
  }

  override async getSession(request: SessionRetrievalRequest): Promise<SessionRetrievalResponse> {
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

  override subscribeToSessionEvents(
    request: SessionRetrievalRequest,
    handlers: SessionEventStreamHandlers,
  ): () => void {
    const listeners = this.eventListeners.get(request.session_id) ?? new Set();
    listeners.add(handlers);
    this.eventListeners.set(request.session_id, listeners);
    handlers.onStatusChange?.('connected');
    this.startDemoStream(request.session_id, this.getStoredSession(request.session_id)?.title);
    return () => {
      listeners.delete(handlers);
      if (listeners.size === 0) {
        this.eventListeners.delete(request.session_id);
        this.pauseDemoStream(request.session_id);
      }
      handlers.onStatusChange?.('disconnected');
    };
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

    const streamStartedAt = Date.now();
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
      timestamp: new Date().toISOString(),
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
      timestamp: new Date().toISOString(),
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
    typeof value.message === 'string'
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
  private readonly acknowledgedCursors = new Map<string, { eventId: string; sequence: number }>();

  constructor(options: HttpApiClientOptions = {}) {
    this.baseUrl = options.baseUrl?.replace(/\/+$/, '') ?? '';
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.eventSourceFactory = options.eventSourceFactory;
  }

  async createSession(request: SessionCreationRequest): Promise<SessionMutationResponse> {
    const body: BackendSessionCreationRequest = { metadata: { title: request.title.trim() } };
    const payload = await requestJson(this.fetchImpl, this.baseUrl, API_ROUTES.sessions, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return parseSessionResponse(payload.body, payload.status);
  }

  async startSession(request: SessionRetrievalRequest): Promise<SessionMutationResponse> {
    const payload = await requestJson(
      this.fetchImpl,
      this.baseUrl,
      sessionRoute(API_ROUTES.sessionStart, request.session_id),
      { method: 'POST' },
    );
    return parseSessionResponse(payload.body, payload.status);
  }

  async endSession(request: SessionRetrievalRequest): Promise<SessionMutationResponse> {
    const payload = await requestJson(
      this.fetchImpl,
      this.baseUrl,
      sessionRoute(API_ROUTES.sessionEnd, request.session_id),
      { method: 'POST' },
    );
    return parseSessionResponse(payload.body, payload.status);
  }

  async getSession(request: SessionRetrievalRequest): Promise<SessionRetrievalResponse> {
    const path = sessionRoute(API_ROUTES.session, request.session_id);
    const response = await requestJson(this.fetchImpl, this.baseUrl, path);
    return parseSessionRetrievalResponse(response.body, response.status);
  }

  async runPipeline(
    request: SessionRetrievalRequest & PipelineRunRequest,
  ): Promise<PipelineRunResponse> {
    const { session_id: sessionId, ...body } = request;
    const response = await requestJson(
      this.fetchImpl,
      this.baseUrl,
      sessionRoute(API_ROUTES.sessionPipeline, sessionId),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
    return parsePipelineRunResponse(response.body, response.status);
  }

  async submitApprovalDecision(
    request: ApprovalDecisionRequest,
  ): Promise<ApprovalDecisionResponse> {
    const response = await requestJson(this.fetchImpl, this.baseUrl, API_ROUTES.approvalDecision, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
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
    const response = await requestJson(this.fetchImpl, this.baseUrl, API_ROUTES.health);
    return parseHealthCheckResponse(response.body, response.status);
  }
}

type JsonResponse = Readonly<{ body: unknown; status: number }>;

async function requestJson(
  fetchImpl: typeof fetch,
  baseUrl: string,
  path: string,
  init: RequestInit = {},
): Promise<JsonResponse> {
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}${path}`, {
      method: 'GET',
      ...init,
      headers: { Accept: 'application/json', ...init.headers },
    });
  } catch (error) {
    throw new ApiClientError(
      'network',
      undefined,
      undefined,
      error instanceof Error ? error.message : 'Network request failed.',
      error,
    );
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
  if (configuration.mode === 'mock') {
    return new MockApiClient({ scenario: configuration.scenario });
  }
  if (configuration.mode === 'backend-mock') {
    return new BackendMockApiClient({
      simulateDisconnectReplay: configuration.simulateDisconnectReplay,
    });
  }
  return new HttpApiClient({ baseUrl: configuration.baseUrl });
}
