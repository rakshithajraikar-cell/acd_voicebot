"""Request, Correlation-ID, Payload Limit, Local Auth, and Rate Limit Middleware."""

import time
import uuid
from typing import Callable, Set
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response, JSONResponse

from app.config import settings
from app.core.errors import ErrorEnvelope, ErrorBody, redact_sensitive_data
from app.core.logging import request_id_ctx, correlation_id_ctx, logger
from app.core.security import local_auth_boundary, rate_limiter


HEADER_REQUEST_ID = "X-Request-ID"
HEADER_CORRELATION_ID = "X-Correlation-ID"
HEADER_RESPONSE_TIME = "X-Response-Time-Ms"

# Endpoints exempt from local auth restrictions and strict rate limiting (docs, health probes, UI)
EXEMPT_PATHS: Set[str] = {
    "/",
    "/favicon.ico",
    "/dashboard",
    "/docs",
    "/redoc",
    "/openapi.json",
    "/health",
    "/ready",
    "/api/v1/health",
    "/api/v1/ready",
    "/api/v1/health/aggregate",
}


class CorrelationMiddleware(BaseHTTPMiddleware):
    """Middleware that:
    1. Assigns or propagates Request-ID and Correlation-ID.
    2. Enforces the Local Authorization Boundary for non-local requests.
    3. Enforces Sliding-Window Rate Limiting.
    4. Enforces Maximum Payload Limits.
    5. Injects performance tracking headers.
    """

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        # Extract or generate Request-ID
        request_id = request.headers.get(HEADER_REQUEST_ID)
        if not request_id:
            request_id = f"req-{uuid.uuid4().hex[:12]}"

        # Extract or generate Correlation-ID
        correlation_id = request.headers.get(HEADER_CORRELATION_ID)
        if not correlation_id:
            correlation_id = f"corr-{uuid.uuid4().hex[:12]}"

        # Bind to request state
        request.state.request_id = request_id
        request.state.correlation_id = correlation_id

        # Bind to contextvars for logging
        token_req = request_id_ctx.set(request_id)
        token_corr = correlation_id_ctx.set(correlation_id)

        start_time = time.perf_counter()
        path = request.url.path

        is_exempt = (
            path in EXEMPT_PATHS
            or path.startswith("/docs")
            or path.startswith("/static")
        )

        # 1. Local Authorization Boundary Check (Week 3)
        if not is_exempt:
            is_authorized, auth_reason = local_auth_boundary.is_authorized(request)
            if not is_authorized:
                logger.warning(
                    f"Local authorization violation on {path}: {auth_reason} (corr={correlation_id})"
                )
                error_resp = ErrorEnvelope(
                    error=ErrorBody(
                        code="LOCAL_AUTH_FORBIDDEN",
                        message="Request rejected by local authorization boundary.",
                        message_safe_for_user="Access forbidden: This backend only accepts local desktop origins or valid local authorization tokens.",
                        retryable=False,
                        correlation_id=correlation_id,
                        request_id=request_id,
                        details_redacted={
                            "reason": auth_reason,
                            "allowed_hosts": settings.ALLOWED_LOCAL_HOSTS,
                        },
                    )
                )
                request_id_ctx.reset(token_req)
                correlation_id_ctx.reset(token_corr)
                return JSONResponse(
                    status_code=403,
                    content=error_resp.model_dump(),
                    headers={
                        HEADER_REQUEST_ID: request_id,
                        HEADER_CORRELATION_ID: correlation_id,
                        HEADER_RESPONSE_TIME: "0.00",
                    },
                )

        # 2. Sliding-Window Rate Limiter Check (Week 3)
        if not is_exempt:
            client_ip = local_auth_boundary.get_client_ip(request)
            allowed, retry_after = rate_limiter.is_allowed(client_ip)
            if not allowed:
                logger.warning(
                    f"Rate limit exceeded for client {client_ip} on {path} (corr={correlation_id})"
                )
                error_resp = ErrorEnvelope(
                    error=ErrorBody(
                        code="RATE_LIMIT_EXCEEDED",
                        message=f"Rate limit of {settings.RATE_LIMIT_PER_MINUTE} requests/minute exceeded.",
                        message_safe_for_user=f"Rate limit exceeded. Please retry after {retry_after} seconds.",
                        retryable=True,
                        correlation_id=correlation_id,
                        request_id=request_id,
                        details_redacted={
                            "limit_per_minute": settings.RATE_LIMIT_PER_MINUTE,
                            "retry_after_seconds": retry_after,
                        },
                    )
                )
                request_id_ctx.reset(token_req)
                correlation_id_ctx.reset(token_corr)
                return JSONResponse(
                    status_code=429,
                    content=error_resp.model_dump(),
                    headers={
                        HEADER_REQUEST_ID: request_id,
                        HEADER_CORRELATION_ID: correlation_id,
                        HEADER_RESPONSE_TIME: "0.00",
                        "Retry-After": str(retry_after),
                    },
                )

        # 3. Payload size limit check (Week 2 requirement)
        content_length_str = request.headers.get("Content-Length")
        if content_length_str:
            try:
                content_length = int(content_length_str)
                if content_length > settings.MAX_PAYLOAD_SIZE_BYTES:
                    logger.warning(
                        f"Payload size {content_length} bytes exceeds limit of {settings.MAX_PAYLOAD_SIZE_BYTES} bytes."
                    )
                    error_resp = ErrorEnvelope(
                        error=ErrorBody(
                            code="PAYLOAD_TOO_LARGE",
                            message=f"Payload size exceeds limit of {settings.MAX_PAYLOAD_SIZE_BYTES} bytes.",
                            message_safe_for_user=f"Request payload of {content_length} bytes exceeds the allowed limit of {settings.MAX_PAYLOAD_SIZE_BYTES} bytes.",
                            retryable=False,
                            correlation_id=correlation_id,
                            request_id=request_id,
                            details_redacted={
                                "max_allowed_bytes": settings.MAX_PAYLOAD_SIZE_BYTES,
                                "received_bytes": content_length,
                            },
                        )
                    )
                    request_id_ctx.reset(token_req)
                    correlation_id_ctx.reset(token_corr)
                    return JSONResponse(
                        status_code=413,
                        content=error_resp.model_dump(),
                        headers={
                            HEADER_REQUEST_ID: request_id,
                            HEADER_CORRELATION_ID: correlation_id,
                            HEADER_RESPONSE_TIME: "0.00",
                        },
                    )
            except ValueError:
                pass

        logger.info(f"Incoming {request.method} {request.url.path}")

        try:
            response = await call_next(request)
        finally:
            elapsed_ms = (time.perf_counter() - start_time) * 1000.0
            request_id_ctx.reset(token_req)
            correlation_id_ctx.reset(token_corr)

        # Inject headers into outgoing response
        response.headers[HEADER_REQUEST_ID] = request_id
        response.headers[HEADER_CORRELATION_ID] = correlation_id
        response.headers[HEADER_RESPONSE_TIME] = f"{elapsed_ms:.2f}"

        return response
