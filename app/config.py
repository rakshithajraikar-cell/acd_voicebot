"""Application Configuration with Startup Validation and Safe Mock Defaults."""

from pathlib import Path
import os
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
    DEMO_MODE: bool = Field(
        default=True,
        description="Safe default: use deterministic demo adapters unless live providers are configured",
    )
    VOICEBOT_LIVE_ONLY: bool = Field(
        default=False,
        description="Desktop launch guard that rejects demo and mock providers",
    )
    MOCK_MODE: Optional[bool] = Field(
        default=None,
        description="Deprecated compatibility setting; when set, overrides DEMO_MODE",
    )
    AI_API_KEY: Optional[str] = Field(
        default=None,
        description="Legacy provider key; prefer the provider-specific credential variables",
    )
    GEMINI_API_KEY: Optional[str] = None
    OPENAI_API_KEY: Optional[str] = None
    GROQ_API_KEY: Optional[str] = None
    OPENROUTER_API_KEY: Optional[str] = None
    LLM_PROVIDER: str = "mock"
    LLM_MODEL: Optional[str] = None
    LLM_BASE_URL: Optional[str] = None
    STT_PROVIDER: str = "mock"
    STT_MODEL: str = "whisper-1"
    GROQ_STT_MODEL: str = "whisper-large-v3"
    NOTES_DIR: Path = Field(default_factory=lambda: Path(__file__).resolve().parents[1] / "data" / "notes")
    EXPORTS_DIR: Path = Field(default_factory=lambda: Path(__file__).resolve().parents[1] / "data" / "exports")
    WORKSPACE_ROOT: Path = Field(
        default_factory=lambda: Path(
            os.environ.get("VOICEBOT_DATA_DIR", str(Path(__file__).resolve().parents[1]))
        )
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

    @property
    def demo_mode(self) -> bool:
        return self.MOCK_MODE if self.MOCK_MODE is not None else self.DEMO_MODE

    @property
    def openai_compatible_api_key(self) -> Optional[str]:
        base = (self.LLM_BASE_URL or "").lower()
        if "groq.com" in base and self.GROQ_API_KEY:
            return self.GROQ_API_KEY
        if "openrouter.ai" in base and self.OPENROUTER_API_KEY:
            return self.OPENROUTER_API_KEY
        return self.OPENAI_API_KEY or self.GROQ_API_KEY or self.OPENROUTER_API_KEY or self.AI_API_KEY

    @property
    def gemini_api_key(self) -> Optional[str]:
        return self.GEMINI_API_KEY or self.AI_API_KEY

    @field_validator("LLM_PROVIDER")
    @classmethod
    def validate_llm_provider(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in {"mock", "gemini", "openai_compatible", "ollama"}:
            raise ValueError("LLM_PROVIDER must be mock, gemini, openai_compatible, or ollama")
        return normalized

    @field_validator("STT_PROVIDER")
    @classmethod
    def validate_stt_provider(cls, value: str) -> str:
        normalized = value.strip().lower()
        if normalized not in {"mock", "openai_whisper", "groq_whisper", "vosk"}:
            raise ValueError("STT_PROVIDER must be mock, openai_whisper, groq_whisper, or vosk")
        return normalized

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
    if app_settings.VOICEBOT_LIVE_ONLY and app_settings.demo_mode:
        raise ConfigurationError(
            "Startup Configuration Invalid: this desktop app requires DEMO_MODE=false."
        )
    if app_settings.VOICEBOT_LIVE_ONLY and (
        app_settings.LLM_PROVIDER == "mock" or app_settings.STT_PROVIDER == "mock"
    ):
        raise ConfigurationError(
            "Startup Configuration Invalid: this desktop app requires live LLM and transcription providers."
        )
    if not app_settings.demo_mode:
        if (
            app_settings.MOCK_MODE is False
            and app_settings.LLM_PROVIDER != "ollama"
            and not app_settings.AI_API_KEY
            and not app_settings.gemini_api_key
            and not app_settings.openai_compatible_api_key
        ):
            raise ConfigurationError(
                "Startup Configuration Invalid: MOCK_MODE is disabled, but no provider API credential "
                "was provided. Set DEMO_MODE=true for safe demo execution, or configure the selected "
                "provider credential."
            )
        if app_settings.LLM_PROVIDER == "mock":
            raise ConfigurationError(
                "Startup Configuration Invalid: DEMO_MODE is disabled, but LLM_PROVIDER is set to mock. "
                "Configure LLM_PROVIDER and its provider credential, or enable DEMO_MODE."
            )
        if app_settings.LLM_PROVIDER == "gemini" and not app_settings.gemini_api_key:
            raise ConfigurationError(
                "Startup Configuration Invalid: GEMINI_API_KEY is required (or legacy AI_API_KEY) "
                "for LLM_PROVIDER=gemini."
            )
        if (
            app_settings.LLM_PROVIDER == "openai_compatible"
            and not app_settings.openai_compatible_api_key
        ):
            raise ConfigurationError(
                "Startup Configuration Invalid: set OPENAI_API_KEY, GROQ_API_KEY, or "
                "OPENROUTER_API_KEY (or legacy AI_API_KEY) for LLM_PROVIDER=openai_compatible."
            )
        if (
            app_settings.STT_PROVIDER == "openai_whisper"
            and not app_settings.OPENAI_API_KEY
            and not app_settings.AI_API_KEY
        ):
            raise ConfigurationError(
                "Startup Configuration Invalid: OPENAI_API_KEY is required (or legacy AI_API_KEY) "
                "for STT_PROVIDER=openai_whisper."
            )
        if app_settings.STT_PROVIDER == "groq_whisper" and not app_settings.GROQ_API_KEY:
            raise ConfigurationError(
                "Startup Configuration Invalid: GROQ_API_KEY is required for "
                "STT_PROVIDER=groq_whisper."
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
