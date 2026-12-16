"""Health and Readiness Response Models with OpenAPI Examples."""

from datetime import datetime, timezone
from typing import Dict, Any
from pydantic import BaseModel, ConfigDict, Field


class HealthResponse(BaseModel):
    """Health check response schema."""
    model_config = ConfigDict(
        json_schema_extra={
            "example": {
                "status": "ok",
                "service": "voice-copilot-backend",
                "version": "1.0.0",
                "environment": "development",
                "mock_mode": True,
                "timestamp": "2026-12-01T10:00:00Z",
            }
        }
    )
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
    model_config = ConfigDict(
        json_schema_extra={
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
    )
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
