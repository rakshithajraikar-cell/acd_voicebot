"""Provider-backed gateway checks using only synthetic credentials and mocked HTTP."""

import logging
from pathlib import Path
from typing import Callable

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import ConfigurationError, Settings, settings, validate_startup_config
from app.core.errors import UpstreamServiceError
from app.gateways.reasoning import reasoning_gateway
from app.gateways.transcription import transcription_gateway

MOCK_CREDENTIAL = "unit-test-provider-key-not-real"
PROVIDERS = ("gemini", "openai_compatible", "openai_whisper", "groq_whisper")


def _set_live_provider(monkeypatch, provider: str, credential: str | None = MOCK_CREDENTIAL) -> None:
    monkeypatch.setattr(settings, "DEMO_MODE", False)
    monkeypatch.setattr(settings, "MOCK_MODE", None)
    is_transcription_provider = provider in {"openai_whisper", "groq_whisper"}
    monkeypatch.setattr(settings, "LLM_PROVIDER", "gemini" if is_transcription_provider else provider)
    monkeypatch.setattr(
        settings,
        "STT_PROVIDER",
        provider if is_transcription_provider else "openai_whisper",
    )
    monkeypatch.setattr(settings, "STT_MODEL", "whisper-test")
    monkeypatch.setattr(settings, "GROQ_STT_MODEL", "groq-whisper-test")
    monkeypatch.setattr(settings, "LLM_MODEL", "provider-test-model")
    monkeypatch.setattr(settings, "LLM_BASE_URL", "https://provider.test/v1")
    monkeypatch.setattr(settings, "AI_API_KEY", None)
    monkeypatch.setattr(settings, "GEMINI_API_KEY", None)
    monkeypatch.setattr(settings, "OPENAI_API_KEY", None)
    monkeypatch.setattr(settings, "GROQ_API_KEY", None)
    monkeypatch.setattr(settings, "OPENROUTER_API_KEY", None)

    if provider == "gemini":
        monkeypatch.setattr(settings, "GEMINI_API_KEY", credential)
    elif provider == "groq_whisper":
        monkeypatch.setattr(settings, "GROQ_API_KEY", credential)
    elif provider in {"openai_compatible", "openai_whisper"}:
        monkeypatch.setattr(settings, "OPENAI_API_KEY", credential)


def _install_mock_transport(
    monkeypatch,
    handler: Callable[[httpx.Request], httpx.Response],
) -> list[httpx.Request]:
    requests: list[httpx.Request] = []
    real_async_client = httpx.AsyncClient
    transport = httpx.MockTransport(lambda request: _record_and_handle(request, requests, handler))

    def create_client(**kwargs):
        return real_async_client(transport=transport, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", create_client)
    return requests


def _record_and_handle(
    request: httpx.Request,
    requests: list[httpx.Request],
    handler: Callable[[httpx.Request], httpx.Response],
) -> httpx.Response:
    requests.append(request)
    return handler(request)


async def _call_provider(provider: str) -> str | None:
    if provider == "openai_whisper":
        return await transcription_gateway._transcribe_openai(b"\x00\x01", "en")
    if provider == "groq_whisper":
        return await transcription_gateway._transcribe_groq(b"\x00\x01", "en")
    return await reasoning_gateway._call_llm_api("Explain a test-only topic.", [])


def _success_response(provider: str) -> httpx.Response:
    if provider == "gemini":
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": "Gemini mock answer."}]}}]},
        )
    if provider == "openai_compatible":
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "OpenAI-compatible mock answer."}}]},
        )
    return httpx.Response(200, json={"text": "Whisper mock transcript."})


def _assert_request_auth(provider: str, request: httpx.Request) -> None:
    if provider == "gemini":
        assert request.url.host == "generativelanguage.googleapis.com"
        assert request.headers["x-goog-api-key"] == MOCK_CREDENTIAL
        assert MOCK_CREDENTIAL not in str(request.url)
    elif provider == "openai_compatible":
        assert request.url == "https://provider.test/v1/chat/completions"
        assert request.headers["Authorization"] == f"Bearer {MOCK_CREDENTIAL}"
        assert MOCK_CREDENTIAL not in str(request.url)
    elif provider == "openai_whisper":
        assert request.url == "https://api.openai.com/v1/audio/transcriptions"
        assert request.headers["Authorization"] == f"Bearer {MOCK_CREDENTIAL}"
        assert MOCK_CREDENTIAL not in str(request.url)
        assert request.headers["Content-Type"].startswith("multipart/form-data;")
        assert b'name="model"' in request.content
        assert b"whisper-test" in request.content
        assert b'filename="voice.wav"' in request.content
        assert b"language" in request.content
    else:
        assert request.url == "https://api.groq.com/openai/v1/audio/transcriptions"
        assert request.headers["Authorization"] == f"Bearer {MOCK_CREDENTIAL}"
        assert MOCK_CREDENTIAL not in str(request.url)
        assert request.headers["Content-Type"].startswith("multipart/form-data;")
        assert b'name="model"' in request.content
        assert b"groq-whisper-test" in request.content
        assert b'filename="voice.wav"' in request.content
        assert b"language" in request.content


def test_provider_settings_default_to_mock_without_credentials() -> None:
    defaults = Settings(
        _env_file=None,
        DEMO_MODE=True,
        MOCK_MODE=None,
        LLM_PROVIDER="mock",
        STT_PROVIDER="mock",
        AI_API_KEY=None,
        GEMINI_API_KEY=None,
        OPENAI_API_KEY=None,
        GROQ_API_KEY=None,
        OPENROUTER_API_KEY=None,
    )

    assert defaults.DEMO_MODE is True
    assert defaults.MOCK_MODE is None
    assert defaults.LLM_PROVIDER == "mock"
    assert defaults.STT_PROVIDER == "mock"
    assert defaults.GEMINI_API_KEY is None
    assert defaults.OPENAI_API_KEY is None
    assert defaults.GROQ_API_KEY is None
    assert defaults.OPENROUTER_API_KEY is None
    validate_startup_config(defaults)


def test_provider_credentials_in_env_example_are_empty() -> None:
    env_example = Path(__file__).resolve().parents[1] / ".env.example"
    listed_credentials = {}

    for line in env_example.read_text(encoding="utf-8").splitlines():
        name, separator, value = line.partition("=")
        if separator and name in {
            "AI_API_KEY",
            "GEMINI_API_KEY",
            "OPENAI_API_KEY",
            "GROQ_API_KEY",
            "OPENROUTER_API_KEY",
        }:
            listed_credentials[name] = value.strip()

    assert set(listed_credentials) == {
        "AI_API_KEY",
        "GEMINI_API_KEY",
        "OPENAI_API_KEY",
        "GROQ_API_KEY",
        "OPENROUTER_API_KEY",
    }
    assert all(value == "" for value in listed_credentials.values())


@pytest.mark.asyncio
async def test_mock_defaults_do_not_create_provider_http_clients(monkeypatch) -> None:
    monkeypatch.setattr(settings, "DEMO_MODE", True)
    monkeypatch.setattr(settings, "MOCK_MODE", None)
    monkeypatch.setattr(settings, "LLM_PROVIDER", "gemini")
    monkeypatch.setattr(settings, "GEMINI_API_KEY", MOCK_CREDENTIAL)
    monkeypatch.setattr(settings, "STT_PROVIDER", "openai_whisper")
    monkeypatch.setattr(settings, "OPENAI_API_KEY", MOCK_CREDENTIAL)

    def forbidden_http_client(**_kwargs):
        raise AssertionError("A provider HTTP client must not be created in default mock mode.")

    monkeypatch.setattr(httpx, "AsyncClient", forbidden_http_client)

    assert await reasoning_gateway._call_llm_api("Explain a test-only topic.", []) is None
    transcript = await transcription_gateway.transcribe(
        session_id="provider-default-test",
        audio_bytes=b"\x00\x01",
    )
    assert transcript["confidence"] == 0.985


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("provider", "expected_answer"),
    (
        ("gemini", "Gemini mock answer."),
        ("openai_compatible", "OpenAI-compatible mock answer."),
        ("openai_whisper", "Whisper mock transcript."),
        ("groq_whisper", "Whisper mock transcript."),
    ),
)
async def test_selected_provider_sends_request_and_parses_mock_response(
    monkeypatch,
    provider: str,
    expected_answer: str,
) -> None:
    _set_live_provider(monkeypatch, provider)
    requests = _install_mock_transport(
        monkeypatch,
        lambda request: _success_response(provider),
    )

    answer = await _call_provider(provider)

    assert answer == expected_answer
    assert len(requests) == 1
    _assert_request_auth(provider, requests[0])


@pytest.mark.asyncio
async def test_groq_provider_transcribes_recorded_audio(monkeypatch) -> None:
    _set_live_provider(monkeypatch, "groq_whisper")
    requests = _install_mock_transport(
        monkeypatch,
        lambda _request: httpx.Response(200, json={"text": "My recorded words."}),
    )

    result = await transcription_gateway.transcribe(
        session_id="groq-transcription-test",
        audio_bytes=b"\x00\x01",
    )

    assert result["transcript"] == "My recorded words."
    assert result["confidence"] is None
    assert len(requests) == 1
    _assert_request_auth("groq_whisper", requests[0])


@pytest.mark.asyncio
@pytest.mark.parametrize(("provider", "credential_name"), (
    ("gemini", "GEMINI_API_KEY"),
    ("openai_compatible", "OPENAI_API_KEY"),
    ("openai_whisper", "OPENAI_API_KEY"),
    ("groq_whisper", "GROQ_API_KEY"),
))
async def test_missing_provider_credential_fails_before_http_request(
    monkeypatch,
    provider: str,
    credential_name: str,
) -> None:
    _set_live_provider(monkeypatch, provider, credential=None)
    requests = _install_mock_transport(
        monkeypatch,
        lambda _request: httpx.Response(200, json={}),
    )

    with pytest.raises(UpstreamServiceError) as error:
        await _call_provider(provider)

    assert credential_name in error.value.message_safe_for_user
    assert error.value.retryable is False
    assert error.value.status_code == 503
    assert requests == []


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", PROVIDERS)
@pytest.mark.parametrize(
    ("status_code", "message_fragment", "retryable"),
    (
        (401, "rejected its credentials", False),
        (429, "rate-limited or quota-limited", True),
    ),
)
async def test_provider_http_errors_have_safe_status_specific_messages(
    monkeypatch,
    provider: str,
    status_code: int,
    message_fragment: str,
    retryable: bool,
) -> None:
    _set_live_provider(monkeypatch, provider)
    requests = _install_mock_transport(
        monkeypatch,
        lambda _request: httpx.Response(status_code, json={"error": "mock provider error"}),
    )

    with pytest.raises(UpstreamServiceError) as error:
        await _call_provider(provider)

    assert len(requests) == 1
    assert error.value.details["upstream_status_code"] == status_code
    assert message_fragment in error.value.message_safe_for_user
    assert error.value.retryable is retryable


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", PROVIDERS)
async def test_provider_error_logs_and_exceptions_do_not_expose_credentials_or_body(
    monkeypatch,
    caplog: pytest.LogCaptureFixture,
    provider: str,
) -> None:
    _set_live_provider(monkeypatch, provider)
    requests = _install_mock_transport(
        monkeypatch,
        lambda _request: httpx.Response(
            401,
            text=f"mock upstream body contains {MOCK_CREDENTIAL}",
        ),
    )

    with caplog.at_level(logging.WARNING):
        with pytest.raises(UpstreamServiceError) as error:
            await _call_provider(provider)

    assert len(requests) == 1
    assert MOCK_CREDENTIAL not in caplog.text
    assert MOCK_CREDENTIAL not in str(error.value)
    assert MOCK_CREDENTIAL not in repr(error.value.details)
    assert "mock upstream body" not in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", PROVIDERS)
async def test_provider_timeouts_have_clear_retryable_error(monkeypatch, provider: str) -> None:
    _set_live_provider(monkeypatch, provider)

    def timeout_response(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("mock provider timeout", request=request)

    requests = _install_mock_transport(monkeypatch, timeout_response)

    with pytest.raises(UpstreamServiceError) as error:
        await _call_provider(provider)

    assert len(requests) == 1
    assert error.value.details["failure_kind"] == "timeout"
    assert "provider timed out" in error.value.message_safe_for_user
    assert error.value.retryable is True


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("provider", "malformed_payload"),
    (
        ("gemini", {"candidates": ["not-an-object"]}),
        ("openai_compatible", {"choices": [{"message": ["not-an-object"]}]}),
        ("openai_whisper", {"text": {"unexpected": "object"}}),
        ("groq_whisper", {"text": {"unexpected": "object"}}),
    ),
)
async def test_malformed_provider_responses_become_safe_domain_errors(
    monkeypatch,
    provider: str,
    malformed_payload: dict,
) -> None:
    _set_live_provider(monkeypatch, provider)
    requests = _install_mock_transport(
        monkeypatch,
        lambda _request: httpx.Response(200, json=malformed_payload),
    )

    with pytest.raises(UpstreamServiceError) as error:
        await _call_provider(provider)

    assert len(requests) == 1
    assert error.value.details["failure_kind"] == "malformed_response"
    assert "unsupported response" in error.value.message_safe_for_user


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", PROVIDERS)
async def test_non_json_provider_responses_become_safe_domain_errors(
    monkeypatch,
    provider: str,
) -> None:
    _set_live_provider(monkeypatch, provider)
    requests = _install_mock_transport(
        monkeypatch,
        lambda _request: httpx.Response(200, content=b"not-json"),
    )

    with pytest.raises(UpstreamServiceError) as error:
        await _call_provider(provider)

    assert len(requests) == 1
    assert error.value.details["failure_kind"] == "malformed_response"
    assert "unsupported response" in error.value.message_safe_for_user


def test_provider_key_is_not_logged_or_returned_in_api_errors(
    client: TestClient,
    monkeypatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _set_live_provider(monkeypatch, "openai_compatible")
    monkeypatch.setattr(settings, "STT_PROVIDER", "openai_whisper")
    requests = _install_mock_transport(
        monkeypatch,
        lambda _request: httpx.Response(
            401,
            text=f'{{"error":"rejected {MOCK_CREDENTIAL}"}}',
            headers={"Content-Type": "application/json"},
        ),
    )

    with caplog.at_level(logging.WARNING):
        response = client.post(
            "/api/v1/ai/chat",
            json={"message": "Explain a provider test topic without using local examples."},
        )

    assert response.status_code == 502
    assert response.json()["error"]["message_safe_for_user"] == (
        "The configured provider rejected its credentials. Check the API key and account permissions."
    )
    assert len(requests) == 1
    assert requests[0].headers["Authorization"] == f"Bearer {MOCK_CREDENTIAL}"
    assert MOCK_CREDENTIAL not in response.text
    assert MOCK_CREDENTIAL not in caplog.text


def test_startup_rejects_live_provider_without_required_key() -> None:
    missing_key = Settings(
        _env_file=None,
        DEMO_MODE=False,
        MOCK_MODE=None,
        LLM_PROVIDER="gemini",
        STT_PROVIDER="mock",
    )

    with pytest.raises(ConfigurationError, match="GEMINI_API_KEY is required"):
        validate_startup_config(missing_key)


def test_startup_rejects_live_whisper_without_openai_key() -> None:
    missing_key = Settings(
        _env_file=None,
        DEMO_MODE=False,
        MOCK_MODE=None,
        LLM_PROVIDER="gemini",
        GEMINI_API_KEY=MOCK_CREDENTIAL,
        STT_PROVIDER="openai_whisper",
        OPENAI_API_KEY=None,
    )

    with pytest.raises(ConfigurationError, match="OPENAI_API_KEY is required"):
        validate_startup_config(missing_key)


def test_startup_rejects_live_groq_whisper_without_groq_key() -> None:
    missing_key = Settings(
        _env_file=None,
        DEMO_MODE=False,
        MOCK_MODE=None,
        LLM_PROVIDER="gemini",
        GEMINI_API_KEY=MOCK_CREDENTIAL,
        STT_PROVIDER="groq_whisper",
        GROQ_API_KEY=None,
    )

    with pytest.raises(ConfigurationError, match="GROQ_API_KEY is required"):
        validate_startup_config(missing_key)
