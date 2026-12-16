"""Health, Readiness, and Aggregated Module Health Probes."""

from fastapi import APIRouter, Query, Response, status
from app.config import settings
from app.core.errors import ErrorEnvelope
from app.models.health import HealthResponse, ReadinessResponse
from app.repositories.session_repo import session_repository
from app.gateways import (
    audio_gateway,
    transcription_gateway,
    reasoning_gateway,
    workflow_gateway,
)
from app.core.security import rate_limiter

router = APIRouter(tags=["Health & Probes"])

HEALTH_RESPONSES = {
    200: {
        "description": "Service is alive and healthy",
        "content": {
            "application/json": {
                "example": {
                    "status": "ok",
                    "service": "voice-copilot-backend",
                    "version": "1.0.0",
                    "environment": "development",
                    "mock_mode": True,
                    "timestamp": "2026-12-01T10:00:00Z",
                }
            }
        },
    }
}

READINESS_RESPONSES = {
    200: {
        "description": "Service and all module gateways are ready",
        "content": {
            "application/json": {
                "example": {
                    "ready": True,
                    "status": "ready",
                    "checks": {
                        "session_repository": "ok",
                        "mock_engine": "active",
                        "audio_gateway": {"status": "healthy", "module": "audio", "ready": True},
                        "transcription_gateway": {"status": "healthy", "module": "transcription", "ready": True},
                        "reasoning_gateway": {"status": "healthy", "module": "reasoning", "ready": True},
                        "workflow_gateway": {"status": "healthy", "module": "workflow", "ready": True},
                        "configuration": "valid",
                    },
                    "timestamp": "2026-12-01T10:00:00Z",
                }
            }
        },
    },
    503: {
        "description": "Service or a dependent module is not ready",
        "model": ReadinessResponse,
        "content": {
            "application/json": {
                "example": {
                    "ready": False,
                    "status": "unready",
                    "checks": {
                        "session_repository": "simulated_failure",
                        "mock_engine": "unavailable",
                    },
                    "timestamp": "2026-12-01T10:00:00Z",
                }
            }
        },
    },
}


@router.get(
    "/health",
    response_model=HealthResponse,
    summary="Liveness Health Check",
    description="Indicates whether the application process is alive and responding.",
    responses=HEALTH_RESPONSES,
)
@router.get(
    "/api/v1/health",
    response_model=HealthResponse,
    include_in_schema=False,
)
async def health_check() -> HealthResponse:
    return HealthResponse(
        status="ok",
        service="voice-copilot-backend",
        version=settings.APP_VERSION,
        environment=settings.ENVIRONMENT,
        mock_mode=settings.demo_mode,
    )


@router.get(
    "/ready",
    response_model=ReadinessResponse,
    summary="Readiness Probe with Aggregated Subsystem Checks",
    description="Indicates whether the service, in-memory repository, and all 4 module gateways are ready.",
    responses=READINESS_RESPONSES,
)
@router.get(
    "/api/v1/ready",
    response_model=ReadinessResponse,
    include_in_schema=False,
)
@router.get(
    "/api/v1/health/aggregate",
    response_model=ReadinessResponse,
    summary="Aggregated Module Health",
    description="Aggregates the health status of audio, transcription, reasoning, and workflow gateways.",
    responses=READINESS_RESPONSES,
)
async def readiness_check(
    response: Response,
    simulate_fail: bool = Query(
        False, description="For testing: simulates an unready state"
    ),
) -> ReadinessResponse:
    if simulate_fail:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return ReadinessResponse(
            ready=False,
            status="unready",
            checks={
                "session_repository": "simulated_failure",
                "mock_engine": "unavailable",
                "audio_gateway": "simulated_failure",
                "transcription_gateway": "simulated_failure",
                "reasoning_gateway": "simulated_failure",
                "workflow_gateway": "simulated_failure",
            },
        )

    # 1. Repository status
    repo_stats = await session_repository.get_stats()

    # 2. Gateways health
    audio_status = await audio_gateway.health_check()
    transcription_status = await transcription_gateway.health_check()
    reasoning_status = await reasoning_gateway.health_check()
    workflow_status = await workflow_gateway.health_check()

    # 3. Security layers
    rate_stats = rate_limiter.get_stats()
    auth_status = {
        "status": "enforced" if settings.LOCAL_AUTH_ENABLED else "disabled",
        "allowed_hosts": settings.ALLOWED_LOCAL_HOSTS,
    }

    all_ready = (
        audio_status.get("ready", False)
        and transcription_status.get("ready", False)
        and reasoning_status.get("ready", False)
        and workflow_status.get("ready", False)
    )

    if not all_ready:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return ReadinessResponse(
            ready=False,
            status="degraded",
            checks={
                "audio_gateway": audio_status,
                "transcription_gateway": transcription_status,
                "reasoning_gateway": reasoning_status,
                "workflow_gateway": workflow_status,
                "session_repository": repo_stats,
            },
        )

    return ReadinessResponse(
        ready=True,
        status="ready",
        checks={
            "session_repository": "ok",
            "mock_engine": "active" if settings.demo_mode else "disabled",
            "audio_gateway": audio_status,
            "transcription_gateway": transcription_status,
            "reasoning_gateway": reasoning_status,
            "workflow_gateway": workflow_status,
            "rate_limiter": rate_stats,
            "local_auth_boundary": auth_status,
            "repository_stats": repo_stats,
            "configuration": "valid",
        },
    )
