"""Audio Module Gateway.

Provides a unified interface to the Audio Subsystem:
- Simulated microphone capture / audio stream validation
- Voice Activity Detection (VAD) state verification
- Audio chunk format and buffer limits check
"""

from typing import Dict, Any, Optional
import struct
import uuid

from app.config import settings
from app.core.errors import BadRequestError
from app.core.logging import logger

MAX_AUDIO_BYTES = 16_000 * 2 * 20
VAD_RMS_THRESHOLD = 250


class AudioGateway:
    """Gateway connecting Backend to the Audio Subsystem."""

    def __init__(self):
        self._is_active = True
        self._sample_rate = 16000
        self._channels = 1

    def validate_audio_chunk(
        self, data: Optional[bytes] = None, sample_rate: int = 16000
    ) -> Dict[str, Any]:
        """Validates incoming audio format and payload limits."""
        byte_length = len(data) if data else 0
        if data is not None and (not data or byte_length % 2 or byte_length > MAX_AUDIO_BYTES):
            raise BadRequestError(
                message_safe_for_user="Audio must be non-empty 16-bit PCM within the 20-second limit.",
                details={"field": "audio_base64", "max_bytes": MAX_AUDIO_BYTES},
            )
        if sample_rate != self._sample_rate:
            raise BadRequestError(
                message_safe_for_user="Audio must use a 16 kHz sample rate.",
                details={"field": "sample_rate", "expected": self._sample_rate},
            )
        return {
            "valid": True,
            "sample_rate": sample_rate or self._sample_rate,
            "channels": self._channels,
            "bytes_received": byte_length,
        }

    async def capture_or_stream(
        self,
        session_id: str,
        audio_bytes: Optional[bytes] = None,
        correlation_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Validates captured PCM and computes bounded duration/VAD metadata."""
        chunk_id = f"aud-{uuid.uuid4().hex[:8]}"
        if audio_bytes is None and settings.demo_mode:
            byte_len = 3200
            duration_ms = 100
            vad_detected = True
            source = "demo"
        elif audio_bytes:
            self.validate_audio_chunk(audio_bytes, self._sample_rate)
            byte_len = len(audio_bytes)
            duration_ms = round(byte_len / (self._sample_rate * self._channels * 2) * 1000)
            samples = struct.iter_unpack("<h", audio_bytes)
            square_sum = sum(sample[0] * sample[0] for sample in samples)
            sample_count = byte_len // 2
            rms = (square_sum / sample_count) ** 0.5
            vad_detected = rms >= VAD_RMS_THRESHOLD
            source = "microphone"
        else:
            return {
                "chunk_id": chunk_id,
                "session_id": session_id,
                "sample_rate": self._sample_rate,
                "channels": self._channels,
                "duration_ms": 0,
                "vad_detected": False,
                "format": "pcm_16khz_mono",
                "source": "text_input",
            }

        logger.info(
            f"[AudioGateway] Processed audio buffer for session '{session_id}' "
            f"(chunk_id={chunk_id}, bytes={byte_len}, corr={correlation_id})"
        )

        return {
            "chunk_id": chunk_id,
            "session_id": session_id,
            "sample_rate": self._sample_rate,
            "channels": self._channels,
            "duration_ms": duration_ms,
            "vad_detected": vad_detected,
            "format": "pcm_16khz_mono",
            "source": source,
        }

    async def health_check(self) -> Dict[str, Any]:
        """Returns the readiness status of the Audio Subsystem."""
        return {
            "status": "healthy" if self._is_active else "unhealthy",
            "module": "audio",
            "ready": self._is_active,
            "sample_rate": self._sample_rate,
            "vad_engine": "pcm_rms_threshold",
        }


audio_gateway = AudioGateway()
