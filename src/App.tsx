import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Circle,
  CircleAlert,
  Clock3,
  Headphones,
  LoaderCircle,
  Plus,
  RefreshCw,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import { ApiClientError, type ApiClient, type ApiClientConfiguration } from './api/client';
import { apiClient, apiClientConfiguration } from './api/configuredClient';
import { apiCapabilities, apiRouteOverview, apiRouteStatuses } from './api/routeOverview';
import { AppShell } from './components/AppShell';
import { ApprovalDecisionDialog } from './components/ApprovalDecisionDialog';
import { ContextSourcesPanel } from './components/ContextSourcesPanel';
import { LiveVoiceCapturePanel } from './components/LiveVoiceCapturePanel';
import { MicrophonePanel } from './components/MicrophonePanel';
import { SessionControls } from './components/SessionControls';
import { ToolApprovalDemo } from './components/ToolApprovalDemo';
import { TranscriptTimeline } from './components/TranscriptTimeline';
import { WorkflowProgress } from './components/WorkflowProgress';
import { useMockSession } from './hooks/useMockSession';
import { useSessionEventStream } from './hooks/useSessionEventStream';
import type { Session } from './models/session';
import { createSessionStreamStoreState, sessionStreamStoreReducer } from './stores/transcriptStore';
import { startMockTranscription } from './services/mockTranscriptionService';
import { getDemoWorkspace } from './services/demoWorkspaceService';
import type { HealthCheckResponse, SessionRetrievalResponse } from './api/contracts';
import type { PendingApprovalRequest, SessionStreamMessage } from './types';

type ApiLoadState =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'offline' }>
  | Readonly<{
      status: 'success';
      session: SessionRetrievalResponse;
      health: HealthCheckResponse;
    }>
  | Readonly<{ status: 'error'; message: string }>;
type ApiRetryAction = 'load' | 'create';
type ApiResponseData = Readonly<{
  session: SessionRetrievalResponse;
  health: HealthCheckResponse;
}>;

type StreamDisplayStatus =
  'idle' | 'connecting' | 'connected' | 'reconnected' | 'reconnecting' | 'offline' | 'failed';

function StreamStatusIcon({ status }: { status: StreamDisplayStatus }) {
  if (status === 'connecting') {
    return (
      <LoaderCircle className="live-indicator-icon loading-spinner" size={13} aria-hidden="true" />
    );
  }
  if (status === 'connected') {
    return <CheckCircle2 className="live-indicator-icon" size={13} aria-hidden="true" />;
  }
  if (status === 'reconnected') {
    return <CheckCircle2 className="live-indicator-icon" size={13} aria-hidden="true" />;
  }
  if (status === 'reconnecting') {
    return (
      <RefreshCw className="live-indicator-icon loading-spinner" size={13} aria-hidden="true" />
    );
  }
  if (status === 'offline') {
    return <WifiOff className="live-indicator-icon" size={13} aria-hidden="true" />;
  }
  if (status === 'failed') {
    return <CircleAlert className="live-indicator-icon" size={13} aria-hidden="true" />;
  }
  return <Circle className="live-indicator-icon" size={13} aria-hidden="true" />;
}

function formatApiResponse(response: unknown): string {
  return JSON.stringify(response, null, 2) ?? String(response);
}

type AppProps = Readonly<{
  client?: Pick<ApiClient, 'getSession' | 'healthCheck' | 'subscribeToSessionEvents'> &
    Partial<
      Pick<
        ApiClient,
        'createSession' | 'startSession' | 'endSession' | 'runPipeline' | 'submitApprovalDecision'
      >
    >;
  mode?: ApiClientConfiguration['mode'];
}>;

function App({ client = apiClient, mode = apiClientConfiguration.mode }: AppProps) {
  const newSessionButtonRef = useRef<HTMLButtonElement>(null);
  const apiFeedbackRef = useRef<HTMLDivElement>(null);
  const apiRetryButtonRef = useRef<HTMLButtonElement>(null);
  const focusNewSession = useCallback(() => newSessionButtonRef.current?.focus(), []);
  const liveLifecycle =
    mode === 'live' && client.createSession && client.startSession && client.endSession
      ? {
          createSession: client.createSession.bind(client),
          startSession: client.startSession.bind(client),
          endSession: client.endSession.bind(client),
        }
      : undefined;
  const {
    session,
    networkStatus,
    setNetworkStatus,
    requestState,
    loadingAction,
    failedAction,
    error: sessionError,
    captureError,
    captureActionPending,
    isLoading: isSessionLoading,
    createSession,
    startSession,
    endSession,
    pauseCapture,
    resumeCapture,
    renameSession,
    setContextSourceEnabled,
    retryFailedAction,
  } = useMockSession(mode === 'live' ? null : undefined, liveLifecycle);
  const createTriggerRef = useRef<HTMLButtonElement | null>(null);
  const stopTranscriptionRef = useRef<(() => void) | null>(null);
  const mockEventSequenceRef = useRef(0);
  const [streamState, dispatchStreamEvent] = useReducer(
    sessionStreamStoreReducer,
    undefined,
    createSessionStreamStoreState,
  );
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalRequest | null>(null);
  const { transcriptEvents: events, workflowSteps } = streamState;
  const appendStreamEvent = useCallback((message: SessionStreamMessage) => {
    dispatchStreamEvent({ type: 'stream-message', message });
    if (message.approvalRequest) setPendingApproval(message.approvalRequest);
  }, []);
  useEffect(() => {
    if (session?.status !== 'active') setPendingApproval(null);
  }, [session?.id, session?.status]);
  const eventStream = useSessionEventStream({
    client,
    sessionId: session?.id ?? null,
    enabled: session?.status === 'active',
    onEvent: appendStreamEvent,
  });
  const isSessionActive = session?.status === 'active';
  const liveTransportOffline = mode === 'live' && networkStatus === 'offline';
  const streamDisplayStatus: StreamDisplayStatus = !isSessionActive
    ? 'idle'
    : eventStream.status === 'failed'
      ? 'failed'
      : liveTransportOffline || eventStream.status === 'disconnected'
        ? 'offline'
        : eventStream.status;
  const streamLabel =
    streamDisplayStatus === 'idle'
      ? mode === 'mock'
        ? 'MOCK SESSION'
        : 'Not connected'
      : streamDisplayStatus === 'reconnected'
        ? 'Reconnected'
        : streamDisplayStatus === 'failed'
          ? 'Connection failed'
          : streamDisplayStatus === 'connected' && mode !== 'live'
            ? `Connected · ${mode}`
            : streamDisplayStatus[0].toUpperCase() + streamDisplayStatus.slice(1);
  const [apiState, setApiState] = useState<ApiLoadState>({ status: 'idle' });
  const [pipelineState, setPipelineState] = useState<
    Readonly<{ status: 'idle' | 'loading' | 'success' | 'error'; message?: string }>
  >({ status: 'idle' });
  const [apiRetryAction, setApiRetryAction] = useState<ApiRetryAction>('load');
  const [isCreatingApiSession, setIsCreatingApiSession] = useState(false);
  const previousApiStatus = useRef<ApiLoadState['status']>(apiState.status);
  const [lastApiResponse, setLastApiResponse] = useState<ApiResponseData | null>(null);
  const isLiveOffline = mode === 'live' && networkStatus === 'offline';
  const sessionNetworkStatus = isLiveOffline ? 'offline' : 'online';
  const visibleApiState: ApiLoadState = isLiveOffline
    ? { status: 'offline' }
    : apiState.status === 'offline' && networkStatus === 'online'
      ? { status: 'idle' }
      : apiState;
  const apiResponse = visibleApiState.status === 'success' ? visibleApiState : lastApiResponse;
  const isCreatingSession = loadingAction === 'create' || isCreatingApiSession;
  const isSessionActionLoading = isSessionLoading || isCreatingApiSession;

  useEffect(() => {
    if (visibleApiState.status === 'error' && previousApiStatus.current !== 'error') {
      if (apiRetryButtonRef.current) {
        apiRetryButtonRef.current.focus();
      } else {
        apiFeedbackRef.current?.focus();
      }
    }
    previousApiStatus.current = visibleApiState.status;
  }, [visibleApiState.status]);

  useEffect(() => {
    if (loadingAction || !createTriggerRef.current) {
      return;
    }

    if (requestState === 'success') {
      createTriggerRef.current.focus();
    }
    createTriggerRef.current = null;
  }, [loadingAction, requestState]);

  async function loadWorkspace(
    options: Readonly<{
      renameCurrentSession?: boolean;
      sessionStatus?: Session['status'];
    }> = {},
  ) {
    const activeStatus = options.sessionStatus ?? session?.status;
    if (activeStatus !== 'active' && activeStatus !== 'ended') {
      return;
    }

    const sessionId = session?.id;
    if (!sessionId) {
      setApiState({
        status: 'error',
        message: 'No session is available to load. Create a session and try again.',
      });
      return;
    }
    if (networkStatus === 'offline' && mode === 'live') {
      setApiState({ status: 'offline' });
      return;
    }

    setApiRetryAction('load');
    setApiState({ status: 'loading' });
    try {
      const sessionResponse = await client.getSession({ session_id: sessionId });
      const healthResponse = await client.healthCheck();
      if (mode === 'mock') {
        const result = await getDemoWorkspace();
        if (!result.ok) {
          setApiState({
            status: 'error',
            message: `Couldn’t load session. ${result.error.message}`,
          });
          return;
        }

        if (options.renameCurrentSession ?? true) {
          const renameResult = renameSession(result.data.sessionName);
          if (!renameResult.ok) {
            setApiState({
              status: 'error',
              message: `Couldn’t update session. ${renameResult.error.message}`,
            });
            return;
          }
        }

        dispatchStreamEvent({
          type: 'merge-fixture-transcript',
          events: result.data.transcript,
        });
      }

      setLastApiResponse({ session: sessionResponse, health: healthResponse });
      setApiState({
        status: 'success',
        session: sessionResponse,
        health: healthResponse,
      });
    } catch (error) {
      if (error instanceof ApiClientError && error.kind === 'network') {
        setNetworkStatus('offline');
        setApiState({ status: 'offline' });
      } else {
        setApiState({
          status: 'error',
          message:
            error instanceof Error && error.message.trim()
              ? `Couldn’t load session. ${error.message}`
              : 'Couldn’t load session. Please try again.',
        });
      }
    }
  }

  async function handleStartSession() {
    const result = await startSession();
    if (result?.ok) {
      stopTranscriptionRef.current?.();
      mockEventSequenceRef.current = streamState.lastAppliedSequence;
      stopTranscriptionRef.current =
        mode === 'mock'
          ? startMockTranscription((event) => {
              appendStreamEvent({
                eventId: event.id,
                sequence: ++mockEventSequenceRef.current,
                event,
              });
            })
          : null;
      await loadWorkspace({
        renameCurrentSession: false,
        sessionStatus: result.data.status,
      });
    }
  }

  async function handleEndSession() {
    const result = await endSession();
    if (result?.ok) {
      stopTranscriptionRef.current?.();
      stopTranscriptionRef.current = null;
    }
  }

  async function handleRunSamplePipeline() {
    if (!session || !client.runPipeline) {
      setPipelineState({
        status: 'error',
        message: 'The configured client does not support the backend pipeline route.',
      });
      return;
    }

    setPipelineState({ status: 'loading' });
    try {
      const response = await client.runPipeline({
        session_id: session.id,
        input_text: 'Help me plan a focused product design review.',
      });
      if (response.session_id !== session.id) {
        throw new Error('The backend pipeline response belongs to a different session.');
      }
      setPipelineState({
        status: 'success',
        message: 'Sample workflow submitted. Progress will appear from backend events.',
      });
    } catch (error) {
      const userMessage =
        error instanceof ApiClientError && error.apiError?.error?.message_safe_for_user
          ? error.apiError.error.message_safe_for_user
          : error instanceof Error && error.message.trim()
            ? error.message
            : 'Please try again.';
      setPipelineState({
        status: 'error',
        message: `Could not run the sample workflow. ${userMessage}`,
      });
    }
  }

  async function handleCreateSession() {
    const trigger =
      document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    if (mode === 'live') {
      if (!liveLifecycle) {
        setApiRetryAction('create');
        setApiState({
          status: 'error',
          message: 'The configured live API client cannot create, start, or stop sessions.',
        });
        return;
      }

      createTriggerRef.current = trigger;
      const result = await createSession(undefined, 'Untitled session');
      if (!result?.ok) return;
    } else if (mode !== 'mock') {
      if (!client.createSession) {
        setApiRetryAction('create');
        setApiState({
          status: 'error',
          message: 'Couldn’t create session. The configured API client cannot create sessions.',
        });
        return;
      }

      setApiRetryAction('create');
      setIsCreatingApiSession(true);
      setApiState({ status: 'loading' });
      try {
        const apiSession = await client.createSession({ title: 'Untitled session' });
        createTriggerRef.current = trigger;
        const result = await createSession(apiSession.id, apiSession.title);
        if (!result?.ok) {
          return;
        }
      } catch (error) {
        setApiState({
          status: 'error',
          message:
            error instanceof Error && error.message.trim()
              ? `Couldn’t create session. ${error.message}`
              : 'Couldn’t create session. Please try again.',
        });
        return;
      } finally {
        setIsCreatingApiSession(false);
      }
    } else {
      createTriggerRef.current = trigger;
      const result = await createSession();
      if (!result?.ok) {
        return;
      }
    }

    stopTranscriptionRef.current?.();
    stopTranscriptionRef.current = null;
    dispatchStreamEvent({ type: 'reset' });
    setLastApiResponse(null);
    setApiState({ status: 'idle' });
    setApiRetryAction('load');
  }

  function handleApiRetry() {
    if (apiRetryAction === 'create') {
      void handleCreateSession();
      return;
    }
    void loadWorkspace();
  }

  useEffect(
    () => () => {
      stopTranscriptionRef.current?.();
    },
    [],
  );

  function handleRetrySessionRequest() {
    if (failedAction === 'create') {
      createTriggerRef.current = newSessionButtonRef.current;
    }
    retryFailedAction();
  }

  return (
    <AppShell
      onNewSession={handleCreateSession}
      isSessionLoading={isSessionActionLoading}
      isCreatingSession={isCreatingSession}
      networkStatus={sessionNetworkStatus}
      mode={mode}
    >
      <main className="main-content" id="main-content" tabIndex={-1}>
        <div className="page-heading" aria-busy={isCreatingSession}>
          <div>
            <div className="page-kicker">
              <span className="kicker-line" /> YOUR THINKING PARTNER
            </div>
            <h1>
              Good ideas start
              <br className="mobile-break" /> with a conversation.
            </h1>
            <p className="page-description">
              A thoughtful space to think out loud, untangle ideas, and find your next step.
            </p>
          </div>
          <button
            ref={newSessionButtonRef}
            className="button button-new-session"
            type="button"
            aria-label="New session"
            aria-busy={isCreatingSession}
            aria-live="polite"
            onClick={handleCreateSession}
            disabled={isSessionActionLoading}
          >
            {isCreatingSession ? (
              <LoaderCircle className="loading-spinner" size={16} aria-hidden="true" />
            ) : (
              <Plus size={16} aria-hidden="true" />
            )}
            {isCreatingSession ? 'Creating…' : 'New Session'}
          </button>
        </div>

        <div className="content-grid">
          <section className="conversation-column" aria-label="Co-Pilot session">
            <div className="conversation-card">
              <div className="conversation-header">
                <div className="session-title-group">
                  <span className="session-art">
                    <Sparkles size={18} aria-hidden="true" />
                  </span>
                  <div>
                    <p className="eyebrow">CURRENT SESSION</p>
                    <h2>{session?.title ?? 'No session selected'}</h2>
                  </div>
                </div>
                <SessionControls
                  session={session}
                  liveAudioEnabled={mode === 'live'}
                  onStart={handleStartSession}
                  onPauseCapture={pauseCapture}
                  onResumeCapture={resumeCapture}
                  onEnd={handleEndSession}
                  requestState={isCreatingApiSession ? 'loading' : requestState}
                  loadingAction={isCreatingApiSession ? 'create' : loadingAction}
                  failedAction={failedAction}
                  error={sessionError}
                  captureError={captureError}
                  captureActionPending={captureActionPending}
                  networkStatus={sessionNetworkStatus}
                  onRetry={handleRetrySessionRequest}
                  onSessionEnded={focusNewSession}
                />
              </div>

              <div className="transcript-toolbar">
                <div className="transcript-heading">
                  <h3>Conversation</h3>
                  <span className="event-count">
                    {events.length} {events.length === 1 ? 'moment' : 'moments'}
                  </span>
                </div>
                <div className="transcript-tools">
                  {mode === 'live' && (
                    <button
                      className="button button-outline event-stream-reconnect"
                      type="button"
                      onClick={handleRunSamplePipeline}
                      disabled={session?.status !== 'active' || pipelineState.status === 'loading'}
                    >
                      {pipelineState.status === 'loading' ? (
                        <LoaderCircle className="loading-spinner" size={13} aria-hidden="true" />
                      ) : (
                        <Sparkles size={13} aria-hidden="true" />
                      )}
                      Run sample workflow
                    </button>
                  )}
                  <span
                    className={`live-indicator live-indicator-${streamDisplayStatus}`}
                    data-stream-status={streamDisplayStatus}
                    aria-label="Session connection status"
                    role="status"
                    aria-live={isSessionActive ? 'polite' : 'off'}
                    aria-atomic="true"
                  >
                    <StreamStatusIcon status={streamDisplayStatus} />
                    {streamLabel}
                  </span>
                  {eventStream.error && eventStream.status === 'failed' && (
                    <span className="event-stream-error" role="alert" aria-live="assertive">
                      {eventStream.error.message}
                    </span>
                  )}
                  {eventStream.status === 'failed' && (
                    <button
                      className="button button-outline event-stream-reconnect"
                      type="button"
                      onClick={eventStream.reconnect}
                    >
                      <RefreshCw size={13} aria-hidden="true" />
                      Reconnect
                    </button>
                  )}
                  {eventStream.error && eventStream.status !== 'failed' && (
                    <span className="event-stream-error">{eventStream.error.message}</span>
                  )}
                  {pipelineState.message && (
                    <span
                      className={pipelineState.status === 'error' ? 'event-stream-error' : ''}
                      role={pipelineState.status === 'error' ? 'alert' : 'status'}
                      aria-live={pipelineState.status === 'error' ? 'assertive' : 'polite'}
                    >
                      {pipelineState.message}
                    </span>
                  )}
                </div>
              </div>

              <TranscriptTimeline
                events={session?.status === 'active' || session?.status === 'ended' ? events : []}
              />

              {events.length === 0 && mode === 'mock' && (
                <div className="conversation-empty-action">
                  <button
                    className="button button-primary"
                    type="button"
                    aria-label="Explore sample conversation (local mock data)"
                    onClick={() => loadWorkspace()}
                    disabled={session?.status !== 'active' && session?.status !== 'ended'}
                  >
                    <Sparkles size={15} aria-hidden="true" /> Explore sample conversation
                  </button>
                  <span>Uses local fixture data only</span>
                </div>
              )}

              {events.length > 0 && (
                <div className="composer">
                  <button
                    className="composer-add"
                    type="button"
                    disabled
                    aria-label="Add attachment (not available in demo)"
                  >
                    <Plus size={17} aria-hidden="true" />
                  </button>
                  <span className="composer-placeholder">
                    Your message will appear here in a future version…
                  </span>
                  <button
                    className="composer-send"
                    type="button"
                    disabled
                    aria-label="Send message (not available in demo)"
                  >
                    <ArrowUpRight size={17} aria-hidden="true" />
                  </button>
                </div>
              )}
              {events.length > 0 && (
                <p className="composer-footnote">
                  <span className="inline-lock" aria-hidden="true">
                    ●
                  </span>{' '}
                  {mode === 'mock'
                    ? 'Your conversation stays in this local demo.'
                    : 'Transcript events are coming from the connected session stream.'}
                </p>
              )}
            </div>

            <div className="bottom-hint">
              <span>
                <Clock3 size={14} aria-hidden="true" /> A calm pace. Your call.
              </span>
              <span>
                Mock-first, by design <ArrowUpRight size={13} aria-hidden="true" />
              </span>
            </div>
          </section>

          <aside className="right-rail" aria-label="Session tools">
            {mode === 'live' ? (
              <LiveVoiceCapturePanel
                sessionId={session?.status === 'active' ? session.id : null}
                client={client}
              />
            ) : (
              <MicrophonePanel />
            )}
            <section
              className="panel api-panel"
              aria-labelledby="api-heading"
              aria-busy={visibleApiState.status === 'loading'}
            >
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">FOUNDATION</p>
                  <h2 id="api-heading">Demo API</h2>
                </div>
                <span className="api-shield">
                  <CheckCircle2 size={16} aria-hidden="true" />
                </span>
              </div>
              <p className="panel-description">
                {mode === 'mock'
                  ? 'Typed client, local mock response. No server connection.'
                  : mode === 'backend-mock'
                    ? 'Typed in-memory backend mock with session events. No network connection.'
                    : 'Typed client using the configured HTTP and SSE backend.'}
              </p>
              <div
                ref={apiFeedbackRef}
                className={`api-feedback api-${visibleApiState.status}`}
                role={visibleApiState.status === 'error' ? 'alert' : 'status'}
                aria-live={visibleApiState.status === 'error' ? 'assertive' : 'polite'}
                aria-busy={visibleApiState.status === 'loading'}
                tabIndex={visibleApiState.status === 'error' ? -1 : undefined}
              >
                {visibleApiState.status === 'offline' ? (
                  <>
                    <WifiOff className="api-feedback-icon" size={15} aria-hidden="true" />
                    <strong>Offline</strong>
                    <span>
                      Network unavailable. Local demo data remains available; network-backed data
                      needs a connection.
                    </span>
                  </>
                ) : visibleApiState.status === 'loading' ? (
                  <>
                    <LoaderCircle className="api-loading-spinner" size={15} aria-hidden="true" />
                    <strong>{isCreatingApiSession ? 'Creating session' : 'Loading'}</strong>
                    <span>
                      {isCreatingApiSession
                        ? 'Registering the session with the API…'
                        : 'Loading session details and health status…'}
                    </span>
                  </>
                ) : (
                  <>
                    {visibleApiState.status === 'error' ? (
                      <CircleAlert className="api-feedback-icon" size={15} aria-hidden="true" />
                    ) : visibleApiState.status === 'success' ? (
                      <CheckCircle2 className="api-feedback-icon" size={15} aria-hidden="true" />
                    ) : (
                      <Circle className="api-feedback-icon" size={15} aria-hidden="true" />
                    )}
                    <strong>
                      {visibleApiState.status === 'error'
                        ? 'Request failed'
                        : visibleApiState.status === 'success'
                          ? 'Success'
                          : 'Ready'}
                    </strong>
                    <span>
                      {visibleApiState.status === 'error'
                        ? visibleApiState.message
                        : visibleApiState.status === 'success'
                          ? 'Session details loaded successfully. Health check passed.'
                          : session?.status === 'ready'
                            ? 'Start the session to load its sample transcript.'
                            : 'Session data is ready to load.'}
                    </span>
                  </>
                )}
              </div>
              {visibleApiState.status === 'error' && (
                <p className="api-retry-guidance">Your previous session data is still available.</p>
              )}
              {import.meta.env.DEV && apiResponse && (
                <details className="api-developer-details">
                  <summary>Developer details · raw API responses</summary>
                  <div className="api-response-details">
                    <section className="api-session-details" aria-labelledby="api-session-details">
                      <h3 id="api-session-details">Session response</h3>
                      <pre>{formatApiResponse(apiResponse.session)}</pre>
                    </section>
                    <section className="api-session-details" aria-labelledby="api-health-details">
                      <h3 id="api-health-details">Health response</h3>
                      <pre>{formatApiResponse(apiResponse.health)}</pre>
                    </section>
                  </div>
                </details>
              )}
              <div className="api-actions">
                <button
                  ref={apiRetryButtonRef}
                  className={`button ${visibleApiState.status === 'error' ? 'button-primary' : 'button-outline'}`}
                  type="button"
                  aria-live="polite"
                  aria-label={
                    visibleApiState.status === 'error'
                      ? apiRetryAction === 'create'
                        ? 'Retry session creation'
                        : 'Retry session load'
                      : isCreatingApiSession
                        ? 'Creating session'
                        : 'Load mock session (local data)'
                  }
                  onClick={handleApiRetry}
                  aria-busy={visibleApiState.status === 'loading'}
                  disabled={
                    visibleApiState.status === 'loading' ||
                    visibleApiState.status === 'offline' ||
                    isCreatingApiSession ||
                    (apiRetryAction === 'load' &&
                      session?.status !== 'active' &&
                      session?.status !== 'ended')
                  }
                >
                  {visibleApiState.status === 'loading' ? (
                    <LoaderCircle className="loading-spinner" size={14} aria-hidden="true" />
                  ) : (
                    <RefreshCw size={14} aria-hidden="true" />
                  )}
                  {visibleApiState.status === 'loading'
                    ? isCreatingApiSession
                      ? 'Creating…'
                      : 'Loading…'
                    : visibleApiState.status === 'error'
                      ? 'Retry'
                      : 'Load mock session'}
                </button>
              </div>
            </section>
            {mode === 'live' ? (
              <ApprovalDecisionDialog request={pendingApproval} client={client} />
            ) : (
              <ToolApprovalDemo />
            )}
            {mode !== 'mock' && (
              <WorkflowProgress steps={workflowSteps} sessionActive={isSessionActive ?? false} />
            )}
            <ContextSourcesPanel
              sources={session?.contextPanel.sources ?? []}
              onToggleSource={setContextSourceEnabled}
            />
            <section className="panel api-overview" aria-labelledby="api-overview-heading">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">REFERENCE</p>
                  <h2 id="api-overview-heading">API overview</h2>
                </div>
              </div>
              <p className="panel-description">
                Overview of backend capabilities across live, mock-only, blocked, and degraded
                integrations. Live session lifecycle, SSE replay, health, and audio/text pipeline
                routes are integrated. Approval decisions can be submitted from the live dialog, but
                workflow/executor integration and rejection safety remain unverified.
              </p>
              <ul className="api-route-list">
                {apiRouteOverview.map((route) => {
                  const cap = apiCapabilities.find((c) => c.name === route);
                  const statusKind = cap?.status ?? 'mock-only';
                  const statusLabel = cap?.statusLabel ?? 'Mock-only';
                  return (
                    <li key={route} className="capability-item">
                      <div className="capability-header">
                        <span className="capability-name">{route}</span>
                        <span
                          className={`capability-badge capability-badge-${statusKind}`}
                          data-status={statusKind}
                          aria-label={`Status: ${statusLabel}`}
                        >
                          {statusLabel}
                        </span>
                      </div>
                      <span className="api-route-status">{apiRouteStatuses[route]}</span>
                      {cap?.reason && <span className="capability-reason">{cap.reason}</span>}
                    </li>
                  );
                })}
              </ul>
            </section>
            <section className="privacy-card">
              <span className="privacy-card-icon">
                <Headphones size={17} aria-hidden="true" />
              </span>
              <div>
                <strong>Designed around you</strong>
                <p>
                  Your voice and choices stay in your hands. This preview uses sample data only.
                </p>
              </div>
            </section>
          </aside>
        </div>
      </main>
    </AppShell>
  );
}

export default App;
