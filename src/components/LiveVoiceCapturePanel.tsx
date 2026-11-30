import { useEffect, useRef, useState } from 'react';
import { CircleAlert, LoaderCircle, Mic, Square, Upload } from 'lucide-react';
import type { ApiClient } from '../api/client';
import {
  encodePcmAudioBase64,
  MAX_AUDIO_DURATION_MS,
  startPcmAudioCapture,
} from '../services/audioCaptureService';
import type { PcmAudioCapture } from '../services/audioCaptureService';

type CaptureState =
  'idle' | 'requesting' | 'recording' | 'preparing' | 'ready' | 'uploading' | 'result' | 'error';

type LiveVoiceCapturePanelProps = Readonly<{
  sessionId: string | null;
  client: Pick<ApiClient, 'runPipeline'>;
}>;

function getErrorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return 'Microphone permission was denied. Allow access in your browser settings, then try again.';
  }
  if (error instanceof Error && error.message.trim()) return error.message;
  return 'The audio request failed. No automatic retry was made.';
}

export function LiveVoiceCapturePanel({ sessionId, client }: LiveVoiceCapturePanelProps) {
  const [captureState, setCaptureState] = useState<CaptureState>('idle');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [durationLimitReached, setDurationLimitReached] = useState(false);
  const [recordedPcm, setRecordedPcm] = useState<Uint8Array | null>(null);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [uploadWasAttempted, setUploadWasAttempted] = useState(false);
  const captureRef = useRef<PcmAudioCapture | null>(null);
  const recordedPcmRef = useRef<Uint8Array | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const preparingRef = useRef(false);
  const mountedRef = useRef(false);
  const currentSessionIdRef = useRef(sessionId);
  const previousSessionIdRef = useRef(sessionId);
  currentSessionIdRef.current = sessionId;

  function clearTimer() {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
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
    if (!sessionId || !client.runPipeline || !recordedPcm) return;
    const requestedSessionId = sessionId;
    setCaptureState('uploading');
    setUploadWasAttempted(true);
    setErrorMessage(null);

    try {
      const audioBase64 = encodePcmAudioBase64(recordedPcm);
      recordedPcm.fill(0);
      recordedPcmRef.current = null;
      setRecordedPcm(null);
      const response = await client.runPipeline({
        session_id: requestedSessionId,
        audio_base64: audioBase64,
      });
      if (response.session_id !== requestedSessionId) {
        throw new Error('The transcription response belongs to a different session.');
      }
      if (!mountedRef.current || currentSessionIdRef.current !== requestedSessionId) return;
      setTranscript(response.transcript);
      setCaptureState('result');
    } catch (error) {
      if (!mountedRef.current || currentSessionIdRef.current !== requestedSessionId) return;
      setErrorMessage(
        `${getErrorMessage(error)} The upload may have reached the backend; it was not retried.`,
      );
      setCaptureState('error');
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
        The inspected backend uses a mock transcription gateway: it returns canned text and does not
        recognize the recorded speech.
      </p>

      <div
        className={`live-voice-status live-voice-status-${captureState}`}
        role={captureState === 'error' ? 'alert' : 'status'}
        aria-live={captureState === 'error' ? 'assertive' : 'polite'}
        aria-atomic="true"
      >
        {captureState === 'requesting' ? (
          <>
            <LoaderCircle className="loading-spinner" size={15} aria-hidden="true" />
            Requesting microphone permission…
          </>
        ) : captureState === 'recording' ? (
          <>
            <Mic size={15} aria-hidden="true" />
            Recording · {elapsedSeconds}s / {MAX_AUDIO_DURATION_MS / 1000}s
          </>
        ) : captureState === 'preparing' ? (
          <>
            <LoaderCircle className="loading-spinner" size={15} aria-hidden="true" />
            Preparing local audio…
          </>
        ) : captureState === 'ready' ? (
          durationLimitReached ? (
            '20-second limit reached. Audio is ready for your review.'
          ) : (
            'Recording stopped. Audio remains local until you upload or discard it.'
          )
        ) : captureState === 'uploading' ? (
          <>
            <LoaderCircle className="loading-spinner" size={15} aria-hidden="true" />
            Uploading audio to the configured backend…
          </>
        ) : captureState === 'result' ? (
          'Backend transcription response received.'
        ) : captureState === 'error' ? (
          errorMessage
        ) : !sessionId ? (
          'Start a live session before recording audio.'
        ) : !client.runPipeline ? (
          'The configured client does not support audio upload.'
        ) : (
          'Microphone off. No audio is being recorded or transmitted.'
        )}
      </div>

      {captureState === 'idle' || captureState === 'error' ? (
        <button
          className="button button-primary live-voice-action"
          type="button"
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
            onClick={() => void stopAndPrepare()}
          >
            <Square size={14} aria-hidden="true" />
            Stop recording and review
          </button>
          <button
            className="button button-outline"
            type="button"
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
            onClick={() => void uploadRecording()}
          >
            <Upload size={14} aria-hidden="true" />
            Upload audio for transcription
          </button>
          <button
            className="button button-outline"
            type="button"
            onClick={() => void discardRecording()}
          >
            Discard audio
          </button>
        </div>
      )}
      {captureState === 'preparing' && (
        <div className="live-voice-actions">
          <button className="button button-outline" type="button" disabled>
            <LoaderCircle className="loading-spinner" size={14} aria-hidden="true" />
            Preparing audio…
          </button>
        </div>
      )}
      {captureState === 'result' && (
        <>
          <div className="live-voice-transcript" aria-labelledby="live-transcript-heading">
            <h3 id="live-transcript-heading">Backend transcript result</h3>
            <p>{transcript || 'The backend returned an empty transcript.'}</p>
          </div>
          <button
            className="button button-outline live-voice-action"
            type="button"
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
