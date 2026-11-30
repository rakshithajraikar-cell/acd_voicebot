"""Health and Readiness Response Models."""

from datetime import datetime, timezone
from typing import Dict, Any
from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    """Health check response schema."""
    status: str = Field(default="ok", description="Overall service status ('ok' or 'degraded')")
    service: str = Field(default="voice-copilot-backend", description="Service identifier")
    version: str = Field(..., description="Application version")
    environment: str = Field(..., description="Active runtime environment")
    mock_mode: bool = Field(..., description="Whether mock mode is active")
    timestamp: datetime = Field(
        default_factory=lambda: datetime.now(timezone.utc),
        description="Current server time (UTC)"
    )


class ReadinessResponse(BaseModel):
    """Readiness check response schema."""
    ready: bool = Field(..., description="Whether the service is ready to accept traffic")
    status: str = Field(default="ready", description="Status indicator")
    checks: Dict[str, Any] = Field(
        default_factory=dict,
        description="Individual dependency and component status checks"
    )
    timestamp: datetime = Field(
        default_factory=lambda: datetime.now(timezone.utc),
        description="Current server time (UTC)"
    )
