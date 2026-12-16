import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CircleAlert,
  LoaderCircle,
  Mic,
  MicOff,
  Square,
  Upload,
} from 'lucide-react';
import { createActionRequestKey, type ApiClient } from '../api/client';
import type { IdempotencyKey } from '../api/contracts';
import {
  encodePcmAudioBase64,
  MAX_AUDIO_DURATION_MS,
  startPcmAudioCapture,
} from '../services/audioCaptureService';
import type { PcmAudioCapture } from '../services/audioCaptureService';
import { useLiveRegions } from './liveRegionContext';

type CaptureState =
  'idle' | 'requesting' | 'recording' | 'preparing' | 'ready' | 'uploading' | 'result' | 'error';

type LiveVoiceCapturePanelProps = Readonly<{
  sessionId: string | null;
  client: Pick<ApiClient, 'runPipeline'>;
  backendDemoMode?: boolean;
  onListeningChange?: (listening: boolean) => void;
  wakeActivationId?: number;
}>;

function getErrorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return 'Microphone permission was denied. Allow access in your browser settings, then try again.';
  }
  if (error instanceof Error && error.message.trim()) return error.message;
  return 'The audio request failed. No automatic retry was made.';
}

export function LiveVoiceCapturePanel({
  sessionId,
  client,
  backendDemoMode,
  onListeningChange,
  wakeActivationId = 0,
}: LiveVoiceCapturePanelProps) {
  const [captureState, setCaptureState] = useState<CaptureState>('idle');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [durationLimitReached, setDurationLimitReached] = useState(false);
  const [recordedPcm, setRecordedPcm] = useState<Uint8Array | null>(null);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [uploadWasAttempted, setUploadWasAttempted] = useState(false);
  const captureRef = useRef<PcmAudioCapture | null>(null);
  const recordedPcmRef = useRef<Uint8Array | null>(null);
  const uploadInFlightRef = useRef(false);
  const uploadIdempotencyKeyRef = useRef<IdempotencyKey | null>(null);
  const transcriptHeadingRef = useRef<HTMLHeadingElement>(null);
  const previousCaptureStateRef = useRef<CaptureState>(captureState);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const preparingRef = useRef(false);
  const mountedRef = useRef(false);
  const currentSessionIdRef = useRef(sessionId);
  const previousSessionIdRef = useRef(sessionId);
  const onListeningChangeRef = useRef(onListeningChange);
  const lastWakeActivationIdRef = useRef(wakeActivationId);
  const startRecordingRef = useRef<() => void>(() => {});
  const voiceFlowActiveRef = useRef(false);
  const { announceAlert, announceStatus, clearAlert } = useLiveRegions();
  currentSessionIdRef.current = sessionId;
  onListeningChangeRef.current = onListeningChange;

  function clearTimer() {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }

  useEffect(() => {
    onListeningChangeRef.current?.(captureState === 'recording');
    const previous = previousCaptureStateRef.current;
    previousCaptureStateRef.current = captureState;
    if (captureState !== previous) {
      if (captureState === 'requesting') {
        clearAlert();
        announceStatus('Requesting microphone permission.');
      }
      else if (captureState === 'recording') announceStatus('Recording started.');
      else if (captureState === 'preparing') announceStatus('Preparing audio for review.');
      else if (captureState === 'ready') announceStatus('Audio ready for review.');
      else if (captureState === 'uploading') announceStatus('Uploading audio for transcription.');
      else if (captureState === 'result') {
        clearAlert();
        announceStatus('Transcription complete.');
        transcriptHeadingRef.current?.focus();
      } else if (captureState === 'error') {
        announceAlert(errorMessage ?? 'The audio request failed.');
      }
    }
  }, [announceAlert, announceStatus, clearAlert, captureState, errorMessage]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onListeningChangeRef.current?.(false);
      clearTimer();
      const capture = captureRef.current;
      captureRef.current = null;
      if (capture) {
        void capture.discard().catch((error: unknown) => {
          console.error('Failed to release microphone capture during unmount.', error);
        });
      }
      recordedPcmRef.current?.fill(0);
      recordedPcmRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (previousSessionIdRef.current === sessionId) return;
    previousSessionIdRef.current = sessionId;
    clearTimer();
    const capture = captureRef.current;
    captureRef.current = null;
    if (capture) {
      void capture.discard().catch((error: unknown) => {
        console.error('Failed to release microphone capture after session change.', error);
      });
    }
    recordedPcmRef.current?.fill(0);
    recordedPcmRef.current = null;
    setRecordedPcm(null);
    setTranscript(null);
    setErrorMessage(null);
    setUploadWasAttempted(false);
    setElapsedSeconds(0);
    setDurationLimitReached(false);
    setCaptureState('idle');
  }, [sessionId]);

  async function stopAndPrepare() {
    if (preparingRef.current) return;
    const capture = captureRef.current;
    if (!capture) return;
    preparingRef.current = true;
    captureRef.current = null;
    clearTimer();
    setCaptureState('preparing');

    try {
      const pcmData = await capture.stop();
      if (!mountedRef.current) {
        pcmData.fill(0);
        return;
      }
      if (currentSessionIdRef.current !== sessionId) {
        pcmData.fill(0);
        return;
      }
      recordedPcmRef.current = pcmData;
      setRecordedPcm(pcmData);
      setCaptureState('ready');
    } catch (error) {
      if (mountedRef.current) {
        setErrorMessage(getErrorMessage(error));
        setCaptureState('error');
      }
    } finally {
      preparingRef.current = false;
    }
  }

  async function startRecording() {
    if (!sessionId || !client.runPipeline || captureState === 'requesting') return;
    setCaptureState('requesting');
    setErrorMessage(null);
    setTranscript(null);
    setUploadWasAttempted(false);
    setElapsedSeconds(0);
    setDurationLimitReached(false);
    try {
      const requestedSessionId = sessionId;
      const capture = await startPcmAudioCapture({
        onMaxDuration: () => {
          setDurationLimitReached(true);
          void stopAndPrepare();
        },
      });
      if (!mountedRef.current || currentSessionIdRef.current !== requestedSessionId) {
        await capture.discard();
        return;
      }
      captureRef.current = capture;
      setCaptureState('recording');
      timerRef.current = setInterval(() => {
        setElapsedSeconds((seconds) => Math.min(seconds + 1, MAX_AUDIO_DURATION_MS / 1000));
      }, 1000);
    } catch (error) {
      if (mountedRef.current) {
        setErrorMessage(getErrorMessage(error));
        setCaptureState('error');
      }
    }
  }

  startRecordingRef.current = () => {
    void startRecording();
  };

  useEffect(() => {
    const voiceFlowActive = ['requesting', 'recording', 'preparing', 'ready', 'uploading'].includes(
      captureState,
    );
    if (voiceFlowActiveRef.current === voiceFlowActive) return;
    voiceFlowActiveRef.current = voiceFlowActive;
    window.desktopAgent?.setVoiceFlowActive(voiceFlowActive);
  }, [captureState]);

  useEffect(() => {
    if (wakeActivationId <= lastWakeActivationIdRef.current || !sessionId) return;
    lastWakeActivationIdRef.current = wakeActivationId;
    startRecordingRef.current();
  }, [sessionId, wakeActivationId]);

  async function discardRecording() {
    clearTimer();
    const capture = captureRef.current;
    captureRef.current = null;
    try {
      await capture?.discard();
    } catch (error) {
      setErrorMessage(`Failed to discard the local microphone capture: ${getErrorMessage(error)}`);
      setCaptureState('error');
      return;
    }
    recordedPcmRef.current?.fill(0);
    recordedPcmRef.current = null;
    setRecordedPcm(null);
    setTranscript(null);
    setErrorMessage(null);
    setUploadWasAttempted(false);
    setElapsedSeconds(0);
    setDurationLimitReached(false);
    setCaptureState('idle');
  }

  async function uploadRecording() {
    if (!sessionId || !client.runPipeline || !recordedPcm || uploadInFlightRef.current) return;
    uploadInFlightRef.current = true;
    const idempotencyKey =
      uploadIdempotencyKeyRef.current ?? createActionRequestKey('audio-upload');
    uploadIdempotencyKeyRef.current = idempotencyKey;
    const requestedSessionId = sessionId;
    setCaptureState('uploading');
    setUploadWasAttempted(true);
    setErrorMessage(null);

    try {
      const audioBase64 = encodePcmAudioBase64(recordedPcm);
      recordedPcm.fill(0);
      recordedPcmRef.current = null;
      setRecordedPcm(null);
      const response = await client.runPipeline(
        {
          session_id: requestedSessionId,
          audio_base64: audioBase64,
        },
        { idempotencyKey },
      );
      if (response.session_id !== requestedSessionId) {
        throw new Error('The transcription response belongs to a different session.');
      }
      if (!mountedRef.current || currentSessionIdRef.current !== requestedSessionId) return;
      uploadIdempotencyKeyRef.current = null;
      setTranscript(response.transcript);
      setCaptureState('result');
    } catch (error) {
      if (!mountedRef.current || currentSessionIdRef.current !== requestedSessionId) return;
      uploadIdempotencyKeyRef.current = null;
      setErrorMessage(
        `${getErrorMessage(error)} The upload may have reached the backend; it was not retried.`,
      );
      setCaptureState('error');
    } finally {
      uploadInFlightRef.current = false;
    }
  }

  const canRecord = Boolean(sessionId && client.runPipeline);

  return (
    <section
      className="panel microphone-panel live-voice-panel"
      aria-labelledby="live-voice-heading"
    >
      <div className="panel-heading">
        <div>
          <p className="eyebrow">LIVE AUDIO · EXPLICIT CONSENT</p>
          <h2 id="live-voice-heading">Voice input</h2>
        </div>
        <span className="microphone-icon microphone-icon-idle" aria-hidden="true">
          <Mic size={16} />
        </span>
      </div>
      <p className="panel-description">
        Starting a session does not access your microphone. Choose Start recording to request
        permission and record up to 20 seconds locally. Audio is sent only to the configured backend
        if you separately choose Upload audio for transcription.
      </p>
      <p className="live-voice-transcription-notice">
        {backendDemoMode === true
          ? 'The backend reports demo mode; transcription is simulated and does not recognize recorded speech.'
          : backendDemoMode === false
            ? 'The backend uses its configured transcription provider after upload. The desktop app refuses to start in mock mode.'
            : 'The backend transcription mode is not confirmed yet. Audio is sent only after you choose Upload audio for transcription.'}
      </p>

      <div
        className={`live-voice-status live-voice-status-${captureState}`}
      >
        {captureState === 'requesting' ? (
          <>
            <LoaderCircle className="loading-spinner" size={15} aria-hidden="true" />
            Requesting microphone permission…
          </>
        ) : captureState === 'recording' ? (
          <>
            <Mic size={15} aria-hidden="true" />
            Listening… Recording · {elapsedSeconds}s / {MAX_AUDIO_DURATION_MS / 1000}s
          </>
        ) : captureState === 'preparing' ? (
          <>
            <LoaderCircle className="loading-spinner" size={15} aria-hidden="true" />
            Preparing local audio…
          </>
        ) : captureState === 'ready' ? (
          <>
            <CheckCircle2 size={15} aria-hidden="true" />
            {durationLimitReached
              ? '20-second limit reached. Audio is ready for your review.'
              : 'Recording stopped. Audio remains local until you upload or discard it.'}
          </>
        ) : captureState === 'uploading' ? (
          <>
            <LoaderCircle className="loading-spinner" size={15} aria-hidden="true" />
            Uploading audio to the configured backend…
          </>
        ) : captureState === 'result' ? (
          <>
            <CheckCircle2 size={15} aria-hidden="true" />
            Backend transcription response received.
          </>
        ) : captureState === 'error' ? (
          <>
            <CircleAlert size={15} aria-hidden="true" />
            {errorMessage}
          </>
        ) : !sessionId ? (
          <>
            <MicOff size={15} aria-hidden="true" />
            Start a live session before recording audio.
          </>
        ) : !client.runPipeline ? (
          <>
            <CircleAlert size={15} aria-hidden="true" />
            The configured client does not support audio upload.
          </>
        ) : (
          <>
            <MicOff size={15} aria-hidden="true" />
            Microphone off. No audio is being recorded or transmitted.
          </>
        )}
      </div>

      {captureState === 'idle' || captureState === 'error' ? (
        <button
          className="button button-primary live-voice-action"
          type="button"
          aria-label="Start recording · request microphone"
          onClick={() => void startRecording()}
          disabled={!canRecord}
        >
          <Mic size={15} aria-hidden="true" />
          Start recording · request microphone
        </button>
      ) : null}
      {captureState === 'recording' && (
        <div className="live-voice-actions">
          <button
            className="button button-primary"
            type="button"
            aria-label="Stop recording and review"
            onClick={() => void stopAndPrepare()}
          >
            <Square size={14} aria-hidden="true" />
            Stop recording and review
          </button>
          <button
            className="button button-outline"
            type="button"
            aria-label="Discard recording"
            onClick={() => void discardRecording()}
          >
            Discard recording
          </button>
        </div>
      )}
      {captureState === 'ready' && (
        <div className="live-voice-actions">
          <button
            className="button button-primary"
            type="button"
            aria-label="Upload audio for transcription"
            onClick={() => void uploadRecording()}
          >
            <Upload size={14} aria-hidden="true" />
            Upload audio for transcription
          </button>
          <button
            className="button button-outline"
            type="button"
            aria-label="Discard audio"
            onClick={() => void discardRecording()}
          >
            Discard audio
          </button>
        </div>
      )}
      {captureState === 'preparing' && (
        <div className="live-voice-actions">
          <button
            className="button button-outline"
            type="button"
            aria-label="Preparing audio"
            disabled
          >
            <LoaderCircle className="loading-spinner" size={14} aria-hidden="true" />
            Preparing audio…
          </button>
        </div>
      )}
      {captureState === 'result' && (
        <>
          <div className="live-voice-transcript" aria-labelledby="live-transcript-heading">
            <h3
              ref={transcriptHeadingRef}
              id="live-transcript-heading"
              className="live-voice-heading-focus"
              tabIndex={-1}
            >
              Backend transcript result
            </h3>
            <p>{transcript || 'The backend returned an empty transcript.'}</p>
          </div>
          <button
            className="button button-outline live-voice-action"
            type="button"
            aria-label="Clear voice result"
            onClick={() => void discardRecording()}
          >
            Clear voice result
          </button>
        </>
      )}
      {captureState === 'error' && (
        <p className="live-voice-error-note">
          <CircleAlert size={14} aria-hidden="true" />
          {uploadWasAttempted
            ? 'The upload may have reached the backend; review the session before trying another recording.'
            : 'No audio was uploaded. Check microphone permission and try again.'}
        </p>
      )}
    </section>
  );
}
