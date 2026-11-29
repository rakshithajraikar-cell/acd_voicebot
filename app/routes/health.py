"""Health and Readiness Probes."""

from fastapi import APIRouter, Query, Response, status
from app.config import settings
from app.models.health import HealthResponse, ReadinessResponse
from app.repositories.session_repo import session_repository

router = APIRouter(tags=["Health & Probes"])


@router.get(
    "/health",
    response_model=HealthResponse,
    summary="Liveness Health Check",
    description="Indicates whether the application process is alive and responding.",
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
        mock_mode=settings.MOCK_MODE,
    )


@router.get(
    "/ready",
    response_model=ReadinessResponse,
    summary="Readiness Check",
    description="Indicates whether the service and dependencies (in-memory repo, mock engine) are ready to accept requests.",
)
@router.get(
    "/api/v1/ready",
    response_model=ReadinessResponse,
    include_in_schema=False,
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
            },
        )

    stats = await session_repository.get_stats()
    return ReadinessResponse(
        ready=True,
        status="ready",
        checks={
            "session_repository": "ok",
            "mock_engine": "active" if settings.MOCK_MODE else "disabled",
            "repository_stats": stats,
            "configuration": "valid",
        },
    )
