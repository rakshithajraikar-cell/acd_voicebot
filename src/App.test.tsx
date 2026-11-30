import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  BackendMockApiClient,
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
  it('submits a streamed live approval rejection through the typed client and shows its response', async () => {
    const user = userEvent.setup();
    const submitApprovalDecision = vi.fn().mockResolvedValue({
      action_id: 'action-001',
      status: 'rejected_by_user',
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
    await waitFor(() => expect(streamHandlers).toBeDefined());

    const approvalRequest: PendingApprovalRequest = {
      eventId: 'event-approval-1',
      sessionId: 'session-approval',
      actionId: 'action-001',
      toolName: 'Draft agenda',
      riskLevel: 'medium',
      message: 'Create a draft agenda for review.',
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
    await user.click(screen.getByRole('button', { name: 'Reject action' }));

    await waitFor(() =>
      expect(submitApprovalDecision).toHaveBeenCalledWith({
        session_id: 'session-approval',
        action_id: 'action-001',
        approved: false,
      }),
    );
    expect(await screen.findByText('The request was rejected.')).toBeInTheDocument();
    expect(
      screen.getByText('Execution and final workflow state remain unverified.'),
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
      'Typed decision submission available; workflow/executor safety unverified',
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
    const creationAnnouncements = screen
      .getAllByRole('status')
      .filter((status) => status.textContent?.includes('Creating session'));
    expect(creationAnnouncements.length).toBeGreaterThan(0);
    creationAnnouncements.forEach((announcement) =>
      expect(announcement).toHaveAttribute('aria-live', 'polite'),
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Untitled session' })).toBeInTheDocument();
    expect(screen.getAllByText('Creating session…')).toHaveLength(2);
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
    expect(await screen.findByRole('status', { name: 'Session status' })).toHaveTextContent(
      'Active',
    );
    expect(screen.getByText('Starting session…')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Session controls' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(
      screen
        .getByRole('region', { name: 'Session controls' })
        .querySelector('.session-loading-announcement'),
    ).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByRole('button', { name: 'Start session' })).toHaveTextContent('Starting…');
    expect(screen.getByRole('button', { name: 'Start session' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start session' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'End or stop session' })).toHaveFocus(),
    );
    await user.keyboard('{Enter}');
    expect(screen.getByRole('status', { name: 'Session status' })).toHaveTextContent('Ended');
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
      expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(
        /^Capturing$/,
      ),
    );
    expect(screen.getByRole('button', { name: 'Pause microphone capture' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Resume microphone capture' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Pause microphone capture' }));
    expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(/^Paused$/);
    expect(screen.getByRole('button', { name: 'Pause microphone capture' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Resume microphone capture' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Resume microphone capture' }));
    expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(/^Capturing$/);
    expect(screen.getByRole('button', { name: 'Pause microphone capture' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Resume microphone capture' })).toBeDisabled();

    expect(getUserMedia).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('visits every enabled tab stop, activates the context switch with Space, and leaves the final stop', async () => {
    const user = userEvent.setup();
    render(<App />);

    const controls = Array.from(
      document.querySelectorAll<HTMLElement>(
        'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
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
      screen.getByRole('heading', { level: 2, name: 'Product design review' }),
    ).toBeInTheDocument();
  });

  it('shows mock mode and starts a session', async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(screen.getByText('FIXTURE PREVIEW')).toBeInTheDocument();
    const mockStatus = screen.getByRole('status', { name: 'Application mode' });
    expect(mockStatus).toHaveTextContent('FIXTURE PREVIEW');
    expect(mockStatus).toHaveTextContent('Offline-ready sample conversation');
    expect(mockStatus).toHaveTextContent('Simulated, not real backend enforcement.');
    expect(
      within(mockStatus).getByText(/Simulated, not real backend enforcement/),
    ).toBeInTheDocument();

    expect(screen.getByRole('status', { name: 'Session status' })).toHaveTextContent('Ready');
    expect(screen.getByRole('time')).toHaveAttribute('dateTime', expect.stringMatching(/Z$/));
    expect(screen.getByRole('button', { name: 'End or stop session' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Start session' }));
    expect(screen.getByRole('status', { name: 'Session status' })).toHaveTextContent('Active');
    expect(screen.getByRole('region', { name: 'Session controls' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Start session' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'End or stop session' })).toBeDisabled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
    );
    expect(screen.getByLabelText('Session timestamps').querySelectorAll('time')).toHaveLength(2);
    expect(screen.getByRole('status', { name: 'Application mode' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Session connection status' })).toHaveTextContent(
      'Connected · mock',
    );
  });

  it('keeps fixture preview controls available when the browser is offline', async () => {
    const user = userEvent.setup();
    render(<App />);

    act(() => window.dispatchEvent(new Event('offline')));
    expect(screen.getByRole('status', { name: 'Application mode' })).toHaveTextContent(
      'FIXTURE PREVIEW',
    );
    expect(screen.queryByRole('status', { name: 'Network status' })).not.toBeInTheDocument();

    const startButton = screen.getByRole('button', { name: 'Start session' });
    expect(startButton).toBeEnabled();
    await user.click(startButton);
    await waitFor(() => expect(startButton).toBeEnabled());
    expect(screen.getByRole('status', { name: 'Session status' })).toHaveTextContent('Active');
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
    const connectionStatus = await screen.findByRole('status', {
      name: 'Session connection status',
    });
    expect(connectionStatus).toHaveTextContent('Connecting');
    expect(connectionStatus).toHaveAttribute('aria-live', 'polite');
    expect(connectionStatus).toHaveAttribute('data-stream-status', 'connecting');
    expect(connectionStatus.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    if (!streamHandlers) throw new Error('Session event stream was not subscribed.');

    act(() => streamHandlers?.onStatusChange?.('connected'));
    expect(connectionStatus).toHaveTextContent('Connected · mock');
    expect(connectionStatus).toHaveClass('live-indicator-connected');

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
    expect(connectionStatus).toHaveAttribute('aria-live', 'polite');

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'End or stop session' }));
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Session status' })).toHaveTextContent('Ended'),
    );
    await waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
    expect(connectionStatus).toHaveAttribute('aria-live', 'off');
    expect(connectionStatus).toHaveTextContent('MOCK SESSION');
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
    expect(screen.getByRole('status', { name: 'Application mode' })).toHaveTextContent(
      'Live session and event-stream transport only; approval and tool execution are not connected.',
    );

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]!);
    await waitFor(() => expect(client.createSession).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start session' })).toBeEnabled(),
    );
    await user.click(await screen.findByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(client.subscribeToSessionEvents).toHaveBeenCalledOnce());
    expect(client.startSession).toHaveBeenCalledWith({ session_id: 'backend-session' });
    await user.click(await screen.findByRole('button', { name: 'Run sample workflow' }));
    await waitFor(() => expect(client.runPipeline).toHaveBeenCalledOnce());
    expect(client.runPipeline).toHaveBeenCalledWith({
      session_id: 'backend-session',
      input_text: 'Help me plan a focused product design review.',
    });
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

    const connectionStatus = screen.getByRole('status', {
      name: 'Session connection status',
    });
    expect(connectionStatus).toHaveTextContent('Connection failed');
    expect(connectionStatus).toHaveClass('live-indicator-failed');
    expect(screen.getByRole('alert')).toHaveTextContent('failed after 5 reconnect attempts');
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(client.subscribeToSessionEvents).toHaveBeenCalledTimes(2));
    expect(unsubscribe[0]).toHaveBeenCalledOnce();
    expect(connectionStatus).toHaveTextContent('Connecting');

    act(() => handlers[1]?.onStatusChange?.('connected'));
    expect(connectionStatus).toHaveTextContent('Reconnected');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    unmount();
    expect(unsubscribe[1]).toHaveBeenCalledOnce();
  });

  it('keeps screen context off through session start until the user explicitly enables it', async () => {
    const user = userEvent.setup();
    render(<App />);

    const contextPanel = screen.getByRole('region', { name: 'Context & Sources' });
    const screenSwitch = within(contextPanel).getByRole('switch', {
      name: 'Screen context (simulated)',
    });
    expect(screenSwitch).not.toBeChecked();
    expect(screenSwitch).toHaveAttribute('aria-checked', 'false');
    expect(within(contextPanel).getByRole('status')).toHaveTextContent(
      'Screen context simulation is off. Simulated, not real backend enforcement; no screen contents are captured or shared.',
    );
    expect(within(contextPanel).getByText('Not shared')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(
        /^Capturing$/,
      ),
    );
    expect(screenSwitch).not.toBeChecked();
    expect(screenSwitch).toHaveAttribute('aria-checked', 'false');
    expect(within(contextPanel).getByText('Not shared')).toBeInTheDocument();
    expect(within(contextPanel).getByRole('status')).toHaveTextContent(
      'Screen context simulation is off. Simulated, not real backend enforcement; no screen contents are captured or shared.',
    );
    const transcript = screen.getByRole('region', { name: 'Conversation transcript' });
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
    expect(within(contextPanel).getByRole('status')).toHaveTextContent(
      'Screen context simulation is on. Simulated, not real backend enforcement; no screen contents are captured or shared.',
    );

    await user.click(screenSwitch);
    expect(screenSwitch).not.toBeChecked();
    expect(screenSwitch).toHaveAttribute('aria-checked', 'false');
    expect(within(contextPanel).getByText('Off')).toBeInTheDocument();
    expect(within(contextPanel).getByRole('status')).toHaveTextContent(
      'Screen context simulation is off. Simulated, not real backend enforcement; no screen contents are captured or shared.',
    );
  });

  it('ends a session immediately and disables invalid actions', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    expect(screen.getByRole('status', { name: 'Session status' })).toHaveTextContent('Active');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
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
    expect(screen.getByRole('status', { name: 'Session status' })).toHaveTextContent('Ended');
    expect(screen.getByRole('button', { name: 'Start session' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'End or stop session' })).toBeDisabled();
    expect(screen.getByLabelText('Session timestamps').querySelectorAll('time')).toHaveLength(3);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows fixture events only for active or ended sessions', async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(screen.getByText('No transcript yet')).toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'Conversation transcript' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Explore sample conversation (local mock data)' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Load mock session (local data)' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Start session' }));

    const conversation = await screen.findByRole('region', { name: 'Conversation transcript' });
    expect(
      await screen.findByText('Session details loaded successfully. Health check passed.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Success')).toBeInTheDocument();
    const developerDetails = screen.getByText('Developer details · raw API responses');
    expect(developerDetails.closest('details')).not.toHaveAttribute('open');
    expect(screen.getByRole('region', { name: 'Session response' })).not.toBeVisible();
    await user.click(developerDetails);
    expect(screen.getByRole('region', { name: 'Session response' })).toHaveTextContent(
      'session-001',
    );
    expect(screen.getByRole('region', { name: 'Health response' })).toHaveTextContent('healthy');
    const items = Array.from(conversation.querySelectorAll('li'));
    expect(items).toHaveLength(11);
    expect(items[0]).toHaveTextContent('Session started.');
    expect(items[1]).toHaveTextContent('Help me prepare a clear agenda');
    expect(items[9]).toHaveTextContent('Here’s a focused 45-minute agenda');
    expect(within(items[1]).getByText('Confidence: 94%')).toBeInTheDocument();
    expect(within(items[2]).getByText('Confidence: 88%')).toBeInTheDocument();
    expect(within(items[4]).getByText('Confidence: 91%')).toBeInTheDocument();
    items.forEach((item, index) => {
      if (![1, 2, 4, 10].includes(index)) {
        expect(within(item).queryByText(/confidence/i)).not.toBeInTheDocument();
      }
    });
    expect(items[10]).toHaveAttribute('data-final', 'false');
    expect(items[10]).toHaveTextContent('I would like to plan');
    expect(within(items[10]).getAllByText('Confidence: 94%')).toHaveLength(1);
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

  it('shows backend-mock mode and renders its streamed workflow progress', async () => {
    const user = userEvent.setup();
    const streamClient = new BackendMockApiClient();
    const client: Pick<ApiClient, 'getSession' | 'healthCheck' | 'subscribeToSessionEvents'> = {
      getSession: vi.fn(async () => createApiSessionResponse('session-demo')),
      healthCheck: vi.fn(async () => ({ status: 'healthy' })),
      subscribeToSessionEvents: streamClient.subscribeToSessionEvents.bind(streamClient),
    };
    render(<App client={client} mode="backend-mock" />);

    expect(screen.getByRole('status', { name: 'Application mode' })).toHaveTextContent(
      'BACKEND MOCK',
    );
    expect(screen.getByRole('status', { name: 'Application mode' })).toHaveTextContent(
      'Simulated session, transcript, and workflow stream',
    );
    expect(screen.getByRole('status', { name: 'Application mode' })).toHaveTextContent(
      'Simulated, not real backend enforcement.',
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

  it('registers a newly created backend-mock session before loading it', async () => {
    const user = userEvent.setup();
    const client = new BackendMockApiClient();
    render(<App client={client} mode="backend-mock" />);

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
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('retries backend session creation after an API error', async () => {
    const user = userEvent.setup();
    const client = new BackendMockApiClient({ scenario: 'transient-error' });
    const createSession = vi.spyOn(client, 'createSession');
    render(<App client={client} mode="backend-mock" />);

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t create session. Temporary mock server failure.',
    );

    const retry = screen.getByRole('button', { name: 'Retry session creation' });
    expect(retry).toBeEnabled();
    await user.click(retry);

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Untitled session' }),
    ).toBeInTheDocument();
    expect(createSession).toHaveBeenCalledTimes(2);
  });

  it('streams interim transcript updates into one segment and finalizes it on session start', async () => {
    const user = userEvent.setup();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    const transcript = await screen.findByRole('region', { name: 'Conversation transcript' });
    const liveSegment = await within(transcript).findByText('I would like to plan');
    const segmentRow = liveSegment.closest('li');
    expect(segmentRow).not.toBeNull();
    if (!segmentRow) throw new Error('Mock transcript segment row was not rendered.');
    const segmentId = segmentRow.getAttribute('data-segment-id');
    expect(segmentId).toMatch(/^mock-live-segment-\d+$/);
    expect(segmentRow).toHaveAttribute('data-final', 'false');
    expect(within(segmentRow).getByText('Listening · interim')).toBeInTheDocument();
    expect(within(segmentRow).getAllByText('Confidence: 94%')).toHaveLength(1);

    await screen.findByText('I would like to plan a small team workshop', {}, { timeout: 5000 });
    expect(within(transcript).getAllByRole('listitem')).toHaveLength(11);
    expect(segmentRow).toHaveTextContent('I would like to plan a small team workshop');
    expect(segmentRow).toHaveAttribute('data-final', 'false');
    expect(within(segmentRow).getAllByText('Confidence: 94%')).toHaveLength(1);

    await screen.findByText(
      'I would like to plan a small team workshop for next week',
      {},
      { timeout: 5000 },
    );
    expect(within(transcript).getAllByRole('listitem')).toHaveLength(11);
    expect(segmentRow).toHaveTextContent(
      'I would like to plan a small team workshop for next week',
    );
    expect(within(segmentRow).getAllByText('Confidence: 94%')).toHaveLength(1);

    await screen.findByText(
      'I would like to plan a small team workshop for next week.',
      {},
      {
        timeout: 5000,
      },
    );
    expect(within(transcript).getAllByRole('listitem')).toHaveLength(11);
    expect(segmentRow).toHaveAttribute('data-final', 'true');
    expect(within(segmentRow).getAllByText('Confidence: 94%')).toHaveLength(1);
    expect(segmentRow).toHaveTextContent(
      'I would like to plan a small team workshop for next week.',
    );
    expect(segmentRow).toHaveAttribute('data-segment-id', segmentId);
    expect(within(segmentRow).queryByText('Listening · interim')).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Transcript updates' })).toHaveTextContent(
      'You, transcript revised: I would like to plan a small team workshop for next week.',
    );
    expect(fetch).not.toHaveBeenCalled();
  }, 12000);

  it('shows mock client errors with an accessible retry and no success-shaped data', async () => {
    const user = userEvent.setup();
    render(<App client={new MockApiClient({ scenario: 'server-error' })} />);

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Session status' })).toHaveTextContent('Active'),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t load session. The mock server failed.',
    );
    expect(screen.getByRole('alert')).toHaveAttribute('aria-live', 'assertive');
    expect(screen.queryByRole('status', { name: 'Network status' })).not.toBeInTheDocument();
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
    render(<App client={new MockApiClient({ scenario: 'transient-error' })} />);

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
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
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
      subscribeToSessionEvents: vi.fn(() => () => undefined),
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
    const loadingStatus = screen.getByText('Loading session details and health status…');
    expect(
      within(screen.getByRole('region', { name: 'Demo API' })).getByText('Loading'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'Demo API' }).querySelector('.api-feedback svg'),
    ).toBeInTheDocument();
    expect(loadingStatus.closest('[role="status"]')).toHaveAttribute('aria-live', 'polite');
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
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByText('Developer details · raw API responses'));
    expect(screen.getByRole('region', { name: 'Session response' })).toHaveTextContent(
      'session-recovered',
    );
    expect(screen.getByRole('region', { name: 'Conversation transcript' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(/^Capturing$/);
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
      subscribeToSessionEvents: vi.fn(() => () => undefined),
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

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t load session. The follow-up request failed.',
    );
    await user.click(screen.getByText('Developer details · raw API responses'));
    expect(screen.getByRole('region', { name: 'Session response' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Conversation transcript' })).toHaveTextContent(
      transcriptText,
    );
  });

  it('shows a simulated API network failure without blocking fixture-mode controls', async () => {
    const user = userEvent.setup();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    render(<App client={new MockApiClient({ scenario: 'network-failure' })} />);

    await user.click(screen.getByRole('button', { name: 'Start session' }));

    const apiPanel = screen.getByRole('region', { name: 'Demo API' });
    expect(
      await screen.findByText(
        'Network unavailable. Local demo data remains available; network-backed data needs a connection.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Network status' })).not.toBeInTheDocument();
    expect(apiPanel.querySelector('.api-feedback')).toHaveClass('api-offline');
    expect(apiPanel.querySelector('.api-feedback')).toHaveAttribute('role', 'status');
    expect(within(apiPanel).getByText('Offline')).toBeInTheDocument();
    expect(apiPanel.querySelector('.api-feedback svg')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load mock session (local data)' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled();
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(/^Capturing$/);

    act(() => window.dispatchEvent(new Event('online')));
    expect(screen.getByRole('status', { name: 'Network recovery' })).toBeEmptyDOMElement();
    expect(apiPanel.querySelector('.api-feedback')).not.toHaveClass('api-offline');
    expect(screen.getByText('Session data is ready to load.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(/^Capturing$/);
    expect(screen.getByRole('button', { name: 'Pause microphone capture' })).toBeEnabled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the fixture preview interactive across browser network changes', async () => {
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

    expect(
      screen.getByRole('region', { name: 'Demo API' }).querySelector('.api-feedback'),
    ).not.toHaveClass('api-offline');
    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(
        /^Capturing$/,
      ),
    );

    isOnline = false;
    act(() => window.dispatchEvent(new Event('offline')));
    expect(screen.queryByRole('status', { name: 'Network status' })).not.toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'Demo API' }).querySelector('.api-feedback'),
    ).not.toHaveClass('api-offline');
    expect(screen.getByRole('button', { name: 'Start session' })).toBeDisabled();
    expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(/^Capturing$/);
    expect(screen.getByRole('button', { name: 'Pause microphone capture' })).toBeEnabled();

    isOnline = true;
    act(() => window.dispatchEvent(new Event('online')));
    expect(screen.getByRole('status', { name: 'Network recovery' })).toBeEmptyDOMElement();
    expect(
      screen.getByRole('region', { name: 'Demo API' }).querySelector('.api-feedback'),
    ).not.toHaveClass('api-offline');
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(/^Capturing$/);
    expect(screen.getByRole('button', { name: 'Pause microphone capture' })).toBeEnabled();
  });

  it('keeps paused fixture capture operable while offline', async () => {
    const user = userEvent.setup();
    let isOnline = true;
    const testNavigator = Object.create(navigator) as Navigator;
    Object.defineProperty(testNavigator, 'onLine', {
      configurable: true,
      get: () => isOnline,
    });
    vi.stubGlobal('navigator', testNavigator);
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(
        /^Capturing$/,
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Pause microphone capture' }));
    expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(/^Paused$/);

    isOnline = false;
    act(() => window.dispatchEvent(new Event('offline')));
    expect(screen.queryByRole('status', { name: 'Network status' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume microphone capture' })).toBeEnabled();
    expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(/^Paused$/);

    isOnline = true;
    act(() => window.dispatchEvent(new Event('online')));
    expect(screen.getByRole('status', { name: 'Network recovery' })).toBeEmptyDOMElement();
    expect(screen.getByRole('button', { name: 'Resume microphone capture' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Pause microphone capture' })).toBeDisabled();
    expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(/^Paused$/);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resume microphone capture' }));
    expect(screen.getByRole('status', { name: 'Capture status' })).toHaveTextContent(/^Capturing$/);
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
    const loadingStatus = await screen.findByText('Loading session details and health status…');
    expect(loadingStatus.closest('[role="status"]')).toHaveAttribute('aria-live', 'polite');
    expect(loadingStatus.closest('[aria-busy="true"]')).toBeInTheDocument();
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
    expect(client.getSession).toHaveBeenCalledWith({ session_id: expect.any(String) });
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
      expect(within(liveVoicePanel).getByRole('status')).toHaveTextContent(
        'Start a live session before recording audio.',
      );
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
      expect(within(liveVoicePanel).getByRole('status')).toHaveTextContent(/Recording/);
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
        expect(runPipeline).toHaveBeenCalledWith({
          session_id: 'session-voice-live',
          audio_base64: expect.any(String),
        }),
      );
      expect(
        await within(liveVoicePanel).findByText('Design review agenda discussion transcript.'),
      ).toBeInTheDocument();
      expect(
        within(liveVoicePanel).getByText(
          /The inspected backend uses a mock transcription gateway/i,
        ),
      ).toBeInTheDocument();
    } finally {
      audioEnv.restore();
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

  it('renders API capabilities panel showing live, mock-only, blocked, and degraded statuses with clear reasons', () => {
    const client = new MockApiClient({ createId: () => 'session-caps' });
    render(<App client={client} mode="mock" />);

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

    // Verify badges for all 4 status kinds exist
    const liveBadges = within(capabilitiesPanel).getAllByLabelText('Status: Live');
    expect(liveBadges.length).toBeGreaterThanOrEqual(3);

    const degradedBadges = within(capabilitiesPanel).getAllByLabelText('Status: Degraded');
    expect(degradedBadges.length).toBeGreaterThanOrEqual(2);

    const blockedBadges = within(capabilitiesPanel).getAllByLabelText('Status: Blocked');
    expect(blockedBadges.length).toBeGreaterThanOrEqual(2);

    const mockOnlyBadges = within(capabilitiesPanel).getAllByLabelText('Status: Mock-only');
    expect(mockOnlyBadges.length).toBeGreaterThanOrEqual(1);

    // Verify reasons are rendered
    expect(
      within(capabilitiesPanel).getByText(/mock mode returning canned text/i),
    ).toBeInTheDocument();
    expect(
      within(capabilitiesPanel).getByText(/zero execution count on user rejection/i),
    ).toBeInTheDocument();
    expect(
      within(capabilitiesPanel).getByText(/screen context is excluded by default/i),
    ).toBeInTheDocument();
  });
});
