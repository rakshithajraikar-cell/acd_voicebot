import { useEffect, useRef } from 'react';
import {
  CheckCircle2,
  Circle,
  CircleAlert,
  LoaderCircle,
  Mic,
  Pause,
  Play,
  RefreshCw,
  Square,
} from 'lucide-react';
import type { Session } from '../models/session';
import type { SessionServiceError } from '../services/sessionService';
import type { CaptureActionPending, CaptureActionResult } from '../services/mockCaptureService';
import type { NetworkStatus } from '../services/sessionService';
import type { SessionLoadingAction, SessionRequestState } from '../hooks/useMockSession';
import { useLiveRegions } from './liveRegionContext';

type SessionControlsProps = {
  session: Session | null;
  liveAudioEnabled?: boolean;
  onStart: () => void;
  onPauseCapture: () => CaptureActionResult;
  onResumeCapture: () => CaptureActionResult;
  onEnd: () => void;
  requestState: SessionRequestState;
  loadingAction: SessionLoadingAction;
  failedAction: SessionLoadingAction;
  error: SessionServiceError | null;
  isRetrying?: boolean;
  captureError: string | null;
  captureActionPending: CaptureActionPending;
  networkStatus: NetworkStatus;
  onRetry: () => void;
  onSessionEnded: () => void;
};

function formatTimestamp(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

export function SessionControls({
  session,
  liveAudioEnabled = false,
  onStart,
  onPauseCapture,
  onResumeCapture,
  onEnd,
  requestState,
  loadingAction,
  failedAction,
  error,
  isRetrying = false,
  captureError,
  captureActionPending,
  networkStatus,
  onRetry,
  onSessionEnded,
}: SessionControlsProps) {
  const endButtonRef = useRef<HTMLButtonElement>(null);
  const previousLoadingAction = useRef<SessionLoadingAction>(null);
  const previousError = useRef(error);
  const previousCaptureError = useRef(captureError);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const pauseButtonRef = useRef<HTMLButtonElement>(null);
  const resumeButtonRef = useRef<HTMLButtonElement>(null);
  const captureFocusIntent = useRef<'pause' | 'resume' | null>(null);
  const previousCaptureState = useRef(session?.captureState ?? 'idle');
  const previousSessionStatus = useRef(session?.status ?? 'none');
  const previousRetrying = useRef(isRetrying);
  const { announceAlert, announceStatus, clearAlert } = useLiveRegions();
  const isLoading = requestState === 'loading';
  const isStarting = loadingAction === 'start';
  const isEnding = loadingAction === 'end';
  const isCapturePending = captureActionPending !== null;
  const status = session?.status ?? 'none';
  const statusLabel =
    status === 'none'
      ? 'No session'
      : status === 'active'
        ? 'Active'
        : status === 'ended'
          ? 'Ended'
          : 'Ready';
  const StatusIcon = status === 'active' || status === 'ended' ? CheckCircle2 : Circle;
  const timestampEntries = session
    ? [
        ['Created', session.createdAt],
        ...(session.startedAt ? [['Started', session.startedAt]] : []),
        ...(session.endedAt ? [['Ended', session.endedAt]] : []),
      ]
    : [];
  const canStart =
    session?.status === 'ready' ||
    (session?.status === 'active' && session.captureState === 'idle');
  const canEnd = session?.status === 'active';
  const isOffline = networkStatus === 'offline';
  const captureState = session?.captureState ?? 'idle';
  const canPauseCapture = captureState === 'capturing';
  const canResumeCapture = captureState === 'paused';
  const isCaptureTransitionPending = captureActionPending !== null;
  const captureStatus =
    captureState === 'capturing'
      ? 'capturing'
      : captureState === 'paused'
        ? 'paused'
        : captureState === 'ended'
          ? 'ended'
          : 'ready';
  const CaptureStatusIcon =
    captureStatus === 'capturing'
      ? Mic
      : captureStatus === 'paused'
        ? Pause
        : captureStatus === 'ended'
          ? Square
          : CheckCircle2;
  const captureStatusLabel =
    captureStatus === 'capturing'
      ? 'Capturing'
      : captureStatus === 'paused'
        ? 'Paused'
        : captureStatus === 'ended'
          ? 'Ended'
          : 'Ready';
  const loadingAnnouncement =
    isLoading || isCapturePending
      ? loadingAction === 'create'
          ? 'Creating session…'
          : loadingAction === 'start'
            ? 'Starting session…'
            : loadingAction === 'end'
              ? 'Ending session…'
              : captureActionPending === 'starting'
                ? 'Preparing capture…'
                : captureActionPending === 'stopping'
                  ? 'Stopping capture…'
                  : captureActionPending === 'pausing'
                    ? 'Pausing capture…'
                    : captureActionPending === 'resuming'
                      ? 'Resuming capture…'
                      : 'Working…'
      : '';
  const previousLoadingAnnouncement = useRef(loadingAnnouncement);

  useEffect(() => {
    if (error && error !== previousError.current) {
      const errorTitle =
          failedAction === 'create'
            ? 'Couldn’t create session.'
            : failedAction === 'start'
              ? 'Couldn’t start session.'
              : failedAction === 'end'
                ? 'Couldn’t end session.'
                : 'Session request failed.';
      const failureType =
          error.code === 'timeout-error'
            ? 'Request timed out.'
            : error.code === 'network-error'
              ? 'Network error.'
              : error.code === 'http-error' && error.httpStatus !== undefined
                ? `HTTP ${error.httpStatus} error.`
                : '';
      announceAlert(`${errorTitle} ${failureType} ${error.message}`);
      if (failedAction && !isOffline) {
        retryButtonRef.current?.focus();
      }
    }
    previousError.current = error;
  }, [announceAlert, error, failedAction, isOffline]);

  useEffect(() => {
    if (captureError && captureError !== previousCaptureError.current) {
      announceAlert(captureError);
    }
    previousCaptureError.current = captureError;
  }, [announceAlert, captureError]);

  useEffect(() => {
    if (previousSessionStatus.current !== status) {
      if (status === 'ready') {
        clearAlert();
        announceStatus('Session ready.');
      } else if (status === 'active') {
        clearAlert();
        announceStatus('Session started.');
      } else if (status === 'ended') {
        clearAlert();
        announceStatus('Session ended.');
      }
    }
    previousSessionStatus.current = status;
  }, [announceStatus, clearAlert, status]);

  useEffect(() => {
    if (loadingAnnouncement && loadingAnnouncement !== previousLoadingAnnouncement.current) {
      announceStatus(loadingAnnouncement);
    }
    previousLoadingAnnouncement.current = loadingAnnouncement;
  }, [announceStatus, loadingAnnouncement]);

  useEffect(() => {
    if (isRetrying && !previousRetrying.current) {
      clearAlert();
      announceStatus('Retrying session request…');
    }
    previousRetrying.current = isRetrying;
  }, [announceStatus, clearAlert, isRetrying]);

  useEffect(() => {
    const previousState = previousCaptureState.current;
    if (previousState !== captureState) {
      if (captureState === 'capturing') {
        announceStatus(previousState === 'paused' ? 'Capture resumed.' : 'Capture started.');
      } else if (captureState === 'paused') {
        announceStatus('Capture paused.');
      } else if (captureState === 'ended') {
        announceStatus('Capture ended.');
      }
    }

    if (
      previousState === 'capturing' &&
      captureState === 'paused' &&
      captureFocusIntent.current === 'pause'
    ) {
      resumeButtonRef.current?.focus();
      captureFocusIntent.current = null;
    } else if (
      previousState === 'paused' &&
      captureState === 'capturing' &&
      captureFocusIntent.current === 'resume'
    ) {
      pauseButtonRef.current?.focus();
      captureFocusIntent.current = null;
    }
    previousCaptureState.current = captureState;
  }, [announceStatus, captureState]);

  useEffect(() => {
    if (loadingAction) {
      previousLoadingAction.current = loadingAction;
      return;
    }

    if (requestState !== 'success' || !previousLoadingAction.current) {
      return;
    }

    const completedAction = previousLoadingAction.current;
    previousLoadingAction.current = null;
    if (completedAction === 'start') {
      endButtonRef.current?.focus();
    } else if (completedAction === 'end') {
      onSessionEnded();
    }
  }, [loadingAction, onSessionEnded, requestState]);

  return (
    <section
      className="session-controls"
      aria-label="Session controls"
      aria-busy={isLoading || isCapturePending}
    >
      {(isLoading || isCapturePending) && (
        <div className="session-loading-announcement">
          <LoaderCircle className="loading-spinner" size={15} aria-hidden="true" />
          <span>{loadingAnnouncement}</span>
        </div>
      )}
      <div className={`session-status status-${status}`} aria-label="Session status">
        <StatusIcon size={15} aria-hidden="true" />
        <span>{statusLabel}</span>
      </div>
      {timestampEntries.length > 0 && (
        <dl className="session-timestamps" aria-label="Session timestamps">
          {timestampEntries.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                <time dateTime={value}>{formatTimestamp(value)}</time>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {error && (
        <div
          className="session-error"
          data-failure-kind={
            error.code === 'network-error'
              ? 'network'
              : error.code === 'timeout-error'
                ? 'timeout'
                : error.code === 'http-error'
                  ? 'http'
                  : undefined
          }
          tabIndex={-1}
        >
          <p>
            <CircleAlert size={14} aria-hidden="true" />
            {failedAction === 'create'
              ? 'Couldn’t create session.'
              : failedAction === 'start'
                ? 'Couldn’t start session.'
                : failedAction === 'end'
                  ? 'Couldn’t end session.'
                  : 'Session request failed.'}{' '}
            {error.code === 'timeout-error'
              ? 'Request timed out. '
              : error.code === 'network-error'
                ? 'Network error. '
                : error.code === 'http-error' && error.httpStatus !== undefined
                  ? `HTTP ${error.httpStatus} error. `
                  : ''}
            {error.message}
          </p>
          {failedAction && (
            <div className="session-error-actions">
              <button
                ref={retryButtonRef}
                className="button button-primary"
                type="button"
                aria-label="Retry session request"
                aria-busy={isLoading || isRetrying}
                onKeyDown={(event) => {
                  if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault();
                  }
                }}
                onClick={onRetry}
                disabled={isLoading || isRetrying || isOffline}
              >
                {isRetrying ? (
                  <LoaderCircle className="loading-spinner" size={14} aria-hidden="true" />
                ) : (
                  <RefreshCw size={14} aria-hidden="true" />
                )}
                Retry
              </button>
              {isRetrying && (
                <span className="session-retry-status">Retrying…</span>
              )}
            </div>
          )}
        </div>
      )}
      <div
        className={`capture-status-indicator capture-status-${captureStatus}`}
        aria-label="Capture status"
      >
        <CaptureStatusIcon size={18} aria-hidden="true" />
        <strong>{captureStatusLabel}</strong>
      </div>
      {captureError && (
        <span className="capture-error">
          <CircleAlert size={14} aria-hidden="true" />
          {captureError}
        </span>
      )}
      <p className="session-capture-disclosure" id="session-capture-disclosure">
        {liveAudioEnabled
          ? 'Starting a session does not access the microphone. Use Voice input to record and upload only with your explicit consent.'
          : 'The demo does not save or transmit microphone audio.'}
      </p>
      <div className="session-actions">
        <button
          className="button button-primary"
          type="button"
          aria-label="Start session"
          aria-describedby="session-capture-disclosure"
          aria-busy={isStarting || captureActionPending === 'starting'}
          onClick={onStart}
          disabled={
            !canStart ||
            isLoading ||
            isOffline ||
            captureActionPending === 'starting' ||
            captureActionPending === 'stopping'
          }
        >
          {isStarting || captureActionPending === 'starting' ? (
            <LoaderCircle className="loading-spinner" size={15} aria-hidden="true" />
          ) : (
            <Play size={15} fill="currentColor" aria-hidden="true" />
          )}
          {isStarting ? 'Starting…' : 'Start'}
        </button>
        <button
          ref={pauseButtonRef}
          className="button button-outline"
          type="button"
          aria-label="Pause microphone capture"
          aria-busy={captureActionPending === 'pausing'}
          onClick={() => {
            captureFocusIntent.current = 'pause';
            onPauseCapture();
          }}
          disabled={!canPauseCapture || isLoading || isOffline || isCaptureTransitionPending}
        >
          <Pause size={15} aria-hidden="true" />
          Pause
        </button>
        <button
          ref={resumeButtonRef}
          className="button button-outline"
          type="button"
          aria-label="Resume microphone capture"
          aria-busy={captureActionPending === 'resuming'}
          onClick={() => {
            captureFocusIntent.current = 'resume';
            onResumeCapture();
          }}
          disabled={!canResumeCapture || isLoading || isOffline || isCaptureTransitionPending}
        >
          <Play size={15} aria-hidden="true" />
          Resume
        </button>
        <button
          ref={endButtonRef}
          className="button button-danger"
          type="button"
          aria-label="End or stop session"
          aria-busy={isEnding || captureActionPending === 'stopping'}
          onClick={onEnd}
          disabled={
            !canEnd ||
            isLoading ||
            isOffline ||
            captureActionPending === 'starting' ||
            captureActionPending === 'stopping'
          }
        >
          {isEnding || captureActionPending === 'stopping' ? (
            <LoaderCircle className="loading-spinner" size={14} aria-hidden="true" />
          ) : (
            <Square size={14} aria-hidden="true" />
          )}
          {captureActionPending === 'stopping' ? 'Stopping…' : isEnding ? 'Ending…' : 'End / Stop'}
        </button>
      </div>
    </section>
  );
}
