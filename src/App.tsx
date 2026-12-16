import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Circle,
  CircleAlert,
  CircleHelp,
  CircleX,
  Clock3,
  Headphones,
  LoaderCircle,
  Mic,
  PencilLine,
  Plus,
  RefreshCw,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import {
  ApiClientError,
  createApiClient,
  createActionRequestKey,
  DEMO_SCENARIO_ORDER,
  getDemoScenarioDefinition,
  type ApiClient,
  type ClientMode,
  type DemoScenario,
  type MockExecutorCall,
} from './api/client';
import { apiClient, apiClientConfiguration } from './api/configuredClient';
import { apiCapabilities, apiRouteOverview, apiRouteStatuses } from './api/routeOverview';
import { AppShell } from './components/AppShell';
import { ApprovalDecisionDialog } from './components/ApprovalDecisionDialog';
import { ContextSourcesPanel } from './components/ContextSourcesPanel';
import { LiveVoiceCapturePanel } from './components/LiveVoiceCapturePanel';
import { ModeBanner } from './components/ModeBanner';
import { SessionControls } from './components/SessionControls';
import { TranscriptTimeline } from './components/TranscriptTimeline';
import { WorkflowProgress } from './components/WorkflowProgress';
import { LiveRegionProvider } from './components/LiveRegionProvider';
import { useLiveRegions } from './components/liveRegionContext';
import { useMockSession } from './hooks/useMockSession';
import { useSessionEventStream } from './hooks/useSessionEventStream';
import type { Session } from './models/session';
import { createSessionStreamStoreState, sessionStreamStoreReducer } from './stores/transcriptStore';
import type {
  HealthCheckResponse,
  IdempotencyKey,
  PipelineStepResult,
  SessionRetrievalResponse,
} from './api/contracts';
import type {
  PendingApprovalRequest,
  SessionStreamMessage,
  WorkflowStep,
  WorkflowStepStatus,
} from './types';

type ApiLoadState =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'offline'; message?: string; fromLiveError?: boolean }>
  | Readonly<{ status: 'timeout'; message: string; isRetrying?: boolean }>
  | Readonly<{
      status: 'success';
      session: SessionRetrievalResponse;
      health: HealthCheckResponse;
    }>
  | Readonly<{ status: 'error'; message: string; httpStatus?: number }>;

type PipelineFailureKind = 'timeout' | 'offline' | 'error';

type LiveBackendFailureKind = 'connection-refused' | 'timeout' | 'http';
type LiveBackendFailure = Readonly<{
  kind: LiveBackendFailureKind;
  title: string;
  message: string;
  retryAction: 'load' | 'pipeline';
}>;

type PipelineState =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'success'; message: string }>
  | Readonly<{
      status: PipelineFailureKind;
      message: string;
      inputText: string;
      httpStatus?: number;
      isRetrying?: boolean;
    }>;

function isPipelineFailureState(
  state: PipelineState,
): state is Extract<PipelineState, { status: PipelineFailureKind }> {
  return state.status === 'timeout' || state.status === 'offline' || state.status === 'error';
}

function classifyPipelineError(error: unknown): Readonly<{
  kind: PipelineFailureKind;
  message: string;
  httpStatus?: number;
}> {
  if (error instanceof ApiClientError) {
    if (error.kind === 'timeout' || error.status === 408 || error.status === 504) {
      return {
        kind: 'timeout',
        message: error.message.trim() || 'Request timed out. No response was received.',
      };
    }
    if (error.kind === 'network') {
      return {
        kind: 'offline',
        message: error.message.trim() || 'Network unavailable. No response was received.',
      };
    }
    const safeMsg =
      error.apiError?.error?.message_safe_for_user?.trim() ||
      (error.message.trim() ? error.message : 'Please try again.');
    return {
      kind: 'error',
      httpStatus: error.kind === 'http' ? error.status : undefined,
      message: `Could not run the sample workflow. ${safeMsg}`,
    };
  }

  if (
    error instanceof DOMException &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  ) {
    return {
      kind: 'timeout',
      message: 'Request timed out. No response was received.',
    };
  }

  const fallback =
    error instanceof Error && error.message.trim() ? error.message : 'Please try again.';
  return {
    kind: 'error',
    message: `Could not run the sample workflow. ${fallback}`,
  };
}

function classifyLiveBackendFailure(
  error: unknown,
  retryAction: LiveBackendFailure['retryAction'],
): LiveBackendFailure {
  if (error instanceof ApiClientError) {
    if (error.kind === 'timeout' || error.status === 408 || error.status === 504) {
      return {
        kind: 'timeout',
        title: 'Request timed out',
        message: error.message.trim() || 'The live backend request timed out.',
        retryAction,
      };
    }
    if (error.kind === 'network') {
      const detail = error.message.trim();
      const connectionRefused =
        /ECONNREFUSED|connection refused|failed to fetch/i.test(detail) ||
        (error.cause instanceof Error &&
          /ECONNREFUSED|connection refused/i.test(error.cause.message));
      return {
        kind: 'connection-refused',
        title: connectionRefused
          ? 'Connection refused'
          : 'Network connection failed — Check connection',
        message:
          detail || 'The live backend could not be reached. No demo data was used as a result.',
        retryAction,
      };
    }
    if (error.kind === 'http') {
      return {
        kind: 'http',
        title: `HTTP error${error.status !== undefined ? ` ${error.status}` : ''}`,
        message:
          error.apiError?.error.message_safe_for_user?.trim() ||
          error.message.trim() ||
          'The live backend returned an HTTP error.',
        retryAction,
      };
    }
  }

  if (
    error instanceof DOMException &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  ) {
    return {
      kind: 'timeout',
      title: 'Request timed out',
      message: 'The live backend request timed out.',
      retryAction,
    };
  }

  const detail = error instanceof Error && error.message.trim() ? error.message : 'Unknown failure';
  const connectionRefused = /ECONNREFUSED|connection refused|failed to fetch/i.test(detail);
  return {
    kind: connectionRefused ? 'connection-refused' : 'http',
    title: connectionRefused ? 'Connection refused' : 'HTTP error',
    message: connectionRefused
      ? `${detail}. No demo data was used as a result.`
      : `The live backend request failed: ${detail}`,
    retryAction,
  };
}

type ApiRetryAction = 'load' | 'create';
type ApiResponseData = Readonly<{
  session: SessionRetrievalResponse;
  health: HealthCheckResponse;
}>;

type StreamDisplayStatus =
  'idle' | 'connecting' | 'connected' | 'reconnected' | 'reconnecting' | 'offline' | 'failed';

type InputStage = 'idle' | 'listening' | 'typing';

function InputStageIcon({ stage }: { stage: InputStage }) {
  if (stage === 'listening') {
    return <Mic className="live-indicator-icon" size={13} aria-hidden="true" />;
  }
  if (stage === 'typing') {
    return <PencilLine className="live-indicator-icon" size={13} aria-hidden="true" />;
  }
  return <Circle className="live-indicator-icon" size={13} aria-hidden="true" />;
}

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

function toWorkflowStepStatus(rawStatus: string): WorkflowStepStatus {
  if (rawStatus === 'completed' || rawStatus === 'succeeded') return 'succeeded';
  if (rawStatus === 'waiting_approval' || rawStatus === 'awaiting_approval') {
    return 'awaiting-approval';
  }
  if (rawStatus === 'failed') return 'failed';
  if (rawStatus === 'running') return 'running';
  return 'pending';
}

function mapPipelineStepsToWorkflowSteps(
  sessionId: string,
  steps: readonly PipelineStepResult[],
  timestamp: string,
): WorkflowStep[] {
  return steps.map((step) => {
    const outputMessage =
      typeof step.output.message === 'string'
        ? step.output.message
        : typeof step.output.summary === 'string'
          ? step.output.summary
          : undefined;
    return {
      workflowId: `pipeline-${sessionId}`,
      stepId: step.module,
      stepTitle: step.module,
      status: toWorkflowStepStatus(step.status),
      createdAt: timestamp,
      updatedAt: timestamp,
      ...(outputMessage ? { detail: outputMessage } : {}),
    };
  });
}

function formatApiResponse(response: unknown): string {
  return JSON.stringify(response, null, 2) ?? String(response);
}

type AppProps = Readonly<{
  client?: Pick<ApiClient, 'getSession' | 'healthCheck' | 'subscribeToSessionEvents'> &
    Partial<
      Pick<
        ApiClient,
        | 'createSession'
        | 'startSession'
        | 'endSession'
        | 'runPipeline'
        | 'submitApprovalDecision'
        | 'setDemoScenario'
        | 'getDemoScenario'
        | 'getExecutionCount'
        | 'getExecutionCalls'
      >
    >;
  mode?: ClientMode;
  demoScenario?: DemoScenario;
}>;

const DEFAULT_DEMO_SCENARIO: DemoScenario =
  apiClientConfiguration.mode === 'demo' && apiClientConfiguration.demoScenario
    ? apiClientConfiguration.demoScenario
    : 'completion';

function App(props: AppProps) {
  return (
    <LiveRegionProvider>
      <AppContent {...props} />
    </LiveRegionProvider>
  );
}

function AppContent({
  client: initialClient = apiClient,
  mode: initialMode = apiClientConfiguration.mode,
  demoScenario,
}: AppProps) {
  const { announceAlert, announceStatus, clearAlert } = useLiveRegions();
  const [client, setClient] = useState(initialClient);
  const [, setModeState] = useState(initialMode);
  const modeRef = useRef(initialMode);
  const mode = modeRef.current;
  function setMode(nextMode: ClientMode) {
    modeRef.current = nextMode;
    setModeState(nextMode);
  }
  const newSessionButtonRef = useRef<HTMLButtonElement>(null);
  const composerInputRef = useRef<HTMLInputElement>(null);
  const pipelineInFlightRef = useRef(false);
  const apiLoadInFlightRef = useRef(false);
  const pipelineIdempotencyKeyRef = useRef<IdempotencyKey | null>(null);
  const apiLoadIdempotencyKeyRef = useRef<IdempotencyKey | null>(null);
  const apiRetryActionRef = useRef<HTMLButtonElement>(null);
  const demoResetAfterLiveSwitchRef = useRef(false);
  const focusNewSession = useCallback(() => newSessionButtonRef.current?.focus(), []);
  const clientLifecycle =
    client.createSession && client.startSession && client.endSession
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
    isRetrying: isSessionRetrying,
    createSession,
    startSession,
    endSession,
    pauseCapture,
    resumeCapture,
    setContextSourceEnabled,
    retryFailedAction,
  } = useMockSession(clientLifecycle ? null : undefined, clientLifecycle);
  const createTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [streamState, dispatchStreamEvent] = useReducer(
    sessionStreamStoreReducer,
    undefined,
    createSessionStreamStoreState,
  );
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalRequest | null>(null);
  const [pipelinePlanSteps, setPipelinePlanSteps] = useState<readonly WorkflowStep[]>([]);
  const [recordedDecisionSteps, setRecordedDecisionSteps] = useState<readonly WorkflowStep[]>([]);
  const [mockExecutionCalls, setMockExecutionCalls] = useState<readonly MockExecutorCall[]>(
    () => initialClient.getExecutionCalls?.() ?? [],
  );
  const [selectedDemoScenario, setSelectedDemoScenario] = useState<DemoScenario>(
    () => demoScenario ?? client.getDemoScenario?.() ?? DEFAULT_DEMO_SCENARIO,
  );
  const demoScenarioTabValueRef = useRef<DemoScenario | null>(null);
  const [isMicListening, setIsMicListening] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [wakeActivationId, setWakeActivationId] = useState(0);
  const wakeActivationInFlightRef = useRef(false);
  const desktopWakeCallbackRef = useRef<() => void>(() => {});
  const [composerError, setComposerError] = useState<string | null>(null);
  const [isTypingFocused, setIsTypingFocused] = useState(false);
  useEffect(() => {
    if (!demoResetAfterLiveSwitchRef.current || mode !== 'demo') return;
    demoResetAfterLiveSwitchRef.current = false;
    const definition = getDemoScenarioDefinition('completion');
    void createSession(definition.sessionId, definition.sessionTitle);
  }, [createSession, mode]);
  const { transcriptEvents: events, workflowSteps } = streamState;
  const baseSteps = workflowSteps.length > 0 ? workflowSteps : pipelinePlanSteps;
  const visibleWorkflowSteps = recordedDecisionSteps.reduce<WorkflowStep[]>(
    (acc, overrideStep) => {
      const idx = acc.findIndex((s) => s.stepId === overrideStep.stepId);
      if (idx === -1) return [...acc, overrideStep];
      const next = [...acc];
      next[idx] = { ...acc[idx], ...overrideStep };
      return next;
    },
    [...baseSteps],
  );
  const appendStreamEvent = useCallback((message: SessionStreamMessage) => {
    dispatchStreamEvent({ type: 'stream-message', message });
    const incomingWorkflowStepIds = new Set(
      [message.event, ...(message.relatedEvents ?? [])]
        .filter((event) => event.type === 'workflow')
        .map((event) => event.stepId),
    );
    if (incomingWorkflowStepIds.size > 0) {
      setRecordedDecisionSteps((current) =>
        current.filter((step) => !incomingWorkflowStepIds.has(step.stepId)),
      );
    }
    if (message.approvalRequest) setPendingApproval(message.approvalRequest);
  }, []);

  useEffect(() => {
    if (session?.status !== 'active') {
      setPendingApproval(null);
      setPipelinePlanSteps([]);
      setRecordedDecisionSteps([]);
      setPipelineState({ status: 'idle' });
      pipelineIdempotencyKeyRef.current = null;
      apiLoadIdempotencyKeyRef.current = null;
      setIsMicListening(false);
      setIsTypingFocused(false);
      setTextInput('');
    }
  }, [session?.id, session?.status]);
  const eventStream = useSessionEventStream({
    client,
    sessionId: session?.id ?? null,
    enabled: session?.status === 'active',
    onEvent: appendStreamEvent,
  });
  const isSessionActive = session?.status === 'active';
  const inputStage: InputStage = isMicListening
    ? 'listening'
    : isSessionActive && (isTypingFocused || textInput.trim().length > 0)
      ? 'typing'
      : 'idle';
  const inputStageLabel =
    inputStage === 'listening'
      ? 'Listening…'
      : inputStage === 'typing'
        ? 'Typing'
        : 'Voice or text idle';
  const transportOffline = networkStatus === 'offline';
  const streamDisplayStatus: StreamDisplayStatus = !isSessionActive
    ? 'idle'
    : eventStream.status === 'failed'
      ? 'failed'
      : transportOffline || eventStream.status === 'disconnected'
        ? 'offline'
        : eventStream.status;
  const streamLabel =
    streamDisplayStatus === 'idle'
      ? 'Not connected'
      : streamDisplayStatus === 'reconnected'
        ? 'Reconnected'
        : streamDisplayStatus === 'failed'
          ? 'Connection failed'
          : streamDisplayStatus[0].toUpperCase() + streamDisplayStatus.slice(1);
  const [apiState, setApiState] = useState<ApiLoadState>({ status: 'idle' });
  const [pipelineState, setPipelineState] = useState<PipelineState>({ status: 'idle' });
  const [liveBackendFailure, setLiveBackendFailure] = useState<LiveBackendFailure | null>(null);
  const [apiRetryAction, setApiRetryAction] = useState<ApiRetryAction>('load');
  const previousApiAnnouncementKey = useRef('');
  const previousPipelineState = useRef<PipelineState>(pipelineState);
  const previousEventStreamStatus = useRef(eventStream.status);
  const [lastApiResponse, setLastApiResponse] = useState<ApiResponseData | null>(null);
  const backendDemoMode = mode === 'live' && lastApiResponse?.health.mock_mode === true;
  const visibleApiState = useMemo<ApiLoadState>(() => {
    if (transportOffline) return { status: 'offline' };
    if (apiState.status === 'offline' && !apiState.fromLiveError && networkStatus === 'online') {
      return { status: 'idle' };
    }
    return apiState;
  }, [apiState, networkStatus, transportOffline]);
  const apiResponse =
    visibleApiState.status === 'success'
      ? visibleApiState
      : mode === 'live'
        ? null
        : lastApiResponse;
  const isApiAlert =
    visibleApiState.status === 'error' ||
    visibleApiState.status === 'timeout' ||
    (mode === 'live' && visibleApiState.status === 'offline');
  const isCreatingSession = loadingAction === 'create';
  const isSessionActionLoading = isSessionLoading;

  useEffect(() => {
    const key = [
      visibleApiState.status,
      visibleApiState.status === 'error' || visibleApiState.status === 'timeout'
        ? visibleApiState.message
        : '',
      visibleApiState.status === 'timeout' ? Boolean(visibleApiState.isRetrying) : false,
    ].join('\u0000');
    if (key === previousApiAnnouncementKey.current) return;
    const previousKey = previousApiAnnouncementKey.current;
    previousApiAnnouncementKey.current = key;

    if (visibleApiState.status === 'loading') {
      announceStatus('Loading session details…');
    } else if (
      visibleApiState.status === 'success' &&
      previousKey.startsWith('loading\u0000')
    ) {
      clearAlert();
      announceStatus('Session details loaded.');
    } else if (visibleApiState.status === 'timeout' && visibleApiState.isRetrying) {
      clearAlert();
      announceStatus('Retrying session request…');
    } else if (
      (visibleApiState.status === 'error' ||
        visibleApiState.status === 'timeout' ||
        visibleApiState.status === 'offline') &&
      !(mode === 'live' && liveBackendFailure?.retryAction === 'load') &&
      !(visibleApiState.status === 'offline' && networkStatus === 'offline')
    ) {
      const message =
        visibleApiState.status === 'timeout'
          ? `Session request timed out. ${visibleApiState.message}`
          : visibleApiState.status === 'error'
            ? visibleApiState.message
            : visibleApiState.message ?? 'Could not reach the session service.';
      announceAlert(message);
    }
  }, [
    announceAlert,
    announceStatus,
    clearAlert,
    liveBackendFailure,
    mode,
    networkStatus,
    visibleApiState,
  ]);

  useEffect(() => {
    if (visibleApiState.status === 'error' || visibleApiState.status === 'timeout') {
      apiRetryActionRef.current?.focus();
    }
  }, [visibleApiState.status]);

  useEffect(() => {
    const previous = previousPipelineState.current;
    previousPipelineState.current = pipelineState;
    if (pipelineState.status === 'loading' && previous.status !== 'loading') {
      clearAlert();
      announceStatus('Processing request…');
    } else if (isPipelineFailureState(pipelineState)) {
      if (pipelineState.isRetrying && !('isRetrying' in previous && previous.isRetrying)) {
        clearAlert();
        announceStatus('Retrying request…');
      } else if (
        previous.status !== pipelineState.status ||
        !isPipelineFailureState(previous) ||
        previous.message !== pipelineState.message
      ) {
        announceAlert(
          `${pipelineState.status === 'timeout' ? 'Request timed out.' : pipelineState.status === 'offline' ? 'Network connection failed.' : 'Processing failed.'} ${pipelineState.message}`,
        );
      }
    } else if (pipelineState.status === 'success' && previous.status === 'loading') {
      clearAlert();
      announceStatus(pipelineState.message);
    }
  }, [announceAlert, announceStatus, clearAlert, pipelineState]);

  useEffect(() => {
    const previous = previousEventStreamStatus.current;
    previousEventStreamStatus.current = eventStream.status;
    if (previous === eventStream.status || !isSessionActive) return;
    if (eventStream.status === 'failed') {
      announceAlert(
        `Session connection failed. ${eventStream.error?.message ?? 'Reconnect to continue.'}`,
      );
    } else if (eventStream.status === 'disconnected') {
      announceAlert('Session connection lost.');
    } else if (eventStream.status === 'connecting') {
      announceStatus('Connecting to session…');
    } else if (eventStream.status === 'connected') {
      announceStatus('Session connected.');
    } else if (eventStream.status === 'reconnected') {
      clearAlert();
      announceStatus('Session reconnected.');
    }
  }, [
    announceAlert,
    announceStatus,
    clearAlert,
    eventStream.error,
    eventStream.status,
    isSessionActive,
  ]);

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
      sessionId?: string;
      sessionStatus?: Session['status'];
      retryFromTimeout?: boolean;
      retryFromFailure?: boolean;
    }> = {},
  ) {
    if (
      apiLoadInFlightRef.current ||
      apiState.status === 'loading' ||
      (apiState.status === 'timeout' && apiState.isRetrying)
    ) {
      return;
    }
    const activeStatus = options.sessionStatus ?? session?.status;
    if (activeStatus !== 'active' && activeStatus !== 'ended') {
      return;
    }

    const sessionId = options.sessionId ?? session?.id;
    if (!sessionId) {
      setApiState({
        status: 'error',
        message: 'No session is available to load. Create a session and try again.',
      });
      return;
    }
    if (networkStatus === 'offline') {
      setApiState({ status: 'offline' });
      if (mode === 'live') {
        setLiveBackendFailure({
          kind: 'connection-refused',
          title: 'Network connection failed — Check connection',
          message: 'The live backend is unreachable. No demo data was used as a result.',
          retryAction: 'load',
        });
      }
      return;
    }

    const isRetry = Boolean(options.retryFromFailure || options.retryFromTimeout);
    const fixedRequestSuffix =
      mode === 'demo'
        ? `demo-${selectedDemoScenario}-${options.sessionId ?? session?.id ?? 'no-session'}`
        : undefined;
    const idempotencyKey =
      isRetry && apiLoadIdempotencyKeyRef.current
        ? apiLoadIdempotencyKeyRef.current
        : createActionRequestKey('session-load', fixedRequestSuffix);
    apiLoadIdempotencyKeyRef.current = idempotencyKey;
    apiLoadInFlightRef.current = true;

    setApiRetryAction('load');
    if (options.retryFromTimeout && apiState.status === 'timeout') {
      setApiState({ status: 'timeout', message: apiState.message, isRetrying: true });
    } else {
      setApiState({ status: 'loading' });
    }
    try {
      const sessionResponse = await client.getSession(
        { session_id: sessionId },
        { idempotencyKey },
      );
      const healthResponse = await client.healthCheck();
      apiLoadIdempotencyKeyRef.current = null;
      setLastApiResponse({ session: sessionResponse, health: healthResponse });
      setApiState({
        status: 'success',
        session: sessionResponse,
        health: healthResponse,
      });
      if (mode === 'live') setLiveBackendFailure(null);
    } catch (error) {
      if (mode === 'live') {
        setLastApiResponse(null);
        setLiveBackendFailure(classifyLiveBackendFailure(error, 'load'));
      }
      if (
        error instanceof ApiClientError &&
        (error.kind === 'timeout' || error.status === 408 || error.status === 504)
      ) {
        setApiState({
          status: 'timeout',
          message: error.message.trim() || 'Request timed out. No response was received.',
        });
      } else if (error instanceof ApiClientError && error.kind === 'network') {
        if (mode !== 'live') {
          setNetworkStatus('offline');
        }
        setApiState({
          status: 'offline',
          fromLiveError: mode === 'live',
          message:
            error.message.trim() || 'Network unavailable. Could not reach the backend server.',
        });
      } else {
        setApiState({
          status: 'error',
          httpStatus:
            error instanceof ApiClientError && error.kind === 'http' ? error.status : undefined,
          message:
            error instanceof Error && error.message.trim()
              ? `Couldn’t load session. ${error.message}`
              : 'Couldn’t load session. Please try again.',
        });
      }
    } finally {
      apiLoadInFlightRef.current = false;
    }
  }

  async function handleStartSession() {
    const result = await startSession();
    if (result?.ok) {
      await loadWorkspace({
        sessionId: result.data.id,
        sessionStatus: result.data.status,
      });
    } else if (mode === 'live' && result?.error) {
      setLiveBackendFailure(classifyLiveBackendFailure(new Error(result.error.message), 'load'));
    }
  }

  async function activateVoiceFromWakeWord() {
    if (wakeActivationInFlightRef.current) return;
    wakeActivationInFlightRef.current = true;
    let voiceCaptureStarted = false;
    try {
      let targetSession = session;
      if (!targetSession || (targetSession.status !== 'active' && targetSession.status !== 'ready')) {
        const created = await createSession(undefined, 'Hey Copilot session');
        if (!created?.ok) {
          announceAlert('Could not create a voice session. Open the assistant and try again.');
          return;
        }
        targetSession = created.data;
      }

      if (targetSession.status !== 'active') {
        const started = await startSession(targetSession);
        if (!started?.ok) {
          announceAlert('Could not start the voice session. Open the assistant and try again.');
          return;
        }
        targetSession = started.data;
        await loadWorkspace({
          sessionId: targetSession.id,
          sessionStatus: targetSession.status,
        });
      }

      setWakeActivationId((current) => current + 1);
      announceStatus('Hey Copilot detected. Starting voice capture.');
      voiceCaptureStarted = true;
    } finally {
      if (!voiceCaptureStarted) window.desktopAgent?.setVoiceFlowActive(false);
      wakeActivationInFlightRef.current = false;
    }
  }

  desktopWakeCallbackRef.current = () => {
    void activateVoiceFromWakeWord();
  };

  useEffect(() => {
    if (!window.desktopAgent) return;
    return window.desktopAgent.onWakeWordDetected(() => desktopWakeCallbackRef.current());
  }, []);

  async function handleEndSession() {
    await endSession();
  }

  function handleApprovalDecisionRecorded({
    request,
    approved,
    response,
  }: {
    request: PendingApprovalRequest;
    approved: boolean;
    response: { action_id: string; status: string; message: string };
  }) {
    if (mode !== 'demo') return;
    setMockExecutionCalls(client.getExecutionCalls?.() ?? []);
    const definition = getDemoScenarioDefinition(selectedDemoScenario);
    const isRejected = !approved || response.status.includes('reject');
    const timestamp = new Date(definition.baseTimestampMs + 6000).toISOString();
    if (isRejected) {
      setRecordedDecisionSteps([
        {
          workflowId: `pipeline-${request.sessionId}`,
          stepId: request.actionId,
          stepTitle: request.toolName,
          status: 'rejected',
          createdAt: timestamp,
          updatedAt: timestamp,
          finishedAt: timestamp,
          detail: 'Rejected. No action was taken.',
        },
      ]);
      return;
    }

    const approvalStep: WorkflowStep = {
      workflowId: `pipeline-${request.sessionId}`,
      stepId: request.actionId,
      stepTitle: request.toolName,
      status: 'succeeded',
      createdAt: timestamp,
      updatedAt: timestamp,
      finishedAt: timestamp,
      detail: 'Approval decision recorded.',
    };
    const executionStartStep: WorkflowStep = {
      workflowId: `pipeline-${request.sessionId}`,
      stepId: 'tool-execution',
      stepTitle: `${request.toolName} execution`,
      status: 'running',
      createdAt: timestamp,
      updatedAt: timestamp,
      startedAt: timestamp,
      detail: 'Executing the approved action…',
    };
    setRecordedDecisionSteps([approvalStep, executionStartStep]);

    const completedTimestamp = new Date(definition.baseTimestampMs + 7000).toISOString();
    setRecordedDecisionSteps([
      approvalStep,
      {
        ...executionStartStep,
        status: 'completed',
        updatedAt: completedTimestamp,
        finishedAt: completedTimestamp,
        detail: 'Action completed.',
      },
    ]);
    if (definition.completionEvent) {
      dispatchStreamEvent({
        type: 'stream-message',
        message: {
          eventId: `${definition.completionEvent.eventId}-${request.sessionId}`,
          sequence: 6,
          event: definition.completionEvent.event,
        },
      });
    }
  }

  function handleStartNewRequest() {
    setPendingApproval(null);
    setPipelinePlanSteps([]);
    setRecordedDecisionSteps([]);
    setPipelineState({ status: 'idle' });
    pipelineIdempotencyKeyRef.current = null;
    setTextInput('');
    if (isSessionActive) {
      composerInputRef.current?.focus();
    } else {
      newSessionButtonRef.current?.focus();
    }
  }

  function handleRetryLiveConnection() {
    if (!liveBackendFailure) return;
    if (liveBackendFailure.retryAction === 'pipeline') {
      if (isPipelineFailureState(pipelineState)) {
        void runTextPipeline(pipelineState.inputText, undefined, pipelineState);
      } else {
        void runTextPipeline(textInput.trim() || 'Help me plan a focused product design review.');
      }
    } else {
      void loadWorkspace({
        retryFromTimeout: liveBackendFailure.kind === 'timeout',
        retryFromFailure: true,
      });
    }
  }

  function handleSwitchToDemoMode() {
    demoResetAfterLiveSwitchRef.current = true;
    const demoClient = createApiClient({
      mode: 'demo',
      scenario: 'success',
      demoScenario: 'completion',
      deferStreamUntilPipeline: true,
    });
    setLiveBackendFailure(null);
    setPendingApproval(null);
    setPipelinePlanSteps([]);
    setRecordedDecisionSteps([]);
    setPipelineState({ status: 'idle' });
    setApiState({ status: 'idle' });
    setLastApiResponse(null);
    dispatchStreamEvent({ type: 'reset' });
    setTextInput('');
    setSelectedDemoScenario('completion');
    setMockExecutionCalls([]);
    setNetworkStatus('online');
    setClient(demoClient);
    setMode('demo');
  }

  async function handleRunDemoScenario() {
    const definition = getDemoScenarioDefinition(selectedDemoScenario);
    client.setDemoScenario?.(selectedDemoScenario);
    setMockExecutionCalls(client.getExecutionCalls?.() ?? []);
    dispatchStreamEvent({ type: 'reset' });
    setPendingApproval(null);
    setPipelinePlanSteps([]);
    setRecordedDecisionSteps([]);
    setLastApiResponse(null);
    setApiState({ status: 'idle' });

    const created = await createSession(definition.sessionId, definition.sessionTitle);
    if (!created?.ok) return;
    const started = await startSession(created.data);
    if (!started?.ok) return;
    await loadWorkspace({
      sessionId: started.data.id,
      sessionStatus: started.data.status,
    });
    await runTextPipeline(definition.inputText, started.data.id);
  }

  async function runTextPipeline(
    inputText: string,
    targetSessionId?: string,
    retryFromState?: Extract<PipelineState, { status: PipelineFailureKind }>,
  ) {
    if (
      pipelineInFlightRef.current ||
      pipelineState.status === 'loading' ||
      (isPipelineFailureState(pipelineState) && pipelineState.isRetrying)
    ) {
      return;
    }

    const activeSessionId = targetSessionId ?? session?.id;
    if (!activeSessionId || !client.runPipeline) {
      setPipelineState({
        status: 'error',
        message: 'The configured client does not support the backend pipeline route.',
        inputText,
      });
      return;
    }

    const isOfflineBrowser =
      networkStatus === 'offline' ||
      (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (isOfflineBrowser) {
      if (!retryFromState) {
        pipelineIdempotencyKeyRef.current =
          mode === 'demo'
            ? createActionRequestKey(
                'pipeline',
                `demo-${selectedDemoScenario}-${activeSessionId ?? 'no-session'}`,
              )
            : createActionRequestKey('pipeline');
      }
      setPipelineState({
        status: 'offline',
        message: 'Network unavailable. No response was received.',
        inputText,
      });
      if (mode === 'live') {
        setLiveBackendFailure({
          kind: 'connection-refused',
          title: 'Network connection failed — Check connection',
          message: 'The live backend is unreachable. No demo data was used as a result.',
          retryAction: 'pipeline',
        });
      }
      return;
    }

    const idempotencyKey =
      retryFromState && pipelineIdempotencyKeyRef.current
        ? pipelineIdempotencyKeyRef.current
        : mode === 'demo'
          ? createActionRequestKey(
              'pipeline',
              `demo-${selectedDemoScenario}-${activeSessionId ?? 'no-session'}`,
            )
          : createActionRequestKey('pipeline');
    pipelineIdempotencyKeyRef.current = idempotencyKey;
    pipelineInFlightRef.current = true;

    if (retryFromState) {
      setPipelineState({ ...retryFromState, isRetrying: true });
    } else {
      setPipelineState({ status: 'loading' });
    }
    try {
      const response = await client.runPipeline(
        {
          session_id: activeSessionId,
          input_text: inputText,
        },
        { idempotencyKey },
      );
      if (response.session_id !== activeSessionId) {
        throw new Error('The backend pipeline response belongs to a different session.');
      }
      pipelineIdempotencyKeyRef.current = null;
      if (mode !== 'demo' && response.steps.length > 0) {
        setPipelinePlanSteps(
          mapPipelineStepsToWorkflowSteps(
            activeSessionId,
            response.steps,
            new Date().toISOString(),
          ),
        );
      }
      const workflow = response.workflow;
      const actionId = workflow.action_id;
      const toolName = workflow.tool_name;
      const workflowSessionId = workflow.session_id;
      const operationSummary = workflow.operation_summary;
      const affectedResource = workflow.affected_resource;
      const preview = workflow.preview;
      const workflowId = workflow.workflow_id;
      const stepId = workflow.step_id;
      const correlationId = workflow.correlation_id;
      if (
        workflow.approval_required === true &&
        typeof actionId === 'string' &&
        typeof toolName === 'string' &&
        workflowSessionId === activeSessionId &&
        typeof operationSummary === 'string' &&
        typeof affectedResource === 'string' &&
        typeof workflowId === 'string' &&
        typeof stepId === 'string' &&
        typeof correlationId === 'string'
      ) {
        setPendingApproval(
          (current) =>
            current ?? {
              eventId: response.request_id ?? actionId,
              sessionId: activeSessionId,
              actionId,
              toolName,
              riskLevel:
                typeof workflow.risk_level === 'string'
                  ? workflow.risk_level
                  : 'Unspecified',
              message:
                typeof workflow.message === 'string' ? workflow.message : '',
              operationSummary,
              affectedResource,
              ...(typeof preview === 'string' ? { preview } : {}),
              workflowId,
              stepId,
              correlationId,
            },
        );
      }
      setPipelineState({
        status: 'success',
        message: 'Sample workflow submitted. Progress will appear from backend events.',
      });
      if (mode === 'live') setLiveBackendFailure(null);
    } catch (error) {
      const classified = classifyPipelineError(error);
      if (mode === 'live') {
        setLiveBackendFailure(classifyLiveBackendFailure(error, 'pipeline'));
        setLastApiResponse(null);
      }
      setPipelineState({
        status: classified.kind,
        message: classified.message,
        inputText,
        httpStatus: classified.httpStatus,
      });
    } finally {
      pipelineInFlightRef.current = false;
    }
  }

  function handleRetryPipeline() {
    if (
      pipelineInFlightRef.current ||
      !isPipelineFailureState(pipelineState) ||
      pipelineState.isRetrying
    ) {
      return;
    }
    void runTextPipeline(pipelineState.inputText, undefined, pipelineState);
  }

  function handleEditFailedRequest() {
    if (!isPipelineFailureState(pipelineState)) return;
    setTextInput(pipelineState.inputText);
    pipelineIdempotencyKeyRef.current = null;
    setPipelineState({ status: 'idle' });
    composerInputRef.current?.focus();
  }

  async function handleRunSamplePipeline() {
    await runTextPipeline('Help me plan a focused product design review.');
  }

  async function handleComposerSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = textInput.trim();
    if (!session || session.status !== 'active') return;
    if (!trimmed) {
      setComposerError('Enter a request before sending.');
      composerInputRef.current?.focus();
      return;
    }

    setComposerError(null);
    setTextInput('');
    await runTextPipeline(trimmed);
  }

  async function handleCreateSession() {
    clearAlert();
    announceStatus('Creating session…');
    const trigger =
      document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    if (!clientLifecycle) {
      setApiRetryAction('create');
      setApiState({
        status: 'error',
        message: 'The configured API client cannot create, start, or stop sessions.',
      });
      return;
    }

    createTriggerRef.current = trigger;
    const result = await createSession(undefined, 'Untitled session');
    if (!result?.ok) {
      if (mode === 'live') {
        setLiveBackendFailure(
          classifyLiveBackendFailure(
            new Error(result?.error.message || 'The live backend session request failed.'),
            'load',
          ),
        );
      }
      return;
    }
    if (mode === 'live') setLiveBackendFailure(null);

    dispatchStreamEvent({ type: 'reset' });
    setLastApiResponse(null);
    setApiState({ status: 'idle' });
    setApiRetryAction('load');
  }

  function handleApiRetry() {
    if (
      apiLoadInFlightRef.current ||
      apiState.status === 'loading' ||
      (apiState.status === 'timeout' && apiState.isRetrying)
    ) {
      return;
    }
    if (apiRetryAction === 'create') {
      void handleCreateSession();
      return;
    }
    void loadWorkspace({
      retryFromTimeout: apiState.status === 'timeout',
      retryFromFailure:
        apiState.status === 'error' ||
        apiState.status === 'timeout' ||
        apiState.status === 'offline',
    });
  }

  return (
    <AppShell
      onNewSession={handleCreateSession}
      isSessionLoading={isSessionActionLoading}
      isCreatingSession={isCreatingSession}
      networkStatus={networkStatus}
      mode={mode}
      backendDemoMode={backendDemoMode}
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
                  liveAudioEnabled
                  onStart={handleStartSession}
                  onPauseCapture={pauseCapture}
                  onResumeCapture={resumeCapture}
                  onEnd={handleEndSession}
                  requestState={requestState}
                  loadingAction={loadingAction}
                  failedAction={failedAction}
                  error={sessionError}
                  isRetrying={isSessionRetrying}
                  captureError={captureError}
                  captureActionPending={captureActionPending}
                  networkStatus={networkStatus}
                  onRetry={() => {
                    if (failedAction === 'create') {
                      createTriggerRef.current = newSessionButtonRef.current;
                    }
                    retryFailedAction();
                  }}
                  onSessionEnded={focusNewSession}
                />
              </div>

              <div className="transcript-toolbar">
                <div className="transcript-heading">
                  <h3>Conversation</h3>
                  <span className="event-count">
                    {events.length} {events.length === 1 ? 'moment' : 'moments'}
                  </span>
                  <ModeBanner mode={mode} compact backendDemoMode={backendDemoMode} />
                </div>
                <div className="transcript-tools">
                  <button
                    className="button button-outline event-stream-reconnect"
                    type="button"
                    aria-label="Run sample workflow"
                    onClick={handleRunSamplePipeline}
                    disabled={
                      session?.status !== 'active' ||
                      pipelineState.status === 'loading' ||
                      (isPipelineFailureState(pipelineState) && Boolean(pipelineState.isRetrying))
                    }
                  >
                    {pipelineState.status === 'loading' ? (
                      <LoaderCircle className="loading-spinner" size={13} aria-hidden="true" />
                    ) : (
                      <Sparkles size={13} aria-hidden="true" />
                    )}
                    Run sample workflow
                  </button>
                  <span
                    className={`live-indicator input-stage-indicator input-stage-${inputStage}`}
                    data-input-stage={inputStage}
                    aria-label="Input stage"
                  >
                    <InputStageIcon stage={inputStage} />
                    {inputStageLabel}
                  </span>
                  <span
                    className={`live-indicator live-indicator-${streamDisplayStatus}`}
                    data-stream-status={streamDisplayStatus}
                    aria-label="Session connection status"
                  >
                    <StreamStatusIcon status={streamDisplayStatus} />
                    {streamLabel}
                  </span>
                  {eventStream.error && eventStream.status === 'failed' && (
                    <span className="event-stream-error">{eventStream.error.message}</span>
                  )}
                  {eventStream.status === 'failed' && (
                    <button
                      className="button button-outline event-stream-reconnect"
                      type="button"
                      aria-label="Reconnect"
                      onClick={eventStream.reconnect}
                    >
                      <RefreshCw size={13} aria-hidden="true" />
                      Reconnect
                    </button>
                  )}
                  {eventStream.error && eventStream.status !== 'failed' && (
                    <span className="event-stream-error">{eventStream.error.message}</span>
                  )}
                  {pipelineState.status === 'success' && (
                    <>
                      <ModeBanner mode={mode} compact backendDemoMode={backendDemoMode} />
                      <span
                        className="approval-result-heading"
                      >
                        {pipelineState.message}
                      </span>
                    </>
                  )}
                  {mode === 'live' && isPipelineFailureState(pipelineState) && (
                    <div
                      className="live-backend-failure live-backend-failure-pipeline"
                      data-failure-kind={
                        pipelineState.status === 'timeout'
                          ? 'timeout'
                          : pipelineState.status === 'offline'
                            ? 'connection-refused'
                            : 'http'
                      }
                    >
                      <div className="live-backend-failure-copy">
                        <strong className="live-backend-failure-title">
                          <CircleAlert size={14} aria-hidden="true" />
                          {pipelineState.status === 'timeout'
                            ? 'Request timed out'
                            : pipelineState.status === 'offline'
                              ? /ECONNREFUSED|connection refused/i.test(pipelineState.message)
                                ? 'Connection refused'
                                : 'Network connection failed — Check connection'
                              : pipelineState.httpStatus !== undefined
                                ? `HTTP error ${pipelineState.httpStatus}`
                                : 'HTTP error'}
                        </strong>
                        <span>{pipelineState.message}</span>
                        <span>
                          No mock or demo data is being presented as a live backend result.
                        </span>
                        {pipelineState.isRetrying && (
                          <span>Retrying…</span>
                        )}
                      </div>
                      <div className="live-backend-failure-actions">
                        <button
                          className="button button-primary"
                          type="button"
                          aria-busy={Boolean(pipelineState.isRetrying)}
                          disabled={Boolean(pipelineState.isRetrying)}
                          onClick={handleRetryLiveConnection}
                        >
                          Retry live connection
                        </button>
                        <button
                          className="button button-outline"
                          type="button"
                          onClick={handleSwitchToDemoMode}
                        >
                          Switch to demo mode
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {mode !== 'live' && isPipelineFailureState(pipelineState) && (
                <div
                  className={`pipeline-failure pipeline-failure-${pipelineState.status}`}
                  data-failure-kind={pipelineState.status}
                  data-http-status={
                    pipelineState.status === 'error' ? pipelineState.httpStatus : undefined
                  }
                >
                  <div className="pipeline-failure-copy">
                    {mode === 'demo' && <ModeBanner mode={mode} compact />}
                    <span className="pipeline-failure-title">
                      {pipelineState.status === 'timeout' ? (
                        <Clock3 size={15} aria-hidden="true" />
                      ) : pipelineState.status === 'offline' ? (
                        <WifiOff size={15} aria-hidden="true" />
                      ) : (
                        <CircleAlert size={15} aria-hidden="true" />
                      )}
                      <strong
                        className="pipeline-failure-heading"
                      >
                        {pipelineState.status === 'timeout'
                          ? 'Request timed out'
                          : pipelineState.status === 'offline'
                            ? 'Check connection'
                            : 'Processing error'}
                      </strong>
                      {pipelineState.status === 'error' &&
                        pipelineState.httpStatus !== undefined && (
                          <span className="pipeline-http-status">
                            HTTP {pipelineState.httpStatus}
                          </span>
                        )}
                    </span>
                    <span>{pipelineState.message}</span>
                  </div>
                  <div className="pipeline-failure-actions">
                    <button
                      className="button button-primary"
                      type="button"
                      aria-label="Retry request"
                      aria-busy={Boolean(pipelineState.isRetrying)}
                      disabled={Boolean(pipelineState.isRetrying)}
                      onKeyDown={(event) => {
                        if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
                          event.preventDefault();
                        }
                      }}
                      onClick={handleRetryPipeline}
                    >
                      {pipelineState.isRetrying ? (
                        <LoaderCircle className="loading-spinner" size={13} aria-hidden="true" />
                      ) : (
                        <RefreshCw size={13} aria-hidden="true" />
                      )}
                      Retry
                    </button>
                    {pipelineState.isRetrying && (
                      <span className="pipeline-retry-status">Retrying…</span>
                    )}
                    {pipelineState.status === 'error' && (
                      <button
                        className="button button-outline"
                        type="button"
                        aria-label="Edit request"
                        disabled={Boolean(pipelineState.isRetrying)}
                        onClick={handleEditFailedRequest}
                      >
                        <PencilLine size={13} aria-hidden="true" />
                        Edit request
                      </button>
                    )}
                  </div>
                </div>
              )}

              <TranscriptTimeline
                events={session?.status === 'active' || session?.status === 'ended' ? events : []}
                isSimulated={mode === 'demo'}
              />

              {(isSessionActive || events.length > 0) && (
                <form className="composer" onSubmit={(event) => void handleComposerSubmit(event)}>
                  <button
                    className="composer-add"
                    type="button"
                    disabled
                    aria-label="Add attachment (not available in demo)"
                  >
                    <Plus size={17} aria-hidden="true" />
                  </button>
                  <input
                    ref={composerInputRef}
                    className="composer-input"
                    type="text"
                    aria-label="Text request input"
                    aria-invalid={composerError ? 'true' : undefined}
                    aria-describedby={composerError ? 'composer-error' : undefined}
                    placeholder={
                      isSessionActive ? 'Type a request…' : 'Start a session to type a request.'
                    }
                    value={textInput}
                    onChange={(event) => {
                      setTextInput(event.target.value);
                      if (event.target.value.trim()) setComposerError(null);
                    }}
                    onFocus={() => setIsTypingFocused(true)}
                    onBlur={() => setIsTypingFocused(false)}
                    disabled={!isSessionActive}
                  />
                  <button
                    className="composer-send"
                    type="submit"
                    disabled={
                      !isSessionActive ||
                      pipelineState.status === 'loading' ||
                      (isPipelineFailureState(pipelineState) && Boolean(pipelineState.isRetrying))
                    }
                    aria-label="Send request"
                  >
                    <ArrowUpRight size={17} aria-hidden="true" />
                  </button>
                </form>
              )}
              {composerError && (
                <p id="composer-error" className="composer-field-error">
                  {composerError}
                </p>
              )}
              {events.length > 0 && (
                <p className="composer-footnote">
                  <span className="inline-lock" aria-hidden="true">
                    ●
                  </span>{' '}
                  Transcript events are coming from the connected session stream.
                </p>
              )}
            </div>

            <div className="bottom-hint">
              <span>
                <Clock3 size={14} aria-hidden="true" /> A calm pace. Your call.
              </span>
              <span>
                {mode === 'demo' ? (
                  <>
                    Simulated demo <ArrowUpRight size={13} aria-hidden="true" />
                  </>
                ) : (
                  <>
                    Live workspace <ArrowUpRight size={13} aria-hidden="true" />
                  </>
                )}
              </span>
            </div>
          </section>

          <aside className="right-rail" aria-label="Session tools">
            <LiveVoiceCapturePanel
              sessionId={session?.status === 'active' ? session.id : null}
              client={client}
              backendDemoMode={lastApiResponse?.health.mock_mode}
              onListeningChange={setIsMicListening}
              wakeActivationId={wakeActivationId}
            />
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
              <ModeBanner mode={mode} compact backendDemoMode={backendDemoMode} />
              <p className="panel-description">
                Typed client using the configured session, event-stream, pipeline, and approval
                routes.
              </p>
              <div
                className={`api-feedback api-${visibleApiState.status}`}
                data-failure-kind={
                  visibleApiState.status === 'timeout'
                    ? 'timeout'
                    : visibleApiState.status === 'offline'
                      ? 'offline'
                      : visibleApiState.status === 'error'
                        ? 'error'
                        : undefined
                }
                data-http-status={
                  visibleApiState.status === 'error' ? visibleApiState.httpStatus : undefined
                }
                aria-busy={visibleApiState.status === 'loading'}
              >
                {visibleApiState.status === 'offline' ? (
                  <>
                    <WifiOff className="api-feedback-icon" size={15} aria-hidden="true" />
                    <strong>
                      {mode === 'live' && visibleApiState.fromLiveError
                        ? 'Network error'
                        : 'Offline'}
                    </strong>
                    <span>
                      {mode === 'live'
                        ? (visibleApiState.message ??
                          'Network unavailable. Could not reach the live backend.')
                        : 'Network unavailable. Local demo data remains available; network-backed data needs a connection.'}
                    </span>
                  </>
                ) : visibleApiState.status === 'timeout' ? (
                  <>
                    <Clock3 className="api-feedback-icon" size={15} aria-hidden="true" />
                    <strong>Request timed out</strong>
                    <span>{visibleApiState.message}</span>
                    {visibleApiState.isRetrying && (
                      <span className="api-retry-status">Retrying…</span>
                    )}
                  </>
                ) : visibleApiState.status === 'loading' ? (
                  <>
                    <LoaderCircle className="api-loading-spinner" size={15} aria-hidden="true" />
                    <strong>{isCreatingSession ? 'Creating session' : 'Loading'}</strong>
                    <span>
                      {isCreatingSession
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
                        ? visibleApiState.httpStatus !== undefined
                          ? `HTTP ${visibleApiState.httpStatus} — ${visibleApiState.message}`
                          : visibleApiState.message
                        : visibleApiState.status === 'success'
                          ? 'Session details loaded successfully. Health check passed.'
                          : session?.status === 'ready'
                            ? 'Start the session to load its sample transcript.'
                            : 'Session data is ready to load.'}
                    </span>
                  </>
                )}
              </div>
              {mode === 'live' &&
                liveBackendFailure &&
                liveBackendFailure.retryAction === 'load' && (
                  <div
                    className="live-backend-failure live-backend-failure-api"
                    data-failure-kind={liveBackendFailure.kind}
                  >
                    <div className="live-backend-failure-copy">
                      <strong className="live-backend-failure-title">
                        <CircleAlert size={14} aria-hidden="true" />
                        {liveBackendFailure.title}
                      </strong>
                      <span>{liveBackendFailure.message}</span>
                      <span>No mock or demo data is being presented as a live backend result.</span>
                    </div>
                    <div className="live-backend-failure-actions">
                      <button
                        className="button button-primary"
                        type="button"
                        aria-busy={
                          visibleApiState.status === 'loading' ||
                          (visibleApiState.status === 'timeout' &&
                            Boolean(visibleApiState.isRetrying))
                        }
                        disabled={
                          visibleApiState.status === 'loading' ||
                          (visibleApiState.status === 'timeout' &&
                            Boolean(visibleApiState.isRetrying))
                        }
                        onClick={handleRetryLiveConnection}
                      >
                        Retry live connection
                      </button>
                      <button
                        className="button button-outline"
                        type="button"
                        onClick={handleSwitchToDemoMode}
                      >
                        Switch to demo mode
                      </button>
                    </div>
                  </div>
                )}
              {(visibleApiState.status === 'error' || visibleApiState.status === 'timeout') &&
                mode === 'demo' && (
                  <p className="api-retry-guidance">
                    Your previous session data is still available.
                  </p>
                )}
              {import.meta.env.DEV && apiResponse && (
                <details className="api-developer-details">
                  <summary>Developer details · raw API responses</summary>
                  <ModeBanner mode={mode} compact backendDemoMode={backendDemoMode} />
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
                  ref={apiRetryActionRef}
                  className={`button ${isApiAlert ? 'button-primary' : 'button-outline'}`}
                  type="button"
                  aria-label={
                    isApiAlert
                      ? apiRetryAction === 'create'
                        ? 'Retry session creation'
                        : 'Retry session load'
                      : isCreatingSession
                        ? 'Creating session'
                        : 'Load mock session (local data)'
                  }
                  onKeyDown={(event) => {
                    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
                      event.preventDefault();
                    }
                  }}
                  onClick={handleApiRetry}
                  aria-busy={
                    visibleApiState.status === 'loading' ||
                    (visibleApiState.status === 'timeout' && Boolean(visibleApiState.isRetrying))
                  }
                  disabled={
                    visibleApiState.status === 'loading' ||
                    (visibleApiState.status === 'timeout' && Boolean(visibleApiState.isRetrying)) ||
                    (visibleApiState.status === 'offline' &&
                      !(mode === 'live' && visibleApiState.fromLiveError)) ||
                    isCreatingSession ||
                    (apiRetryAction === 'load' &&
                      session?.status !== 'active' &&
                      session?.status !== 'ended')
                  }
                >
                  {visibleApiState.status === 'loading' ||
                  (visibleApiState.status === 'timeout' && visibleApiState.isRetrying) ? (
                    <LoaderCircle className="loading-spinner" size={14} aria-hidden="true" />
                  ) : (
                    <RefreshCw size={14} aria-hidden="true" />
                  )}
                  {visibleApiState.status === 'loading'
                    ? isCreatingSession
                      ? 'Creating…'
                      : 'Loading…'
                    : isApiAlert
                      ? 'Retry'
                      : 'Load mock session'}
                </button>
              </div>
            </section>
            {mode === 'demo' && (
              <section
                className="panel demo-scenario-panel"
                aria-labelledby="demo-scenario-heading"
              >
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">DETERMINISTIC DEMO</p>
                    <h2 id="demo-scenario-heading">Demo scenarios</h2>
                  </div>
                </div>
                <div className="demo-scenario-controls">
                  <label className="demo-scenario-label" htmlFor="demo-scenario-select">
                    Demo scenario
                  </label>
                  <select
                    id="demo-scenario-select"
                    className="demo-scenario-select"
                    aria-label="Demo scenario"
                    value={selectedDemoScenario}
                    onFocus={() => {
                      demoScenarioTabValueRef.current = null;
                    }}
                    onPointerDown={() => {
                      demoScenarioTabValueRef.current = null;
                    }}
                    onKeyDown={(event) => {
                      demoScenarioTabValueRef.current =
                        event.key === 'Tab' ? selectedDemoScenario : null;
                    }}
                    onChange={(event) => {
                      const tabValue = demoScenarioTabValueRef.current;
                      if (tabValue !== null) {
                        demoScenarioTabValueRef.current = null;
                        event.currentTarget.value = tabValue;
                        setSelectedDemoScenario(tabValue);
                        return;
                      }

                      const nextScenario = event.target.value as DemoScenario;
                      setSelectedDemoScenario(nextScenario);
                      client.setDemoScenario?.(nextScenario);
                      setMockExecutionCalls(client.getExecutionCalls?.() ?? []);
                    }}
                  >
                    {DEMO_SCENARIO_ORDER.map((scenarioId) => (
                      <option key={scenarioId} value={scenarioId}>
                        {getDemoScenarioDefinition(scenarioId).label}
                      </option>
                    ))}
                  </select>
                  <button
                    className="button button-outline"
                    type="button"
                    aria-label="Run demo scenario"
                    disabled={
                      isCreatingSession ||
                      isSessionActionLoading ||
                      pipelineState.status === 'loading'
                    }
                    onClick={() => void handleRunDemoScenario()}
                  >
                    Run demo scenario
                  </button>
                  <p className="demo-scenario-meta">
                    Session ID:{' '}
                    <code>{getDemoScenarioDefinition(selectedDemoScenario).sessionId}</code> ·{' '}
                    {getDemoScenarioDefinition(selectedDemoScenario).description}
                  </p>
                  <div className="demo-execution-log" role="region" aria-label="Mock execution log">
                    <p className="demo-execution-count">
                      Executions: {mockExecutionCalls.length}
                    </p>
                    {mockExecutionCalls.length > 0 && (
                      <ol aria-label="Recorded execution calls">
                        {mockExecutionCalls.map((call) => (
                          <li key={`${call.callCount}-${call.actionId}`}>
                            Call {call.callCount} · Action ID: <code>{call.actionId}</code> ·
                            Request key: <code>{call.idempotencyKey ?? 'not supplied'}</code>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                </div>
              </section>
            )}
            <ApprovalDecisionDialog
              request={pendingApproval}
              client={client}
              mode={mode}
              backendDemoMode={backendDemoMode}
              onDecisionRecorded={handleApprovalDecisionRecorded}
              onStartNewRequest={handleStartNewRequest}
            />
            <WorkflowProgress
              steps={visibleWorkflowSteps}
              sessionActive={isSessionActive ?? false}
              isSimulated={mode === 'demo'}
              mode={mode}
            />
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
                Overview of provider-dependent and scoped live capabilities. The speech-to-answer
                pipeline is connected, and approved local DOCX and note actions run through the
                backend workflow gate. External integrations and restart-persistent approvals are
                not included.
              </p>
              <ul className="api-route-list">
                {apiRouteOverview.map((route) => {
                  const cap = apiCapabilities.find((c) => c.name === route);
                  const statusKind = cap?.status ?? 'mock-only';
                  const statusLabel = cap?.statusLabel ?? 'Mock-only';
                  const StatusIcon =
                    statusKind === 'live'
                      ? CheckCircle2
                      : statusKind === 'degraded'
                        ? CircleAlert
                        : statusKind === 'blocked'
                          ? CircleX
                          : CircleHelp;
                  return (
                    <li key={route} className="capability-item">
                      <div className="capability-header">
                        <span className="capability-name">{route}</span>
                        <span
                          className={`capability-badge capability-badge-${statusKind}`}
                          data-status={statusKind}
                          aria-label={`Status: ${statusLabel}`}
                        >
                          <StatusIcon size={12} aria-hidden="true" />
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
