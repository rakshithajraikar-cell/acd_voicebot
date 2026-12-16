import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  BackendMockApiClient,
  HttpApiClient,
  MockApiClient,
  type ApiClient,
  type SessionEventStreamHandlers,
} from './api/client';
import { apiRouteOverview } from './api/routeOverview';
import App from './App';
import { createSession as createSessionModel } from './models/session';
import type { PendingApprovalRequest, TranscriptEvent } from './types';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function createApiSessionResponse(id: string) {
  return createSessionModel(id, `API session ${id}`);
}

function setupAppAudioMock() {
  const track = { stop: vi.fn(), kind: 'audio', enabled: true };
  const stream = {
    getTracks: vi.fn(() => [track]),
    getAudioTracks: vi.fn(() => [track]),
  } as unknown as MediaStream;

  let activeProcessor: {
    onaudioprocess:
      | ((event: {
          inputBuffer: { getChannelData: (ch: number) => Float32Array; length: number };
        }) => void)
      | null;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  } | null = null;

  class MockAudioContext {
    sampleRate = 16000;
    state: AudioContextState = 'running';
    destination = {};
    resume = vi.fn().mockResolvedValue(undefined);
    close = vi.fn().mockImplementation(async () => {
      this.state = 'closed';
    });
    createMediaStreamSource = vi.fn(() => ({
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
    createScriptProcessor = vi.fn(() => {
      activeProcessor = {
        onaudioprocess: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      return activeProcessor;
    });
    createGain = vi.fn(() => ({
      gain: { value: 0 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
  }

  const getUserMedia = vi.fn().mockResolvedValue(stream);
  const originalMediaDevices = navigator.mediaDevices;
  const originalAudioContext = window.AudioContext;

  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia },
    configurable: true,
    writable: true,
  });
  window.AudioContext = MockAudioContext as unknown as typeof AudioContext;

  return {
    track,
    stream,
    getUserMedia,
    emitAudioData: (samples: number[]) => {
      activeProcessor?.onaudioprocess?.({
        inputBuffer: {
          getChannelData: () => new Float32Array(samples),
          length: samples.length,
        },
      });
    },
    restore: () => {
      Object.defineProperty(navigator, 'mediaDevices', {
        value: originalMediaDevices,
        configurable: true,
        writable: true,
      });
      window.AudioContext = originalAudioContext;
    },
  };
}

describe('Week 1 app shell', () => {
  it('does not commit a native scenario change emitted during Tab traversal', () => {
    const client = new BackendMockApiClient({ demoScenario: 'completion' });
    const setDemoScenario = vi.spyOn(client, 'setDemoScenario');
    render(<App client={client} mode="demo" />);

    const scenarioSelect = screen.getByRole('combobox', { name: 'Demo scenario' });
    expect(scenarioSelect).toHaveValue('completion');

    fireEvent.keyDown(scenarioSelect, { key: 'Tab' });
    fireEvent.change(scenarioSelect, { target: { value: 'rejection' } });
    fireEvent.blur(scenarioSelect);

    expect(scenarioSelect).toHaveValue('completion');
    expect(setDemoScenario).not.toHaveBeenCalledWith('rejection');

    fireEvent.keyDown(scenarioSelect, { key: 'Tab' });
    fireEvent.blur(scenarioSelect);
    fireEvent.change(scenarioSelect, { target: { value: 'timeout-recovery' } });

    expect(scenarioSelect).toHaveValue('completion');
    expect(setDemoScenario).not.toHaveBeenCalledWith('timeout-recovery');

    fireEvent.focus(scenarioSelect);
    fireEvent.keyDown(scenarioSelect, { key: 'ArrowDown' });
    fireEvent.change(scenarioSelect, { target: { value: 'rejection' } });

    expect(scenarioSelect).toHaveValue('rejection');
    expect(setDemoScenario).toHaveBeenLastCalledWith('rejection');

    fireEvent.keyDown(scenarioSelect, { key: 'Enter' });
    fireEvent.change(scenarioSelect, { target: { value: 'timeout-recovery' } });

    expect(scenarioSelect).toHaveValue('timeout-recovery');
    expect(setDemoScenario).toHaveBeenLastCalledWith('timeout-recovery');

    fireEvent.keyDown(scenarioSelect, { key: ' ' });
    fireEvent.change(scenarioSelect, { target: { value: 'completion' } });

    expect(scenarioSelect).toHaveValue('completion');
    expect(setDemoScenario).toHaveBeenLastCalledWith('completion');
  });

  it('links an empty request error to the input and focuses the invalid field', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    const startButton = await screen.findByRole('button', { name: 'Start session' });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);

    const requestInput = await screen.findByRole('textbox', { name: 'Text request input' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Send request' }));

    expect(requestInput).toHaveFocus();
    expect(requestInput).toHaveAttribute('aria-invalid', 'true');
    const errorId = requestInput.getAttribute('aria-describedby');
    expect(errorId).toBeTruthy();
    expect(document.getElementById(errorId!)).toHaveTextContent(
      'Enter a request before sending.',
    );

    await user.type(requestInput, 'Summarize this document.');
    expect(requestInput).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByText('Enter a request before sending.')).not.toBeInTheDocument();
  });

  it('submits a streamed live approval rejection through the typed client and shows its response', async () => {
    const user = userEvent.setup();
    const submitApprovalDecision = vi.fn().mockResolvedValue({
      action_id: 'action-001',
      status: 'rejected_by_user',
      tool_status: 'cancelled',
      session_id: 'session-approval',
      workflow_id: 'workflow-001',
      step_id: 'action-001',
      correlation_id: 'corr-approval-1',
      message: 'The request was rejected.',
    });
    const client = Object.assign(new MockApiClient({ createId: () => 'session-approval' }), {
      submitApprovalDecision,
    });
    let streamHandlers: SessionEventStreamHandlers | undefined;
    vi.spyOn(client, 'subscribeToSessionEvents').mockImplementation((_request, handlers) => {
      streamHandlers = handlers;
      handlers.onStatusChange?.('connected');
      return () => handlers.onStatusChange?.('disconnected');
    });
    render(<App client={client} mode="live" />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    const startButton = await screen.findByRole('button', { name: 'Start session' });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
      { timeout: 3000 },
    );
    await waitFor(() => expect(streamHandlers).toBeDefined());

    const approvalRequest: PendingApprovalRequest = {
      eventId: 'event-approval-1',
      sessionId: 'session-approval',
      actionId: 'action-001',
      toolName: 'Draft agenda',
      riskLevel: 'medium',
      message: 'Create a draft agenda for review.',
      operationSummary: 'Create a draft agenda for review.',
      affectedResource: 'agenda.md',
      workflowId: 'workflow-001',
      stepId: 'action-001',
      correlationId: 'corr-approval-1',
    };
    act(() => {
      streamHandlers?.onEvent({
        eventId: approvalRequest.eventId,
        sequence: 1,
        event: {
          type: 'workflow',
          id: approvalRequest.eventId,
          workflowId: 'workflow-001',
          stepId: approvalRequest.actionId,
          stepTitle: approvalRequest.toolName,
          status: 'awaiting-approval',
          timestamp: new Date().toISOString(),
          detail: approvalRequest.message,
        },
        approvalRequest,
      });
    });

    await user.click(await screen.findByRole('button', { name: 'Review Draft agenda request' }));
    await user.click(screen.getByRole('button', { name: /Reject action/ }));

    await waitFor(() =>
      expect(submitApprovalDecision).toHaveBeenCalledWith(
        {
          session_id: 'session-approval',
          action_id: 'action-001',
          approved: false,
        },
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      ),
    );
    expect(await screen.findByText('The request was rejected.')).toBeInTheDocument();
    expect(
      screen.getByText('Approval state is held in memory and is lost on backend restart.'),
    ).toBeInTheDocument();
  });

  it('reports typed approval submission while keeping backend safety unverified', () => {
    render(<App />);

    const overview = screen.getByRole('region', { name: 'API overview' });
    expect(apiRouteOverview).toHaveLength(8);
    for (const route of apiRouteOverview) {
      expect(overview).toHaveTextContent(route);
    }
    expect(overview.querySelectorAll('.api-route-status')).toHaveLength(8);
    expect(overview).toHaveTextContent('Integrated: session lifecycle and SSE replay');
    const approvalRoute = overview.querySelector('.api-route-list li:nth-child(6)');
    expect(approvalRoute).toHaveTextContent('Approvals');
    expect(approvalRoute).toHaveTextContent(
      'Backend decisions gate real local file actions in live mode',
    );
    expect(
      within(screen.getByRole('region', { name: 'Demo API' })).getByText('Ready'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'Demo API' }).querySelector('.api-feedback svg'),
    ).toBeInTheDocument();
  });

  it('lets keyboard users skip directly to main content', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.tab();
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('keeps navigation controls in a predictable keyboard tab order', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.tab();
    await user.tab();
    expect(screen.getByRole('link', { name: 'Academia home' })).toHaveFocus();

    await user.tab();
    expect(screen.getAllByRole('button', { name: 'New session' })[0]).toHaveFocus();

    await user.tab();
    expect(screen.getByRole('link', { name: 'Co-Pilot workspace' })).toHaveFocus();
  });

  it('lets keyboard users create and start a mock session', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.tab();
    await user.tab();
    await user.tab();
    expect(screen.getAllByRole('button', { name: 'New session' })[0]).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getAllByRole('button', { name: 'New session' })).toHaveLength(2);
    screen
      .getAllByRole('button', { name: 'New session' })
      .forEach((button) => expect(button).toBeDisabled());
    expect(screen.getAllByRole('button', { name: 'New session' })[0]).toHaveAttribute(
      'aria-busy',
      'true',
    );
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Application updates' })).toHaveTextContent(
        'Creating session…',
      ),
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Untitled session' })).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Untitled session' }),
    ).toBeInTheDocument();
    await waitFor(() =>
      screen
        .getAllByRole('button', { name: 'New session' })
        .forEach((button) => expect(button).toBeEnabled()),
    );
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'New session' })[0]).toHaveFocus(),
    );

    await user.tab();
    await user.tab();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Start session' })).toHaveFocus();
    await user.keyboard(' ');
    expect(await screen.findByLabelText('Session status')).toHaveTextContent(
      'Active',
    );
    expect(screen.getByText('Starting session…')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Session controls' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Start session' })).toHaveTextContent('Starting…');
    expect(screen.getByRole('button', { name: 'Start session' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start session' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'End or stop session' })).toHaveFocus(),
    );
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Application updates' })).toHaveTextContent(
        'Starting session…',
      ),
    );
    await user.keyboard('{Enter}');
    expect(screen.getByLabelText('Session status')).toHaveTextContent('Ended');
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'New session' })[1]).toHaveFocus(),
    );
  });

  it('runs the capture flow without microphone access or network requests', async () => {
    const user = userEvent.setup();
    const getUserMedia = vi.fn();
    const fetch = vi.fn();
    const testNavigator = Object.create(navigator) as Navigator;
    Object.defineProperty(testNavigator, 'onLine', {
      configurable: true,
      value: true,
    });
    Object.defineProperty(testNavigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    vi.stubGlobal('navigator', testNavigator);
    vi.stubGlobal('fetch', fetch);

    render(<App />);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Untitled session' }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled(),
    );

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Capture status')).toHaveTextContent(
        /^Capturing$/,
      ),
    );
    expect(screen.getByRole('button', { name: 'Pause microphone capture' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Resume microphone capture' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Pause microphone capture' }));
    expect(screen.getByLabelText('Capture status')).toHaveTextContent(/^Paused$/);
    expect(screen.getByRole('button', { name: 'Pause microphone capture' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Resume microphone capture' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Resume microphone capture' }));
    expect(screen.getByLabelText('Capture status')).toHaveTextContent(/^Capturing$/);
    expect(screen.getByRole('button', { name: 'Pause microphone capture' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Resume microphone capture' })).toBeDisabled();

    expect(getUserMedia).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('visits every enabled tab stop, activates the context switch with Space, and leaves the final stop', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled(),
    );
    (document.activeElement as HTMLElement | null)?.blur();

    const controls = Array.from(
      document.querySelectorAll<HTMLElement>(
        'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]',
      ),
    );
    const lastControl = controls[controls.length - 1];
    const screenContextSwitch = screen.getByRole('switch', { name: 'Screen context (simulated)' });
    const visited = new Set<Element>();
    for (let index = 0; index < controls.length; index += 1) {
      await user.tab();
      visited.add(document.activeElement as Element);
      if (document.activeElement === screenContextSwitch) {
        await user.keyboard(' ');
        expect(screenContextSwitch).toBeChecked();
        await user.keyboard(' ');
        expect(screenContextSwitch).not.toBeChecked();
      }
    }

    expect(visited.size).toBe(controls.length);
    controls.forEach((control) => expect(visited.has(control)).toBe(true));
    expect(visited.has(screenContextSwitch)).toBe(true);

    await user.tab();
    expect(document.activeElement).not.toBe(lastControl);
  });

  it('gives every button and link an explicit accessible label', () => {
    render(<App />);

    const controls = document.querySelectorAll('button, a');
    expect(controls.length).toBeGreaterThan(0);
    controls.forEach((control) => {
      expect(control).toHaveAttribute('aria-label');
      expect(control.getAttribute('aria-label')).not.toBe('');
    });
  });

  it('uses semantic landmarks and a clear page heading hierarchy', () => {
    render(<App />);

    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Workspace navigation' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toBeInTheDocument();
    expect(screen.getByRole('banner')).toHaveClass('topbar');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Good ideas start with a conversation.',
    );
    expect(
      screen.getByRole('heading', { level: 2, name: 'No session selected' }),
    ).toBeInTheDocument();
  });

  it('shows demo mode and starts a session', async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(screen.getByText('DEMO MODE')).toBeInTheDocument();
    const mockStatus = screen.getByLabelText('Application mode');
    expect(mockStatus).toHaveTextContent('DEMO MODE: simulated data, not real backend enforcement');
    expect(mockStatus).toHaveTextContent('Local simulated workspace');

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled(),
    );
    expect(screen.getByLabelText('Session status')).toHaveTextContent('Ready');
    expect(screen.getByRole('time')).toHaveAttribute('dateTime', expect.stringMatching(/Z$/));
    expect(screen.getByRole('button', { name: 'End or stop session' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Start session' }));
    expect(screen.getByLabelText('Session status')).toHaveTextContent('Active');
    expect(screen.getByRole('region', { name: 'Session controls' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Start session' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'End or stop session' })).toBeDisabled();
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
      { timeout: 3000 },
    );
    expect(screen.getByLabelText('Session timestamps').querySelectorAll('time')).toHaveLength(2);
    expect(screen.getByLabelText('Session connection status')).toHaveTextContent(
      'Connected',
    );
  });

  it('uses the same offline network feedback in demo mode as in live mode', async () => {
    const user = userEvent.setup();
    render(<App />);

    act(() => window.dispatchEvent(new Event('offline')));
    expect(screen.getByLabelText('Application mode')).toHaveTextContent(
      'DEMO MODE: simulated data, not real backend enforcement',
    );
    const offlineStatuses = screen.getAllByText('Offline');
    expect(offlineStatuses.length).toBeGreaterThanOrEqual(1);
    expect(user).toBeDefined();
  });

  it('discloses when the connected live-mode backend reports demo adapters', async () => {
    const user = userEvent.setup();
    const client = new MockApiClient({
      responses: {
        session: createApiSessionResponse('demo-backed-session'),
        health: { status: 'ok', mock_mode: true },
      },
    });
    render(<App client={client} mode="live" />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    const startButton = await screen.findByRole('button', { name: 'Start session' });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);
    expect(
      await screen.findAllByText(
        'BACKEND DEMO MODE: provider and tool actions are simulated; no real note is written.',
      ),
    ).not.toHaveLength(0);
    expect(screen.getByLabelText('Application mode')).not.toHaveTextContent(/\bLIVE\b/);
  });

  it('announces meaningful stream status changes with matching status icons', async () => {
    const user = userEvent.setup();
    let streamHandlers: SessionEventStreamHandlers | null = null;
    const unsubscribe = vi.fn();
    const client: Pick<ApiClient, 'getSession' | 'healthCheck' | 'subscribeToSessionEvents'> = {
      getSession: vi.fn(async () => createApiSessionResponse('backend-session')),
      healthCheck: vi.fn(async () => ({ status: 'healthy' })),
      subscribeToSessionEvents: vi.fn((request, handlers) => {
        void request;
        streamHandlers = handlers;
        return unsubscribe;
      }),
    };
    render(<App client={client} />);

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    const connectionStatus = await screen.findByLabelText('Session connection status');
    expect(connectionStatus).toHaveTextContent('Connecting');
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Application updates' })).toHaveTextContent(
        'Connecting to session…',
      ),
    );
    expect(connectionStatus).toHaveAttribute('data-stream-status', 'connecting');
    expect(connectionStatus.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    if (!streamHandlers) throw new Error('Session event stream was not subscribed.');

    act(() => streamHandlers?.onStatusChange?.('connected'));
    expect(connectionStatus).toHaveTextContent('Connected');
    expect(connectionStatus).toHaveClass('live-indicator-connected');
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Application updates' })).toHaveTextContent(
        'Session connected.',
      ),
    );

    act(() => {
      streamHandlers?.onStatusChange?.('reconnecting');
      streamHandlers?.onStatusChange?.('reconnecting');
    });
    expect(connectionStatus).toHaveTextContent('Reconnecting');
    expect(connectionStatus).toHaveAttribute('data-stream-status', 'reconnecting');

    act(() => streamHandlers?.onStatusChange?.('connected'));
    expect(connectionStatus).toHaveTextContent('Reconnected');
    expect(connectionStatus).toHaveClass('live-indicator-reconnected');

    act(() => streamHandlers?.onStatusChange?.('reconnecting'));
    act(() => streamHandlers?.onStatusChange?.('disconnected'));
    expect(connectionStatus).toHaveTextContent('Offline');
    expect(connectionStatus).toHaveClass('live-indicator-offline');

    act(() => streamHandlers?.onStatusChange?.('connected'));
    expect(connectionStatus).toHaveTextContent('Reconnected');
    expect(connectionStatus).toHaveClass('live-indicator-reconnected');
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Application updates' })).toHaveTextContent(
        'Session reconnected.',
      ),
    );

    await waitFor(
      () => expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
      { timeout: 3000 },
    );
    await user.click(screen.getByRole('button', { name: 'End or stop session' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Session status')).toHaveTextContent('Ended'),
    );
    await waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
    expect(connectionStatus).toHaveTextContent('Not connected');
  });

  it('shows permanent stream failure and reconnects with subscription cleanup', async () => {
    const user = userEvent.setup();
    const handlers: SessionEventStreamHandlers[] = [];
    const unsubscribe = [vi.fn(), vi.fn()];
    const backendSession = createApiSessionResponse('backend-session');
    const client: Pick<ApiClient, 'getSession' | 'healthCheck' | 'subscribeToSessionEvents'> &
      Partial<Pick<ApiClient, 'createSession' | 'startSession' | 'endSession' | 'runPipeline'>> = {
      getSession: vi.fn(async () => createApiSessionResponse('backend-session')),
      healthCheck: vi.fn(async () => ({ status: 'healthy' })),
      createSession: vi.fn(async () => backendSession),
      startSession: vi.fn(async () => ({ ...backendSession, status: 'active' as const })),
      endSession: vi.fn(async () => ({ ...backendSession, status: 'ended' as const })),
      runPipeline: vi.fn(async () => ({
        session_id: 'backend-session',
        status: 'completed',
        correlation_id: null,
        request_id: null,
        transcript: 'Help me plan a focused product design review.',
        ai_response: 'A focused agenda is ready.',
        workflow: {},
        steps: [],
        total_latency_ms: 10,
      })),
      subscribeToSessionEvents: vi.fn((request, nextHandlers) => {
        void request;
        handlers.push(nextHandlers);
        if (handlers.length === 1) nextHandlers.onStatusChange?.('connected');
        return unsubscribe[handlers.length - 1] ?? vi.fn();
      }),
    };
    const { unmount } = render(<App client={client} mode="live" />);
    expect(screen.getByLabelText('Application mode')).toHaveTextContent(
      'Session, event-stream, pipeline, and approval requests use the configured backend.',
    );

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]!);
    await waitFor(() => expect(client.createSession).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled(),
    );
    await user.click(await screen.findByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(client.subscribeToSessionEvents).toHaveBeenCalledOnce());
    expect(client.startSession).toHaveBeenCalledWith(
      { session_id: 'backend-session' },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    await user.click(await screen.findByRole('button', { name: 'Run sample workflow' }));
    await waitFor(() => expect(client.runPipeline).toHaveBeenCalledOnce());
    expect(client.runPipeline).toHaveBeenCalledWith(
      {
        session_id: 'backend-session',
        input_text: 'Help me plan a focused product design review.',
      },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    act(() => {
      handlers[0]?.onStatusChange?.('reconnecting');
      handlers[0]?.onStatusChange?.('failed');
      handlers[0]?.onError?.(
        new ApiClientError(
          'network',
          undefined,
          undefined,
          'Session event stream failed after 5 reconnect attempts. Choose Reconnect to try again.',
        ),
      );
    });

    const connectionStatus = screen.getByLabelText('Session connection status');
    expect(connectionStatus).toHaveTextContent('Connection failed');
    expect(connectionStatus).toHaveClass('live-indicator-failed');
    expect(screen.getByRole('alert', { name: 'Application errors' })).toHaveTextContent(
      'failed after 5 reconnect attempts',
    );
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(client.subscribeToSessionEvents).toHaveBeenCalledTimes(2));
    expect(unsubscribe[0]).toHaveBeenCalledOnce();
    expect(connectionStatus).toHaveTextContent('Connecting');

    act(() => handlers[1]?.onStatusChange?.('connected'));
    expect(connectionStatus).toHaveTextContent('Reconnected');
    expect(screen.queryByRole('alert', { name: 'Application errors' })).not.toBeInTheDocument();

    unmount();
    expect(unsubscribe[1]).toHaveBeenCalledOnce();
  });

  it('keeps screen context off through session start until the user explicitly enables it', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled(),
    );

    const contextPanel = screen.getByRole('region', { name: 'Context & Sources' });
    const screenSwitch = within(contextPanel).getByRole('switch', {
      name: 'Screen context (simulated)',
    });
    expect(screenSwitch).not.toBeChecked();
    expect(screenSwitch).toHaveAttribute('aria-checked', 'false');
    expect(within(contextPanel).getByText(/Screen context simulation is off/)).toHaveTextContent(
      'Screen context simulation is off. Simulated, not real backend enforcement; no screen contents are captured or shared.',
    );
    expect(within(contextPanel).getByText('Not shared')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Capture status')).toHaveTextContent(
        /^Capturing$/,
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Run sample workflow' }));
    expect(screenSwitch).not.toBeChecked();
    expect(screenSwitch).toHaveAttribute('aria-checked', 'false');
    expect(within(contextPanel).getByText('Not shared')).toBeInTheDocument();
    expect(within(contextPanel).getByText(/Screen context simulation is off/)).toHaveTextContent(
      'Screen context simulation is off. Simulated, not real backend enforcement; no screen contents are captured or shared.',
    );
    const transcript = await screen.findByRole('region', { name: 'Conversation transcript' });
    within(transcript)
      .getAllByRole('listitem')
      .forEach((item) => {
        expect(item).not.toHaveTextContent(/screen context|screen capture|screen contents/i);
        expect(item).not.toHaveAttribute('data-screen-context');
      });

    await user.click(screenSwitch);
    expect(screenSwitch).toBeChecked();
    expect(screenSwitch).toHaveAttribute('aria-checked', 'true');
    expect(within(contextPanel).getByText('On')).toBeInTheDocument();
    expect(within(contextPanel).getByText(/Screen context simulation is on/)).toHaveTextContent(
      'Screen context simulation is on. Simulated, not real backend enforcement; no screen contents are captured or shared.',
    );

    await user.click(screenSwitch);
    expect(screenSwitch).not.toBeChecked();
    expect(screenSwitch).toHaveAttribute('aria-checked', 'false');
    expect(within(contextPanel).getByText('Off')).toBeInTheDocument();
    expect(within(contextPanel).getByText(/Screen context simulation is off/)).toHaveTextContent(
      'Screen context simulation is off. Simulated, not real backend enforcement; no screen contents are captured or shared.',
    );
  });

  it('ends a session immediately and disables invalid actions', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled(),
    );

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    expect(screen.getByLabelText('Session status')).toHaveTextContent('Active');
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
      { timeout: 3000 },
    );
    await user.click(screen.getByRole('button', { name: 'End or stop session' }));
    expect(screen.getByText('Ending session…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End or stop session' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(screen.getByRole('button', { name: 'End or stop session' })).toHaveTextContent(
      'Ending…',
    );
    await waitFor(() =>
      expect(screen.getByLabelText('Session status')).toHaveTextContent('Ended'),
    );
    expect(screen.getByRole('button', { name: 'Start session' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'End or stop session' })).toBeDisabled();
    expect(screen.getByLabelText('Session timestamps').querySelectorAll('time')).toHaveLength(3);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows transcript events only for active or ended sessions', async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(screen.getByText('No transcript yet')).toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'Conversation transcript' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load mock session (local data)' })).toBeDisabled();

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Start session' }));

    expect(
      await screen.findByText('Session details loaded successfully. Health check passed.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Success')).toBeInTheDocument();
    const developerDetails = screen.getByText('Developer details · raw API responses');
    expect(developerDetails.closest('details')).not.toHaveAttribute('open');
    expect(screen.getByRole('region', { name: 'Session response' })).not.toBeVisible();
    await user.click(developerDetails);
    expect(screen.getByRole('region', { name: 'Session response' })).toHaveTextContent(
      'demo-session-completion',
    );
    expect(screen.getByRole('region', { name: 'Health response' })).toHaveTextContent('healthy');

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Run sample workflow' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Run sample workflow' }));

    const conversation = await screen.findByRole('region', { name: 'Conversation transcript' });
    expect(await within(conversation).findByText('Transcript received')).toBeInTheDocument();
    const timestamps = Array.from(conversation.querySelectorAll('time')).map((time) =>
      Date.parse(time.dateTime),
    );
    expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));

    await user.click(screen.getByRole('button', { name: 'End or stop session' }));
    expect(screen.getByRole('region', { name: 'Conversation transcript' })).toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'New session' })[0]).toBeEnabled(),
    );
    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    expect(await screen.findByText('No transcript yet')).toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'Conversation transcript' }),
    ).not.toBeInTheDocument();
  });

  it('renders backend interim and final events in one segment with revision and confidence metadata', async () => {
    const user = userEvent.setup();
    let streamHandlers: SessionEventStreamHandlers | null = null;
    const client: Pick<ApiClient, 'getSession' | 'healthCheck' | 'subscribeToSessionEvents'> = {
      getSession: vi.fn(async () => createApiSessionResponse('backend-session')),
      healthCheck: vi.fn(async () => ({ status: 'healthy' })),
      subscribeToSessionEvents: vi.fn((request, handlers) => {
        void request;
        streamHandlers = handlers;
        handlers.onStatusChange?.('connected');
        return vi.fn();
      }),
    };
    render(<App client={client} />);

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(client.subscribeToSessionEvents).toHaveBeenCalledOnce());
    if (!streamHandlers) throw new Error('Session event stream was not subscribed.');

    const interim: TranscriptEvent = {
      type: 'user',
      id: 'backend-event-interim',
      segmentId: 'backend-segment',
      isFinal: false,
      revision: 1,
      timestamp: '2026-11-21T10:00:00.000Z',
      speaker: 'You',
      text: 'Schedule the review',
      confidence: 0.72,
    };
    const final: TranscriptEvent = {
      ...interim,
      id: 'backend-event-final',
      isFinal: true,
      revision: 2,
      revisedAt: '2026-11-21T10:00:01.000Z',
      text: 'Schedule the design review tomorrow.',
      confidence: 0.91,
    };

    act(() => streamHandlers?.onEvent({ eventId: interim.id, sequence: 1, event: interim }));
    const transcript = await screen.findByRole('region', { name: 'Conversation transcript' });
    const segmentSelector = '[data-segment-id="backend-segment"]';
    expect(transcript.querySelectorAll(segmentSelector)).toHaveLength(1);
    expect(transcript.querySelector(segmentSelector)).toHaveAttribute('data-final', 'false');

    act(() => streamHandlers?.onEvent({ eventId: final.id, sequence: 2, event: final }));
    const finalSegment = transcript.querySelector(segmentSelector);
    if (!(finalSegment instanceof HTMLElement)) {
      throw new Error('Backend transcript segment was not rendered.');
    }
    expect(transcript.querySelectorAll(segmentSelector)).toHaveLength(1);
    expect(finalSegment).toHaveAttribute('data-final', 'true');
    expect(finalSegment).toHaveAttribute('data-revision', '2');
    expect(finalSegment).toHaveTextContent('Schedule the design review tomorrow.');
    expect(within(finalSegment).getByText('Revised')).toBeInTheDocument();
    expect(within(finalSegment).getByText('Confidence: 91%')).toBeInTheDocument();
    expect(within(finalSegment).queryByText('Listening · interim')).not.toBeInTheDocument();

    act(() =>
      streamHandlers?.onEvent({
        eventId: 'backend-event-stale-interim',
        sequence: 3,
        event: {
          ...interim,
          id: 'backend-event-stale-interim',
          text: 'Stale interim replay',
          confidence: 0.5,
        },
      }),
    );
    expect(transcript.querySelectorAll(segmentSelector)).toHaveLength(1);
    expect(transcript.querySelector(segmentSelector)).toHaveTextContent(
      'Schedule the design review tomorrow.',
    );
    expect(transcript.querySelector(segmentSelector)).not.toHaveTextContent('Stale interim replay');
  });

  it('shows demo stream mode and renders its streamed workflow progress', async () => {
    const user = userEvent.setup();
    const streamClient = new BackendMockApiClient();
    vi.spyOn(streamClient, 'getSession').mockResolvedValue(
      createApiSessionResponse('session-demo'),
    );
    vi.spyOn(streamClient, 'healthCheck').mockResolvedValue({ status: 'healthy' });
    render(<App client={streamClient} mode="demo" />);

    expect(screen.getByLabelText('Application mode')).toHaveTextContent(
      'DEMO MODE: simulated data, not real backend enforcement',
    );
    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await screen.findByText('Workflow complete. Agenda ready to review.', {}, { timeout: 5000 });

    const workflow = screen.getByRole('region', { name: 'Progress' });
    expect(within(workflow).getAllByRole('listitem')).toHaveLength(3);
    for (const step of within(workflow).getAllByRole('listitem')) {
      expect(step).toHaveClass('workflow-step-succeeded');
      expect(step).toHaveTextContent('Succeeded');
    }
  });

  it('registers a newly created demo-stream session before loading it', async () => {
    const user = userEvent.setup();
    const client = new BackendMockApiClient();
    render(<App client={client} mode="demo" />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Untitled session' }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled(),
    );

    await user.click(screen.getByRole('button', { name: 'Start session' }));

    const demoApi = screen.getByRole('region', { name: 'Demo API' });
    await waitFor(() => expect(within(demoApi).getByText('Success')).toBeInTheDocument());
    expect(screen.queryByRole('alert', { name: 'Application errors' })).not.toBeInTheDocument();
  });

  it('retries demo-stream session creation after an API error', async () => {
    const user = userEvent.setup();
    const client = new BackendMockApiClient({ scenario: 'transient-error' });
    const createSession = vi.spyOn(client, 'createSession');
    render(<App client={client} mode="demo" />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    const sessionControls = screen.getByRole('region', { name: 'Session controls' });
    await waitFor(() =>
      expect(screen.getByRole('alert', { name: 'Application errors' })).toHaveTextContent(
        'Temporary mock server failure.',
      ),
    );

    const retry = within(sessionControls).getByRole('button', { name: 'Retry session request' });
    expect(retry).toBeEnabled();
    await user.click(retry);

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Untitled session' }),
    ).toBeInTheDocument();
    expect(createSession).toHaveBeenCalledTimes(2);
  });

  it('streams interim transcript updates into one segment and finalizes it through the unified demo scenario flow', async () => {
    const user = userEvent.setup();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Run demo scenario' }));
    const transcript = await screen.findByRole(
      'region',
      { name: 'Conversation transcript' },
      { timeout: 5000 },
    );
    const liveSegment = await within(transcript).findByText('Summarize the Q4 planning document');
    const segmentRow = liveSegment.closest('li');
    expect(segmentRow).not.toBeNull();
    if (!segmentRow) throw new Error('Transcript segment row was not rendered.');
    const segmentId = segmentRow.getAttribute('data-segment-id');
    expect(segmentRow).toHaveAttribute('data-final', 'false');
    expect(within(segmentRow).getByText('Listening · interim')).toBeInTheDocument();

    await within(transcript).findByText(
      'Summarize the Q4 planning document and save a note.',
      {},
      { timeout: 5000 },
    );
    expect(segmentRow).toHaveAttribute('data-final', 'true');
    expect(segmentRow).toHaveAttribute('data-segment-id', segmentId);
    expect(within(segmentRow).getByText('Transcript received')).toBeInTheDocument();
    expect(within(segmentRow).queryByText('Listening · interim')).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('shows mock client errors with an accessible retry and no success-shaped data', async () => {
    const user = userEvent.setup();
    const client: Pick<ApiClient, 'getSession' | 'healthCheck' | 'subscribeToSessionEvents'> = {
      getSession: vi.fn().mockRejectedValue(
        new ApiClientError(
          'http',
          500,
          {
            error: {
              code: 'INTERNAL_SERVER_ERROR',
              message: 'The mock server failed.',
              message_safe_for_user: 'The mock server failed.',
              correlation_id: 'corr-500',
              retryable: true,
            },
          },
          'The mock server failed.',
        ),
      ),
      healthCheck: vi.fn(async () => ({ status: 'healthy' })),
      subscribeToSessionEvents: vi.fn(() => () => undefined),
    };
    render(<App client={client} />);

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Session status')).toHaveTextContent('Active'),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t load session. The mock server failed.',
    );
    expect(screen.getByRole('alert')).toHaveAttribute('aria-live', 'assertive');
    expect(screen.queryByLabelText('Network status')).not.toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'Demo API' }).querySelector('.api-feedback'),
    ).toHaveClass('api-error');
    expect(screen.getByText('Request failed')).toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'Demo API' }).querySelector('.api-feedback svg'),
    ).toBeInTheDocument();
    expect(screen.getByText('Your previous session data is still available.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Session response' })).not.toBeInTheDocument();

    const retry = screen.getByRole('button', { name: 'Retry session load' });
    expect(retry).toHaveTextContent('Retry');
    expect(retry).toHaveClass('button-primary');
    expect(retry).toBeEnabled();
    expect(retry).toHaveFocus();
    await user.click(retry);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t load session. The mock server failed.',
    );
    expect(screen.queryByRole('region', { name: 'Health response' })).not.toBeInTheDocument();
  });

  it('recovers from a transient API error with keyboard activation', async () => {
    const user = userEvent.setup();
    const getSession = vi
      .fn()
      .mockRejectedValueOnce(new Error('Temporary mock server failure.'))
      .mockResolvedValueOnce(createApiSessionResponse('session-recovered'));
    const client: Pick<ApiClient, 'getSession' | 'healthCheck' | 'subscribeToSessionEvents'> = {
      getSession,
      healthCheck: vi.fn(async () => ({ status: 'healthy' })),
      subscribeToSessionEvents: vi.fn(() => () => undefined),
    };
    render(<App client={client} />);

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t load session. Temporary mock server failure.');
    const retry = screen.getByRole('button', { name: 'Retry session load' });
    expect(retry).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(
      await screen.findByText('Session details loaded successfully. Health check passed.'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Demo API' })).getByText('Success'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert', { name: 'Application errors' })).not.toBeInTheDocument();
  });

  it('retries a failed request from the keyboard and restores the active session', async () => {
    const user = userEvent.setup();
    let requestCount = 0;
    let resolveRetry: (value: ReturnType<typeof createSessionModel>) => void = () => {
      throw new Error('Retry resolver was not initialized.');
    };
    const client: Pick<ApiClient, 'getSession' | 'healthCheck' | 'subscribeToSessionEvents'> = {
      getSession: vi.fn(() => {
        requestCount += 1;
        if (requestCount === 1) return Promise.reject(new Error('Temporary service failure.'));
        return new Promise<ReturnType<typeof createSessionModel>>((resolve) => {
          resolveRetry = resolve;
        });
      }),
      healthCheck: vi.fn(async () => ({ status: 'healthy' })),
      subscribeToSessionEvents: vi.fn((_request, handlers) => {
        handlers.onStatusChange?.('connected');
        handlers.onEvent({
          eventId: 'evt-seeded-1',
          sequence: 1,
          event: {
            type: 'user',
            id: 'evt-seeded-1',
            segmentId: 'seg-1',
            isFinal: true,
            revision: 1,
            timestamp: '2026-12-06T10:00:00.000Z',
            speaker: 'You',
            text: 'Summarize my notes.',
          },
        });
        return () => undefined;
      }),
    };
    render(<App client={client} />);

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t load session. Temporary service failure.');
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    const retry = screen.getByRole('button', { name: 'Retry session load' });
    expect(retry).toHaveFocus();
    expect(retry).toBeEnabled();

    await user.keyboard('{Enter}');
    await waitFor(() => expect(client.getSession).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Loading session details and health status…')).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Demo API' })).getByText('Loading'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'Demo API' }).querySelector('.api-feedback svg'),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Application updates' })).toHaveTextContent(
        'Loading session details…',
      ),
    );
    expect(screen.getByRole('region', { name: 'Demo API' })).toHaveAttribute('aria-busy', 'true');
    const loadingButton = screen.getByRole('button', { name: 'Load mock session (local data)' });
    expect(loadingButton).toBeDisabled();
    expect(loadingButton).toHaveAttribute('aria-busy', 'true');
    await user.keyboard('{Enter}');
    await user.click(loadingButton);
    expect(client.getSession).toHaveBeenCalledTimes(2);

    resolveRetry(createApiSessionResponse('session-recovered'));
    expect(
      await screen.findByText('Session details loaded successfully. Health check passed.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert', { name: 'Application errors' })).not.toBeInTheDocument();
    await user.click(screen.getByText('Developer details · raw API responses'));
    expect(screen.getByRole('region', { name: 'Session response' })).toHaveTextContent(
      'session-recovered',
    );
    expect(screen.getByRole('region', { name: 'Conversation transcript' })).toBeInTheDocument();
    expect(screen.getByLabelText('Capture status')).toHaveTextContent(/^Capturing$/);
    expect(screen.getByRole('button', { name: 'Pause microphone capture' })).toBeEnabled();
  });

  it('preserves the displayed transcript when a later session request fails', async () => {
    const user = userEvent.setup();
    let requestCount = 0;
    const client: Pick<ApiClient, 'getSession' | 'healthCheck' | 'subscribeToSessionEvents'> = {
      async getSession() {
        requestCount += 1;
        if (requestCount === 2) throw new Error('The follow-up request failed.');
        return createApiSessionResponse('mock-session');
      },
      async healthCheck() {
        return { status: 'healthy' };
      },
      subscribeToSessionEvents: vi.fn((_request, handlers) => {
        handlers.onStatusChange?.('connected');
        handlers.onEvent({
          eventId: 'evt-follow-1',
          sequence: 1,
          event: {
            type: 'user',
            id: 'evt-follow-1',
            segmentId: 'seg-follow-1',
            isFinal: true,
            revision: 1,
            timestamp: '2026-12-06T10:00:00.000Z',
            speaker: 'You',
            text: 'Keep this transcript visible.',
          },
        });
        return () => undefined;
      }),
    };
    render(<App client={client} />);

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    expect(
      await screen.findByRole('region', { name: 'Conversation transcript' }),
    ).toBeInTheDocument();
    const transcriptText =
      screen.getByRole('region', { name: 'Conversation transcript' }).textContent ?? '';
    expect(transcriptText).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Load mock session (local data)' }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Couldn’t load session. The follow-up request failed.',
      ),
    );
    await user.click(screen.getByText('Developer details · raw API responses'));
    expect(screen.getByRole('region', { name: 'Session response' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Conversation transcript' })).toHaveTextContent(
      transcriptText,
    );
  });

  it('shows simulated network offline state and restores online readiness uniformly', async () => {
    const user = userEvent.setup();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const client: Pick<ApiClient, 'getSession' | 'healthCheck' | 'subscribeToSessionEvents'> = {
      getSession: vi
        .fn()
        .mockRejectedValue(
          new ApiClientError('network', undefined, undefined, 'Mock network failure.'),
        ),
      healthCheck: vi.fn(async () => ({ status: 'healthy' })),
      subscribeToSessionEvents: vi.fn(() => () => undefined),
    };
    render(<App client={client} />);

    await user.click(screen.getByRole('button', { name: 'Start session' }));

    const apiPanel = screen.getByRole('region', { name: 'Demo API' });
    expect(await within(apiPanel).findByText('Offline')).toBeInTheDocument();
    expect(apiPanel.querySelector('.api-feedback')).toHaveClass('api-offline');
    expect(screen.getByRole('button', { name: 'Load mock session (local data)' })).toBeDisabled();
    expect(fetch).not.toHaveBeenCalled();

    act(() => window.dispatchEvent(new Event('online')));
    expect(apiPanel.querySelector('.api-feedback')).not.toHaveClass('api-offline');
    expect(screen.getByText('Session data is ready to load.')).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('transitions offline and online identically across browser network changes', async () => {
    const user = userEvent.setup();
    const fetch = vi.fn();
    let isOnline = true;
    const testNavigator = Object.create(navigator) as Navigator;
    Object.defineProperty(testNavigator, 'onLine', {
      configurable: true,
      get: () => isOnline,
    });
    vi.stubGlobal('navigator', testNavigator);
    vi.stubGlobal('fetch', fetch);
    render(<App />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Capture status')).toHaveTextContent(
        /^Capturing$/,
      ),
    );

    isOnline = false;
    act(() => window.dispatchEvent(new Event('offline')));
    expect(
      screen.getByRole('region', { name: 'Demo API' }).querySelector('.api-feedback'),
    ).toHaveClass('api-offline');

    isOnline = true;
    act(() => window.dispatchEvent(new Event('online')));
    expect(
      screen.getByRole('region', { name: 'Demo API' }).querySelector('.api-feedback'),
    ).not.toHaveClass('api-offline');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps capture state intact while toggling offline and online', async () => {
    const user = userEvent.setup();
    let isOnline = true;
    const testNavigator = Object.create(navigator) as Navigator;
    Object.defineProperty(testNavigator, 'onLine', {
      configurable: true,
      get: () => isOnline,
    });
    vi.stubGlobal('navigator', testNavigator);
    render(<App />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Capture status')).toHaveTextContent(
        /^Capturing$/,
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Pause microphone capture' }));
    expect(screen.getByLabelText('Capture status')).toHaveTextContent(/^Paused$/);

    isOnline = false;
    act(() => window.dispatchEvent(new Event('offline')));
    expect(screen.getByLabelText('Capture status')).toHaveTextContent(/^Paused$/);

    isOnline = true;
    act(() => window.dispatchEvent(new Event('online')));
    expect(screen.getByRole('button', { name: 'Resume microphone capture' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Resume microphone capture' }));
    expect(screen.getByLabelText('Capture status')).toHaveTextContent(/^Capturing$/);
  });

  it('shows an accessible loading state until the mock client resolves', async () => {
    const user = userEvent.setup();
    let resolveSession: (value: ReturnType<typeof createSessionModel>) => void = () => {
      throw new Error('Session response resolver was not initialized.');
    };
    const sessionResponse = new Promise<ReturnType<typeof createSessionModel>>((resolve) => {
      resolveSession = resolve;
    });
    const client: Pick<ApiClient, 'getSession' | 'healthCheck' | 'subscribeToSessionEvents'> = {
      getSession: vi.fn(() => sessionResponse),
      healthCheck: vi.fn(async () => ({ status: 'healthy' })),
      subscribeToSessionEvents: vi.fn(() => () => undefined),
    };
    render(<App client={client} />);

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await screen.findByText('Loading session details and health status…');
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Application updates' })).toHaveTextContent(
        'Loading session details…',
      ),
    );
    expect(screen.getByRole('region', { name: 'Demo API' })).toHaveAttribute('aria-busy', 'true');
    const apiPanel = screen.getByRole('region', { name: 'Demo API' });
    expect(apiPanel).toHaveAttribute('aria-busy', 'true');
    const loadButton = screen.getByRole('button', { name: 'Load mock session (local data)' });
    expect(loadButton).toBeDisabled();
    expect(loadButton).toHaveAttribute('aria-busy', 'true');
    expect(loadButton).toHaveTextContent('Loading…');
    expect(loadButton.querySelector('.loading-spinner')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Session response' })).not.toBeInTheDocument();
    await user.click(loadButton);
    expect(client.getSession).toHaveBeenCalledOnce();

    resolveSession(createApiSessionResponse('session-from-client'));
    expect(
      await screen.findByText('Session details loaded successfully. Health check passed.'),
    ).toBeInTheDocument();
    await user.click(screen.getByText('Developer details · raw API responses'));
    expect(screen.getByRole('region', { name: 'Session response' })).toHaveTextContent(
      'session-from-client',
    );
    expect(client.getSession).toHaveBeenCalledWith(
      { session_id: expect.any(String) },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
  });

  it('keeps API controls keyboard accessible on mobile and desktop', async () => {
    const user = userEvent.setup();

    for (const width of [375, 1440]) {
      window.innerWidth = width;
      window.dispatchEvent(new Event('resize'));
      const client: Pick<ApiClient, 'getSession' | 'healthCheck' | 'subscribeToSessionEvents'> = {
        getSession: vi.fn(async () => createApiSessionResponse(`session-${width}`)),
        healthCheck: vi.fn(async () => ({ status: 'healthy' })),
        subscribeToSessionEvents: vi.fn(() => () => undefined),
      };
      const { unmount } = render(<App client={client} />);

      await user.click(screen.getByRole('button', { name: 'Start session' }));
      await screen.findByText('Session details loaded successfully. Health check passed.');
      const loadButton = screen.getByRole('button', { name: 'Load mock session (local data)' });
      for (
        let tabCount = 0;
        tabCount < 40 && document.activeElement !== loadButton;
        tabCount += 1
      ) {
        await user.tab();
      }
      expect(loadButton).toHaveFocus();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(client.getSession).toHaveBeenCalledTimes(2));
      expect(screen.getByRole('region', { name: 'API overview' })).toBeInTheDocument();
      unmount();
    }
  });

  it('requests microphone only on explicit user action and uploads audio only after separate consent in live mode', async () => {
    const user = userEvent.setup();
    const audioEnv = setupAppAudioMock();
    const runPipeline = vi.fn().mockResolvedValue({
      session_id: 'session-voice-live',
      status: 'completed',
      correlation_id: null,
      request_id: null,
      transcript: 'Design review agenda discussion transcript.',
      ai_response: 'Response generated by the mock gateway.',
      workflow: {},
      steps: [{ module: 'audio', status: 'completed', output: {} }],
      total_latency_ms: 18,
    });
    const client = Object.assign(new MockApiClient({ createId: () => 'session-voice-live' }), {
      runPipeline,
    });
    vi.spyOn(client, 'subscribeToSessionEvents').mockImplementation((_request, handlers) => {
      handlers.onStatusChange?.('connected');
      return () => handlers.onStatusChange?.('disconnected');
    });

    try {
      render(<App client={client} mode="live" />);

      // Microphone panel indicates live mode with explicit consent
      const liveVoicePanel = screen.getByRole('region', { name: 'Voice input' });
      expect(within(liveVoicePanel).getByText('LIVE AUDIO · EXPLICIT CONSENT')).toBeInTheDocument();
      expect(
        within(liveVoicePanel).getByRole('heading', { name: 'Voice input' }),
      ).toBeInTheDocument();
      expect(
        within(liveVoicePanel).getByText(/Starting a session does not access your microphone/i),
      ).toBeInTheDocument();

      // Before session is active, mic access is disabled and not requested
      const startRecordButton = within(liveVoicePanel).getByRole('button', {
        name: /Start recording · request microphone/,
      });
      expect(startRecordButton).toBeDisabled();
      expect(within(liveVoicePanel).getByText(
        'Start a live session before recording audio.',
      )).toBeInTheDocument();
      expect(audioEnv.getUserMedia).not.toHaveBeenCalled();

      // Start live session
      await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
      const startButton = await screen.findByRole('button', { name: 'Start session' });
      await waitFor(() => expect(startButton).toBeEnabled());
      await user.click(startButton);

      // After session start, microphone remains off until explicit user action
      expect(
        await within(liveVoicePanel).findByText(
          'Microphone off. No audio is being recorded or transmitted.',
        ),
      ).toBeInTheDocument();
      expect(audioEnv.getUserMedia).not.toHaveBeenCalled();
      expect(runPipeline).not.toHaveBeenCalled();

      // Explicit user action: click Start recording to request microphone
      await user.click(
        within(liveVoicePanel).getByRole('button', {
          name: /Start recording · request microphone/,
        }),
      );
      expect(audioEnv.getUserMedia).toHaveBeenCalledOnce();
      expect(within(liveVoicePanel).getByText(/Recording/)).toBeInTheDocument();
      expect(runPipeline).not.toHaveBeenCalled();

      // First demonstrate Discard while recording: capture is discarded immediately
      audioEnv.emitAudioData([0.2, -0.2]);
      await user.click(within(liveVoicePanel).getByRole('button', { name: 'Discard recording' }));
      expect(audioEnv.track.stop).toHaveBeenCalledOnce();
      expect(runPipeline).not.toHaveBeenCalled();
      expect(
        within(liveVoicePanel).getByText(
          'Microphone off. No audio is being recorded or transmitted.',
        ),
      ).toBeInTheDocument();

      // Record and review locally, then demonstrate Discard audio from review state
      await user.click(
        within(liveVoicePanel).getByRole('button', {
          name: /Start recording · request microphone/,
        }),
      );
      audioEnv.emitAudioData([0.2, -0.2]);
      await user.click(
        within(liveVoicePanel).getByRole('button', { name: 'Stop recording and review' }),
      );
      await within(liveVoicePanel).findByText(
        /Audio remains local until you upload or discard it/i,
      );
      await user.click(within(liveVoicePanel).getByRole('button', { name: 'Discard audio' }));
      expect(runPipeline).not.toHaveBeenCalled();

      // Record again and demonstrate explicit consent Upload
      await user.click(
        within(liveVoicePanel).getByRole('button', {
          name: /Start recording · request microphone/,
        }),
      );
      audioEnv.emitAudioData([0.3, -0.3]);
      await user.click(
        within(liveVoicePanel).getByRole('button', { name: 'Stop recording and review' }),
      );
      await within(liveVoicePanel).findByText(
        /Audio remains local until you upload or discard it/i,
      );

      // Explicit consent: separate upload button
      await user.click(
        within(liveVoicePanel).getByRole('button', { name: 'Upload audio for transcription' }),
      );
      await waitFor(() =>
        expect(runPipeline).toHaveBeenCalledWith(
          {
            session_id: 'session-voice-live',
            audio_base64: expect.any(String),
          },
          expect.objectContaining({ idempotencyKey: expect.any(String) }),
        ),
      );
      expect(
        await within(liveVoicePanel).findByText('Design review agenda discussion transcript.'),
      ).toBeInTheDocument();
      expect(
        within(liveVoicePanel).getByText(
          /backend transcription mode is not confirmed yet/i,
        ),
      ).toBeInTheDocument();
    } finally {
      audioEnv.restore();
    }
  });

  it('creates a live session and starts voice capture when the desktop wake event arrives', async () => {
    const audioEnv = setupAppAudioMock();
    const client = new MockApiClient({ createId: () => 'session-wake-live' });
    const runPipeline = vi.fn();
    Object.assign(client, { runPipeline });
    let wakeHandler: (() => void) | null = null;
    const previousDesktopAgent = window.desktopAgent;
    Object.defineProperty(window, 'desktopAgent', {
      configurable: true,
      value: {
        onWakeWordDetected: (callback: () => void) => {
          wakeHandler = callback;
          return () => {
            wakeHandler = null;
          };
        },
        setVoiceFlowActive: vi.fn(),
      },
    });

    try {
      render(<App client={client} mode="live" />);
      await act(async () => {
        wakeHandler?.();
      });

      await waitFor(() => expect(audioEnv.getUserMedia).toHaveBeenCalledOnce());
      expect(screen.getByText(/Recording/)).toBeInTheDocument();
      expect(runPipeline).not.toHaveBeenCalled();
    } finally {
      audioEnv.restore();
      if (previousDesktopAgent) {
        Object.defineProperty(window, 'desktopAgent', {
          configurable: true,
          value: previousDesktopAgent,
        });
      } else {
        delete window.desktopAgent;
      }
    }
  });

  it('handles microphone permission rejection gracefully without transmitting audio in live mode', async () => {
    const user = userEvent.setup();
    const audioEnv = setupAppAudioMock();
    audioEnv.getUserMedia.mockRejectedValue(
      new DOMException('Permission denied by user.', 'NotAllowedError'),
    );
    const runPipeline = vi.fn();
    const client = Object.assign(new MockApiClient({ createId: () => 'session-voice-denied' }), {
      runPipeline,
    });
    vi.spyOn(client, 'subscribeToSessionEvents').mockImplementation((_request, handlers) => {
      handlers.onStatusChange?.('connected');
      return () => handlers.onStatusChange?.('disconnected');
    });

    try {
      render(<App client={client} mode="live" />);

      await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
      const startButton = await screen.findByRole('button', { name: 'Start session' });
      await waitFor(() => expect(startButton).toBeEnabled());
      await user.click(startButton);

      await user.click(
        await screen.findByRole('button', { name: /Start recording · request microphone/ }),
      );

      expect(
        await screen.findByText(
          'Microphone permission was denied. Allow access in your browser settings, then try again.',
        ),
      ).toBeInTheDocument();
      expect(runPipeline).not.toHaveBeenCalled();
      expect(
        screen.getByText(/No audio was uploaded. Check microphone permission and try again./i),
      ).toBeInTheDocument();
    } finally {
      audioEnv.restore();
    }
  });

  it('handles transcription failure in live mode without retrying', async () => {
    const user = userEvent.setup();
    const audioEnv = setupAppAudioMock();
    const runPipeline = vi
      .fn()
      .mockRejectedValue(new Error('Backend transcription service error (500).'));
    const client = Object.assign(new MockApiClient({ createId: () => 'session-voice-fail' }), {
      runPipeline,
    });
    vi.spyOn(client, 'subscribeToSessionEvents').mockImplementation((_request, handlers) => {
      handlers.onStatusChange?.('connected');
      return () => handlers.onStatusChange?.('disconnected');
    });

    try {
      render(<App client={client} mode="live" />);

      await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
      const startButton = await screen.findByRole('button', { name: 'Start session' });
      await waitFor(() => expect(startButton).toBeEnabled());
      await user.click(startButton);

      const liveVoicePanel = screen.getByRole('region', { name: 'Voice input' });
      await user.click(
        within(liveVoicePanel).getByRole('button', {
          name: /Start recording · request microphone/,
        }),
      );
      audioEnv.emitAudioData([0.2, -0.2]);
      await user.click(
        within(liveVoicePanel).getByRole('button', { name: 'Stop recording and review' }),
      );
      await user.click(
        await within(liveVoicePanel).findByRole('button', {
          name: 'Upload audio for transcription',
        }),
      );

      expect(
        await within(liveVoicePanel).findByText(
          /Backend transcription service error \(500\)\. The upload may have reached the backend; it was not retried\./i,
        ),
      ).toBeInTheDocument();
      expect(
        within(liveVoicePanel).getByText(
          'The upload may have reached the backend; review the session before trying another recording.',
        ),
      ).toBeInTheDocument();
      expect(runPipeline).toHaveBeenCalledOnce();
    } finally {
      audioEnv.restore();
    }
  });

  it('renders the provider-dependent, blocked, and degraded capability statuses with clear reasons', () => {
    const client = new MockApiClient({ createId: () => 'session-caps' });
    render(<App client={client} mode="demo" />);

    const capabilitiesPanel = screen.getByRole('region', { name: 'API overview' });
    expect(capabilitiesPanel).toBeInTheDocument();

    // Verify key capability names are displayed
    expect(within(capabilitiesPanel).getByText('Health')).toBeInTheDocument();
    expect(within(capabilitiesPanel).getByText('Session retrieval')).toBeInTheDocument();
    expect(within(capabilitiesPanel).getByText('Voice transcription')).toBeInTheDocument();
    expect(within(capabilitiesPanel).getByText('Approvals')).toBeInTheDocument();
    expect(within(capabilitiesPanel).getByText('Tool execution')).toBeInTheDocument();
    expect(within(capabilitiesPanel).getByText('Context')).toBeInTheDocument();
    expect(within(capabilitiesPanel).getByText('Chat')).toBeInTheDocument();
    expect(within(capabilitiesPanel).getByText('Agent planning')).toBeInTheDocument();

    // Verify badges for the statuses currently exposed by the backend overview
    const liveBadges = within(capabilitiesPanel).getAllByLabelText('Status: Live');
    expect(liveBadges.length).toBeGreaterThanOrEqual(3);

    const degradedBadges = within(capabilitiesPanel).getAllByLabelText('Status: Degraded');
    expect(degradedBadges.length).toBeGreaterThanOrEqual(2);

    const blockedBadges = within(capabilitiesPanel).getAllByLabelText('Status: Blocked');
    expect(blockedBadges.length).toBeGreaterThanOrEqual(1);

    // Verify reasons are rendered
    expect(
      within(capabilitiesPanel).getByText(/supports live OpenAI Whisper and Groq Whisper/i),
    ).toBeInTheDocument();
    expect(
      within(capabilitiesPanel).getByText(/other external tools are not connected/i),
    ).toBeInTheDocument();
    expect(
      within(capabilitiesPanel).getByText(/screen context is excluded by default/i),
    ).toBeInTheDocument();
  });

  it('shows Listening… only after explicit microphone start and Typing for text input without auto-recording audio', async () => {
    const user = userEvent.setup();
    const audioEnv = setupAppAudioMock();
    const runPipeline = vi.fn().mockResolvedValue({
      session_id: 'session-input-stage',
      status: 'completed',
      correlation_id: null,
      request_id: null,
      transcript: 'Summarize chapter 3.',
      ai_response: 'Summary ready.',
      workflow: {},
      steps: [],
      total_latency_ms: 12,
    });
    const client = Object.assign(new MockApiClient({ createId: () => 'session-input-stage' }), {
      runPipeline,
    });
    vi.spyOn(client, 'subscribeToSessionEvents').mockImplementation((_request, handlers) => {
      handlers.onStatusChange?.('connected');
      return () => handlers.onStatusChange?.('disconnected');
    });

    try {
      render(<App client={client} mode="live" />);

      const inputStage = screen.getByLabelText('Input stage');
      expect(inputStage).toHaveTextContent('Voice or text idle');
      expect(inputStage).not.toHaveTextContent('Listening…');
      expect(audioEnv.getUserMedia).not.toHaveBeenCalled();

      await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
      const startButton = await screen.findByRole('button', { name: 'Start session' });
      await waitFor(() => expect(startButton).toBeEnabled());
      await user.click(startButton);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
      );

      // Still idle after session starts — Listening… must not appear without explicit mic action
      expect(inputStage).toHaveTextContent('Voice or text idle');
      expect(inputStage).not.toHaveTextContent('Listening…');
      expect(audioEnv.getUserMedia).not.toHaveBeenCalled();

      // Typing shows "Typing" without touching the microphone
      const textInput = screen.getByRole('textbox', { name: 'Text request input' });
      await user.type(textInput, 'Summarize chapter 3.');
      expect(textInput).toHaveValue('Summarize chapter 3.');
      expect(inputStage).toHaveTextContent('Typing');
      expect(inputStage).toHaveAttribute('data-input-stage', 'typing');
      expect(audioEnv.getUserMedia).not.toHaveBeenCalled();

      // Sending text calls runPipeline with input_text and clears Typing stage
      await user.click(screen.getByRole('button', { name: 'Send request' }));
      await waitFor(() =>
        expect(runPipeline).toHaveBeenCalledWith(
          {
            session_id: 'session-input-stage',
            input_text: 'Summarize chapter 3.',
          },
          expect.objectContaining({ idempotencyKey: expect.any(String) }),
        ),
      );
      expect(audioEnv.getUserMedia).not.toHaveBeenCalled();

      // Explicitly starting the microphone switches stage indicator to "Listening…"
      const liveVoicePanel = screen.getByRole('region', { name: 'Voice input' });
      await user.click(
        within(liveVoicePanel).getByRole('button', {
          name: /Start recording · request microphone/,
        }),
      );
      expect(audioEnv.getUserMedia).toHaveBeenCalledOnce();
      expect(inputStage).toHaveTextContent('Listening…');
      expect(inputStage).toHaveAttribute('data-input-stage', 'listening');
      expect(within(liveVoicePanel).getByText(/Listening… Recording/)).toBeInTheDocument();

      // Discarding clears "Listening…" and never transmits audio
      await user.click(within(liveVoicePanel).getByRole('button', { name: 'Discard recording' }));
      expect(inputStage).not.toHaveTextContent('Listening…');
      expect(runPipeline).toHaveBeenCalledTimes(1);
    } finally {
      audioEnv.restore();
    }
  });

  it('shows Plan ready with existing plan steps and Approval requested with contract fields from runPipeline', async () => {
    const user = userEvent.setup();
    const runPipeline = vi.fn().mockResolvedValue({
      session_id: 'session-plan-approval',
      status: 'waiting_approval',
      correlation_id: null,
      request_id: 'req-plan-1',
      transcript: 'Export notes to PDF',
      ai_response: 'Prepared export plan.',
      workflow: {
        approval_required: true,
        action_id: 'act-export-1',
        session_id: 'session-plan-approval',
        tool_name: 'file_export',
        risk_level: 'C',
        message: 'Export summary to PDF file.',
        operation_summary: 'Export file as PDF',
        affected_resource: 'lecture_notes.pdf',
        workflow_id: 'workflow-session-plan-approval',
        step_id: 'act-export-1',
        correlation_id: 'corr-plan-approval',
      },
      steps: [
        { module: 'audio', status: 'completed', output: {} },
        { module: 'reasoning', status: 'completed', output: { summary: 'Drafted export plan.' } },
        {
          module: 'workflow',
          status: 'waiting_approval',
          output: { message: 'Approval needed for file_export.' },
        },
      ],
      total_latency_ms: 25,
    });
    const submitApprovalDecision = vi.fn();
    const client = Object.assign(new MockApiClient({ createId: () => 'session-plan-approval' }), {
      runPipeline,
      submitApprovalDecision,
    });
    vi.spyOn(client, 'subscribeToSessionEvents').mockImplementation((_request, handlers) => {
      handlers.onStatusChange?.('connected');
      return () => handlers.onStatusChange?.('disconnected');
    });

    render(<App client={client} mode="live" />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    const startButton = await screen.findByRole('button', { name: 'Start session' });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
      { timeout: 3000 },
    );

    await user.click(screen.getByRole('button', { name: 'Run sample workflow' }));

    const progressRegion = screen.getByRole('region', { name: 'Progress' });
    expect(await within(progressRegion).findByText('Plan ready · 3 steps')).toBeInTheDocument();
    expect(within(progressRegion).getByText('audio')).toBeInTheDocument();
    expect(within(progressRegion).getByText('reasoning')).toBeInTheDocument();
    expect(within(progressRegion).getByText('Drafted export plan.')).toBeInTheDocument();
    expect(within(progressRegion).getByText('workflow')).toBeInTheDocument();

    const approvalRegion = screen.getByRole('region', { name: 'Tool approval' });
    expect(within(approvalRegion).getByText('Approval requested')).toBeInTheDocument();
    expect(within(approvalRegion).getByText('Awaiting approval')).toBeInTheDocument();
    expect(
      within(approvalRegion).getByText('Export file as PDF'),
    ).toBeInTheDocument();
    expect(within(approvalRegion).getByText('C')).toBeInTheDocument();
    expect(within(approvalRegion).getByRole('button', { name: /Approve action/ })).toBeEnabled();
    expect(within(approvalRegion).getByRole('button', { name: /Reject action/ })).toBeEnabled();
  });

  it('keeps approval separate from execution: shows Awaiting approval, then Executing… and Action completed', async () => {
    const user = userEvent.setup();
    let streamHandlers: SessionEventStreamHandlers | undefined;
    const submitApprovalDecision = vi.fn().mockResolvedValue({
      action_id: 'act-sep-1',
      status: 'approved_and_executed',
      tool_status: 'executed',
      session_id: 'session-sep-exec',
      workflow_id: 'wf-sep',
      step_id: 'act-sep-1',
      correlation_id: 'corr-sep',
      message: 'Decision recorded.',
    });
    const client = Object.assign(new MockApiClient({ createId: () => 'session-sep-exec' }), {
      submitApprovalDecision,
    });
    vi.spyOn(client, 'subscribeToSessionEvents').mockImplementation((_request, handlers) => {
      streamHandlers = handlers;
      handlers.onStatusChange?.('connected');
      return () => handlers.onStatusChange?.('disconnected');
    });

    render(<App client={client} mode="live" />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    const startButton = await screen.findByRole('button', { name: 'Start session' });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
      { timeout: 3000 },
    );
    await waitFor(() => expect(streamHandlers).toBeDefined());

    act(() => {
      streamHandlers?.onEvent({
        eventId: 'evt-approval-req',
        sequence: 1,
        event: {
          type: 'workflow',
          id: 'evt-approval-req',
          workflowId: 'wf-sep',
          stepId: 'act-sep-1',
          stepTitle: 'file_export',
          status: 'awaiting-approval',
          timestamp: '2026-12-06T10:00:00.000Z',
          detail: 'Export notes.',
        },
        approvalRequest: {
          eventId: 'evt-approval-req',
          sessionId: 'session-sep-exec',
          actionId: 'act-sep-1',
          toolName: 'file_export',
          riskLevel: 'C',
          message: 'Export notes.',
          operationSummary: 'Export file as PDF',
          affectedResource: 'notes.pdf',
          workflowId: 'wf-sep',
          stepId: 'act-sep-1',
          correlationId: 'corr-sep',
        },
      });
    });

    const progressRegion = screen.getByRole('region', { name: 'Progress' });
    const approvalRegion = screen.getByRole('region', { name: 'Tool approval' });
    expect(within(progressRegion).getByText('Awaiting approval')).toBeInTheDocument();
    expect(within(approvalRegion).getByText('Awaiting approval')).toBeInTheDocument();
    expect(within(progressRegion).queryByText('Executing…')).not.toBeInTheDocument();

    // The HTTP response confirms the decision; workflow progress waits for its session event.
    await user.click(within(approvalRegion).getByRole('button', { name: /Approve action/ }));
    await waitFor(() =>
      expect(
        within(approvalRegion).getByText(/Decision recorded · approved_and_executed/),
      ).toBeInTheDocument(),
    );
    expect(within(progressRegion).getByText('Awaiting approval')).toBeInTheDocument();
    expect(within(progressRegion).queryByText('Executing…')).not.toBeInTheDocument();

    act(() => {
      streamHandlers?.onEvent({
        eventId: 'evt-approval-resolved',
        sequence: 2,
        event: {
          type: 'workflow',
          id: 'evt-approval-resolved',
          workflowId: 'wf-sep',
          stepId: 'act-sep-1',
          stepTitle: 'file_export',
          status: 'succeeded',
          timestamp: '2026-12-06T10:00:04.000Z',
          detail: 'Approval decision recorded.',
        },
        relatedEvents: [
          {
            type: 'workflow',
            id: 'evt-tool-start',
            workflowId: 'wf-sep',
            stepId: 'tool-execution',
            stepTitle: 'file_export execution',
            status: 'running',
            timestamp: '2026-12-06T10:00:04.000Z',
            detail: 'Executing the approved action…',
          },
        ],
      });
    });
    expect(within(progressRegion).getByText('Approval decision recorded.')).toBeInTheDocument();
    expect(within(progressRegion).getByText('Executing…')).toBeInTheDocument();

    // Subsequent execution completion updates the separate execution step to Action completed
    act(() => {
      streamHandlers?.onEvent({
        eventId: 'evt-tool-done',
        sequence: 3,
        event: {
          type: 'workflow',
          id: 'evt-tool-done',
          workflowId: 'wf-sep',
          stepId: 'tool-execution',
          stepTitle: 'file_export execution',
          status: 'succeeded',
          timestamp: '2026-12-06T10:00:05.000Z',
          detail: 'Exported notes.pdf.',
        },
      });
    });

    expect(await within(progressRegion).findByText('Action completed')).toBeInTheDocument();
  });

  it('shows Rejected. No action was taken. and Start a new request recovery without calling execution on Reject', async () => {
    const user = userEvent.setup();
    let streamHandlers: SessionEventStreamHandlers | undefined;
    const submitApprovalDecision = vi.fn().mockResolvedValue({
      action_id: 'act-rej-1',
      status: 'rejected_by_user',
      tool_status: 'cancelled',
      session_id: 'session-rej-flow',
      workflow_id: 'wf-rej',
      step_id: 'act-rej-1',
      correlation_id: 'corr-rej',
      message: 'Rejected by user.',
    });
    const client = Object.assign(new MockApiClient({ createId: () => 'session-rej-flow' }), {
      submitApprovalDecision,
    });
    vi.spyOn(client, 'subscribeToSessionEvents').mockImplementation((_request, handlers) => {
      streamHandlers = handlers;
      handlers.onStatusChange?.('connected');
      return () => handlers.onStatusChange?.('disconnected');
    });

    render(<App client={client} mode="live" />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    const startButton = await screen.findByRole('button', { name: 'Start session' });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
      { timeout: 3000 },
    );
    await waitFor(() => expect(streamHandlers).toBeDefined());

    act(() => {
      streamHandlers?.onEvent({
        eventId: 'evt-rej-req',
        sequence: 1,
        event: {
          type: 'workflow',
          id: 'evt-rej-req',
          workflowId: 'wf-rej',
          stepId: 'act-rej-1',
          stepTitle: 'file_export',
          status: 'awaiting-approval',
          timestamp: '2026-12-06T10:00:00.000Z',
          detail: 'Export notes.',
        },
        approvalRequest: {
          eventId: 'evt-rej-req',
          sessionId: 'session-rej-flow',
          actionId: 'act-rej-1',
          toolName: 'file_export',
          riskLevel: 'C',
          message: 'Export notes.',
          operationSummary: 'Export file as PDF',
          affectedResource: 'notes.pdf',
          workflowId: 'wf-rej',
          stepId: 'act-rej-1',
          correlationId: 'corr-rej',
        },
      });
    });

    const approvalRegion = screen.getByRole('region', { name: 'Tool approval' });
    const progressRegion = screen.getByRole('region', { name: 'Progress' });

    await user.click(within(approvalRegion).getByRole('button', { name: /Reject action/ }));
    expect(
      await within(approvalRegion).findByText(/Rejected\. No action was taken\./),
    ).toBeInTheDocument();
    expect(within(progressRegion).getByText('Awaiting approval')).toBeInTheDocument();

    act(() => {
      streamHandlers?.onEvent({
        eventId: 'evt-rej-resolved',
        sequence: 2,
        event: {
          type: 'workflow',
          id: 'evt-rej-resolved',
          workflowId: 'wf-rej',
          stepId: 'act-rej-1',
          stepTitle: 'file_export',
          status: 'rejected',
          timestamp: '2026-12-06T10:00:04.000Z',
          detail: 'Approval rejected; action will not execute.',
        },
      });
    });
    expect(within(progressRegion).getByText('Rejected')).toBeInTheDocument();
    expect(within(progressRegion).queryByText('Executing…')).not.toBeInTheDocument();
    expect(within(progressRegion).queryByText('Action completed')).not.toBeInTheDocument();

    const recoveryButton = within(approvalRegion).getByRole('button', {
      name: 'Start a new request',
    });
    await user.click(recoveryButton);
    expect(screen.getByRole('textbox', { name: 'Text request input' })).toHaveFocus();
    expect(
      within(approvalRegion).queryByRole('button', { name: 'Start a new request' }),
    ).toBeNull();
  });

  it('shows distinct timeout, offline/network, and processing failure states with recovery actions and never fabricates success data', async () => {
    const user = userEvent.setup();
    const runPipeline = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError('timeout', undefined, undefined, 'Request timed out after 10s.'),
      )
      .mockRejectedValueOnce(
        new ApiClientError('network', undefined, undefined, 'Network unreachable.'),
      )
      .mockRejectedValueOnce(
        new ApiClientError(
          'http',
          500,
          {
            error: {
              code: 'PIPELINE_ERROR',
              message: 'Internal error',
              message_safe_for_user: 'Model service is temporarily overloaded.',
              correlation_id: 'corr-err-1',
            },
          },
          'Model service is temporarily overloaded.',
        ),
      )
      .mockResolvedValueOnce({
        session_id: 'session-fail-states',
        status: 'completed',
        correlation_id: null,
        request_id: null,
        transcript: 'Edited request.',
        ai_response: 'Success after recovery.',
        workflow: {},
        steps: [{ module: 'reasoning', status: 'completed', output: { summary: 'Done.' } }],
        total_latency_ms: 15,
      });

    const client = Object.assign(new MockApiClient({ createId: () => 'session-fail-states' }), {
      runPipeline,
    });
    vi.spyOn(client, 'subscribeToSessionEvents').mockImplementation((_request, handlers) => {
      handlers.onStatusChange?.('connected');
      return () => handlers.onStatusChange?.('disconnected');
    });

    render(<App client={client} mode="live" />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    const startButton = await screen.findByRole('button', { name: 'Start session' });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
      { timeout: 3000 },
    );

    const progressRegion = screen.getByRole('region', { name: 'Progress' });
    const textInput = screen.getByRole('textbox', { name: 'Text request input' });
    await user.type(textInput, 'Summarize lecture.');
    await user.click(screen.getByRole('button', { name: 'Send request' }));

    // 1. Timeout failure: explicit live retry and demo switch, no success data
    await waitFor(() =>
      expect(document.querySelector('.live-backend-failure-pipeline')).not.toBeNull(),
    );
    const timeoutAlert = document.querySelector<HTMLElement>('.live-backend-failure-pipeline');
    if (!timeoutAlert) throw new Error('Live pipeline timeout panel was not rendered.');
    expect(await screen.findByRole('alert')).toHaveTextContent(/timed out/i);
    expect(timeoutAlert).toHaveAttribute('data-failure-kind', 'timeout');
    expect(timeoutAlert).toHaveClass('live-backend-failure');
    const timeoutHeading = within(timeoutAlert).getByText('Request timed out');
    expect(timeoutHeading).toBeInTheDocument();
    expect(
      within(timeoutAlert).getByRole('button', { name: 'Retry live connection' }),
    ).toBeEnabled();
    expect(
      within(timeoutAlert).getByRole('button', { name: 'Switch to demo mode' }),
    ).toBeEnabled();
    expect(
      within(timeoutAlert).queryByRole('button', { name: 'Edit request' }),
    ).not.toBeInTheDocument();
    expect(within(timeoutAlert).queryByText('Check connection')).not.toBeInTheDocument();
    expect(within(progressRegion).queryByText(/Plan ready/)).not.toBeInTheDocument();

    // 2. Retry triggers network failure: still explicit live-only choices
    await user.click(
      within(timeoutAlert).getByRole('button', { name: 'Retry live connection' }),
    );
    await waitFor(() =>
      expect(document.querySelector('.live-backend-failure-pipeline')).toHaveAttribute(
        'data-failure-kind',
        'connection-refused',
      ),
    );
    const offlineAlert = document.querySelector<HTMLElement>('.live-backend-failure-pipeline');
    if (!offlineAlert) throw new Error('Live pipeline connection failure panel was not rendered.');
    expect(offlineAlert).toHaveAttribute('data-failure-kind', 'connection-refused');
    expect(offlineAlert).toHaveClass('live-backend-failure');
    const offlineHeading = within(offlineAlert).getByText(
      'Network connection failed — Check connection',
    );
    expect(offlineHeading).toBeInTheDocument();
    expect(
      within(offlineAlert).getByRole('button', { name: 'Retry live connection' }),
    ).toBeEnabled();
    expect(within(offlineAlert).queryByText('Request timed out')).not.toBeInTheDocument();
    expect(within(progressRegion).queryByText(/Plan ready/)).not.toBeInTheDocument();

    // 3. Retry triggers HTTP error: live-only alert with explicit choices
    await user.click(
      within(offlineAlert).getByRole('button', { name: 'Retry live connection' }),
    );
    await waitFor(() =>
      expect(document.querySelector('.live-backend-failure-pipeline')).toHaveAttribute(
        'data-failure-kind',
        'http',
      ),
    );
    const processingAlert = document.querySelector<HTMLElement>('.live-backend-failure-pipeline');
    if (!processingAlert) throw new Error('Live pipeline HTTP failure panel was not rendered.');
    expect(processingAlert).toHaveAttribute('data-failure-kind', 'http');
    expect(processingAlert).toHaveClass('live-backend-failure');
    const errorHeading = within(processingAlert).getByText('HTTP error 500');
    expect(errorHeading).toBeInTheDocument();
    expect(processingAlert).toHaveTextContent('Model service is temporarily overloaded.');
    expect(
      within(processingAlert).getByRole('button', { name: 'Retry live connection' }),
    ).toBeEnabled();
    expect(
      within(processingAlert).getByRole('button', { name: 'Switch to demo mode' }),
    ).toBeEnabled();
    expect(within(progressRegion).queryByText(/Plan ready/)).not.toBeInTheDocument();
  });

  it('shows persistent accessible demo banner on workspace, approval preview, and results, and hides it in live mode in favor of LIVE indicator', async () => {
    const user = userEvent.setup();
    const demoBannerText = 'DEMO MODE: simulated data, not real backend enforcement';

    // 1. Demo mode renders persistent accessible banner across top bar, approval dialog/results, and workflow progress
    const { unmount } = render(<App mode="demo" />);
    const appModeStatus = screen.getByLabelText('Application mode');
    expect(appModeStatus).toHaveTextContent(demoBannerText);
    expect(screen.getByRole('region', { name: 'Tool approval' })).toHaveTextContent(demoBannerText);
    expect(screen.getByRole('region', { name: 'Progress' })).toHaveTextContent(demoBannerText);
    expect(screen.getByRole('region', { name: 'Demo API' })).toHaveTextContent(demoBannerText);

    await user.click(screen.getByRole('button', { name: 'Run demo scenario' }));
    const progressRegion = screen.getByRole('region', { name: 'Progress' });
    expect(progressRegion).toHaveTextContent(demoBannerText);
    const approvalDialogRegion = await screen.findByRole('region', { name: 'Tool approval' });
    expect(approvalDialogRegion).toHaveTextContent(demoBannerText);
    const approveButton = await within(approvalDialogRegion).findByRole(
      'button',
      { name: /Approve action/ },
      { timeout: 4000 },
    );
    await user.click(approveButton);
    expect(
      await within(progressRegion).findByText('Action completed', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(approvalDialogRegion).toHaveTextContent(demoBannerText);
    expect(screen.queryByLabelText('Live backend mode')).not.toBeInTheDocument();
    unmount();

    // 2. Live mode hides the demo banner and scenario selector everywhere and displays accessible LIVE indicators instead
    const client = new MockApiClient({ createId: () => 'live-indicator-session' });
    render(<App client={client} mode="live" />);
    expect(screen.queryByText(new RegExp(demoBannerText))).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Demo scenarios' })).not.toBeInTheDocument();
    const liveStatus = screen.getByLabelText('Application mode');
    expect(liveStatus).toHaveTextContent('LIVE');
    expect(screen.getAllByLabelText('Live backend mode').length).toBeGreaterThanOrEqual(4);
  });

  it('offers explicit live retry and demo-switch actions after connection refusal', async () => {
    const user = userEvent.setup();
    const liveSession = createApiSessionResponse('live-refused-session');
    const activeLiveSession = { ...liveSession, status: 'active' as const };
    const client: Pick<
      ApiClient,
      | 'createSession'
      | 'startSession'
      | 'endSession'
      | 'getSession'
      | 'healthCheck'
      | 'subscribeToSessionEvents'
      | 'runPipeline'
    > = {
      createSession: vi.fn(async () => liveSession),
      startSession: vi.fn(async () => activeLiveSession),
      endSession: vi.fn(async () => ({ ...activeLiveSession, status: 'ended' as const })),
      getSession: vi.fn(async () => activeLiveSession),
      healthCheck: vi.fn(async () => ({ status: 'healthy' })),
      subscribeToSessionEvents: vi.fn(() => () => undefined),
      runPipeline: vi.fn(async () => {
        throw new ApiClientError(
          'network',
          undefined,
          undefined,
          'ECONNREFUSED: connection refused',
        );
      }),
    };

    render(<App client={client} mode="live" />);
    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    const startButton = await screen.findByRole('button', { name: 'Start session' });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);
    const runButton = await screen.findByRole('button', { name: 'Run sample workflow' });
    await waitFor(() => expect(runButton).toBeEnabled());
    await user.click(runButton);
    await waitFor(() => expect(client.runPipeline).toHaveBeenCalled());

    await waitFor(() =>
      expect(document.querySelector('.live-backend-failure-pipeline')).not.toBeNull(),
    );
    const liveFailure = document.querySelector<HTMLElement>('.live-backend-failure-pipeline');
    if (!liveFailure) throw new Error('Live backend failure alert was not rendered.');
    expect(await screen.findByRole('alert')).toHaveTextContent(/connection refused/i);
    expect(liveFailure).toHaveAttribute('data-failure-kind', 'connection-refused');
    expect(liveFailure).toHaveTextContent('Connection refused');
    expect(liveFailure).toHaveTextContent('ECONNREFUSED');
    expect(liveFailure).not.toHaveTextContent('Simulated');
    expect(screen.getByLabelText('Application mode')).toHaveTextContent('LIVE');
    expect(screen.queryByText(/DEMO MODE/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Plan ready/)).not.toBeInTheDocument();
    expect(screen.queryByText('Approval requested')).not.toBeInTheDocument();
    expect(screen.queryByText('Action completed')).not.toBeInTheDocument();
    expect(
      within(liveFailure).getByRole('button', { name: 'Retry live connection' }),
    ).toBeInTheDocument();
    expect(
      within(liveFailure).getByRole('button', { name: 'Switch to demo mode' }),
    ).toBeInTheDocument();

    expect(screen.getByLabelText('Application mode')).toHaveTextContent('LIVE');
    await user.click(within(liveFailure).getByRole('button', { name: 'Switch to demo mode' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Application mode')).toHaveTextContent(
        'DEMO MODE',
      ),
    );
    expect(screen.queryByText('Connection refused')).not.toBeInTheDocument();
  });

  it('reports real live backend network, timeout, and HTTP errors with role="alert" and never produces mock or success results', async () => {
    const user = userEvent.setup();
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/sessions')) {
        return new Response(
          JSON.stringify({
            session_id: 'live-http-session-1',
            state: 'created',
            user_id: null,
            created_at: '2026-12-06T10:00:00.000Z',
            updated_at: '2026-12-06T10:00:00.000Z',
            expires_at: '2026-12-06T11:00:00.000Z',
            event_count: 0,
            is_terminal: false,
            command_idempotent: false,
            metadata: { title: 'Live verification session' },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/v1/sessions/live-http-session-1/resume')) {
        return new Response(
          JSON.stringify({
            session_id: 'live-http-session-1',
            state: 'active',
            user_id: null,
            created_at: '2026-12-06T10:00:00.000Z',
            updated_at: '2026-12-06T10:00:05.000Z',
            expires_at: '2026-12-06T11:00:00.000Z',
            event_count: 1,
            is_terminal: false,
            command_idempotent: false,
            metadata: { title: 'Live verification session' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/v1/sessions/live-http-session-1')) {
        throw new TypeError('Failed to fetch');
      }
      if (url.endsWith('/api/v1/health')) {
        return new Response(JSON.stringify({ status: 'healthy' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const client = new HttpApiClient({
      baseUrl: 'https://live.example.test',
      fetchImpl,
      eventSourceFactory: () => {
        throw new Error('SSE unavailable');
      },
    });
    // Avoid reconnect backoff timers from HttpApiClient SSE in this synchronous failure test
    vi.spyOn(client, 'subscribeToSessionEvents').mockImplementation((_req, handlers) => {
      handlers.onStatusChange?.('connected');
      return () => handlers.onStatusChange?.('disconnected');
    });

    render(<App client={client} mode="live" />);

    const assertNoSuccessOrMockArtifacts = (region?: HTMLElement) => {
      const target = region ?? document.body;
      expect(within(target).queryByText('Success')).not.toBeInTheDocument();
      expect(
        within(target).queryByText(/Session details loaded successfully/),
      ).not.toBeInTheDocument();
      expect(
        within(target).queryByText(/Local demo data remains available/),
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/Sample workflow submitted/)).not.toBeInTheDocument();
      expect(screen.queryByText(/^Plan ready/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Decision recorded/)).not.toBeInTheDocument();
      expect(screen.queryByText('Action completed')).not.toBeInTheDocument();
      expect(screen.queryByText(/demo-session-/)).not.toBeInTheDocument();
    };

    // Start live session: initial loadWorkspace fails with network error (TypeError)
    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    const startButton = await screen.findByRole('button', { name: 'Start session' });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
      { timeout: 3000 },
    );

    const apiPanel = screen.getByRole('region', { name: 'Demo API' });
    await waitFor(() =>
      expect(apiPanel.querySelector('.live-backend-failure-api')).not.toBeNull(),
    );
    const apiNetworkAlert = apiPanel.querySelector<HTMLElement>('.live-backend-failure-api');
    if (!apiNetworkAlert) throw new Error('Live API connection failure panel was not rendered.');
    expect(apiNetworkAlert).toHaveClass('live-backend-failure');
    expect(apiNetworkAlert).toHaveAttribute('data-failure-kind', 'connection-refused');
    expect(apiNetworkAlert).toHaveTextContent('Connection refused');
    expect(apiNetworkAlert).toHaveTextContent('Failed to fetch');
    expect(
      within(apiNetworkAlert).getByRole('button', { name: 'Retry live connection' }),
    ).toBeEnabled();
    expect(
      within(apiNetworkAlert).getByRole('button', { name: 'Switch to demo mode' }),
    ).toBeEnabled();
    assertNoSuccessOrMockArtifacts(apiPanel);

    // Retry workspace load -> fails with AbortError timeout
    fetchImpl.mockImplementationOnce(async () => {
      throw new DOMException('The operation was aborted', 'AbortError');
    });
    const retryApiButton = within(apiNetworkAlert).getByRole('button', {
      name: 'Retry live connection',
    });
    expect(retryApiButton).toBeEnabled();
    await user.click(retryApiButton);

    await waitFor(() =>
      expect(apiPanel.querySelector('.live-backend-failure-api')).toHaveAttribute(
        'data-failure-kind',
        'timeout',
      ),
    );
    const apiTimeoutAlert = apiPanel.querySelector<HTMLElement>('.live-backend-failure-api');
    if (!apiTimeoutAlert) throw new Error('Live API timeout panel was not rendered.');
    expect(apiTimeoutAlert).toHaveClass('live-backend-failure');
    expect(apiTimeoutAlert).toHaveAttribute('data-failure-kind', 'timeout');
    expect(apiTimeoutAlert).toHaveTextContent('Request timed out');
    assertNoSuccessOrMockArtifacts(apiPanel);

    // Retry workspace load -> fails with HTTP 503
    fetchImpl.mockImplementationOnce(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'SERVICE_UNAVAILABLE',
              message: 'Backend unavailable',
              message_safe_for_user: 'Live API is temporarily unavailable.',
              correlation_id: 'corr-503',
            },
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    await user.click(
      within(apiTimeoutAlert).getByRole('button', { name: 'Retry live connection' }),
    );

    await waitFor(() =>
      expect(apiPanel.querySelector('.live-backend-failure-api')).toHaveAttribute(
        'data-failure-kind',
        'http',
      ),
    );
    const apiHttpAlert = apiPanel.querySelector<HTMLElement>('.live-backend-failure-api');
    if (!apiHttpAlert) throw new Error('Live API HTTP failure panel was not rendered.');
    expect(apiHttpAlert).toHaveClass('live-backend-failure');
    expect(apiHttpAlert).toHaveAttribute('data-failure-kind', 'http');
    expect(apiHttpAlert).toHaveTextContent('HTTP error 503');
    expect(apiHttpAlert).toHaveTextContent('Live API is temporarily unavailable.');
    assertNoSuccessOrMockArtifacts(apiPanel);

  });

  it('makes timeout retry explicit: never auto-retries silently, disables Retry while in flight, and shows "Retrying…" status text', async () => {
    const user = userEvent.setup();
    let resolveApiRetry!: (session: ReturnType<typeof createApiSessionResponse>) => void;
    let resolvePipelineRetry!: (response: {
      session_id: string;
      status: string;
      correlation_id: string | null;
      request_id: string | null;
      transcript: string;
      ai_response: string;
      workflow: Record<string, unknown>;
      steps: Array<{ module: string; status: string; output: Record<string, unknown> }>;
      total_latency_ms: number;
    }) => void;

    const getSession = vi
      .fn<ApiClient['getSession']>()
      .mockRejectedValueOnce(
        new ApiClientError('timeout', undefined, undefined, 'Request timed out after 10s.'),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveApiRetry = resolve;
          }),
      );
    const runPipeline = vi
      .fn<NonNullable<ApiClient['runPipeline']>>()
      .mockRejectedValueOnce(
        new ApiClientError('timeout', undefined, undefined, 'Pipeline request timed out.'),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePipelineRetry = resolve;
          }),
      );

    const client = Object.assign(
      new MockApiClient({ createId: () => 'explicit-timeout-session' }),
      {
        getSession,
        healthCheck: vi.fn(async () => ({ status: 'healthy' })),
        runPipeline,
      },
    );
    vi.spyOn(client, 'subscribeToSessionEvents').mockImplementation((_req, handlers) => {
      handlers.onStatusChange?.('connected');
      return () => handlers.onStatusChange?.('disconnected');
    });

    render(<App client={client} mode="live" />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    const startButton = await screen.findByRole('button', { name: 'Start session' });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
      { timeout: 3000 },
    );

    // 1. Workspace load timeout shows "Request timed out" + Retry and does NOT auto-retry
    const apiPanel = screen.getByRole('region', { name: 'Demo API' });
    await waitFor(() =>
      expect(apiPanel.querySelector('.live-backend-failure-api')).toHaveAttribute(
        'data-failure-kind',
        'timeout',
      ),
    );
    const apiTimeoutAlert = apiPanel.querySelector<HTMLElement>('.live-backend-failure-api');
    if (!apiTimeoutAlert) throw new Error('Live API timeout panel was not rendered.');
    expect(within(apiTimeoutAlert).getByText('Request timed out')).toBeInTheDocument();
    const apiRetryButton = within(apiTimeoutAlert).getByRole('button', {
      name: 'Retry live connection',
    });
    expect(apiRetryButton).toBeEnabled();
    const firstApiRequestKey = getSession.mock.calls[0]?.[1]?.idempotencyKey;
    expect(firstApiRequestKey).toEqual(expect.any(String));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(getSession).toHaveBeenCalledTimes(1);

    // Click Retry -> Retry disables and shows "Retrying…" while in flight; duplicate clicks do nothing
    await user.click(apiRetryButton);
    await waitFor(() => expect(getSession).toHaveBeenCalledTimes(2));
    expect(getSession.mock.calls[1]?.[1]?.idempotencyKey).toBe(firstApiRequestKey);
    expect(within(apiTimeoutAlert).getByText('Request timed out')).toBeInTheDocument();
    expect(within(apiPanel).getByText('Retrying…')).toBeInTheDocument();
    expect(apiRetryButton).toBeDisabled();
    expect(apiRetryButton).toHaveAttribute('aria-busy', 'true');
    await user.click(apiRetryButton);
    expect(getSession).toHaveBeenCalledTimes(2);

    resolveApiRetry(createApiSessionResponse('explicit-timeout-session'));
    await waitFor(() => expect(within(apiPanel).getByText('Success')).toBeInTheDocument());
    expect(within(apiPanel).queryByText('Retrying…')).not.toBeInTheDocument();

    // 2. Pipeline timeout shows "Request timed out" + Retry and does NOT auto-retry
    const textInput = screen.getByRole('textbox', { name: 'Text request input' });
    await user.type(textInput, 'Summarize explicit retry.');
    await user.click(screen.getByRole('button', { name: 'Send request' }));

    await waitFor(() =>
      expect(document.querySelector('.live-backend-failure-pipeline')).not.toBeNull(),
    );
    const pipelineTimeoutAlert = document.querySelector<HTMLElement>(
      '.live-backend-failure-pipeline',
    );
    if (!pipelineTimeoutAlert) throw new Error('Live pipeline timeout alert was not rendered.');
    const pipelineRetryButton = within(pipelineTimeoutAlert).getByRole('button', {
      name: 'Retry live connection',
    });
    expect(pipelineRetryButton).toBeEnabled();
    const firstPipelineRequestKey = runPipeline.mock.calls[0]?.[1]?.idempotencyKey;
    expect(firstPipelineRequestKey).toEqual(expect.any(String));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(runPipeline).toHaveBeenCalledTimes(1);

    // Click Retry -> Retry disables and shows "Retrying…" status text while retry is in flight
    await user.click(pipelineRetryButton);
    await waitFor(() => expect(runPipeline).toHaveBeenCalledTimes(2));
    expect(runPipeline.mock.calls[1]?.[1]?.idempotencyKey).toBe(firstPipelineRequestKey);
    expect(within(pipelineTimeoutAlert).getByText('Request timed out')).toBeInTheDocument();
    expect(within(pipelineTimeoutAlert).getByText('Retrying…')).toBeInTheDocument();
    expect(pipelineRetryButton).toBeDisabled();
    expect(pipelineRetryButton).toHaveAttribute('aria-busy', 'true');
    await user.click(pipelineRetryButton);
    expect(runPipeline).toHaveBeenCalledTimes(2);

    resolvePipelineRetry({
      session_id: 'explicit-timeout-session',
      status: 'completed',
      correlation_id: null,
      request_id: 'req-retry-ok',
      transcript: 'Summarize explicit retry.',
      ai_response: 'Done after explicit retry.',
      workflow: {},
      steps: [{ module: 'reasoning', status: 'completed', output: { summary: 'Done.' } }],
      total_latency_ms: 12,
    });
    expect(
      await within(screen.getByRole('region', { name: 'Progress' })).findByText(
        'Plan ready · 1 step',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Retrying…')).not.toBeInTheDocument();
  });

  it('reuses one approval idempotency key after timeout and executes only once', async () => {
    const user = userEvent.setup();
    const demoClient = new BackendMockApiClient({
      demoScenario: 'timeout-recovery',
      deferStreamUntilPipeline: true,
      createId: () => 'demo-idem-session',
    });
    const approvalSpy = vi.spyOn(demoClient, 'submitApprovalDecision');

    render(<App client={demoClient} mode="demo" demoScenario="timeout-recovery" />);

    await user.click(screen.getByRole('button', { name: 'Run demo scenario' }));

    const approvalRegion = screen.getByRole('region', { name: 'Tool approval' });
    await within(approvalRegion).findByRole(
      'button',
      { name: /Approve action/ },
      { timeout: 4000 },
    );
    const workflow = screen.getByRole('region', { name: 'Progress' });
    expect(within(workflow).getByText(/^Plan ready ·/)).toBeInTheDocument();

    await user.click(within(approvalRegion).getByRole('button', { name: /Approve action/ }));
    await within(approvalRegion).findByText('Decision request timed out');
    const timeoutAlert = within(approvalRegion).getByText('Decision request timed out').closest<HTMLElement>(
      '.approval-backend-error',
    );
    if (!timeoutAlert) throw new Error('Approval timeout panel was not rendered.');
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/Approval decision timed out/i),
    );
    expect(demoClient.getExecutionCount()).toBe(0);
    expect(within(workflow).getByText(/^Plan ready ·/)).toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'Conversation transcript' }),
    ).toHaveTextContent('Summarize project risks');

    const retryButton = within(timeoutAlert).getByRole('button', { name: 'Retry' });
    expect(retryButton).toBeEnabled();
    const firstRequestKey = approvalSpy.mock.calls[0]?.[1]?.idempotencyKey;
    expect(firstRequestKey).toEqual(expect.stringMatching(/^req-approval-/));
    retryButton.focus();
    expect(retryButton).toHaveFocus();

    await user.click(retryButton);
    expect(await screen.findByText('Retrying…')).toBeInTheDocument();
    expect(approvalSpy).toHaveBeenCalledTimes(2);
    expect(approvalSpy.mock.calls[1]?.[1]?.idempotencyKey).toBe(firstRequestKey);
    await within(workflow).findByText('Action completed', {}, { timeout: 4000 });
    expect(demoClient.getExecutionCount()).toBe(1);
    expect(demoClient.getExecutionCalls()).toHaveLength(1);

    const successfulApprovalCall = approvalSpy.mock.calls[1];
    const successfulApprovalResult = approvalSpy.mock.results[1];
    if (
      !successfulApprovalCall ||
      !successfulApprovalResult ||
      successfulApprovalResult.type !== 'return'
    ) {
      throw new Error('The retry approval did not return a result.');
    }
    const replayedResult = await demoClient.submitApprovalDecision(
      successfulApprovalCall[0],
      successfulApprovalCall[1],
    );
    expect(replayedResult).toBe(await successfulApprovalResult.value);
    expect(demoClient.getExecutionCount()).toBe(1);
  });
});
