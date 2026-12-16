"""Typed Error Envelope and Domain Exceptions.

Conforms to W5 specifications:
Fields: code, message_safe_for_user, retryable, correlation_id, details_redacted
Also includes message and request_id for API Spec contract compatibility.
"""

from typing import Any, Dict, Optional
from pydantic import BaseModel, ConfigDict, Field


SENSITIVE_KEYS = {
    "password", "secret", "token", "access_token", "api_key", "apikey",
    "authorization", "auth", "private_key", "cookie", "ssn", "credentials"
}


def redact_sensitive_data(data: Any) -> Any:
    """Recursively redacts sensitive values such as tokens, passwords, and keys."""
    if isinstance(data, dict):
        redacted = {}
        for k, v in data.items():
            if any(sensitive in k.lower() for sensitive in SENSITIVE_KEYS):
                redacted[k] = "[REDACTED]"
            else:
                redacted[k] = redact_sensitive_data(v)
        return redacted
    elif isinstance(data, list):
        return [redact_sensitive_data(item) for item in data]
    return data


class ErrorBody(BaseModel):
    """Inner error payload containing typed error metadata."""
    code: str = Field(..., description="Machine-readable error code")
    message: str = Field(..., description="Brief error description for API contract")
    message_safe_for_user: str = Field(..., description="Human-friendly message safe for end users")
    retryable: bool = Field(default=False, description="Whether the client can safely retry this operation")
    correlation_id: str = Field(..., description="Correlation ID tracking the end-to-end operation")
    request_id: Optional[str] = Field(default=None, description="Request ID tracking this specific HTTP request")
    details_redacted: Dict[str, Any] = Field(
        default_factory=dict,
        description="Sanitized non-sensitive contextual error details"
    )


class ErrorEnvelope(BaseModel):
    """Top-level typed error response envelope."""
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "error": {
                    "code": "INVALID_REQUEST",
                    "message": "The request payload failed schema validation.",
                    "message_safe_for_user": "The request contains invalid or missing fields. Please check input parameters.",
                    "retryable": False,
                    "correlation_id": "corr-abc123def456",
                    "request_id": "req-112233445566",
                    "details_redacted": {"field": "target_state"},
                }
            }
        }
    )
    error: ErrorBody


class AppException(Exception):
    """Base application exception for handled domain errors."""

    def __init__(
        self,
        message_safe_for_user: str,
        code: str = "INTERNAL_ERROR",
        status_code: int = 500,
        retryable: bool = False,
        details: Optional[Dict[str, Any]] = None,
    ):
        super().__init__(message_safe_for_user)
        self.message_safe_for_user = message_safe_for_user
        self.code = code
        self.status_code = status_code
        self.retryable = retryable
        self.details = redact_sensitive_data(details or {})


class NotFoundError(AppException):
    def __init__(self, message_safe_for_user: str, details: Optional[Dict[str, Any]] = None):
        super().__init__(
            message_safe_for_user=message_safe_for_user,
            code="RESOURCE_NOT_FOUND",
            status_code=404,
            retryable=False,
            details=details,
        )


class SessionNotFoundError(AppException):
    def __init__(self, session_id: str):
        super().__init__(
            message_safe_for_user=f"Session '{session_id}' not found.",
            code="SESSION_NOT_FOUND",
            status_code=404,
            retryable=False,
            details={"session_id": session_id},
        )


class InvalidStateTransitionError(AppException):
    def __init__(self, current_state: str, target_state: str, session_id: str):
        super().__init__(
            message_safe_for_user=f"Invalid session state transition from '{current_state}' to '{target_state}'.",
            code="INVALID_STATE_TRANSITION",
            status_code=400,
            retryable=False,
            details={
                "session_id": session_id,
                "current_state": current_state,
                "target_state": target_state,
            },
        )


class SessionExpiredError(AppException):
    def __init__(self, session_id: str):
        super().__init__(
            message_safe_for_user=f"Session '{session_id}' has expired.",
            code="SESSION_EXPIRED",
            status_code=410,
            retryable=False,
            details={"session_id": session_id},
        )


class BadRequestError(AppException):
    def __init__(self, message_safe_for_user: str, details: Optional[Dict[str, Any]] = None):
        super().__init__(
            message_safe_for_user=message_safe_for_user,
            code="INVALID_REQUEST",
            status_code=400,
            retryable=False,
            details=details,
        )


class ConflictError(AppException):
    def __init__(self, message_safe_for_user: str, details: Optional[Dict[str, Any]] = None):
        super().__init__(
            message_safe_for_user=message_safe_for_user,
            code="STALE_APPROVAL_DECISION",
            status_code=409,
            retryable=False,
            details=details,
        )


class PayloadTooLargeError(AppException):
    """Raised when incoming request payload exceeds configured byte limit."""
    def __init__(self, max_bytes: int, received_bytes: int):
        super().__init__(
            message_safe_for_user=f"Request payload of {received_bytes} bytes exceeds the maximum allowed limit of {max_bytes} bytes.",
            code="PAYLOAD_TOO_LARGE",
            status_code=413,
            retryable=False,
            details={
                "max_allowed_bytes": max_bytes,
                "received_bytes": received_bytes,
            },
        )


class ForbiddenError(AppException):
    """Raised when request violates local authorization boundary."""
    def __init__(self, message_safe_for_user: str = "Access denied by local authorization boundary.", details: Optional[Dict[str, Any]] = None):
        super().__init__(
            message_safe_for_user=message_safe_for_user,
            code="LOCAL_AUTH_FORBIDDEN",
            status_code=403,
            retryable=False,
            details=details or {},
        )


class RateLimitExceededError(AppException):
    """Raised when request rate exceeds configured limit."""
    def __init__(self, limit: int, retry_after: int = 60):
        super().__init__(
            message_safe_for_user=f"Rate limit of {limit} requests per minute exceeded. Please retry after {retry_after} seconds.",
            code="RATE_LIMIT_EXCEEDED",
            status_code=429,
            retryable=True,
            details={
                "limit_per_minute": limit,
                "retry_after_seconds": retry_after,
            },
        )


class UpstreamServiceError(AppException):
    """Raised when a configured external provider cannot complete a request."""

    def __init__(
        self,
        provider: str,
        status_code: Optional[int] = None,
        failure_kind: Optional[str] = None,
    ):
        details = {"provider": provider}
        if status_code is not None:
            details["upstream_status_code"] = status_code
        if failure_kind is not None:
            details["failure_kind"] = failure_kind

        if failure_kind == "missing_credentials":
            credential_names = {
                "gemini": "GEMINI_API_KEY (or legacy AI_API_KEY)",
                "openai_compatible": (
                    "OPENAI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY "
                    "(or legacy AI_API_KEY)"
                ),
                "openai_whisper": "OPENAI_API_KEY (or legacy AI_API_KEY)",
                "groq_whisper": "GROQ_API_KEY",
            }
            safe_message = (
                "No credential is configured for the selected provider. Set "
                f"{credential_names.get(provider, 'the provider API key')}, or use mock mode."
            )
            application_status = 503
            retryable = False
        elif status_code == 401:
            safe_message = (
                "The configured provider rejected its credentials. Check the API key and "
                "account permissions."
            )
            application_status = 502
            retryable = False
        elif status_code == 429:
            safe_message = (
                "The configured provider is rate-limited or quota-limited. Check the account "
                "quota and retry later."
            )
            application_status = 502
            retryable = True
        elif failure_kind == "timeout":
            safe_message = "The configured provider timed out. Please retry."
            application_status = 502
            retryable = True
        elif failure_kind == "malformed_response":
            safe_message = (
                "The configured provider returned an unsupported response. Check the selected "
                "model and provider settings."
            )
            application_status = 502
            retryable = False
        else:
            safe_message = "The configured service could not complete the request. Please retry."
            application_status = 502
            retryable = True

        super().__init__(
            message_safe_for_user=safe_message,
            code="UPSTREAM_SERVICE_UNAVAILABLE",
            status_code=application_status,
            retryable=retryable,
            details=details,
        )
