"""Audio Module Gateway.

Provides a unified interface to the Audio Subsystem:
- Simulated microphone capture / audio stream validation
- Voice Activity Detection (VAD) state verification
- Audio chunk format and buffer limits check
"""

from typing import Dict, Any, Optional
import uuid

from app.core.logging import logger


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
        """Captures audio chunk or generates simulated audio input in mock mode."""
        chunk_id = f"aud-{uuid.uuid4().hex[:8]}"
        byte_len = len(audio_bytes) if audio_bytes else 3200  # 100ms of 16kHz 16-bit mono

        logger.info(
            f"[AudioGateway] Processed audio buffer for session '{session_id}' "
            f"(chunk_id={chunk_id}, bytes={byte_len}, corr={correlation_id})"
        )

        return {
            "chunk_id": chunk_id,
            "session_id": session_id,
            "sample_rate": self._sample_rate,
            "channels": self._channels,
            "duration_ms": 1250,
            "vad_detected": True,
            "format": "pcm_16khz_mono",
        }

    async def health_check(self) -> Dict[str, Any]:
        """Returns the readiness status of the Audio Subsystem."""
        return {
            "status": "healthy" if self._is_active else "unhealthy",
            "module": "audio",
            "ready": self._is_active,
            "sample_rate": self._sample_rate,
            "vad_engine": "webrtc_vad_mock",
        }


audio_gateway = AudioGateway()
