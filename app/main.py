"""Main FastAPI Application Entrypoint."""

from contextlib import asynccontextmanager
from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.config import settings, validate_startup_config
from app.core.errors import (
    AppException,
    ErrorEnvelope,
    ErrorBody,
    redact_sensitive_data,
)
from app.core.logging import setup_logging, logger
from app.core.middleware import (
    CorrelationMiddleware,
    HEADER_REQUEST_ID,
    HEADER_CORRELATION_ID,
)
from app.routes.health import router as health_router
from app.routes.sessions import router as session_router
from app.routes.web import router as web_router
from app.routes.mock_gateway import router as mock_gateway_router
from app.routes.pipeline import router as pipeline_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application startup and shutdown hooks."""
    setup_logging(settings.LOG_LEVEL, settings.LOG_FORMAT)
    # Startup configuration validation (Week 2 requirement)
    validate_startup_config(settings)
    logger.info(
        f"Starting {settings.APP_NAME} v{settings.APP_VERSION} "
        f"[Environment: {settings.ENVIRONMENT}, DemoMode: {settings.demo_mode}, "
        f"MaxPayload: {settings.MAX_PAYLOAD_SIZE_BYTES}B]"
    )
    yield
    logger.info("Shutting down AI Voice Co-Pilot Backend.")


def create_app() -> FastAPI:
    """FastAPI Application Factory."""
    app = FastAPI(
        title=settings.APP_NAME,
        version=settings.APP_VERSION,
        description="Release backend hub for Academia AI Voice Co-Pilot (W5 Weeks 1-4)",
        docs_url="/docs",
        redoc_url="/redoc",
        openapi_url="/openapi.json",
        lifespan=lifespan,
    )

    # 1. CORS Middleware
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.ALLOWED_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # 2. Correlation, Request ID and Payload Limit Middleware
    app.add_middleware(CorrelationMiddleware)

    # -------------------------------------------------------------
    # Typed Error Handlers (Ensuring strict typed error envelopes)
    # -------------------------------------------------------------

    def _build_error_response(
        req: Request,
        status_code: int,
        code: str,
        message: str,
        safe_message: str,
        retryable: bool = False,
        details: dict = None,
    ) -> JSONResponse:
        req_id = getattr(req.state, "request_id", "req-unknown")
        corr_id = getattr(req.state, "correlation_id", "corr-unknown")

        envelope = ErrorEnvelope(
            error=ErrorBody(
                code=code,
                message=message,
                message_safe_for_user=safe_message,
                retryable=retryable,
                correlation_id=corr_id,
                request_id=req_id,
                details_redacted=redact_sensitive_data(details or {}),
            )
        )

        return JSONResponse(
            status_code=status_code,
            content=envelope.model_dump(),
            headers={
                HEADER_REQUEST_ID: req_id,
                HEADER_CORRELATION_ID: corr_id,
            },
        )

    @app.exception_handler(AppException)
    async def app_exception_handler(request: Request, exc: AppException):
        logger.warning(f"Domain exception: {exc.code} - {exc.message_safe_for_user}")
        return _build_error_response(
            req=request,
            status_code=exc.status_code,
            code=exc.code,
            message=exc.message_safe_for_user,
            safe_message=exc.message_safe_for_user,
            retryable=exc.retryable,
            details=exc.details,
        )

    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(request: Request, exc: RequestValidationError):
        logger.warning(f"Request validation error: {exc.errors()}")
        safe_details = {
            "validation_errors": [
                {
                    "loc": [str(loc_item) for loc_item in err.get("loc", [])],
                    "msg": err.get("msg", "Invalid parameter"),
                    "type": err.get("type", "value_error"),
                }
                for err in exc.errors()
            ]
        }
        return _build_error_response(
            req=request,
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            code="VALIDATION_ERROR",
            message="The request payload failed schema validation.",
            safe_message="The request contains invalid or missing fields. Please check input parameters.",
            retryable=False,
            details=safe_details,
        )

    @app.exception_handler(StarletteHTTPException)
    async def http_exception_handler(request: Request, exc: StarletteHTTPException):
        code_map = {
            404: "RESOURCE_NOT_FOUND",
            405: "METHOD_NOT_ALLOWED",
            401: "UNAUTHORIZED",
            403: "FORBIDDEN",
            413: "PAYLOAD_TOO_LARGE",
        }
        code = code_map.get(exc.status_code, "HTTP_ERROR")
        safe_msg = exc.detail if isinstance(exc.detail, str) else "HTTP request error occurred."
        return _build_error_response(
            req=request,
            status_code=exc.status_code,
            code=code,
            message=safe_msg,
            safe_message=safe_msg,
            retryable=exc.status_code in {502, 503, 504},
            details={"status_code": exc.status_code},
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception):
        logger.error(f"Unhandled server exception: {exc}", exc_info=True)
        return _build_error_response(
            req=request,
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            code="INTERNAL_SERVER_ERROR",
            message="An unexpected server error occurred.",
            safe_message="An unexpected internal error occurred. Please retry shortly.",
            retryable=True,
            details={"error_type": exc.__class__.__name__},
        )

    # 3. Register Routers
    app.include_router(web_router)
    app.include_router(health_router)
    app.include_router(session_router)
    app.include_router(mock_gateway_router)
    app.include_router(pipeline_router)

    return app


app = create_app()
