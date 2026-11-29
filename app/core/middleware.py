"""Request, Correlation-ID, and Payload Limit Middleware."""

import time
import uuid
from typing import Callable
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response, JSONResponse

from app.config import settings
from app.core.errors import ErrorEnvelope, ErrorBody, redact_sensitive_data
from app.core.logging import request_id_ctx, correlation_id_ctx, logger


HEADER_REQUEST_ID = "X-Request-ID"
HEADER_CORRELATION_ID = "X-Correlation-ID"
HEADER_RESPONSE_TIME = "X-Response-Time-Ms"


class CorrelationMiddleware(BaseHTTPMiddleware):
    """Middleware that assigns or propagates Request-ID and Correlation-ID,
    and enforces maximum payload limits on incoming requests.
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

        # Enforce payload size limit (Week 2 requirement)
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
