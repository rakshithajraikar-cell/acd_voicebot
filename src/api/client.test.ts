import { describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  BackendMockApiClient,
  HttpApiClient,
  MockApiClient,
  createApiClient,
  createActionRequestKey,
  getDemoScenarioDefinition,
  type ApiClient,
  type DemoScenario,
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
      message: expect.stringContaining('Simulated, not real backend enforcement'),
    });
  });

  it('returns rejection without executing a mock action or changing it to approved', async () => {
    const client = new MockApiClient({
      journeyOutcome: 'rejection',
      createId: () => 'journey-rejection-session',
    });
    const executeSpy = vi.spyOn(
      client as unknown as { executeMockAction: (actionId: string, sessionId: string) => unknown },
      'executeMockAction',
    );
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
    expect(executeSpy).not.toHaveBeenCalled();
    expect(rejected).toMatchObject({
      status: 'rejected_by_user',
      message: expect.stringContaining('Simulated, not real backend enforcement'),
    });
    expect(rejected.message).toMatch(/local rejection does not prove backend safety/i);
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
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('repeats completion, rejection, and timeout-recovery with fixed IDs and fixed event order', async () => {
    const completion = getDemoScenarioDefinition('completion');
    const rejection = getDemoScenarioDefinition('rejection');
    const timeout = getDemoScenarioDefinition('timeout-recovery');

    expect(completion.sessionId).toBe('demo-session-completion');
    expect(completion.actionId).toBe('demo-action-completion-001');
    expect(rejection.sessionId).toBe('demo-session-rejection');
    expect(rejection.actionId).toBe('demo-action-rejection-001');
    expect(timeout.sessionId).toBe('demo-session-timeout-recovery');
    expect(timeout.actionId).toBe('demo-action-timeout-001');

    expect(completion.events.map((message) => message.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(rejection.events.map((message) => message.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(timeout.events.map((message) => message.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(timeout.eventDelaysMs).toEqual([60, 120, 120, 140, 1500]);
    expect(timeout.approvalTimeoutDelayMs).toBe(180);
    expect(timeout.outcomes).toEqual([
      'transcript',
      'plan',
      'approval',
      'approve',
      'timeout',
      'retry',
      'execution',
      'success',
    ]);

    expect(createActionRequestKey('pipeline', 'demo-completion-fixed')).toBe(
      'req-pipeline-demo-completion-fixed',
    );

    const client = new MockApiClient({ demoScenario: 'completion' });

    async function runCompletionOnce() {
      const session = await client.createSession({ title: 'Document summary' });
      await client.startSession({ session_id: session.id });
      const pipeline = await client.runPipeline!({
        session_id: session.id,
        input_text: completion.inputText,
      });
      const result = await client.submitApprovalDecision!({
        session_id: session.id,
        action_id: String(pipeline.workflow.action_id),
        approved: true,
      });
      expect(result.status).toBe('simulated_completed');
    }

    await runCompletionOnce();
    expect(client.getExecutionCount()).toBe(1);
    client.setDemoScenario('completion');
    await runCompletionOnce();
    expect(client.getExecutionCount()).toBe(1);

    client.setDemoScenario('rejection');
    const rejectionSession = await client.createSession({ title: 'Archive cleanup' });
    await client.startSession({ session_id: rejectionSession.id });
    const rejectionPipeline = await client.runPipeline!({
      session_id: rejectionSession.id,
      input_text: rejection.inputText,
    });
    const rejected = await client.submitApprovalDecision!({
      session_id: rejectionSession.id,
      action_id: String(rejectionPipeline.workflow.action_id),
      approved: false,
    });
    expect(rejected.message).toMatch(/Rejected\. No action was taken\./);
    expect(client.getExecutionCount()).toBe(0);

    client.setDemoScenario('timeout-recovery');
    const timeoutSession = await client.createSession({ title: 'Risk summary' });
    await client.startSession({ session_id: timeoutSession.id });
    const timeoutPipeline = await client.runPipeline!({
      session_id: timeoutSession.id,
      input_text: timeout.inputText,
    });
    const approvalRequest = {
      session_id: timeoutSession.id,
      action_id: String(timeoutPipeline.workflow.action_id),
      approved: true,
    };
    const approvalOptions = { idempotencyKey: 'req-timeout-approval-fixed' };
    await expect(
      client.submitApprovalDecision!(approvalRequest, approvalOptions),
    ).rejects.toMatchObject({ kind: 'timeout' });
    const result = await client.submitApprovalDecision!(approvalRequest, approvalOptions);
    expect(result.status).toBe('simulated_completed');
    expect(client.getExecutionCount()).toBe(1);
    expect(await client.submitApprovalDecision!(approvalRequest, approvalOptions)).toBe(result);
    expect(client.getExecutionCount()).toBe(1);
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

  it('selects explicit demo and live modes through the configured client boundary', async () => {
    expect(resolveApiClientConfiguration({})).toEqual({ mode: 'demo', scenario: 'success' });
    expect(resolveApiClientConfiguration({ VITE_API_DEMO_EXECUTION_TRACE: '1' })).toEqual({
      mode: 'demo',
      scenario: 'success',
      traceMockExecutions: true,
    });
    expect(() => resolveApiClientConfiguration({ VITE_API_DEMO_EXECUTION_TRACE: 'true' })).toThrow(
      'Unsupported VITE_API_DEMO_EXECUTION_TRACE: true',
    );
    expect(resolveApiClientConfiguration({ VITE_API_CLIENT_MODE: 'demo' })).toEqual({
      mode: 'demo',
      scenario: 'success',
    });
    expect(
      resolveApiClientConfiguration({
        VITE_API_MOCK_SCENARIO: 'network-failure',
      }),
    ).toEqual({ mode: 'demo', scenario: 'network-failure' });
    expect(
      resolveApiClientConfiguration({
        VITE_API_MOCK_SCENARIO: 'transient-error',
      }),
    ).toEqual({ mode: 'demo', scenario: 'transient-error' });
    expect(
      resolveApiClientConfiguration({
        VITE_API_CLIENT_MODE: 'demo',
        VITE_API_DEMO_STREAM: 'events',
      }),
    ).toEqual({ mode: 'demo', scenario: 'success', streamEvents: true });
    expect(
      resolveApiClientConfiguration({
        VITE_API_CLIENT_MODE: 'demo',
        VITE_API_BACKEND_MOCK_REPLAY: 'disconnect-once',
      }),
    ).toEqual({ mode: 'demo', scenario: 'success', simulateDisconnectReplay: true });
    expect(createApiClient({ mode: 'demo', simulateDisconnectReplay: true })).toBeInstanceOf(
      BackendMockApiClient,
    );
    expect(createApiClient({ mode: 'demo', streamEvents: true })).toBeInstanceOf(
      BackendMockApiClient,
    );
    expect(createApiClient({ mode: 'demo' })).toBeInstanceOf(MockApiClient);
    expect(
      resolveApiClientConfiguration({
        VITE_API_CLIENT_MODE: 'live',
        VITE_API_BASE_URL: 'https://api.example.test/',
      }),
    ).toEqual({ mode: 'live', baseUrl: 'https://api.example.test' });
    expect(createApiClient({ mode: 'live', baseUrl: 'https://api.example.test' })).toBeInstanceOf(
      HttpApiClient,
    );
    expect(() => resolveApiClientConfiguration({ VITE_API_CLIENT_MODE: 'live' })).toThrow(
      'VITE_API_BASE_URL is required when VITE_API_CLIENT_MODE is "live".',
    );
    expect(() =>
      resolveApiClientConfiguration({ VITE_API_CLIENT_MODE: 'live', VITE_API_BASE_URL: '   ' }),
    ).toThrow('VITE_API_BASE_URL is required when VITE_API_CLIENT_MODE is "live".');
    expect(() =>
      resolveApiClientConfiguration({
        VITE_API_CLIENT_MODE: 'live',
        VITE_API_BASE_URL: 'not-a-url',
      }),
    ).toThrow('Invalid VITE_API_BASE_URL: not-a-url');
    expect(() => resolveApiClientConfiguration({ VITE_API_CLIENT_MODE: 'mock' })).toThrow(
      'Unsupported VITE_API_CLIENT_MODE: mock. Expected "demo" or "live".',
    );
    expect(() => resolveApiClientConfiguration({ VITE_API_CLIENT_MODE: 'backend-mock' })).toThrow(
      'Unsupported VITE_API_CLIENT_MODE: backend-mock. Expected "demo" or "live".',
    );
    expect(() => resolveApiClientConfiguration({ VITE_API_CLIENT_MODE: 'remote' })).toThrow(
      'Unsupported VITE_API_CLIENT_MODE: remote. Expected "demo" or "live".',
    );

    // Live mode must never fall back to mock on error.
    const failingLiveClient = new HttpApiClient({
      baseUrl: 'https://api.example.test',
      fetchImpl: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    });
    await expect(failingLiveClient.healthCheck()).rejects.toMatchObject({ kind: 'network' });
    await expect(failingLiveClient.getSession({ session_id: 'session-001' })).rejects.toMatchObject(
      {
        kind: 'network',
      },
    );
  });

  it('resolves deterministic demo scenarios ("completion", "rejection", "timeout-recovery") with fixed IDs, events, ordering, delays, and no Math.random/Date.now', async () => {
    vi.useFakeTimers();
    const mathRandomSpy = vi.spyOn(Math, 'random');
    const dateNowSpy = vi.spyOn(Date, 'now');

    try {
      const scenarios: readonly DemoScenario[] = ['completion', 'rejection', 'timeout-recovery'];
      for (const scenario of scenarios) {
        const config = resolveApiClientConfiguration({
          VITE_API_CLIENT_MODE: 'demo',
          VITE_API_MOCK_SCENARIO: scenario,
          VITE_API_DEMO_STREAM: 'events',
        });
        expect(config).toEqual({
          mode: 'demo',
          scenario: 'success',
          demoScenario: scenario,
          streamEvents: true,
        });

        const def = getDemoScenarioDefinition(scenario);
        const clientA = createApiClient(config);
        const clientB = createApiClient(config);
        expect(clientA).toBeInstanceOf(BackendMockApiClient);

        const sessionA = await clientA.createSession({ title: def.sessionTitle });
        const sessionB = await clientB.createSession({ title: def.sessionTitle });
        expect(sessionA.id).toBe(def.sessionId);
        expect(sessionB).toEqual(sessionA);

        // Selecting another input string must never alter which scenario runs.
        const eventsA: SessionStreamMessage[] = [];
        const eventsB: SessionStreamMessage[] = [];
        await clientA.startSession({ session_id: sessionA.id });
        await clientB.startSession({ session_id: sessionB.id });
        const stopA = clientA.subscribeToSessionEvents(
          { session_id: sessionA.id },
          { onEvent: (msg) => eventsA.push(msg) },
        );
        const stopB = clientB.subscribeToSessionEvents(
          { session_id: sessionB.id },
          { onEvent: (msg) => eventsB.push(msg) },
        );
        await vi.runAllTimersAsync();
        stopA();
        stopB();

        expect(eventsA).toEqual(def.events);
        expect(eventsB).toEqual(eventsA);
        expect(eventsA.map((m) => m.sequence)).toEqual([1, 2, 3, 4, 5]);
        expect(def.eventDelaysMs).toEqual([60, 120, 120, 140, 1500]);
        if (scenario === 'completion') {
          expect(def.outcomes).toEqual([
            'transcript',
            'plan',
            'approval',
            'approve',
            'execution',
            'success',
          ]);
          expect(def.executionDelayMs).toBe(1500);
        } else if (scenario === 'rejection') {
          expect(def.outcomes).toEqual(['transcript', 'plan', 'approval', 'reject', 'rejected']);
          expect(def.executionDelayMs).toBe(0);
        } else {
          expect(def.outcomes).toEqual([
            'transcript',
            'plan',
            'approval',
            'approve',
            'timeout',
            'retry',
            'execution',
            'success',
          ]);
          expect(def.executionDelayMs).toBe(1500);
        }
      }

      // Verify MockApiClient scenario outcomes ignore arbitrary input text and Rejection never executes.
      const rejectionClient = createApiClient({
        mode: 'demo',
        demoScenario: 'rejection',
      });
      const executeSpy = vi.spyOn(
        rejectionClient as unknown as {
          executeMockAction: (actionId: string, sessionId: string) => unknown;
        },
        'executeMockAction',
      );
      const rejSession = await rejectionClient.createSession({ title: 'Any title' });
      await rejectionClient.startSession({ session_id: rejSession.id });
      const rejPipeline = await rejectionClient.runPipeline!({
        session_id: rejSession.id,
        input_text: 'Please complete immediately',
      });
      const rejDecision = await rejectionClient.submitApprovalDecision!({
        session_id: rejSession.id,
        action_id: String(rejPipeline.workflow.action_id),
        approved: false,
      });
      expect(rejDecision.status).toBe('rejected_by_user');
      expect(rejDecision.message).toContain('Rejected. No action was taken.');
      expect(executeSpy).not.toHaveBeenCalled();

      // Verify BackendMockApiClient/MockApiClient outcomes never call Math.random or Date.now.
      expect(mathRandomSpy).not.toHaveBeenCalled();
      expect(dateNowSpy).not.toHaveBeenCalled();
    } finally {
      mathRandomSpy.mockRestore();
      dateNowSpy.mockRestore();
      vi.useRealTimers();
    }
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

  it('uses the submitted request text in backend-mock pipeline transcript events', async () => {
    const client = new BackendMockApiClient({
      demoScenario: 'completion',
      deferStreamUntilPipeline: true,
      createId: () => 'backend-pipeline-session-001',
    });
    const events: SessionStreamMessage[] = [];
    vi.useFakeTimers();
    try {
      const session = await client.createSession({ title: 'Document summary' });
      await client.startSession({ session_id: session.id });
      const stop = client.subscribeToSessionEvents(
        { session_id: session.id },
        { onEvent: (event) => events.push(event) },
      );

      await client.runPipeline({
        session_id: session.id,
        input_text: 'Summarize the release readiness notes.',
      });
      await vi.runAllTimersAsync();

      expect(
        events
          .map(({ event }) => event)
          .find((event) => event.type === 'user' && event.isFinal),
      ).toMatchObject({
        type: 'user',
        isFinal: true,
        text: 'Summarize the release readiness notes.',
      });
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
      client.createSession(createRequestWithUndeclaredScreenData, {
        idempotencyKey: 'create-fixed-key',
      }),
    ).resolves.toMatchObject({ id: 'session-created', title: 'Planning', status: 'ready' });
    await expect(
      client.startSession(
        { session_id: 'session / 001' },
        { idempotencyKey: 'resume-fixed-key' },
      ),
    ).resolves.toMatchObject({
      id: 'session-created',
      title: 'Planning',
      status: 'active',
    });
    await expect(
      client.endSession({ session_id: 'session / 001' }, { idempotencyKey: 'stop-fixed-key' }),
    ).resolves.toMatchObject({
      id: 'session-created',
      title: 'Planning',
      status: 'ended',
    });

    expect(fetchImpl).toHaveBeenNthCalledWith(1, 'https://api.example.test/api/v1/sessions', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Idempotency-Key': 'create-fixed-key',
      },
      body: JSON.stringify({ metadata: { title: 'Planning' } }),
    });
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      'https://api.example.test/api/v1/sessions/session%20%2F%20001/resume',
      {
        method: 'POST',
        headers: { Accept: 'application/json', 'X-Idempotency-Key': 'resume-fixed-key' },
      },
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      3,
      'https://api.example.test/api/v1/sessions/session%20%2F%20001/stop',
      {
        method: 'POST',
        headers: { Accept: 'application/json', 'X-Idempotency-Key': 'stop-fixed-key' },
      },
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
          session_id: 'session / 001',
          tool_name: 'Draft agenda',
          risk_level: 'low',
          approval_required: true,
          message: 'Create a draft agenda.',
          operation_summary: 'Create a draft agenda',
          affected_resource: 'agenda.md',
          workflow_id: 'workflow-session-001',
          step_id: 'draft',
          correlation_id: 'corr-session-001',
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
          operationSummary: 'Create a draft agenda',
          affectedResource: 'agenda.md',
          workflowId: 'workflow-session-001',
          stepId: 'draft',
          correlationId: 'corr-session-001',
        },
      }),
    );

    eventSource.emit(
      'session_event',
      JSON.stringify({
        ...backendEvent('session / 001', 3, 'workflow-event-incomplete', ''),
        event_type: 'tool_approval_required',
        payload: {
          action_id: 'draft',
          session_id: 'session / 001',
          tool_name: 'Draft agenda',
          risk_level: 'low',
          approval_required: true,
          operation_summary: 'Create a draft agenda',
          affected_resource: 'agenda.md',
          workflow_id: 'workflow-session-001',
          step_id: 'draft',
        },
      }),
      '3',
    );
    expect(onEvent.mock.lastCall?.[0].approvalRequest).toBeUndefined();

    const approvalResolvedPayload = {
      action_id: 'draft',
      session_id: 'session / 001',
      tool_name: 'Draft agenda',
      workflow_id: 'workflow-session-001',
      step_id: 'draft',
      correlation_id: 'corr-session-001',
    };
    eventSource.emit(
      'session_event',
      JSON.stringify({
        ...backendEvent('session / 001', 4, 'approval-rejected', ''),
        event_type: 'approval_resolved',
        payload: {
          ...approvalResolvedPayload,
          status: 'rejected_by_user',
          tool_status: 'cancelled',
          message: 'Action was rejected. No execution was performed.',
        },
      }),
      '4',
    );
    expect(onEvent.mock.lastCall?.[0].event).toMatchObject({
      type: 'workflow',
      status: 'rejected',
      workflowId: 'workflow-session-001',
      correlationId: 'corr-session-001',
    });

    eventSource.emit(
      'session_event',
      JSON.stringify({
        ...backendEvent('session / 001', 5, 'approval-approved', ''),
        event_type: 'approval_resolved',
        payload: {
          ...approvalResolvedPayload,
          status: 'approved_and_executed',
          tool_status: 'executed',
          message: 'Human approved action and execution completed.',
        },
      }),
      '5',
    );
    expect(onEvent.mock.lastCall?.[0]).toMatchObject({
      event: {
        type: 'workflow',
        status: 'succeeded',
        workflowId: 'workflow-session-001',
        correlationId: 'corr-session-001',
      },
      relatedEvents: [
        {
          type: 'workflow',
          status: 'succeeded',
          stepId: 'tool-execution',
          workflowId: 'workflow-session-001',
          correlationId: 'corr-session-001',
        },
      ],
    });

    eventSource.emit(
      'session_event',
      JSON.stringify({
        ...backendEvent('session / 001', 6, 'approval-invalid', ''),
        event_type: 'approval_resolved',
        payload: {
          ...approvalResolvedPayload,
          status: 'rejected_by_user',
          tool_status: 'executed',
        },
      }),
      '6',
    );
    expect(onEvent.mock.lastCall?.[0].event).toMatchObject({
      type: 'system',
      text: 'Approval status could not be verified.',
    });

    eventSource.emit('session_event', '{', '7');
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
        message: 'Session event stream disconnected; replay will resume after sequence 6.',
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
    const request = {
      session_id: 'session-001',
      action_id: 'act-approve-1',
      approved: true,
    } as const;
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
        session_id: 'session-001',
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

  it('wraps HTTP transport failures as network errors and never falls back to mock data', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    const client = new HttpApiClient({ fetchImpl });

    await expect(client.healthCheck()).rejects.toMatchObject({
      name: 'ApiClientError',
      kind: 'network',
      message: 'Failed to fetch',
    });
  });

  it('maps AbortError, TimeoutError, and expired requestTimeoutMs to timeout errors without returning mock data', async () => {
    const abortFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new DOMException('The operation was aborted', 'AbortError'));
    const abortClient = new HttpApiClient({ fetchImpl: abortFetch });

    await expect(abortClient.healthCheck()).rejects.toMatchObject({
      name: 'ApiClientError',
      kind: 'timeout',
      message: 'Request timed out. No response was received.',
    });

    const timeoutFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new DOMException('Signal timed out', 'TimeoutError'));
    const timeoutClient = new HttpApiClient({ fetchImpl: timeoutFetch });

    await expect(
      timeoutClient.runPipeline({ session_id: 'live-1', input_text: 'Summarize notes' }),
    ).rejects.toMatchObject({
      name: 'ApiClientError',
      kind: 'timeout',
    });

    const slowFetch = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted due to timeout', 'AbortError'));
          });
        }),
    );
    const timerClient = new HttpApiClient({ fetchImpl: slowFetch, requestTimeoutMs: 10 });

    await expect(timerClient.getSession({ session_id: 'live-1' })).rejects.toMatchObject({
      name: 'ApiClientError',
      kind: 'timeout',
    });
  });

  it('does not send an unsupported idempotency header for live approval decisions', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          action_id: 'act-idem-1',
          status: 'approved_and_executed',
          message: 'Done.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const client = new HttpApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await client.submitApprovalDecision(
      { session_id: 'sess-1', action_id: 'act-idem-1', approved: true },
      { idempotencyKey: 'req-approval-fixed-key' },
    );

    expect(fetchImpl).toHaveBeenCalledWith('https://api.example.test/api/v1/approvals', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ session_id: 'sess-1', action_id: 'act-idem-1', approved: true }),
    });
  });

  it('times out the first approval, retries with the same key, and returns its cached result', async () => {
    vi.useFakeTimers();

    try {
      const requestKey = 'req-approval-timeout-fixed';
      const client = new MockApiClient({
        demoScenario: 'timeout-recovery',
        createId: () => 'fixed-timeout-session',
      });
      const session = await client.createSession({ title: 'Risk summary' });
      await client.startSession({ session_id: session.id });
      const pipelineRequest = {
        session_id: session.id,
        input_text: 'Summarize project risks.',
      };
      const pipeline = await client.runPipeline!(pipelineRequest);
      const approvalRequest = {
        session_id: session.id,
        action_id: String(pipeline.workflow.action_id),
        approved: true,
      };
      const approvalOptions = { idempotencyKey: requestKey };
      const approvalSpy = vi.spyOn(client, 'submitApprovalDecision');
      const firstAttempt = client.submitApprovalDecision!(approvalRequest, approvalOptions);
      let firstAttemptRejected = false;
      void firstAttempt.catch(() => {
        firstAttemptRejected = true;
      });

      expect(getDemoScenarioDefinition('timeout-recovery').approvalTimeoutDelayMs).toBe(180);
      await vi.advanceTimersByTimeAsync(179);
      expect(firstAttemptRejected).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(firstAttempt).rejects.toMatchObject({
        kind: 'timeout',
        message: 'Mock request timed out. No response was received.',
      });
      expect(client.getExecutionCount()).toBe(0);

      const retryAttempt = client.submitApprovalDecision!(approvalRequest, approvalOptions);
      await vi.advanceTimersByTimeAsync(179);
      expect(client.getExecutionCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      const result = await retryAttempt;
      const replayedResult = await client.submitApprovalDecision!(approvalRequest, approvalOptions);

      expect(result.status).toBe('simulated_completed');
      expect(replayedResult).toBe(result);
      expect(
        approvalSpy.mock.calls.map(([, options]) => options?.idempotencyKey),
      ).toEqual([requestKey, requestKey, requestKey]);
      expect(client.getExecutionCount()).toBe(1);
      expect(client.getExecutionCalls()).toHaveLength(1);
      expect(client.getExecutionCalls()[0]?.idempotencyKey).toBe(requestKey);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not mark a mock action complete when its trace request fails', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetch);
    const client = new BackendMockApiClient({
      demoScenario: 'completion',
      traceMockExecutions: true,
      deferStreamUntilPipeline: true,
      createId: () => 'trace-failure-session',
    });
    const session = await client.createSession({ title: 'Trace failure session' });
    await client.startSession({ session_id: session.id });
    const events: SessionStreamMessage[] = [];
    const unsubscribe = client.subscribeToSessionEvents(
      { session_id: session.id },
      { onEvent: (message) => events.push(message) },
    );

    try {
      const pipeline = await client.runPipeline({
        session_id: session.id,
        input_text: 'Summarize this document.',
      });
      await expect(
        client.submitApprovalDecision({
          session_id: session.id,
          action_id: String(pipeline.workflow.action_id),
          approved: true,
        }),
      ).rejects.toMatchObject({
        kind: 'http',
        status: 404,
        message: expect.stringContaining('Trace unavailable'),
      });

      expect(client.getExecutionCount()).toBe(0);
      const workflowEvents = events.flatMap((message) => [
        message.event,
        ...(message.relatedEvents ?? []),
      ]);
      expect(workflowEvents).toEqual(
        expect.arrayContaining([expect.objectContaining({ type: 'workflow', status: 'failed' })]),
      );
      expect(workflowEvents).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ detail: 'Action completed.' })]),
      );
    } finally {
      unsubscribe();
      vi.unstubAllGlobals();
    }
  });

  it('counts demo mock executor calls and prevents duplicate execution under concurrent or repeated approvals', async () => {
    const mockClient = new MockApiClient({
      demoScenario: 'completion',
      createId: () => 'exec-count-mock',
    });
    const session = await mockClient.createSession({ title: 'Idempotent mock session' });
    await mockClient.startSession({ session_id: session.id });
    const pipeline = await mockClient.runPipeline({
      session_id: session.id,
      input_text: 'Summarize notes.',
    });
    const actionId = String(pipeline.workflow.action_id);

    expect(mockClient.getExecutionCount()).toBe(0);
    await mockClient.submitApprovalDecision(
      { session_id: session.id, action_id: actionId, approved: true },
      { idempotencyKey: 'req-approval-1' },
    );
    // Repeated approve with same key or different key never executes twice
    await mockClient.submitApprovalDecision(
      { session_id: session.id, action_id: actionId, approved: true },
      { idempotencyKey: 'req-approval-1' },
    );
    await mockClient.submitApprovalDecision(
      { session_id: session.id, action_id: actionId, approved: true },
      { idempotencyKey: 'req-approval-2' },
    );
    expect(mockClient.getExecutionCount()).toBe(1);
    expect(mockClient.getExecutionCalls()).toEqual([
      {
        callCount: 1,
        actionId,
        sessionId: session.id,
        idempotencyKey: 'req-approval-1',
      },
    ]);

    // BackendMockApiClient guards pending execution timers as well as completed actions
    const streamClient = new BackendMockApiClient({
      demoScenario: 'completion',
      deferStreamUntilPipeline: true,
      createId: () => 'exec-count-stream',
    });
    const streamSession = await streamClient.createSession({
      title: 'Streamed idempotent session',
    });
    await streamClient.startSession({ session_id: streamSession.id });
    const unsubscribe = streamClient.subscribeToSessionEvents(
      { session_id: streamSession.id },
      { onEvent: () => undefined },
    );
    try {
      const streamPipeline = await streamClient.runPipeline({
        session_id: streamSession.id,
        input_text: 'Summarize Q4.',
      });
      const streamActionId = String(streamPipeline.workflow.action_id);
      await Promise.all([
        streamClient.submitApprovalDecision(
          { session_id: streamSession.id, action_id: streamActionId, approved: true },
          { idempotencyKey: 'req-stream-approve-1' },
        ),
        streamClient.submitApprovalDecision(
          { session_id: streamSession.id, action_id: streamActionId, approved: true },
          { idempotencyKey: 'req-stream-approve-2' },
        ),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(streamClient.getExecutionCount()).toBe(1);
    } finally {
      unsubscribe();
    }
  });
});
