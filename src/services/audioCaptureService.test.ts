import { describe, expect, it, vi } from 'vitest';
import {
  AUDIO_SAMPLE_RATE,
  encodePcmAudioBase64,
  startPcmAudioCapture,
} from './audioCaptureService';

function createAudioContextMock(sampleRate = AUDIO_SAMPLE_RATE) {
  const processor = {
    onaudioprocess: null as
      | ((event: { inputBuffer: { getChannelData: (channel: number) => Float32Array } }) => void)
      | null,
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const gain = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
  const context = {
    sampleRate,
    state: 'running' as AudioContextState,
    destination: {},
    resume: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockImplementation(async () => {
      Object.defineProperty(context, 'state', { value: 'closed', configurable: true });
    }),
    createMediaStreamSource: vi.fn(() => source),
    createScriptProcessor: vi.fn(() => processor as unknown as ScriptProcessorNode),
    createGain: vi.fn(() => gain),
  } as unknown as AudioContext;
  return { context, processor };
}

function createStreamMock() {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  return { stream, track };
}

describe('audioCaptureService', () => {
  it('requests microphone access only when capture starts and emits little-endian 16 kHz PCM', async () => {
    const getUserMedia = vi.fn();
    const { stream, track } = createStreamMock();
    getUserMedia.mockResolvedValue(stream);
    const { context, processor } = createAudioContextMock();
    const capturePromise = startPcmAudioCapture({
      getUserMedia,
      createAudioContext: () => context,
    });

    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    const capture = await capturePromise;
    processor.onaudioprocess?.({
      inputBuffer: {
        getChannelData: () => new Float32Array([0.5, -0.5]),
      },
    });

    const pcm = await capture.stop();
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    expect(pcm).toHaveLength(4);
    expect(view.getInt16(0, true)).toBe(16384);
    expect(view.getInt16(2, true)).toBe(-16384);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
  });

  it('propagates permission rejection (NotAllowedError) from getUserMedia without leaking resources', async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValue(new DOMException('Permission denied by user.', 'NotAllowedError'));
    const createAudioContext = vi.fn();

    await expect(
      startPcmAudioCapture({
        getUserMedia,
        createAudioContext,
      }),
    ).rejects.toThrow('Permission denied by user.');

    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(createAudioContext).not.toHaveBeenCalled();
  });

  it('propagates device not found (NotFoundError) from getUserMedia', async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValue(new DOMException('Requested device not found.', 'NotFoundError'));

    await expect(startPcmAudioCapture({ getUserMedia })).rejects.toThrow(
      'Requested device not found.',
    );
  });

  it('discards buffered samples and releases microphone resources', async () => {
    const { stream, track } = createStreamMock();
    const { context, processor } = createAudioContextMock();
    const capture = await startPcmAudioCapture({
      getUserMedia: vi.fn().mockResolvedValue(stream),
      createAudioContext: () => context,
    });
    processor.onaudioprocess?.({
      inputBuffer: {
        getChannelData: () => new Float32Array([0.5, -0.5]),
      },
    });

    await capture.discard();

    expect(track.stop).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
    expect(processor.onaudioprocess).toBeNull();
  });

  it('resamples from 48 kHz source sample rate down to 16 kHz PCM', async () => {
    const { stream } = createStreamMock();
    const { context, processor } = createAudioContextMock(48000);
    const capture = await startPcmAudioCapture({
      getUserMedia: vi.fn().mockResolvedValue(stream),
      createAudioContext: () => context,
    });

    // 6 input samples at 48 kHz should produce 2 output samples at 16 kHz
    processor.onaudioprocess?.({
      inputBuffer: {
        getChannelData: () => new Float32Array([0.3, 0.3, 0.3, -0.3, -0.3, -0.3]),
      },
    });

    const pcm = await capture.stop();
    // 2 output samples * 2 bytes = 4 bytes
    expect(pcm).toHaveLength(4);
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    expect(view.getInt16(0, true)).toBeGreaterThan(0);
    expect(view.getInt16(2, true)).toBeLessThan(0);
  });

  it('throws an informative error when zero audio samples are recorded before stop', async () => {
    const { stream, track } = createStreamMock();
    const { context } = createAudioContextMock();
    const capture = await startPcmAudioCapture({
      getUserMedia: vi.fn().mockResolvedValue(stream),
      createAudioContext: () => context,
    });

    await expect(capture.stop()).rejects.toThrow(
      'No microphone audio was captured. Record again before uploading.',
    );
    expect(track.stop).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
  });

  it('triggers onMaxDuration when 20 seconds of audio have been captured', async () => {
    const { stream } = createStreamMock();
    const { context, processor } = createAudioContextMock(16000);
    const onMaxDuration = vi.fn();
    const capture = await startPcmAudioCapture({
      getUserMedia: vi.fn().mockResolvedValue(stream),
      createAudioContext: () => context,
      onMaxDuration,
    });

    // 16000 samples/sec * 20 sec = 320,000 samples
    const totalSamples = 16000 * 20;
    processor.onaudioprocess?.({
      inputBuffer: {
        getChannelData: () => new Float32Array(totalSamples),
      },
    });

    expect(onMaxDuration).toHaveBeenCalledOnce();
    await capture.discard();
  });

  it('encodes recorded PCM bytes as base64', () => {
    expect(encodePcmAudioBase64(new Uint8Array([0, 1, 2, 3]))).toBe('AAECAw==');
  });

  it('stops microphone tracks when audio setup fails after permission is granted', async () => {
    const { stream, track } = createStreamMock();
    await expect(
      startPcmAudioCapture({
        getUserMedia: vi.fn().mockResolvedValue(stream),
        createAudioContext: () => {
          throw new Error('Audio context unavailable.');
        },
      }),
    ).rejects.toThrow('Audio context unavailable.');
    expect(track.stop).toHaveBeenCalledOnce();
  });
});
