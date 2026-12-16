"""Tests for Typed Error Envelope and Information Redaction."""

from fastapi.testclient import TestClient
from app.core.errors import redact_sensitive_data


def test_typed_error_envelope_structure(client: TestClient):
    """Verifies that errors strictly adhere to the typed error envelope schema."""
    custom_corr = "corr-test-envelope-99"
    res = client.get(
        "/api/v1/sessions/session-does-not-exist",
        headers={"X-Correlation-ID": custom_corr},
    )
    assert res.status_code == 404
    data = res.json()

    assert "error" in data
    err = data["error"]

    # Verify all 5 required fields in W5 specification
    assert "code" in err
    assert "message_safe_for_user" in err
    assert "retryable" in err
    assert "correlation_id" in err
    assert "details_redacted" in err

    # Field specific assertions
    assert err["code"] == "SESSION_NOT_FOUND"
    assert err["retryable"] is False
    assert err["correlation_id"] == custom_corr
    assert isinstance(err["details_redacted"], dict)


def test_validation_error_typed_envelope(client: TestClient):
    """Invalid payload schema returns 422 with typed error envelope."""
    # Sending invalid data type for ttl_seconds
    res = client.post(
        "/api/v1/sessions",
        json={"ttl_seconds": "not-a-number"},
    )
    assert res.status_code == 422
    data = res.json()
    assert "error" in data
    err = data["error"]
    assert err["code"] == "VALIDATION_ERROR"
    assert err["retryable"] is False
    assert "validation_errors" in err["details_redacted"]


def test_redact_sensitive_data_helper():
    """Confirms passwords, tokens, and secrets are redacted."""
    raw_payload = {
        "user": "alice",
        "password": "super-secret-password-123",
        "api_key": "sk-1234567890abcdef",
        "access_token": "bearer-token-val",
        "nested": {
            "auth_token": "secret-nested",
            "normal_field": "visible",
        },
    }

    redacted = redact_sensitive_data(raw_payload)

    assert redacted["user"] == "alice"
    assert redacted["password"] == "[REDACTED]"
    assert redacted["api_key"] == "[REDACTED]"
    assert redacted["access_token"] == "[REDACTED]"
    assert redacted["nested"]["auth_token"] == "[REDACTED]"
    assert redacted["nested"]["normal_field"] == "visible"


def test_404_not_found_envelope(client: TestClient):
    """Calling an unknown route returns typed envelope with RESOURCE_NOT_FOUND."""
    res = client.get("/api/v1/unknown-endpoint")
    assert res.status_code == 404
    err = res.json()["error"]
    assert err["code"] == "RESOURCE_NOT_FOUND"
    assert err["retryable"] is False
