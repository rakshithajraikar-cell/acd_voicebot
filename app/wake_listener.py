"""Local-only Vosk wake phrase detection for the Windows tray agent."""

import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import threading
from urllib.error import URLError
from urllib.request import urlopen
import zipfile

MODEL_NAME = "vosk-model-small-en-us-0.15"
MODEL_URL = f"https://alphacephei.com/vosk/models/{MODEL_NAME}.zip"
MAX_MODEL_ARCHIVE_BYTES = 100 * 1024 * 1024
WAKE_PHRASES = {"hey copilot", "hey co pilot"}


def normalize_wake_text(text: str) -> str:
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text.lower()).split())


def is_wake_phrase(text: str) -> bool:
    normalized = normalize_wake_text(text)
    return any(
        normalized == phrase or normalized.startswith(f"{phrase} ")
        for phrase in WAKE_PHRASES
    )


def _emit(event: str, code: str | None = None) -> None:
    payload = {"event": event}
    if code:
        payload["code"] = code
    print(json.dumps(payload), flush=True)


def _model_is_ready(model_path: Path) -> bool:
    return all((model_path / name).exists() for name in ("am", "conf", "graph"))


def _ensure_model(model_directory: Path) -> Path:
    model_directory.mkdir(parents=True, exist_ok=True)
    model_path = model_directory / MODEL_NAME
    if _model_is_ready(model_path):
        return model_path

    with tempfile.TemporaryDirectory(prefix="wake-model-", dir=model_directory) as temporary:
        temporary_path = Path(temporary)
        archive_path = temporary_path / "model.zip"
        bytes_received = 0
        try:
            with urlopen(MODEL_URL, timeout=30) as response, archive_path.open("wb") as archive:
                while chunk := response.read(1024 * 1024):
                    bytes_received += len(chunk)
                    if bytes_received > MAX_MODEL_ARCHIVE_BYTES:
                        raise ValueError("Wake model archive exceeds the download limit.")
                    archive.write(chunk)
        except (URLError, TimeoutError, OSError):
            raise RuntimeError("Wake model download failed.") from None

        extraction_path = temporary_path / "extracted"
        extraction_path.mkdir()
        try:
            with zipfile.ZipFile(archive_path) as archive:
                root = extraction_path.resolve()
                for entry in archive.infolist():
                    destination = (extraction_path / entry.filename).resolve()
                    try:
                        destination.relative_to(root)
                    except ValueError:
                        raise ValueError("Wake model archive contains an unsafe path.") from None
                archive.extractall(extraction_path)
        except zipfile.BadZipFile:
            raise RuntimeError("Wake model archive is invalid.") from None

        extracted_model = extraction_path / MODEL_NAME
        if not _model_is_ready(extracted_model):
            raise RuntimeError("Wake model archive is incomplete.")

        if model_path.exists():
            shutil.rmtree(model_path)
        shutil.move(str(extracted_model), str(model_path))
    return model_path


def run_wake_listener() -> int:
    try:
        import sounddevice as sd
        from vosk import KaldiRecognizer, Model, SetLogLevel
    except ImportError:
        _emit("error", "wake_dependencies_unavailable")
        return 2

    model_directory = Path(
        os.environ.get(
            "VOICEBOT_WAKE_MODEL_DIR",
            str(Path.home() / "AppData" / "Roaming" / "VoiceBot" / "WakeModel"),
        )
    )
    try:
        model_path = _ensure_model(model_directory)
    except (OSError, RuntimeError, ValueError):
        _emit("error", "wake_model_unavailable")
        return 3

    SetLogLevel(-1)
    try:
        model = Model(str(model_path))
    except (OSError, RuntimeError):
        _emit("error", "wake_model_load_failed")
        return 4

    try:
        device = sd.query_devices(kind="input")
        sample_rate = int(device["default_samplerate"])
        recognizer = KaldiRecognizer(
            model,
            sample_rate,
            json.dumps(sorted(WAKE_PHRASES)),
        )
    except (KeyError, TypeError, ValueError, sd.PortAudioError, RuntimeError):
        _emit("error", "wake_microphone_unavailable")
        return 5

    detected = threading.Event()

    def process_audio(indata, _frames, _time_info, _status):
        if detected.is_set():
            return
        audio = bytes(indata)
        if recognizer.AcceptWaveform(audio):
            text = json.loads(recognizer.Result()).get("text", "")
        else:
            text = json.loads(recognizer.PartialResult()).get("partial", "")
        if isinstance(text, str) and is_wake_phrase(text):
            detected.set()

    try:
        with sd.RawInputStream(
            samplerate=sample_rate,
            blocksize=0,
            dtype="int16",
            channels=1,
            callback=process_audio,
        ):
            _emit("ready")
            detected.wait()
    except (sd.PortAudioError, OSError):
        _emit("error", "wake_microphone_unavailable")
        return 5

    _emit("wake_word_detected")
    return 0
