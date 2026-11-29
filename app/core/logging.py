"""Structured Logging with Correlation Context and Sensitive Data Sanitization."""

import json
import logging
import re
import sys
from contextvars import ContextVar
from datetime import datetime, timezone
from typing import Optional

request_id_ctx: ContextVar[Optional[str]] = ContextVar("request_id_ctx", default=None)
correlation_id_ctx: ContextVar[Optional[str]] = ContextVar("correlation_id_ctx", default=None)

# Regular expressions to mask sensitive credentials in log messages
SENSITIVE_PATTERNS = [
    re.compile(r"(?i)(password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|bearer)\s*[:=]\s*['\"]?([^\s,'\"}]+)['\"]?"),
    re.compile(r"(?i)(authorization:\s*bearer\s+)([a-zA-Z0-9_\-\.]+)", re.IGNORECASE),
]


def sanitize_log_message(message: str) -> str:
    """Masks sensitive credentials (tokens, passwords, keys) from log text."""
    if not isinstance(message, str):
        return str(message)
    sanitized = message
    for pattern in SENSITIVE_PATTERNS:
        sanitized = pattern.sub(r"\1: [REDACTED]", sanitized)
    return sanitized


class CorrelationLogFilter(logging.Filter):
    """Injects correlation_id and request_id into every log record and sanitizes message."""

    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = request_id_ctx.get() or "-"
        record.correlation_id = correlation_id_ctx.get() or "-"
        if isinstance(record.msg, str):
            record.msg = sanitize_log_message(record.msg)
        return True


class StructuredJsonFormatter(logging.Formatter):
    """Outputs log events as structured JSON documents."""

    def format(self, record: logging.LogRecord) -> str:
        log_obj = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "request_id": getattr(record, "request_id", "-"),
            "correlation_id": getattr(record, "correlation_id", "-"),
            "message": record.getMessage(),
        }
        if record.exc_info:
            log_obj["exception"] = self.formatException(record.exc_info)
        return json.dumps(log_obj)


def setup_logging(level: str = "INFO", log_format: str = "text"):
    """Configures structured console logging with correlation tracking."""
    if log_format.lower() == "json":
        handler_formatter = StructuredJsonFormatter()
    else:
        handler_formatter = logging.Formatter(
            "[%(asctime)s] [%(levelname)s] [req:%(request_id)s] [corr:%(correlation_id)s] %(name)s: %(message)s",
            datefmt="%Y-%m-%d %H:%M:%S",
        )

    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(handler_formatter)
    handler.addFilter(CorrelationLogFilter())

    root_logger = logging.getLogger()
    root_logger.setLevel(level)
    root_logger.handlers = [handler]

    # Silence overly verbose third-party loggers
    logging.getLogger("uvicorn.access").setLevel(logging.WARNING)


logger = logging.getLogger("copilot.backend")
