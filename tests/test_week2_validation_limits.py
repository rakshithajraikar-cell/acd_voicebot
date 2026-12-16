"""Tests for Week 2 Request Validation, Payload Limits, Config Checks & Logging."""

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, validate_startup_config, ConfigurationError
from app.core.logging import sanitize_log_message, StructuredJsonFormatter
import logging


def test_payload_limit_enforcement(client: TestClient):
    """Oversized request is rejected with 413 and typed error envelope containing correlation ID."""
    corr_id = "corr-payload-limit-test-123"
    oversized_data = "X" * 1050000  # > 1 MB (1048576 B)

    res = client.post(
        "/api/v1/sessions",
        headers={
            "X-Correlation-ID": corr_id,
            "Content-Length": str(len(oversized_data)),
        },
        content=oversized_data,
    )
    assert res.status_code == 413
    data = res.json()
    assert "error" in data
    err = data["error"]
    assert err["code"] == "PAYLOAD_TOO_LARGE"
    assert err["correlation_id"] == corr_id
    assert "max_allowed_bytes" in err["details_redacted"]
    assert res.headers["X-Correlation-ID"] == corr_id


def test_malformed_request_validation(client: TestClient):
    """Malformed request payload is rejected with 422 and correlation ID."""
    corr_id = "corr-malformed-test-456"
    res = client.post(
        "/api/v1/sessions",
        headers={
            "X-Correlation-ID": corr_id,
            "Content-Type": "application/json",
        },
        content="{ malformed_json: true, invalid }",
    )
    assert res.status_code in {400, 422}
    data = res.json()
    assert "error" in data
    assert data["error"]["correlation_id"] == corr_id


def test_startup_config_validation_success():
    """Default configuration validation passes cleanly with safe mock default."""
    cfg = Settings(_env_file=None, MOCK_MODE=True)
    # Must not raise ConfigurationError
    validate_startup_config(cfg)
    assert cfg.MOCK_MODE is True


def test_startup_config_validation_failure_on_missing_api_key():
    """When MOCK_MODE is False and all provider credentials are missing, startup fails clearly."""
    cfg = Settings(_env_file=None, MOCK_MODE=False, AI_API_KEY=None)
    with pytest.raises(ConfigurationError) as exc_info:
        validate_startup_config(cfg)
    assert "Startup Configuration Invalid" in str(exc_info.value)
    assert "MOCK_MODE is disabled, but no provider API credential was provided" in str(exc_info.value)


def test_desktop_live_only_rejects_demo_and_mock_transcription():
    demo = Settings(_env_file=None, VOICEBOT_LIVE_ONLY=True, DEMO_MODE=True)
    with pytest.raises(ConfigurationError, match="requires DEMO_MODE=false"):
        validate_startup_config(demo)

    mock_stt = Settings(
        _env_file=None,
        VOICEBOT_LIVE_ONLY=True,
        DEMO_MODE=False,
        MOCK_MODE=False,
        LLM_PROVIDER="openai_compatible",
        OPENROUTER_API_KEY="test-only",
        LLM_BASE_URL="https://openrouter.ai/api/v1",
        STT_PROVIDER="mock",
    )
    with pytest.raises(ConfigurationError, match="requires live LLM and transcription providers"):
        validate_startup_config(mock_stt)


def test_startup_config_validation_invalid_port():
    """Pydantic validation catches out-of-range port."""
    with pytest.raises(ValueError):
        Settings(PORT=99999)


def test_sensitive_log_message_sanitization():
    """Logs mask sensitive payloads, API keys, passwords, and tokens."""
    raw_log = "User authorization: Bearer sk-ant-api03-abcdef123456789 with password=MySecretPassword123"
    sanitized = sanitize_log_message(raw_log)

    assert "MySecretPassword123" not in sanitized
    assert "sk-ant-api03-abcdef123456789" not in sanitized
    assert "[REDACTED]" in sanitized


def test_structured_json_formatter():
    """StructuredJsonFormatter outputs valid JSON carrying correlation_id and request_id."""
    formatter = StructuredJsonFormatter()
    record = logging.LogRecord(
        name="test_logger",
        level=logging.INFO,
        pathname=__file__,
        lineno=10,
        msg="Sample structured log event",
        args=(),
        exc_info=None,
    )
    record.request_id = "req-test-11"
    record.correlation_id = "corr-test-22"

    json_str = formatter.format(record)
    assert '"request_id": "req-test-11"' in json_str
    assert '"correlation_id": "corr-test-22"' in json_str
    assert '"level": "INFO"' in json_str
    assert '"message": "Sample structured log event"' in json_str
