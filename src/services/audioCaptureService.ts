export const AUDIO_SAMPLE_RATE = 16_000;
export const MAX_AUDIO_DURATION_MS = 20_000;

export type PcmAudioCapture = Readonly<{
  stop: () => Promise<Uint8Array>;
  discard: () => Promise<void>;
}>;

export type PcmAudioCaptureOptions = Readonly<{
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createAudioContext?: () => AudioContext;
  onMaxDuration?: () => void;
}>;

function createBrowserAudioContext(): AudioContext {
  if (typeof AudioContext === 'undefined') {
    throw new Error('This browser does not support audio capture.');
  }
  return new AudioContext();
}

function resampleAndEncodePcm16(
  chunks: readonly Float32Array[],
  sourceSampleRate: number,
): Uint8Array {
  const inputSampleCount = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const outputSampleCount = Math.floor((inputSampleCount * AUDIO_SAMPLE_RATE) / sourceSampleRate);
  if (!outputSampleCount) {
    throw new Error('No microphone audio was captured. Record again before uploading.');
  }

  const output = new Uint8Array(outputSampleCount * 2);
  const view = new DataView(output.buffer);
  let chunkIndex = 0;
  let chunkOffset = 0;

  function readSample(): number {
    while (chunkIndex < chunks.length && chunkOffset >= chunks[chunkIndex].length) {
      chunkIndex += 1;
      chunkOffset = 0;
    }
    if (chunkIndex >= chunks.length) return 0;
    const sample = chunks[chunkIndex][chunkOffset];
    chunkOffset += 1;
    return sample;
  }

  const samples = new Float32Array(inputSampleCount);
  for (let index = 0; index < inputSampleCount; index += 1) {
    samples[index] = readSample();
  }

  for (let outputIndex = 0; outputIndex < outputSampleCount; outputIndex += 1) {
    const sourceStart = Math.floor((outputIndex * sourceSampleRate) / AUDIO_SAMPLE_RATE);
    const sourceEnd = Math.min(
      inputSampleCount,
      Math.max(
        sourceStart + 1,
        Math.floor(((outputIndex + 1) * sourceSampleRate) / AUDIO_SAMPLE_RATE),
      ),
    );
    let sum = 0;
    for (let sourceIndex = sourceStart; sourceIndex < sourceEnd; sourceIndex += 1) {
      sum += samples[sourceIndex];
    }
    const normalized = Math.max(-1, Math.min(1, sum / (sourceEnd - sourceStart)));
    const pcmSample = normalized < 0 ? normalized * 0x8000 : normalized * 0x7fff;
    view.setInt16(outputIndex * 2, Math.round(pcmSample), true);
  }

  return output;
}

export async function startPcmAudioCapture(
  options: PcmAudioCaptureOptions = {},
): Promise<PcmAudioCapture> {
  const getUserMedia =
    options.getUserMedia ??
    ((constraints: MediaStreamConstraints) => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        throw new Error('This browser does not provide microphone access.');
      }
      return navigator.mediaDevices.getUserMedia(constraints);
    });

  const stream = await getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });

  let audioContext: AudioContext | null = null;
  try {
    audioContext = (options.createAudioContext ?? createBrowserAudioContext)();
    await audioContext.resume();

    const source = audioContext.createMediaStreamSource(stream);
    const processor = audioContext.createScriptProcessor(4096, 1, 1);
    const muteGain = audioContext.createGain();
    muteGain.gain.value = 0;
    const maxSourceSamples = Math.ceil((audioContext.sampleRate * MAX_AUDIO_DURATION_MS) / 1000);
    const sampleChunks: Float32Array[] = [];
    let samplesRecorded = 0;
    let isCapturing = true;
    let durationLimitReached = false;
    let releasePromise: Promise<void> | null = null;
    let stopPromise: Promise<Uint8Array> | null = null;

    processor.onaudioprocess = (event) => {
      if (!isCapturing || samplesRecorded >= maxSourceSamples) return;
      const input = event.inputBuffer.getChannelData(0);
      const sampleCount = Math.min(input.length, maxSourceSamples - samplesRecorded);
      if (sampleCount > 0) {
        sampleChunks.push(new Float32Array(input.subarray(0, sampleCount)));
        samplesRecorded += sampleCount;
      }
      if (samplesRecorded >= maxSourceSamples && !durationLimitReached) {
        durationLimitReached = true;
        isCapturing = false;
        options.onMaxDuration?.();
      }
    };

    source.connect(processor);
    processor.connect(muteGain);
    muteGain.connect(audioContext.destination);

    function releaseResources(): Promise<void> {
      if (releasePromise) return releasePromise;
      isCapturing = false;
      processor.onaudioprocess = null;
      source.disconnect();
      processor.disconnect();
      muteGain.disconnect();
      stream.getTracks().forEach((track) => track.stop());
      releasePromise =
        audioContext?.state === 'closed'
          ? Promise.resolve()
          : (audioContext?.close() ?? Promise.resolve());
      return releasePromise;
    }

    async function stop(): Promise<Uint8Array> {
      if (stopPromise) return stopPromise;
      stopPromise = (async () => {
        await releaseResources();
        const chunks = sampleChunks.splice(0);
        try {
          return resampleAndEncodePcm16(chunks, audioContext?.sampleRate ?? AUDIO_SAMPLE_RATE);
        } finally {
          chunks.forEach((chunk) => chunk.fill(0));
        }
      })();
      return stopPromise;
    }

    async function discard(): Promise<void> {
      sampleChunks.splice(0).forEach((chunk) => chunk.fill(0));
      await releaseResources();
    }

    return { stop, discard };
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    if (audioContext && audioContext.state !== 'closed') await audioContext.close();
    throw error;
  }
}

export function encodePcmAudioBase64(pcmData: Uint8Array): string {
  if (typeof btoa !== 'function') {
    throw new Error('Base64 encoding is not available in this browser.');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < pcmData.length; offset += chunkSize) {
    const chunk = pcmData.subarray(offset, Math.min(offset + chunkSize, pcmData.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}
