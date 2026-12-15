import { useRef, useState } from 'react';
import {
  createSession as createSessionModel,
  endSession as endSessionModel,
  startSession as startSessionModel,
} from '../models/session';
import type { CaptureLifecycleEvent, Session } from '../models/session';
import {
  createMockCaptureService,
  type MockCaptureService,
  type CaptureActionPending,
  type CaptureActionResult,
} from '../services/mockCaptureService';
import { createMockSessionService } from '../services/sessionService';
import type { SessionServiceError, SessionServiceResult } from '../services/sessionService';
import { ApiClientError, createActionRequestKey, type ApiClient } from '../api/client';
import type { IdempotencyKey } from '../api/contracts';
import { useNetworkStatus } from './useNetworkStatus';

export type SessionRequestState = 'idle' | 'loading' | 'success' | 'error';
export type SessionLoadingAction = 'create' | 'start' | 'end' | null;
type RemoteSessionLifecycle = Pick<ApiClient, 'createSession' | 'startSession' | 'endSession'>;

/**
 * Owns session service state and lifecycle actions for the UI.
 */
export function useMockSession(
  initialSession: Session | null = createSessionModel('session-demo', 'Product design review'),
  remoteLifecycle?: RemoteSessionLifecycle,
) {
  const [service] = useState(() => createMockSessionService({ initialSession }));
  const [session, setSession] = useState<Session | null>(service.initialSession);
  const { networkStatus, setNetworkStatus } = useNetworkStatus(service.setNetworkStatus);
  const [requestState, setRequestState] = useState<SessionRequestState>('idle');
  const [loadingAction, setLoadingAction] = useState<SessionLoadingAction>(null);
  const [failedAction, setFailedAction] = useState<SessionLoadingAction>(null);
  const [error, setError] = useState<SessionServiceError | null>(null);
  const [isRetrying, setIsRetrying] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [captureActionPending, setCaptureActionPending] = useState<CaptureActionPending>(null);
  const requestInProgress = useRef(false);
  const captureActionPendingRef = useRef<CaptureActionPending>(null);
  const captureServiceRef = useRef<MockCaptureService | null>(null);
  const sessionIdRef = useRef(session?.id ?? null);
  const captureSessionRef = useRef(session);
  const pendingRequestKeysRef = useRef<Partial<Record<'create' | 'start' | 'end', IdempotencyKey>>>(
    {},
  );
  sessionIdRef.current = session?.id ?? null;

  function getOrCreateSessionActionKey(
    action: 'create' | 'start' | 'end',
    isRetry: boolean,
  ): IdempotencyKey {
    if (isRetry && pendingRequestKeysRef.current[action]) {
      return pendingRequestKeysRef.current[action] as IdempotencyKey;
    }
    const nextKey = createActionRequestKey(`session-${action}`);
    pendingRequestKeysRef.current[action] = nextKey;
    return nextKey;
  }

  async function perform(
    action: Exclude<SessionLoadingAction, null>,
    operation: () => Promise<SessionServiceResult<Session>>,
    optimisticSession: Session | null,
    retryingTimeout = false,
  ): Promise<SessionServiceResult<Session> | null> {
    if (requestInProgress.current) {
      return null;
    }

    const previousSession = session;
    requestInProgress.current = true;
    setRequestState('loading');
    setLoadingAction(action);
    setIsRetrying(retryingTimeout);
    if (!retryingTimeout) {
      setError(null);
    }
    setSession(optimisticSession);

    try {
      const result = await operation();
      if (!result.ok) {
        setSession(previousSession);
        setRequestState('error');
        setFailedAction(action);
        setError(result.error);
        return result;
      }

      setSession(result.data);
      setRequestState('success');
      setFailedAction(null);
      setError(null);
      delete pendingRequestKeysRef.current[action];
      return result;
    } finally {
      requestInProgress.current = false;
      setLoadingAction(null);
      setIsRetrying(false);
    }
  }

  async function createSession(
    id: string = globalThis.crypto.randomUUID(),
    title = 'Untitled session',
    retryingTimeout = false,
  ): Promise<SessionServiceResult<Session> | null> {
    const idempotencyKey = getOrCreateSessionActionKey('create', retryingTimeout);
    const createdAt = new Date();
    const optimisticSession = createSessionModel(id, title, createdAt);
    const createOperation = async () => {
      if (!remoteLifecycle) return service.createSession(title, id, createdAt);
      try {
        const backendSession = await remoteLifecycle.createSession({ title }, { idempotencyKey });
        return await service.syncSession(backendSession);
      } catch (error) {
        return backendError(error);
      }
    };
    const result = await perform('create', createOperation, optimisticSession, retryingTimeout);
    if (result?.ok) {
      captureServiceRef.current = null;
      setPendingCaptureAction(null);
      setCaptureError(null);
    }
    return result;
  }

  async function startSession(
    overrideSession?: Session,
    retryingTimeout = false,
  ): Promise<SessionServiceResult<Session> | null> {
    const targetSession = overrideSession ?? session;
    if (
      !targetSession ||
      (targetSession.status !== 'ready' &&
        !(targetSession.status === 'active' && targetSession.captureState === 'idle')) ||
      requestInProgress.current ||
      captureActionPendingRef.current !== null
    ) {
      return null;
    }

    const idempotencyKey = getOrCreateSessionActionKey('start', retryingTimeout);
    sessionIdRef.current = targetSession.id;
    const startedSession =
      targetSession.status === 'ready'
        ? await perform(
            'start',
            async () => {
              if (!remoteLifecycle) return service.startSession(targetSession.id);
              try {
                const backendSession = await remoteLifecycle.startSession(
                  { session_id: targetSession.id },
                  { idempotencyKey },
                );
                return await service.syncSession(backendSession);
              } catch (error) {
                return backendError(error);
              }
            },
            startSessionModel(targetSession, new Date()),
            retryingTimeout,
          )
        : { ok: true as const, data: targetSession };
    if (!startedSession?.ok) return startedSession;

    setPendingCaptureAction('starting');
    const captureResult = await getCaptureService().start();
    if (!captureResult.ok) setPendingCaptureAction(null);
    setCaptureError(captureResult.ok ? null : captureResult.message);
    return startedSession;
  }

  async function endSession(
    retryingTimeout = false,
  ): Promise<SessionServiceResult<Session> | null> {
    if (
      !session ||
      session.status !== 'active' ||
      requestInProgress.current ||
      captureActionPendingRef.current === 'stopping'
    ) {
      return null;
    }

    if (session.captureState !== 'ended' && session.captureState !== 'idle') {
      setPendingCaptureAction('stopping');
      const captureResult = await getCaptureService().stop();
      setPendingCaptureAction(null);
      if (!captureResult.ok) {
        setCaptureError(captureResult.message);
        return {
          ok: false,
          error: { code: 'invalid-state', message: captureResult.message },
        };
      }
    }

    const idempotencyKey = getOrCreateSessionActionKey('end', retryingTimeout);
    const endedAt = new Date();
    const currentSession =
      captureSessionRef.current?.id === session.id ? captureSessionRef.current : session;
    const optimisticSession = endSessionModel(currentSession, endedAt);
    return perform(
      'end',
      async () => {
        if (!remoteLifecycle) return service.endSession(session.id, endedAt);
        try {
          const backendSession = await remoteLifecycle.endSession(
            { session_id: session.id },
            { idempotencyKey },
          );
          return await service.syncSession(backendSession);
        } catch (error) {
          return backendError(error);
        }
      },
      optimisticSession,
      retryingTimeout,
    );
  }

  function renameSession(title: string): SessionServiceResult<Session> {
    if (!session) {
      const missingSession: SessionServiceResult<Session> = {
        ok: false,
        error: { code: 'not-found', message: 'This session could not be found.' },
      };
      setError(missingSession.error);
      setRequestState('error');
      return missingSession;
    }

    const result = service.renameSession(session.id, title);
    if (result.ok) {
      setSession(result.data);
      setFailedAction(null);
      setError(null);
      setRequestState((current) => (current === 'error' ? 'idle' : current));
    } else {
      setFailedAction(null);
      setError(result.error);
      setRequestState('error');
    }
    return result;
  }

  function setContextSourceEnabled(
    sourceId: string,
    enabled: boolean,
  ): SessionServiceResult<Session> {
    if (!session) {
      const missingSession: SessionServiceResult<Session> = {
        ok: false,
        error: { code: 'not-found', message: 'This session could not be found.' },
      };
      setError(missingSession.error);
      setRequestState('error');
      return missingSession;
    }

    const result = service.setContextSourceEnabled(session.id, sourceId, enabled);
    if (result.ok) {
      setSession(result.data);
      setError(null);
      setRequestState((current) => (current === 'error' ? 'idle' : current));
    } else {
      setFailedAction(null);
      setError(result.error);
      setRequestState('error');
    }
    return result;
  }

  /** Apply only lifecycle events emitted by the capture service, never button intent. */
  function recordCaptureEvent(event: CaptureLifecycleEvent): SessionServiceResult<Session> {
    const sessionId = sessionIdRef.current;
    if (!sessionId) {
      const missingSession: SessionServiceResult<Session> = {
        ok: false,
        error: { code: 'not-found', message: 'This session could not be found.' },
      };
      setError(missingSession.error);
      setRequestState('error');
      return missingSession;
    }

    const result = service.recordCaptureEvent(sessionId, event);
    if (result.ok) {
      captureSessionRef.current = result.data;
      setSession(result.data);
      setError(null);
      if (event.type === 'started' || event.type === 'paused' || event.type === 'resumed') {
        setPendingCaptureAction(null);
      } else if (event.type === 'ended' && captureActionPendingRef.current !== 'stopping') {
        setPendingCaptureAction(null);
      }
      setRequestState((current) => (current === 'error' ? 'idle' : current));
    } else {
      setFailedAction(null);
      setError(result.error);
      setRequestState('error');
    }
    return result;
  }

  function getCaptureService(): MockCaptureService {
    captureServiceRef.current ??= createMockCaptureService((event) => {
      recordCaptureEvent(event);
    });
    return captureServiceRef.current;
  }

  function setPendingCaptureAction(action: CaptureActionPending): void {
    captureActionPendingRef.current = action;
    setCaptureActionPending(action);
  }

  function updateCaptureActionResult(result: CaptureActionResult): CaptureActionResult {
    setCaptureError(result.ok ? null : result.message);
    return result;
  }

  function backendError(error: unknown): SessionServiceResult<Session> {
    if (error instanceof ApiClientError) {
      if (error.kind === 'timeout' || error.status === 408 || error.status === 504) {
        return {
          ok: false,
          error: {
            code: 'timeout-error',
            httpStatus: error.status,
            message: error.message.trim() || 'Request timed out waiting for the backend.',
          },
        };
      }
      if (error.kind === 'network') {
        return {
          ok: false,
          error: {
            code: 'network-error',
            message: error.message.trim() || 'Network error while contacting the backend.',
          },
        };
      }
      return {
        ok: false,
        error: {
          code: 'http-error',
          httpStatus: error.status,
          message:
            error.message.trim() ||
            (error.status !== undefined
              ? `Backend returned HTTP ${error.status}.`
              : 'The backend session request failed. Please try again.'),
        },
      };
    }

    return {
      ok: false,
      error: {
        code: 'backend-error',
        message:
          error instanceof Error && error.message.trim()
            ? error.message
            : 'The backend session request failed. Please try again.',
      },
    };
  }

  function pauseCapture(): CaptureActionResult {
    if (captureActionPendingRef.current !== null) {
      return updateCaptureActionResult({
        ok: false,
        message: 'A microphone capture transition is already in progress.',
      });
    }

    setPendingCaptureAction('pausing');
    const result = getCaptureService().pause();
    if (!result.ok) setPendingCaptureAction(null);
    return updateCaptureActionResult(result);
  }

  function resumeCapture(): CaptureActionResult {
    if (captureActionPendingRef.current !== null) {
      return updateCaptureActionResult({
        ok: false,
        message: 'A microphone capture transition is already in progress.',
      });
    }

    setPendingCaptureAction('resuming');
    const result = getCaptureService().resume();
    if (!result.ok) setPendingCaptureAction(null);
    return updateCaptureActionResult(result);
  }

  function retryFailedAction(): void {
    if (!failedAction || requestInProgress.current || networkStatus === 'offline') {
      return;
    }

    const retryingTimeout = error?.code === 'timeout-error';
    if (failedAction === 'create')
      void createSession(undefined, 'Untitled session', retryingTimeout);
    else if (failedAction === 'start') void startSession(undefined, retryingTimeout);
    else if (failedAction === 'end') void endSession(retryingTimeout);
  }

  return {
    session,
    networkStatus,
    setNetworkStatus,
    requestState,
    loadingAction,
    failedAction,
    error,
    captureError,
    captureActionPending,
    isLoading: requestState === 'loading',
    isRetrying,
    createSession,
    startSession,
    endSession,
    pauseCapture,
    resumeCapture,
    renameSession,
    setContextSourceEnabled,
    retryFailedAction,
  } as const;
}
