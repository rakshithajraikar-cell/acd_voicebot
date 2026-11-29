"""Application Configuration Module."""

from pydantic_settings import BaseSettings, SettingsConfigDict
from typing import List


class Settings(BaseSettings):
    """Global configuration settings for the backend application."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore"
    )

    APP_NAME: str = "Academia AI Voice Co-Pilot Backend"
    APP_VERSION: str = "1.0.0"
    ENVIRONMENT: str = "development"
    MOCK_MODE: bool = True  # Mock mode is the default; no paid API keys needed
    DEBUG: bool = False
    HOST: str = "0.0.0.0"
    PORT: int = 8000
    LOG_LEVEL: str = "INFO"

    # Session defaults
    SESSION_TTL_SECONDS: int = 3600  # Default 1 hour TTL
    SESSION_CLEANUP_INTERVAL_SECONDS: int = 300

    # CORS
    ALLOWED_ORIGINS: List[str] = ["*"]


settings = Settings()
