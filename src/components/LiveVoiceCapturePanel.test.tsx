import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PipelineRunResponse } from '../api/contracts';
import { LiveVoiceCapturePanel } from './LiveVoiceCapturePanel';
import { renderWithLiveRegions as render } from '../testUtils';

function getVoiceStatus() {
  const status = document.querySelector<HTMLElement>('.live-voice-status');
  if (!status) throw new Error('Voice status is not rendered.');
  return status;
}

type BrowserAudioMocks = Readonly<{
  track: { stop: ReturnType<typeof vi.fn>; kind: string; enabled: boolean };
  stream: MediaStream;
  getUserMedia: ReturnType<typeof vi.fn>;
  emitAudioData: (samples: number[]) => void;
  restore: () => void;
}>;

function setupBrowserAudioEnvironment(options: { sampleRate?: number } = {}): BrowserAudioMocks {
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
    sampleRate = options.sampleRate ?? 16000;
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

function createPipelineResponse(sessionId = 'session-001'): PipelineRunResponse {
  return {
    session_id: sessionId,
    status: 'completed',
    correlation_id: null,
    request_id: null,
    transcript: 'Mock transcription result.',
    ai_response: 'A response.',
    workflow: {},
    steps: [{ module: 'audio', status: 'completed', output: {} }],
    total_latency_ms: 10,
  };
}

describe('LiveVoiceCapturePanel - real browser audio & permission path', () => {
  let browserAudio: BrowserAudioMocks;

  beforeEach(() => {
    browserAudio = setupBrowserAudioEnvironment();
  });

  afterEach(() => {
    browserAudio.restore();
    vi.restoreAllMocks();
  });

  it('covers permission denied: surfaces browser NotAllowedError without sending audio', async () => {
    const user = userEvent.setup();
    browserAudio.getUserMedia.mockRejectedValue(
      new DOMException('Permission denied by user.', 'NotAllowedError'),
    );
    const runPipeline = vi.fn();

    render(<LiveVoiceCapturePanel sessionId="session-001" client={{ runPipeline }} />);

    const startButton = screen.getByRole('button', { name: /Start recording/ });
    await user.click(startButton);

    expect(browserAudio.getUserMedia).toHaveBeenCalledWith({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Microphone permission was denied. Allow access in your browser settings, then try again.',
    );
    expect(
      screen.getByText(/No audio was uploaded. Check microphone permission and try again./i),
    ).toBeInTheDocument();
    expect(runPipeline).not.toHaveBeenCalled();
    expect(browserAudio.track.stop).not.toHaveBeenCalled();

    // Verify retry is possible
    expect(screen.getByRole('button', { name: /Start recording/ })).toBeEnabled();
  });

  it('covers permission denied: handles missing mediaDevices API', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'mediaDevices', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    const runPipeline = vi.fn();

    render(<LiveVoiceCapturePanel sessionId="session-001" client={{ runPipeline }} />);

    await user.click(screen.getByRole('button', { name: /Start recording/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This browser does not provide microphone access.',
    );
    expect(runPipeline).not.toHaveBeenCalled();
  });

  it('covers permission granted, recording start/stop, local review, and upload transcription success', async () => {
    const user = userEvent.setup();
    const runPipeline = vi.fn().mockResolvedValue(createPipelineResponse('session-001'));

    render(<LiveVoiceCapturePanel sessionId="session-001" client={{ runPipeline }} />);

    // Initial idle state
    expect(getVoiceStatus()).toHaveTextContent(
      'Microphone off. No audio is being recorded or transmitted.',
    );
    expect(browserAudio.getUserMedia).not.toHaveBeenCalled();
    expect(runPipeline).not.toHaveBeenCalled();

    // Explicit user action: start recording
    await user.click(screen.getByRole('button', { name: /Start recording/ }));

    expect(browserAudio.getUserMedia).toHaveBeenCalledOnce();
    expect(getVoiceStatus()).toHaveTextContent('Listening… Recording · 0s / 20s');
    expect(runPipeline).not.toHaveBeenCalled();

    // Emit live audio samples
    browserAudio.emitAudioData([0.25, -0.25, 0.5, -0.5]);

    // Explicit stop and review
    await user.click(screen.getByRole('button', { name: 'Stop recording and review' }));

    // Microphone hardware tracks released immediately upon stopping
    expect(browserAudio.track.stop).toHaveBeenCalledOnce();
    expect(getVoiceStatus()).not.toHaveTextContent('Listening…');

    expect(
      await screen.findByText(
        'Recording stopped. Audio remains local until you upload or discard it.',
      ),
    ).toBeInTheDocument();
    expect(runPipeline).not.toHaveBeenCalled();

    // Explicit user consent: upload recording
    await user.click(screen.getByRole('button', { name: 'Upload audio for transcription' }));

    await waitFor(() =>
      expect(runPipeline).toHaveBeenCalledWith(
        {
          session_id: 'session-001',
          audio_base64: expect.any(String),
        },
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      ),
    );

    // Transcription success displayed
    expect(await screen.findByText('Backend transcription response received.')).toBeInTheDocument();
    expect(screen.getByText('Mock transcription result.')).toBeInTheDocument();
    expect(
      screen.getByText(/backend transcription mode is not confirmed yet/i),
    ).toBeInTheDocument();

    // Clear voice result to return to idle
    await user.click(screen.getByRole('button', { name: 'Clear voice result' }));
    expect(getVoiceStatus()).toHaveTextContent(
      'Microphone off. No audio is being recorded or transmitted.',
    );
  });

  it('starts recording on a desktop wake activation without uploading audio', async () => {
    const runPipeline = vi.fn();
    const { rerender } = render(
      <LiveVoiceCapturePanel
        sessionId="session-001"
        client={{ runPipeline }}
        wakeActivationId={0}
      />,
    );

    rerender(
      <LiveVoiceCapturePanel
        sessionId="session-001"
        client={{ runPipeline }}
        wakeActivationId={1}
      />,
    );

    await waitFor(() => expect(browserAudio.getUserMedia).toHaveBeenCalledOnce());
    expect(getVoiceStatus()).toHaveTextContent('Recording');
    expect(runPipeline).not.toHaveBeenCalled();
  });

  it('covers discard during recording: stops tracks and never transmits audio', async () => {
    const user = userEvent.setup();
    const runPipeline = vi.fn();

    render(<LiveVoiceCapturePanel sessionId="session-001" client={{ runPipeline }} />);

    await user.click(screen.getByRole('button', { name: /Start recording/ }));
    browserAudio.emitAudioData([0.1, -0.1]);

    await user.click(screen.getByRole('button', { name: 'Discard recording' }));

    expect(browserAudio.track.stop).toHaveBeenCalledOnce();
    expect(runPipeline).not.toHaveBeenCalled();
    expect(getVoiceStatus()).toHaveTextContent(
      'Microphone off. No audio is being recorded or transmitted.',
    );
  });

  it('covers discard from review state: erases local audio without uploading', async () => {
    const user = userEvent.setup();
    const runPipeline = vi.fn();

    render(<LiveVoiceCapturePanel sessionId="session-001" client={{ runPipeline }} />);

    await user.click(screen.getByRole('button', { name: /Start recording/ }));
    browserAudio.emitAudioData([0.1, -0.1]);
    await user.click(screen.getByRole('button', { name: 'Stop recording and review' }));

    await screen.findByText(/Audio remains local until you upload or discard it/i);
    await user.click(screen.getByRole('button', { name: 'Discard audio' }));

    expect(runPipeline).not.toHaveBeenCalled();
    expect(getVoiceStatus()).toHaveTextContent(
      'Microphone off. No audio is being recorded or transmitted.',
    );
  });

  it('covers transcription failure: reports server error and ensures no automatic retry is attempted', async () => {
    const user = userEvent.setup();
    const runPipeline = vi
      .fn()
      .mockRejectedValue(new Error('Backend transcription service error (500).'));

    render(<LiveVoiceCapturePanel sessionId="session-001" client={{ runPipeline }} />);

    await user.click(screen.getByRole('button', { name: /Start recording/ }));
    browserAudio.emitAudioData([0.2, -0.2]);
    await user.click(screen.getByRole('button', { name: 'Stop recording and review' }));

    await user.click(await screen.findByRole('button', { name: 'Upload audio for transcription' }));

    expect(
      await within(screen.getByRole('region', { name: 'Voice input' })).findByText(
        /Backend transcription service error \(500\)\. The upload may have reached the backend; it was not retried\./i,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('alert', { name: 'Application errors' })).toHaveTextContent(
      /Backend transcription service error \(500\)/,
    );
    expect(
      screen.getByText(
        'The upload may have reached the backend; review the session before trying another recording.',
      ),
    ).toBeInTheDocument();

    // Verify exactly one attempt was made; no automatic retry
    expect(runPipeline).toHaveBeenCalledOnce();
  });

  it('covers 20-second duration limit: stops recording automatically and prepares review', async () => {
    const user = userEvent.setup();
    const runPipeline = vi.fn().mockResolvedValue(createPipelineResponse('session-001'));

    render(<LiveVoiceCapturePanel sessionId="session-001" client={{ runPipeline }} />);

    await user.click(screen.getByRole('button', { name: /Start recording/ }));

    // Emit 20 seconds of audio samples (16000 * 20 = 320,000 samples)
    const chunkSize = 4096;
    const totalSamplesNeeded = 16000 * 20;
    for (let count = 0; count < totalSamplesNeeded; count += chunkSize) {
      browserAudio.emitAudioData(new Array(chunkSize).fill(0.1));
    }

    expect(
      await screen.findByText('20-second limit reached. Audio is ready for your review.'),
    ).toBeInTheDocument();
    expect(browserAudio.track.stop).toHaveBeenCalledOnce();
    expect(runPipeline).not.toHaveBeenCalled();

    // Can proceed to upload
    await user.click(screen.getByRole('button', { name: 'Upload audio for transcription' }));
    await waitFor(() => expect(runPipeline).toHaveBeenCalledOnce());
  });

  it('does not request microphone access until a live session is active', async () => {
    const user = userEvent.setup();
    const runPipeline = vi.fn();

    render(<LiveVoiceCapturePanel sessionId={null} client={{ runPipeline }} />);

    expect(browserAudio.getUserMedia).not.toHaveBeenCalled();
    const button = screen.getByRole('button', { name: /Start recording/ });
    expect(button).toBeDisabled();
    expect(getVoiceStatus()).toHaveTextContent(
      'Start a live session before recording audio.',
    );

    await user.click(button);
    expect(browserAudio.getUserMedia).not.toHaveBeenCalled();
    expect(runPipeline).not.toHaveBeenCalled();
  });
});
