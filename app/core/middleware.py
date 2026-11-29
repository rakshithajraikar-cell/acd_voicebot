"""Request and Correlation-ID Middleware."""

import time
import uuid
from typing import Callable
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from app.core.logging import request_id_ctx, correlation_id_ctx, logger


HEADER_REQUEST_ID = "X-Request-ID"
HEADER_CORRELATION_ID = "X-Correlation-ID"
HEADER_RESPONSE_TIME = "X-Response-Time-Ms"


class CorrelationMiddleware(BaseHTTPMiddleware):
    """Middleware that assigns or propagates Request-ID and Correlation-ID.

    Every request will have:
    - request_id: Unique to this individual HTTP call.
    - correlation_id: Carried across microservice/workflow boundaries. If not supplied,
      it defaults to a newly generated ID.
    Both IDs are set on request.state, injected into logging context, and returned
    in response headers.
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
        logger.info(f"Incoming {request.method} {request.url.path}")

        try:
            response = await call_next(request)
        finally:
            elapsed_ms = (time.perf_counter() - start_time) * 1000.0
            # Reset contextvars
            request_id_ctx.reset(token_req)
            correlation_id_ctx.reset(token_corr)

        # Inject headers into outgoing response
        response.headers[HEADER_REQUEST_ID] = request_id
        response.headers[HEADER_CORRELATION_ID] = correlation_id
        response.headers[HEADER_RESPONSE_TIME] = f"{elapsed_ms:.2f}"

        return response
