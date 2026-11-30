"""Application Configuration with Startup Validation and Safe Mock Defaults."""

from typing import List, Optional
from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class ConfigurationError(Exception):
    """Raised when startup configuration fails validation."""
    pass


class Settings(BaseSettings):
    """Global configuration settings for the backend application."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore"
    )

    APP_NAME: str = "Academia AI Voice Co-Pilot Backend"
    APP_VERSION: str = "1.0.0"
    ENVIRONMENT: str = Field(default="development", description="Runtime environment")
    MOCK_MODE: bool = Field(
        default=True,
        description="Safe default: runs without paid third-party API keys or credentials"
    )
    AI_API_KEY: Optional[str] = Field(
        default=None,
        description="Optional API key for live external AI services when MOCK_MODE is disabled"
    )
    DEBUG: bool = False
    HOST: str = "0.0.0.0"
    PORT: int = Field(default=8000, description="Server port")
    LOG_LEVEL: str = Field(default="INFO", description="Logging severity level")
    LOG_FORMAT: str = Field(default="text", description="Log format: 'text' or 'json'")

    # Session defaults
    SESSION_TTL_SECONDS: int = Field(default=3600, description="Default session TTL in seconds")
    SESSION_CLEANUP_INTERVAL_SECONDS: int = 300

    # Payload limits (Week 2 requirement)
    MAX_PAYLOAD_SIZE_BYTES: int = Field(
        default=1048576,  # 1 MB default
        description="Maximum allowed request payload size in bytes"
    )

    # Week 3: Local Authorization Boundary & Rate Limiting
    RATE_LIMIT_PER_MINUTE: int = Field(
        default=120,
        description="Maximum requests permitted per minute per client"
    )
    LOCAL_AUTH_ENABLED: bool = Field(
        default=True,
        description="Whether to enforce the local desktop authorization boundary"
    )
    LOCAL_AUTH_TOKEN: Optional[str] = Field(
        default=None,
        description="Optional shared token for local API authorization"
    )
    ALLOWED_LOCAL_HOSTS: List[str] = ["127.0.0.1", "localhost", "::1", "testclient"]

    # CORS
    ALLOWED_ORIGINS: List[str] = ["*"]

    @field_validator("RATE_LIMIT_PER_MINUTE")
    @classmethod
    def validate_rate_limit(cls, v: int) -> int:
        if v < 1:
            raise ValueError(f"RATE_LIMIT_PER_MINUTE must be >= 1, got {v}")
        return v

    @field_validator("PORT")
    @classmethod
    def validate_port(cls, v: int) -> int:
        if not (1 <= v <= 65535):
            raise ValueError(f"PORT must be between 1 and 65535, got {v}")
        return v

    @field_validator("SESSION_TTL_SECONDS")
    @classmethod
    def validate_ttl(cls, v: int) -> int:
        if v < 5 or v > 86400:
            raise ValueError(f"SESSION_TTL_SECONDS must be between 5 and 86400 seconds, got {v}")
        return v

    @field_validator("MAX_PAYLOAD_SIZE_BYTES")
    @classmethod
    def validate_max_payload(cls, v: int) -> int:
        if v < 1024:
            raise ValueError(f"MAX_PAYLOAD_SIZE_BYTES must be at least 1024 bytes (1 KB), got {v}")
        return v

    @field_validator("ENVIRONMENT")
    @classmethod
    def validate_environment(cls, v: str) -> str:
        valid_envs = {"development", "staging", "production", "test"}
        if v.lower() not in valid_envs:
            raise ValueError(f"ENVIRONMENT must be one of {valid_envs}, got '{v}'")
        return v.lower()

    @field_validator("LOG_LEVEL")
    @classmethod
    def validate_log_level(cls, v: str) -> str:
        valid_levels = {"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"}
        if v.upper() not in valid_levels:
            raise ValueError(f"LOG_LEVEL must be one of {valid_levels}, got '{v}'")
        return v.upper()

    @field_validator("LOG_FORMAT")
    @classmethod
    def validate_log_format(cls, v: str) -> str:
        valid_formats = {"text", "json"}
        if v.lower() not in valid_formats:
            raise ValueError(f"LOG_FORMAT must be one of {valid_formats}, got '{v}'")
        return v.lower()


def validate_startup_config(app_settings: Settings) -> None:
    """Validates configuration at server startup with clear error messages.

    Acceptance Criterion:
    'Invalid configuration fails at startup with a clear message; mock mode is the safe default'
    """
    if not app_settings.MOCK_MODE:
        if not app_settings.AI_API_KEY or not app_settings.AI_API_KEY.strip():
            raise ConfigurationError(
                "Startup Configuration Invalid: MOCK_MODE is disabled, but no AI_API_KEY was provided. "
                "Set MOCK_MODE=true for safe mock execution, or configure a valid AI_API_KEY."
            )

    if app_settings.SESSION_TTL_SECONDS < 5:
        raise ConfigurationError(
            f"Startup Configuration Invalid: SESSION_TTL_SECONDS must be >= 5s (got {app_settings.SESSION_TTL_SECONDS})."
        )

    if app_settings.MAX_PAYLOAD_SIZE_BYTES < 1024:
        raise ConfigurationError(
            f"Startup Configuration Invalid: MAX_PAYLOAD_SIZE_BYTES must be >= 1024 bytes (got {app_settings.MAX_PAYLOAD_SIZE_BYTES})."
        )


settings = Settings()
