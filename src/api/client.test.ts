import { describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  BackendMockApiClient,
  HttpApiClient,
  MockApiClient,
  createApiClient,
  type ApiClient,
} from './client';
import { resolveApiClientConfiguration } from './configuredClient';
import { createSession as createSessionModel } from '../models/session';
import type { SessionStreamMessage } from '../types';

function createBackendSessionResponse(
  id: string,
  state: 'created' | 'active' | 'stopping' = 'created',
  title = `API session ${id}`,
) {
  const timestamp = '2026-11-21T10:00:00.000Z';
  return {
    session_id: id,
    state,
    user_id: null,
    created_at: timestamp,
    updated_at: timestamp,
    expires_at: '2026-11-22T10:00:00.000Z',
    metadata: { title },
    event_count: 0,
    is_terminal: state === 'stopping',
    command_idempotent: true,
  };
}

function createTestEventSource() {
  const listeners = new Map<string, EventListener>();
  const source = {
    onopen: null as ((event: Event) => void) | null,
    onerror: null as ((event: Event) => void) | null,
    addEventListener: vi.fn((type: string, listener: EventListener) => {
      listeners.set(type, listener);
    }),
    removeEventListener: vi.fn((type: string) => {
      listeners.delete(type);
    }),
    close: vi.fn(),
    emit(type: string, data: string, lastEventId = '') {
      listeners.get(type)?.(new MessageEvent(type, { data, lastEventId }));
    },
  };
  return source as unknown as EventSource & typeof source;
}

type TestEventSource = ReturnType<typeof createTestEventSource>;

function backendEvent(sessionId: string, sequence: number, eventId: string, text: string) {
  return {
    event_id: eventId,
    seq: sequence,
    session_id: sessionId,
    event_type: 'transcription_completed',
    payload: { transcript: text },
    timestamp: `2026-11-21T10:00:${String(sequence).padStart(2, '0')}.000Z`,
  };
}

describe('API clients', () => {
  it('exposes the typed session lifecycle, event stream, retrieval, and health methods', () => {
    expect(Object.getOwnPropertyNames(MockApiClient.prototype)).toEqual(
      expect.arrayContaining([
        'createSession',
        'endSession',
        'getSession',
        'healthCheck',
        'startSession',
        'subscribeToSessionEvents',
      ]),
    );
    expect(Object.getOwnPropertyNames(HttpApiClient.prototype)).toEqual(
      expect.arrayContaining([
        'createSession',
        'endSession',
        'getSession',
        'healthCheck',
        'startSession',
        'subscribeToSessionEvents',
        'runPipeline',
        'submitApprovalDecision',
      ]),
    );
  });

  it('implements the same typed boundary for injected mock responses', async () => {
    const responses = {
      session: createSessionModel('session-mock', 'Mock session response'),
      health: { status: 'mock-healthy' },
    };
    const client: ApiClient = new MockApiClient({ responses });

    await expect(client.getSession({ session_id: 'session-001' })).resolves.toEqual(
      responses.session,
    );
    await expect(client.healthCheck()).resolves.toEqual(responses.health);
  });

  it('defaults to a predictable valid session and healthy mock response', async () => {
    const client = createApiClient(resolveApiClientConfiguration({}));

    await expect(client.getSession({ session_id: 'session-001' })).resolves.toMatchObject({
      id: 'session-001',
      title: 'Product design review',
      status: 'ready',
    });
    await expect(client.healthCheck()).resolves.toEqual({ status: 'healthy' });
  });

  it('provides explicit mock 404, 500, and network failure cases', async () => {
    const notFound = new MockApiClient({ scenario: 'session-not-found' });
    await expect(notFound.getSession({ session_id: 'missing' })).rejects.toMatchObject({
      kind: 'http',
      status: 404,
      apiError: {
        error: {
          code: 'SESSION_NOT_FOUND',
          message: "Session 'missing' not found.",
        },
      },
    });

    await expect(notFound.healthCheck()).resolves.toEqual({ status: 'healthy' });

    const serverError = new MockApiClient({ scenario: 'server-error' });
    await expect(serverError.getSession({ session_id: 'session-001' })).rejects.toMatchObject({
      kind: 'http',
      status: 500,
    });
    await expect(serverError.healthCheck()).rejects.toMatchObject({
      kind: 'http',
      status: 500,
    });

    const networkFailure = new MockApiClient({ scenario: 'network-failure' });
    await expect(networkFailure.getSession({ session_id: 'session-001' })).rejects.toMatchObject({
      kind: 'network',
      status: undefined,
      message: 'Mock network failure.',
    });
    await expect(networkFailure.healthCheck()).rejects.toMatchObject({
      kind: 'network',
      status: undefined,
    });
  });

  it('recovers after one configured transient mock server error', async () => {
    const client = new MockApiClient({ scenario: 'transient-error' });

    await expect(client.getSession({ session_id: 'session-001' })).rejects.toMatchObject({
      kind: 'http',
      status: 500,
      message: 'Temporary mock server failure.',
    });
    await expect(client.getSession({ session_id: 'session-001' })).resolves.toMatchObject({
      id: 'session-001',
      status: 'ready',
    });
    await expect(client.healthCheck()).resolves.toEqual({ status: 'healthy' });
  });

  it('returns the normal-completion outcome through the mock approval flow', async () => {
    const client = new MockApiClient({
      journeyOutcome: 'completion',
      createId: () => 'journey-completion-session',
    });
    const session = await client.createSession({ title: 'Document summary' });
    await client.startSession({ session_id: session.id });

    const pipeline = await client.runPipeline!({
      session_id: session.id,
      input_text: 'Summarize the selected document and save the summary as a note.',
    });
    expect(pipeline.status).toBe('waiting_approval');
    expect(pipeline.workflow).toMatchObject({
      approval_required: true,
      action_id: 'mock-action-journey-completion-session',
    });

    const decision = await client.submitApprovalDecision!({
      session_id: session.id,
      action_id: 'mock-action-journey-completion-session',
      approved: true,
    });
    expect(decision).toMatchObject({
      status: 'simulated_completed',
      message: expect.stringContaining('No note was persisted'),
    });
  });

  it('returns rejection without executing a mock action or changing it to approved', async () => {
    const client = new MockApiClient({
      journeyOutcome: 'rejection',
      createId: () => 'journey-rejection-session',
    });
    const session = await client.createSession({ title: 'Document summary' });
    await client.startSession({ session_id: session.id });
    const pipeline = await client.runPipeline!({
      session_id: session.id,
      input_text: 'Summarize the selected document and save the summary as a note.',
    });
    const actionId = String(pipeline.workflow.action_id);

    const rejected = await client.submitApprovalDecision!({
      session_id: session.id,
      action_id: actionId,
      approved: false,
    });
    expect(rejected).toMatchObject({
      status: 'rejected_by_user',
      message: expect.stringContaining('Rejected, no action taken'),
    });
    await expect(
      client.submitApprovalDecision!({
        session_id: session.id,
        action_id: actionId,
        approved: true,
      }),
    ).rejects.toMatchObject({
      kind: 'http',
      status: 409,
      apiError: { error: { code: 'APPROVAL_ALREADY_REJECTED' } },
    });
  });

  it('returns a distinct timeout error before data and succeeds only after an explicit retry', async () => {
    const client = new MockApiClient({
      journeyOutcome: 'timeout',
      createId: () => 'journey-timeout-session',
    });
    const session = await client.createSession({ title: 'Document summary' });
    await client.startSession({ session_id: session.id });
    const request = {
      session_id: session.id,
      input_text: 'Summarize the selected document and save the summary as a note.',
    };

    await expect(client.runPipeline!(request)).rejects.toMatchObject({
      kind: 'timeout',
      status: undefined,
      message: 'Mock request timed out. No response was received.',
    });

    const retriedPipeline = await client.runPipeline!(request);
    expect(retriedPipeline.status).toBe('waiting_approval');
    expect(retriedPipeline.ai_response).toContain('Mock summary');
    const completed = await client.submitApprovalDecision!({
      session_id: session.id,
      action_id: String(retriedPipeline.workflow.action_id),
      approved: true,
    });
    expect(completed.status).toBe('simulated_completed');
  });

  it('selects mock, backend-mock, and live through the same client boundary', () => {
    expect(resolveApiClientConfiguration({})).toEqual({ mode: 'mock', scenario: 'success' });
    expect(
      resolveApiClientConfiguration({
        VITE_API_MOCK_SCENARIO: 'network-failure',
      }),
    ).toEqual({ mode: 'mock', scenario: 'network-failure' });
    expect(
      resolveApiClientConfiguration({
        VITE_API_MOCK_SCENARIO: 'transient-error',
      }),
    ).toEqual({ mode: 'mock', scenario: 'transient-error' });
    expect(
      resolveApiClientConfiguration({
        VITE_API_CLIENT_MODE: 'backend-mock',
      }),
    ).toEqual({ mode: 'backend-mock' });
    expect(
      resolveApiClientConfiguration({
        VITE_API_CLIENT_MODE: 'backend-mock',
        VITE_API_BACKEND_MOCK_REPLAY: 'disconnect-once',
      }),
    ).toEqual({ mode: 'backend-mock', simulateDisconnectReplay: true });
    expect(createApiClient({ mode: 'backend-mock' })).toBeInstanceOf(BackendMockApiClient);
    expect(
      resolveApiClientConfiguration({
        VITE_API_CLIENT_MODE: 'live',
        VITE_API_BASE_URL: 'https://api.example.test',
      }),
    ).toEqual({ mode: 'live', baseUrl: 'https://api.example.test' });
    expect(createApiClient({ mode: 'live' })).toBeInstanceOf(HttpApiClient);
    expect(() => resolveApiClientConfiguration({ VITE_API_CLIENT_MODE: 'remote' })).toThrow(
      'Unsupported VITE_API_CLIENT_MODE: remote',
    );
  });

  it('emits ordered transcript and workflow updates in backend-mock mode', async () => {
    const client = new BackendMockApiClient({ createId: () => 'backend-session-001' });
    const events: SessionStreamMessage[] = [];
    vi.useFakeTimers();
    try {
      const created = await client.createSession({ title: '  Workshop  ' });
      expect(created).toMatchObject({
        id: 'backend-session-001',
        title: 'Workshop',
        status: 'ready',
      });
      const started = await client.startSession({ session_id: created.id });
      expect(started.status).toBe('active');

      const stop = client.subscribeToSessionEvents(
        { session_id: created.id },
        { onEvent: (event) => events.push(event) },
      );
      await vi.runAllTimersAsync();

      expect(events[0].event).toMatchObject({
        type: 'system',
        text: 'Session "Workshop" started.',
      });
      expect(events.map((message) => message.sequence)).toEqual(
        events.map((_, index) => index + 1),
      );
      expect(new Set(events.map((message) => message.eventId)).size).toBe(events.length);
      const userUpdates = events
        .map((message) => message.event)
        .filter((event) => event.type === 'user');
      expect(userUpdates).toHaveLength(2);
      expect(userUpdates[0]).toMatchObject({ segmentId: userUpdates[1].segmentId, revision: 1 });
      expect(userUpdates[0]).toMatchObject({ isFinal: false });
      expect(userUpdates[1]).toMatchObject({ isFinal: true, revision: 2 });
      expect(
        events
          .map((message) => message.event)
          .filter((event) => event.type === 'workflow')
          .map(({ stepId, status }) => [stepId, status]),
      ).toEqual([
        ['understand-request', 'running'],
        ['understand-request', 'succeeded'],
        ['draft-agenda', 'running'],
        ['draft-agenda', 'succeeded'],
        ['review-plan', 'running'],
        ['review-plan', 'succeeded'],
      ]);
      const timestamps = events.map((message) => Date.parse(message.event.timestamp));
      expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));

      const ended = await client.endSession({ session_id: created.id });
      expect(ended.status).toBe('ended');
      expect(await client.getSession({ session_id: created.id })).toEqual(ended);
      expect(events[events.length - 1].event).toMatchObject({
        type: 'system',
        text: 'Session "Workshop" ended.',
      });
      expect(events[events.length - 1].sequence).toBe(14);

      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('posts lifecycle requests to the versioned session routes', async () => {
    const session = createBackendSessionResponse('session-created', 'created', 'Planning');
    const activeSession = createBackendSessionResponse('session-created', 'active', 'Planning');
    const endedSession = createBackendSessionResponse('session-created', 'stopping', 'Planning');
    const responses = [session, activeSession, endedSession];
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => {
      const body = responses.shift();
      if (!body) throw new Error('No mocked API response remains.');
      return new Response(JSON.stringify(body), { status: 200 });
    });
    const client = new HttpApiClient({
      baseUrl: 'https://api.example.test/',
      fetchImpl,
    });

    const createRequestWithUndeclaredScreenData = {
      title: 'Planning',
      screenContext: { enabled: false, screenshot: 'private-screen-data' },
    };
    await expect(
      client.createSession(createRequestWithUndeclaredScreenData),
    ).resolves.toMatchObject({ id: 'session-created', title: 'Planning', status: 'ready' });
    await expect(client.startSession({ session_id: 'session / 001' })).resolves.toMatchObject({
      id: 'session-created',
      title: 'Planning',
      status: 'active',
    });
    await expect(client.endSession({ session_id: 'session / 001' })).resolves.toMatchObject({
      id: 'session-created',
      title: 'Planning',
      status: 'ended',
    });

    expect(fetchImpl).toHaveBeenNthCalledWith(1, 'https://api.example.test/api/v1/sessions', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ metadata: { title: 'Planning' } }),
    });
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      'https://api.example.test/api/v1/sessions/session%20%2F%20001/resume',
      { method: 'POST', headers: { Accept: 'application/json' } },
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      3,
      'https://api.example.test/api/v1/sessions/session%20%2F%20001/stop',
      { method: 'POST', headers: { Accept: 'application/json' } },
    );
  });

  it('opens the SSE route, parses typed events, reports malformed events, and closes cleanly', () => {
    const eventSource = createTestEventSource();
    const eventSourceFactory = vi.fn(() => eventSource);
    const onEvent = vi.fn();
    const onError = vi.fn();
    const onStatusChange = vi.fn();
    const client = new HttpApiClient({
      baseUrl: 'https://api.example.test/',
      eventSourceFactory,
    });

    const unsubscribe = client.subscribeToSessionEvents(
      { session_id: 'session / 001' },
      { onEvent, onError, onStatusChange },
    );
    expect(eventSourceFactory).toHaveBeenCalledWith(
      'https://api.example.test/api/v1/sessions/session%20%2F%20001/events/stream',
    );
    expect(onStatusChange).toHaveBeenNthCalledWith(1, 'connecting');
    eventSource.onopen?.(new Event('open'));
    expect(onStatusChange).toHaveBeenNthCalledWith(2, 'connected');

    eventSource.emit(
      'session_event',
      JSON.stringify(backendEvent('session / 001', 1, 'event-1', 'Hello')),
      '1',
    );
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'event-1',
        sequence: 1,
        event: expect.objectContaining({ id: 'event-1', text: 'Hello', type: 'user' }),
      }),
    );

    eventSource.emit(
      'session_event',
      JSON.stringify({
        ...backendEvent('session / 001', 2, 'workflow-event-1', ''),
        event_type: 'tool_approval_required',
        payload: {
          action_id: 'draft',
          tool_name: 'Draft agenda',
          risk_level: 'low',
          approval_required: true,
          message: 'Create a draft agenda.',
        },
      }),
      '2',
    );
    expect(onEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        eventId: 'workflow-event-1',
        sequence: 2,
        event: expect.objectContaining({ type: 'workflow', status: 'awaiting-approval' }),
        approvalRequest: {
          eventId: 'workflow-event-1',
          sessionId: 'session / 001',
          actionId: 'draft',
          toolName: 'Draft agenda',
          riskLevel: 'low',
          message: 'Create a draft agenda.',
        },
      }),
    );

    eventSource.emit('session_event', '{', '3');
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'invalid-response',
        message: 'Event stream returned invalid JSON.',
      }),
    );
    eventSource.onerror?.(new Event('error'));
    expect(onError).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'network',
        message: 'Session event stream disconnected; replay will resume after sequence 2.',
      }),
    );
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting');

    unsubscribe();
    expect(eventSource.close).toHaveBeenCalledOnce();
    expect(eventSource.onopen).toBeNull();
    expect(eventSource.onerror).toBeNull();
    expect(eventSource.removeEventListener).toHaveBeenCalledWith(
      'session_event',
      expect.any(Function),
    );
    expect(onStatusChange).toHaveBeenLastCalledWith('disconnected');
  });

  it('replays from the acknowledged cursor, orders gaps, and suppresses stable event IDs', async () => {
    vi.useFakeTimers();
    const sources: TestEventSource[] = [];
    const eventSourceFactory = vi.fn(() => {
      const source = createTestEventSource();
      sources.push(source);
      return source;
    });
    const onEvent = vi.fn();
    const client = new HttpApiClient({
      baseUrl: 'https://api.example.test',
      eventSourceFactory,
    });
    let unsubscribe: (() => void) | undefined;

    function send(source: TestEventSource, sequence: number, eventId: string, text: string) {
      source.emit(
        'session_event',
        JSON.stringify(backendEvent('session-001', sequence, eventId, text)),
        String(sequence),
      );
    }

    try {
      unsubscribe = client.subscribeToSessionEvents({ session_id: 'session-001' }, { onEvent });
      const firstSource = sources[0];
      firstSource.onopen?.(new Event('open'));
      send(firstSource, 1, 'event-1', 'One');
      send(firstSource, 3, 'event-3', 'Three');
      expect(firstSource.close).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(250);
      expect(eventSourceFactory).toHaveBeenNthCalledWith(
        2,
        'https://api.example.test/api/v1/sessions/session-001/events/stream?from_seq=2',
      );
      const replaySource = sources[1];
      replaySource.onopen?.(new Event('open'));
      send(replaySource, 2, 'event-2', 'Two');
      send(replaySource, 3, 'event-3', 'Three replayed');
      send(replaySource, 1, 'event-1', 'One replayed');
      expect(onEvent).toHaveBeenCalledTimes(3);

      send(replaySource, 4, 'event-2', 'Duplicate by stable eventId');
      send(replaySource, 5, 'event-5', 'Five');
      expect(onEvent.mock.calls.map(([message]) => message.eventId)).toEqual([
        'event-1',
        'event-2',
        'event-3',
        'event-5',
      ]);

      replaySource.onerror?.(new Event('error'));
      await vi.advanceTimersByTimeAsync(250);
      expect(eventSourceFactory).toHaveBeenNthCalledWith(
        3,
        'https://api.example.test/api/v1/sessions/session-001/events/stream?from_seq=6',
      );
    } finally {
      unsubscribe?.();
      vi.useRealTimers();
    }
  });

  it('resumes a manually replaced subscription from the last acknowledged cursor', () => {
    const sources: TestEventSource[] = [];
    const eventSourceFactory = vi.fn(() => {
      const source = createTestEventSource();
      sources.push(source);
      return source;
    });
    const client = new HttpApiClient({ eventSourceFactory });
    const firstUnsubscribe = client.subscribeToSessionEvents(
      { session_id: 'session-001' },
      { onEvent: vi.fn() },
    );
    sources[0]?.emit(
      'session_event',
      JSON.stringify(backendEvent('session-001', 1, 'stable-event-1', 'Acknowledged')),
      '1',
    );
    firstUnsubscribe();

    const secondUnsubscribe = client.subscribeToSessionEvents(
      { session_id: 'session-001' },
      { onEvent: vi.fn() },
    );
    expect(eventSourceFactory).toHaveBeenNthCalledWith(
      2,
      '/api/v1/sessions/session-001/events/stream?from_seq=2',
    );
    expect(sources[0]?.close).toHaveBeenCalledOnce();
    secondUnsubscribe();
    expect(sources[1]?.close).toHaveBeenCalledOnce();
  });

  it('does not advance the replay cursor until the event consumer accepts a message', async () => {
    vi.useFakeTimers();
    const sources: TestEventSource[] = [];
    const eventSourceFactory = vi.fn(() => {
      const source = createTestEventSource();
      sources.push(source);
      return source;
    });
    const onError = vi.fn();
    let deliveryCount = 0;
    const onEvent = vi.fn(() => {
      deliveryCount += 1;
      if (deliveryCount === 1) throw new Error('Consumer did not accept the event.');
    });
    const client = new HttpApiClient({ eventSourceFactory });
    let unsubscribe: (() => void) | undefined;

    function send(source: TestEventSource, sequence: number, eventId: string) {
      source.emit(
        'session_event',
        JSON.stringify(backendEvent('session-001', sequence, eventId, `Message ${sequence}`)),
        String(sequence),
      );
    }

    try {
      unsubscribe = client.subscribeToSessionEvents(
        { session_id: 'session-001' },
        { onEvent, onError },
      );
      const firstSource = sources[0];
      firstSource.onopen?.(new Event('open'));
      send(firstSource, 1, 'event-1');
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Could not apply a session stream event.' }),
      );

      await vi.advanceTimersByTimeAsync(250);
      expect(eventSourceFactory).toHaveBeenNthCalledWith(
        2,
        '/api/v1/sessions/session-001/events/stream',
      );
      const replaySource = sources[1];
      replaySource.onopen?.(new Event('open'));
      send(replaySource, 1, 'event-1');
      send(replaySource, 2, 'event-2');
      replaySource.onerror?.(new Event('error'));
      await vi.advanceTimersByTimeAsync(250);

      expect(eventSourceFactory).toHaveBeenNthCalledWith(
        3,
        '/api/v1/sessions/session-001/events/stream?from_seq=3',
      );
      expect(onEvent).toHaveBeenCalledTimes(3);
    } finally {
      unsubscribe?.();
      vi.useRealTimers();
    }
  });

  it('stops automatic retries after the limit and reports a permanent stream failure', async () => {
    vi.useFakeTimers();
    const sources: TestEventSource[] = [];
    const closeHandlers: Array<ReturnType<typeof vi.fn>> = [];
    const eventSourceFactory = vi.fn(() => {
      const source = createTestEventSource();
      sources.push(source);
      closeHandlers.push(source.close);
      return source;
    });
    const onStatusChange = vi.fn();
    const onError = vi.fn();
    const client = new HttpApiClient({ eventSourceFactory });
    const unsubscribe = client.subscribeToSessionEvents(
      { session_id: 'session-001' },
      { onEvent: vi.fn(), onStatusChange, onError },
    );

    try {
      const retryDelays = [250, 500, 1000, 2000, 4000];
      for (const [index, delay] of retryDelays.entries()) {
        sources[index]?.onerror?.(new Event('error'));
        await vi.advanceTimersByTimeAsync(delay);
      }
      sources[5]?.onerror?.(new Event('error'));

      expect(sources).toHaveLength(6);
      expect(onStatusChange).toHaveBeenLastCalledWith('failed');
      expect(onError).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message:
            'Session event stream failed after 5 reconnect attempts. Choose Reconnect to try again.',
        }),
      );
      await vi.advanceTimersByTimeAsync(20000);
      expect(sources).toHaveLength(6);
    } finally {
      unsubscribe();
      vi.useRealTimers();
    }
    expect(closeHandlers.every((close) => close.mock.calls.length === 1)).toBe(true);
  });

  it('calls only the documented session and health GET routes', async () => {
    const sessionResponse = createBackendSessionResponse(
      'session / 001',
      'created',
      'Session response',
    );
    const healthResponse = { status: 'healthy' };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(sessionResponse), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(healthResponse), { status: 200 }));
    const client = new HttpApiClient({
      baseUrl: 'https://api.example.test/',
      fetchImpl,
    });

    await expect(client.getSession({ session_id: 'session / 001' })).resolves.toMatchObject({
      id: 'session / 001',
      title: 'Session response',
      status: 'ready',
    });
    await expect(client.healthCheck()).resolves.toEqual(healthResponse);

    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      'https://api.example.test/api/v1/sessions/session%20%2F%20001',
      { method: 'GET', headers: { Accept: 'application/json' } },
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(2, 'https://api.example.test/api/v1/health', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
  });

  it('posts the sample pipeline request using its typed backend route', async () => {
    const response = {
      session_id: 'session-001',
      status: 'completed',
      correlation_id: 'corr-001',
      request_id: 'req-001',
      transcript: 'Plan a design review',
      ai_response: 'A focused agenda is ready.',
      workflow: {},
      steps: [{ module: 'reasoning', status: 'succeeded', output: {} }],
      total_latency_ms: 42,
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(response), { status: 200 }));
    const client = new HttpApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(
      client.runPipeline({
        session_id: 'session-001',
        input_text: 'Plan a design review',
      }),
    ).resolves.toEqual(response);
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.example.test/api/v1/sessions/session-001/pipeline/run',
      {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ input_text: 'Plan a design review' }),
      },
    );
  });

  it('posts recorded PCM audio as the documented base64 pipeline field', async () => {
    const request = { session_id: 'session-001', audio_base64: 'AAECAwQ=' } as const;
    const response = {
      session_id: 'session-001',
      status: 'completed',
      correlation_id: null,
      request_id: null,
      transcript: 'Backend mock transcript.',
      ai_response: 'A response.',
      workflow: {},
      steps: [{ module: 'audio', status: 'completed', output: {} }],
      total_latency_ms: 10,
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(response), { status: 200 }));
    const client = new HttpApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.runPipeline(request)).resolves.toEqual(response);
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.example.test/api/v1/sessions/session-001/pipeline/run',
      {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ audio_base64: 'AAECAwQ=' }),
      },
    );
  });

  it('sends and validates the backend approval decision wire schema', async () => {
    const request = {
      session_id: 'session-001',
      action_id: 'act-123',
      approved: false,
      reason: 'The target is not correct.',
    } as const;
    const response = {
      action_id: 'act-123',
      status: 'rejected_by_user',
      message: 'Human-in-the-loop decision recorded: rejected_by_user.',
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(response), { status: 200 }));
    const client = new HttpApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.submitApprovalDecision(request)).resolves.toEqual(response);
    expect(fetchImpl).toHaveBeenCalledWith('https://api.example.test/api/v1/approvals', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
  });

  it('sends an approval decision with only the required fields when optional fields are absent', async () => {
    const request = { action_id: 'act-approve-1', approved: true } as const;
    const response = {
      action_id: 'act-approve-1',
      status: 'approved_and_executed',
      message: 'Approval response received.',
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(response), { status: 200 }));
    const client = new HttpApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.submitApprovalDecision(request)).resolves.toEqual(response);
    expect(fetchImpl).toHaveBeenCalledWith('https://api.example.test/api/v1/approvals', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
  });

  it('surfaces approval endpoint errors through the shared typed API error envelope', async () => {
    const errorPayload = {
      error: {
        code: 'INVALID_STATE_TRANSITION',
        message: 'The approval cannot be applied.',
        message_safe_for_user: 'This approval is no longer pending.',
        retryable: false,
        correlation_id: 'corr-approval-1',
        request_id: 'req-approval-1',
        details_redacted: {},
      },
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(errorPayload), { status: 409 }));
    const client = new HttpApiClient({ fetchImpl });

    await expect(
      client.submitApprovalDecision({
        action_id: 'act-123',
        approved: false,
      }),
    ).rejects.toMatchObject({
      kind: 'http',
      status: 409,
      message: 'This approval is no longer pending.',
      apiError: errorPayload,
    });
  });

  it('rejects session and health responses that do not match provisional UI shapes', async () => {
    const invalidSessionClient = new HttpApiClient({
      fetchImpl: vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(JSON.stringify({ id: 'session-001' }), { status: 200 })),
    });
    await expect(
      invalidSessionClient.getSession({ session_id: 'session-001' }),
    ).rejects.toMatchObject({
      kind: 'invalid-response',
      message: 'API returned an invalid session response.',
    });

    const invalidHealthClient = new HttpApiClient({
      fetchImpl: vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(JSON.stringify({ healthy: true }), { status: 200 })),
    });
    await expect(invalidHealthClient.healthCheck()).rejects.toMatchObject({
      kind: 'invalid-response',
      message: 'API returned an invalid health response.',
    });
  });

  it('surfaces the documented standard error payload', async () => {
    const errorPayload = {
      error: {
        code: 'INVALID_REQUEST',
        message: 'The request is invalid.',
        message_safe_for_user: 'The request is invalid.',
        retryable: false,
        correlation_id: 'corr-001',
        request_id: 'req-001',
        details_redacted: {},
      },
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(errorPayload), { status: 400 }));
    const client = new HttpApiClient({ fetchImpl });

    await expect(client.healthCheck()).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 400,
      message: 'The request is invalid.',
      apiError: errorPayload,
    } satisfies Partial<ApiClientError>);
  });

  it('reports malformed JSON responses explicitly', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('not json', { status: 200 }));
    const client = new HttpApiClient({ fetchImpl });

    await expect(client.healthCheck()).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 200,
      message: 'API returned an invalid JSON response for status 200.',
    });
  });

  it('wraps HTTP transport failures as network errors', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error('Connection refused'));
    const client = new HttpApiClient({ fetchImpl });

    await expect(client.healthCheck()).rejects.toMatchObject({
      name: 'ApiClientError',
      kind: 'network',
      message: 'Connection refused',
    });
  });
});
