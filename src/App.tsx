import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Circle,
  CircleAlert,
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
  createActionRequestKey,
  DEMO_SCENARIO_ORDER,
  getDemoScenarioDefinition,
  type ApiClient,
  type ClientMode,
  type DemoScenario,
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
      >
    >;
  mode?: ClientMode;
  demoScenario?: DemoScenario;
}>;

const DEFAULT_DEMO_SCENARIO: DemoScenario =
  apiClientConfiguration.mode === 'demo' && apiClientConfiguration.demoScenario
    ? apiClientConfiguration.demoScenario
    : 'completion';

function App({
  client = apiClient,
  mode = apiClientConfiguration.mode,
  demoScenario = DEFAULT_DEMO_SCENARIO,
}: AppProps) {
  const newSessionButtonRef = useRef<HTMLButtonElement>(null);
  const composerInputRef = useRef<HTMLInputElement>(null);
  const pipelineFailureHeadingRef = useRef<HTMLElement>(null);
  const pipelineSuccessRef = useRef<HTMLSpanElement>(null);
  const apiFeedbackRef = useRef<HTMLDivElement>(null);
  const apiRetryButtonRef = useRef<HTMLButtonElement>(null);
  const previousPipelineStatusRef = useRef<PipelineState['status']>('idle');
  const pipelineInFlightRef = useRef(false);
  const apiLoadInFlightRef = useRef(false);
  const pipelineIdempotencyKeyRef = useRef<IdempotencyKey | null>(null);
  const apiLoadIdempotencyKeyRef = useRef<IdempotencyKey | null>(null);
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
  const [selectedDemoScenario, setSelectedDemoScenario] = useState<DemoScenario>(demoScenario);
  const [isMicListening, setIsMicListening] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [isTypingFocused, setIsTypingFocused] = useState(false);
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
  const [apiRetryAction, setApiRetryAction] = useState<ApiRetryAction>('load');
  const previousApiStatus = useRef<ApiLoadState['status']>(apiState.status);
  const [lastApiResponse, setLastApiResponse] = useState<ApiResponseData | null>(null);
  const visibleApiState: ApiLoadState = transportOffline
    ? { status: 'offline' }
    : apiState.status === 'offline' && !apiState.fromLiveError && networkStatus === 'online'
      ? { status: 'idle' }
      : apiState;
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
    const isNowFailure = visibleApiState.status === 'error' || visibleApiState.status === 'timeout';
    const wasFailure =
      previousApiStatus.current === 'error' || previousApiStatus.current === 'timeout';
    if (isNowFailure && !wasFailure) {
      if (apiRetryButtonRef.current && !apiRetryButtonRef.current.disabled) {
        apiRetryButtonRef.current.focus();
      } else {
        apiFeedbackRef.current?.focus();
      }
    }
    previousApiStatus.current = visibleApiState.status;
  }, [visibleApiState.status]);

  useEffect(() => {
    const previous = previousPipelineStatusRef.current;
    previousPipelineStatusRef.current = pipelineState.status;
    if (isPipelineFailureState(pipelineState) && previous !== pipelineState.status) {
      pipelineFailureHeadingRef.current?.focus();
    } else if (pipelineState.status === 'success' && previous === 'loading') {
      pipelineSuccessRef.current?.focus();
    }
  }, [pipelineState]);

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
      return;
    }

    const isRetry = Boolean(options.retryFromFailure || options.retryFromTimeout);
    const idempotencyKey =
      isRetry && apiLoadIdempotencyKeyRef.current
        ? apiLoadIdempotencyKeyRef.current
        : createActionRequestKey('session-load');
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
    } catch (error) {
      if (mode === 'live') {
        setLastApiResponse(null);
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
    }
  }

  async function handleEndSession() {
    await endSession();
  }

  function startActionExecutionStep(
    request: PendingApprovalRequest,
    response: { action_id: string; status: string; message: string },
    timestamp: string,
  ): WorkflowStep {
    // MOCK-ONLY ASSUMPTION: confirm with backend
    const executionStatus: WorkflowStepStatus =
      response.status === 'approved_and_executed' || response.status === 'simulated_completed'
        ? 'completed'
        : response.status === 'failed'
          ? 'failed'
          : 'running';

    return {
      workflowId: `pipeline-${request.sessionId}`,
      stepId: 'tool-execution',
      stepTitle: `${request.toolName} execution`,
      status: executionStatus,
      createdAt: timestamp,
      updatedAt: timestamp,
      ...(executionStatus === 'running' ? { startedAt: timestamp } : { finishedAt: timestamp }),
      detail:
        executionStatus === 'completed'
          ? response.message
          : executionStatus === 'failed'
            ? response.message
            : 'Executing the approved action…',
    };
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
    const now = new Date().toISOString();
    const isRejected = !approved || response.status.includes('reject');
    const approvalStep: WorkflowStep = {
      workflowId: `pipeline-${request.sessionId}`,
      stepId: request.actionId,
      stepTitle: request.toolName,
      status: isRejected ? 'rejected' : 'succeeded',
      createdAt: now,
      updatedAt: now,
      finishedAt: now,
      detail: isRejected ? 'Rejected. No action was taken.' : 'Approval decision recorded.',
    };

    // Guard: Reject (approved === false or rejected status) must only record the rejection
    // and never call the action-execution step in any client mode.
    if (isRejected) {
      setRecordedDecisionSteps([approvalStep]);
      return;
    }

    const executionStep = startActionExecutionStep(request, response, now);
    setRecordedDecisionSteps([approvalStep, executionStep]);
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

  async function handleRunDemoScenario() {
    const definition = getDemoScenarioDefinition(selectedDemoScenario);
    client.setDemoScenario?.(selectedDemoScenario);
    dispatchStreamEvent({ type: 'reset' });
    setPendingApproval(null);
    setPipelinePlanSteps([]);
    setRecordedDecisionSteps([]);
    setLastApiResponse(null);
    setApiState({ status: 'idle' });

    const created = await createSession(undefined, definition.sessionTitle);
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
        pipelineIdempotencyKeyRef.current = createActionRequestKey('pipeline');
      }
      setPipelineState({
        status: 'offline',
        message: 'Network unavailable. No response was received.',
        inputText,
      });
      return;
    }

    const idempotencyKey =
      retryFromState && pipelineIdempotencyKeyRef.current
        ? pipelineIdempotencyKeyRef.current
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
      if (response.steps.length > 0) {
        setPipelinePlanSteps(
          mapPipelineStepsToWorkflowSteps(
            activeSessionId,
            response.steps,
            new Date().toISOString(),
          ),
        );
      }
      // MOCK-ONLY ASSUMPTION: confirm with backend (workflow approval sub-fields are unconfirmed)
      if (
        response.workflow.approval_required === true &&
        typeof response.workflow.action_id === 'string' &&
        typeof response.workflow.tool_name === 'string'
      ) {
        setPendingApproval(
          (current) =>
            current ?? {
              eventId: response.request_id ?? (response.workflow.action_id as string),
              sessionId: activeSessionId,
              actionId: response.workflow.action_id as string,
              toolName: response.workflow.tool_name as string,
              riskLevel:
                typeof response.workflow.risk_level === 'string'
                  ? response.workflow.risk_level
                  : 'Unspecified',
              message:
                typeof response.workflow.message === 'string' ? response.workflow.message : '',
            },
        );
      }
      setPipelineState({
        status: 'success',
        message: 'Sample workflow submitted. Progress will appear from backend events.',
      });
    } catch (error) {
      const classified = classifyPipelineError(error);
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
    if (!session || session.status !== 'active' || !trimmed) return;

    setTextInput('');
    await runTextPipeline(trimmed);
  }

  async function handleCreateSession() {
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
    if (!result?.ok) return;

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
                  <ModeBanner mode={mode} compact />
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
                    role="status"
                    aria-live="polite"
                    aria-atomic="true"
                  >
                    <InputStageIcon stage={inputStage} />
                    {inputStageLabel}
                  </span>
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
                    <span
                      ref={pipelineSuccessRef}
                      className="approval-result-heading"
                      role="status"
                      aria-live="polite"
                      tabIndex={-1}
                    >
                      {pipelineState.message}
                    </span>
                  )}
                </div>
              </div>

              {isPipelineFailureState(pipelineState) && (
                <div
                  className={`pipeline-failure pipeline-failure-${pipelineState.status}`}
                  data-failure-kind={pipelineState.status}
                  data-http-status={
                    pipelineState.status === 'error' ? pipelineState.httpStatus : undefined
                  }
                  role="alert"
                  aria-live="assertive"
                >
                  <div className="pipeline-failure-copy">
                    <span className="pipeline-failure-title">
                      {pipelineState.status === 'timeout' ? (
                        <Clock3 size={15} aria-hidden="true" />
                      ) : pipelineState.status === 'offline' ? (
                        <WifiOff size={15} aria-hidden="true" />
                      ) : (
                        <CircleAlert size={15} aria-hidden="true" />
                      )}
                      <strong
                        ref={pipelineFailureHeadingRef}
                        className="pipeline-failure-heading"
                        tabIndex={-1}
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
                      <span className="pipeline-retry-status" role="status" aria-live="polite">
                        Retrying…
                      </span>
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
                    placeholder={
                      isSessionActive ? 'Type a request…' : 'Start a session to type a request.'
                    }
                    value={textInput}
                    onChange={(event) => setTextInput(event.target.value)}
                    onFocus={() => setIsTypingFocused(true)}
                    onBlur={() => setIsTypingFocused(false)}
                    disabled={!isSessionActive}
                  />
                  <button
                    className="composer-send"
                    type="submit"
                    disabled={
                      !isSessionActive ||
                      !textInput.trim() ||
                      pipelineState.status === 'loading' ||
                      (isPipelineFailureState(pipelineState) && Boolean(pipelineState.isRetrying))
                    }
                    aria-label="Send message"
                  >
                    <ArrowUpRight size={17} aria-hidden="true" />
                  </button>
                </form>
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
                Mock-first, by design <ArrowUpRight size={13} aria-hidden="true" />
              </span>
            </div>
          </section>

          <aside className="right-rail" aria-label="Session tools">
            <LiveVoiceCapturePanel
              sessionId={session?.status === 'active' ? session.id : null}
              client={client}
              onListeningChange={setIsMicListening}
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
              <ModeBanner mode={mode} compact />
              <p className="panel-description">
                Typed client using the configured session, event-stream, pipeline, and approval
                routes.
              </p>
              <div
                ref={apiFeedbackRef}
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
                role={isApiAlert ? 'alert' : 'status'}
                aria-live={isApiAlert ? 'assertive' : 'polite'}
                aria-busy={visibleApiState.status === 'loading'}
                tabIndex={isApiAlert ? -1 : undefined}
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
                      <span className="api-retry-status" role="status" aria-live="polite">
                        Retrying…
                      </span>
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
              {(visibleApiState.status === 'error' || visibleApiState.status === 'timeout') &&
                mode === 'demo' && (
                  <p className="api-retry-guidance">
                    Your previous session data is still available.
                  </p>
                )}
              {import.meta.env.DEV && apiResponse && (
                <details className="api-developer-details">
                  <summary>Developer details · raw API responses</summary>
                  <ModeBanner mode={mode} compact />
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
                  className={`button ${isApiAlert ? 'button-primary' : 'button-outline'}`}
                  type="button"
                  aria-live="polite"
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
                    onChange={(event) => {
                      const nextScenario = event.target.value as DemoScenario;
                      setSelectedDemoScenario(nextScenario);
                      client.setDemoScenario?.(nextScenario);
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
                    onClick={() => void handleRunDemoScenario()}
                  >
                    Run demo scenario
                  </button>
                  <p className="demo-scenario-meta">
                    Session ID:{' '}
                    <code>{getDemoScenarioDefinition(selectedDemoScenario).sessionId}</code> ·{' '}
                    {getDemoScenarioDefinition(selectedDemoScenario).description}
                  </p>
                </div>
              </section>
            )}
            <ApprovalDecisionDialog
              request={pendingApproval}
              client={client}
              mode={mode}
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
