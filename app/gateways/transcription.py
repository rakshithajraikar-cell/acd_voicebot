"""Transcription Module Gateway.

Provides a unified interface to the Speech-to-Text (STT) Subsystem:
- Translates audio buffers into partial and final transcripts
- Supports local offline Vosk speech recognition as well as Whisper APIs
- Computes word confidence metrics and speech latency
"""

import asyncio
import io
import json
import os
from pathlib import Path
import time
import wave
from typing import Dict, Any, Optional

import httpx

from app.config import settings
from app.core.errors import BadRequestError, UpstreamServiceError
from app.core.logging import logger

MAX_AUDIO_DURATION_SECONDS = 20
MAX_AUDIO_BYTES = 16_000 * 2 * MAX_AUDIO_DURATION_SECONDS


class TranscriptionGateway:
    """Gateway connecting Backend to the Speech-to-Text Subsystem."""

    def __init__(self):
        self._is_active = True
        self._vosk_model = None
        self._default_phrases = [
            "Summarize the key points from the active lecture slide.",
            "Can you explain the mathematical derivation shown on the screen?",
            "Export these lecture notes into a structured PDF summary.",
            "Explain the difference between supervised and unsupervised learning.",
        ]
        self._phrase_index = 0

    async def transcribe(
        self,
        session_id: str,
        audio_chunk: Optional[Dict[str, Any]] = None,
        text_override: Optional[str] = None,
        audio_bytes: Optional[bytes] = None,
        language: Optional[str] = "en",
        correlation_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Transcribes configured live audio or returns a clearly demo-only transcript."""
        start_time = time.perf_counter()

        confidence: Optional[float] = None
        if text_override and text_override.strip():
            transcript_text = text_override
        elif settings.demo_mode or settings.STT_PROVIDER == "mock":
            transcript_text = self._default_phrases[self._phrase_index % len(self._default_phrases)]
            self._phrase_index += 1
            confidence = 0.985
        elif settings.STT_PROVIDER == "vosk":
            if not audio_bytes:
                raise BadRequestError(
                    message_safe_for_user="Audio is required for live transcription.",
                    details={"field": "audio_base64"},
                )
            transcript_text = await self._transcribe_vosk(audio_bytes)
        elif settings.STT_PROVIDER == "groq_whisper":
            if not audio_bytes:
                raise BadRequestError(
                    message_safe_for_user="Audio is required for live transcription.",
                    details={"field": "audio_base64"},
                )
            transcript_text = await self._transcribe_groq(audio_bytes, language)
        else:
            if not audio_bytes:
                raise BadRequestError(
                    message_safe_for_user="Audio is required for live transcription.",
                    details={"field": "audio_base64"},
                )
            transcript_text = await self._transcribe_openai(audio_bytes, language)

        elapsed_ms = round((time.perf_counter() - start_time) * 1000.0, 2)
        words_count = len(transcript_text.split())

        # Privacy Hygiene: Log ONLY safe operational metrics, never transcript text or audio content.
        logger.info(
            f"[TranscriptionGateway] Transcribed utterance for session '{session_id}' "
            f"(words={words_count}, is_final=True, latency={elapsed_ms}ms, corr={correlation_id})"
        )

        return {
            "session_id": session_id,
            "transcript": transcript_text,
            "is_final": True,
            "confidence": confidence,
            "language": language or "en",
            "latency_ms": elapsed_ms,
            "words_count": words_count,
        }

    def _get_vosk_model(self):
        if self._vosk_model is not None:
            return self._vosk_model

        from vosk import Model, SetLogLevel
        from app.wake_listener import _ensure_model

        model_directory = Path(
            os.environ.get(
                "VOICEBOT_WAKE_MODEL_DIR",
                str(Path.home() / "AppData" / "Roaming" / "VoiceBot" / "WakeModel"),
            )
        )
        model_path = _ensure_model(model_directory)
        SetLogLevel(-1)
        self._vosk_model = Model(str(model_path))
        return self._vosk_model

    def _run_vosk_recognition(self, audio_bytes: bytes) -> str:
        from vosk import KaldiRecognizer

        model = self._get_vosk_model()
        recognizer = KaldiRecognizer(model, 16_000)
        parts: list[str] = []
        chunk_size = 4000
        for offset in range(0, len(audio_bytes), chunk_size):
            chunk = audio_bytes[offset : offset + chunk_size]
            if recognizer.AcceptWaveform(chunk):
                segment = json.loads(recognizer.Result()).get("text", "").strip()
                if segment:
                    parts.append(segment)
        final_segment = json.loads(recognizer.FinalResult()).get("text", "").strip()
        if final_segment:
            parts.append(final_segment)
        return " ".join(parts).strip()

    async def _transcribe_vosk(self, audio_bytes: bytes) -> str:
        if not audio_bytes or len(audio_bytes) % 2:
            raise BadRequestError(
                message_safe_for_user="Audio must be non-empty 16-bit PCM data.",
                details={"field": "audio_base64"},
            )
        if len(audio_bytes) > MAX_AUDIO_BYTES:
            raise BadRequestError(
                message_safe_for_user="Audio must not exceed the 20-second recording limit.",
                details={"field": "audio_base64", "max_bytes": MAX_AUDIO_BYTES},
            )
        try:
            transcript = await asyncio.to_thread(self._run_vosk_recognition, audio_bytes)
        except Exception as exc:
            logger.warning(
                f"[TranscriptionGateway] Local Vosk recognition failed (error={type(exc).__name__})"
            )
            raise UpstreamServiceError("vosk") from None

        if not transcript:
            raise BadRequestError(
                message_safe_for_user="No speech was detected in the recording. Please speak clearly and try again.",
                details={"field": "audio_base64"},
            )
        return transcript

    async def _transcribe_openai(
        self,
        audio_bytes: bytes,
        language: Optional[str],
    ) -> str:
        return await self._transcribe_with_provider(
            audio_bytes=audio_bytes,
            language=language,
            provider="openai_whisper",
            api_key=settings.OPENAI_API_KEY or settings.AI_API_KEY,
            base_url="https://api.openai.com/v1",
            model=settings.STT_MODEL,
        )

    async def _transcribe_groq(
        self,
        audio_bytes: bytes,
        language: Optional[str],
    ) -> str:
        return await self._transcribe_with_provider(
            audio_bytes=audio_bytes,
            language=language,
            provider="groq_whisper",
            api_key=settings.GROQ_API_KEY,
            base_url="https://api.groq.com/openai/v1",
            model=settings.GROQ_STT_MODEL,
        )

    async def _transcribe_with_provider(
        self,
        audio_bytes: bytes,
        language: Optional[str],
        provider: str,
        api_key: Optional[str],
        base_url: str,
        model: str,
    ) -> str:
        if not audio_bytes or len(audio_bytes) % 2:
            raise BadRequestError(
                message_safe_for_user="Audio must be non-empty 16-bit PCM data.",
                details={"field": "audio_base64"},
            )
        if len(audio_bytes) > MAX_AUDIO_BYTES:
            raise BadRequestError(
                message_safe_for_user="Audio must not exceed the 20-second recording limit.",
                details={"field": "audio_base64", "max_bytes": MAX_AUDIO_BYTES},
            )
        if not api_key or not api_key.strip():
            raise UpstreamServiceError(
                provider,
                failure_kind="missing_credentials",
            )

        wav_buffer = io.BytesIO()
        with wave.open(wav_buffer, "wb") as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(16_000)
            wav_file.writeframes(audio_bytes)

        form_data = {"model": model, "response_format": "json"}
        if language:
            form_data["language"] = language
        try:
            async with httpx.AsyncClient(timeout=45.0) as client:
                response = await client.post(
                    f"{base_url.rstrip('/')}/audio/transcriptions",
                    headers={"Authorization": f"Bearer {api_key.strip()}"},
                    data=form_data,
                    files={"file": ("voice.wav", wav_buffer.getvalue(), "audio/wav")},
                )
                response.raise_for_status()
        except httpx.HTTPStatusError as exc:
            logger.warning(
                "[TranscriptionGateway] Whisper request failed "
                f"(status={exc.response.status_code})"
            )
            raise UpstreamServiceError(provider, exc.response.status_code) from None
        except httpx.TimeoutException:
            logger.warning("[TranscriptionGateway] Whisper request timed out")
            raise UpstreamServiceError(
                provider,
                failure_kind="timeout",
            ) from None
        except httpx.RequestError as exc:
            logger.warning(
                "[TranscriptionGateway] Whisper request failed "
                f"(error={type(exc).__name__})"
            )
            raise UpstreamServiceError(provider) from None

        try:
            data = response.json()
        except ValueError:
            raise UpstreamServiceError(
                provider,
                response.status_code,
                failure_kind="malformed_response",
            ) from None
        transcript = data.get("text") if isinstance(data, dict) else None
        if not isinstance(transcript, str) or not transcript.strip():
            raise UpstreamServiceError(
                provider,
                response.status_code,
                failure_kind="malformed_response",
            )
        return transcript.strip()

    async def health_check(self) -> Dict[str, Any]:
        """Returns the readiness status of the Transcription Subsystem."""
        return {
            "status": "healthy" if self._is_active else "unhealthy",
            "module": "transcription",
            "ready": self._is_active,
            "model": (
                "demo-transcription"
                if settings.demo_mode
                else (
                    "vosk-model-small-en-us-0.15"
                    if settings.STT_PROVIDER == "vosk"
                    else (
                        settings.GROQ_STT_MODEL
                        if settings.STT_PROVIDER == "groq_whisper"
                        else settings.STT_MODEL
                    )
                )
            ),
            "provider": "mock" if settings.demo_mode else settings.STT_PROVIDER,
            "language": "en",
        }


transcription_gateway = TranscriptionGateway()
