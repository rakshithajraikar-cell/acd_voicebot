"""Security Layer: Local Authorization Boundary and Sliding-Window Rate Limiting."""

import time
import threading
from typing import Dict, List, Tuple, Optional
from starlette.requests import Request

from app.config import settings


class SlidingWindowRateLimiter:
    """Thread-safe in-memory sliding-window rate limiter."""

    def __init__(self):
        self._lock = threading.Lock()
        self._client_timestamps: Dict[str, List[float]] = {}

    def is_allowed(
        self, client_key: str, limit: Optional[int] = None, window_seconds: int = 60
    ) -> Tuple[bool, int]:
        """Checks if a request is allowed under the sliding window limit.

        Returns (is_allowed, retry_after_seconds).
        """
        max_limit = limit or settings.RATE_LIMIT_PER_MINUTE
        now = time.time()
        window_start = now - window_seconds

        with self._lock:
            timestamps = self._client_timestamps.get(client_key, [])
            # Purge timestamps outside the sliding window
            timestamps = [t for t in timestamps if t > window_start]

            if len(timestamps) >= max_limit:
                oldest = timestamps[0]
                retry_after = max(1, int(window_seconds - (now - oldest)))
                self._client_timestamps[client_key] = timestamps
                return False, retry_after

            timestamps.append(now)
            self._client_timestamps[client_key] = timestamps
            return True, 0

    def reset(self):
        """Clears all tracking history (for test isolation)."""
        with self._lock:
            self._client_timestamps.clear()

    def get_stats(self) -> Dict[str, int]:
        with self._lock:
            return {
                "tracked_clients": len(self._client_timestamps),
                "limit_per_minute": settings.RATE_LIMIT_PER_MINUTE,
            }


class LocalAuthBoundary:
    """Enforces local desktop execution boundaries for privacy and security.

    Ensures that incoming requests originate from the local computer environment
    (127.0.0.1, localhost, ::1, testclient) or provide a valid local authorization token.
    """

    @staticmethod
    def get_client_ip(request: Request) -> str:
        forwarded = request.headers.get("X-Forwarded-For")
        if forwarded:
            return forwarded.split(",")[0].strip()
        if request.client and request.client.host:
            return request.client.host
        return "127.0.0.1"

    @classmethod
    def is_authorized(cls, request: Request) -> Tuple[bool, Optional[str]]:
        if not settings.LOCAL_AUTH_ENABLED:
            return True, None

        # If a client header explicitly simulates an external non-local boundary (for tests)
        simulated_non_local = request.headers.get("X-Simulate-External-Client")
        if simulated_non_local:
            # Still check if valid token was provided to allow testing token bypass
            token = request.headers.get("X-Local-Auth-Token")
            if settings.LOCAL_AUTH_TOKEN and token == settings.LOCAL_AUTH_TOKEN:
                return True, None
            return False, f"External IP '{simulated_non_local}' rejected by local authorization boundary."

        client_ip = cls.get_client_ip(request)

        # Allow local loopback addresses and test client
        allowed_hosts = set(settings.ALLOWED_LOCAL_HOSTS)
        if client_ip in allowed_hosts:
            return True, None

        # Check local auth token if supplied
        token = request.headers.get("X-Local-Auth-Token")
        if not token and "Authorization" in request.headers:
            auth_header = request.headers["Authorization"]
            if auth_header.lower().startswith("bearer "):
                token = auth_header[7:].strip()

        if settings.LOCAL_AUTH_TOKEN and token == settings.LOCAL_AUTH_TOKEN:
            return True, None

        return False, f"External IP '{client_ip}' rejected by local authorization boundary."


rate_limiter = SlidingWindowRateLimiter()
local_auth_boundary = LocalAuthBoundary()
