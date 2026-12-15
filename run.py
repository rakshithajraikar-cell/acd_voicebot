"""One-command demo-mode launcher for the Academia AI Voice Co-Pilot backend."""

import os
import sys
import uvicorn

# Keep a clean clone runnable without provider credentials.
os.environ.setdefault("DEMO_MODE", "true")
os.environ.setdefault("ENVIRONMENT", "development")


def print_banner(host: str, port: int):
    banner = f"""
========================================================================
    AI VOICE CO-PILOT - BACKEND & SESSIONS LAUNCHER (WEEK 4 RELEASE)
========================================================================
  * Mode:             DEMO MODE (Active - no provider credentials required)
  * Web Health Page:  http://{host}:{port}/
  * Swagger Docs:     http://{host}:{port}/docs
  * Health Endpoint:  http://{host}:{port}/health
  * Ready Endpoint:   http://{host}:{port}/ready
  * Aggregated Probe: http://{host}:{port}/api/v1/health/aggregate
  * Sessions Route:   http://{host}:{port}/api/v1/sessions
========================================================================
    Press Ctrl+C to stop server.
========================================================================
"""
    print(banner)


def main():
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8000"))
    reload = "--reload" in sys.argv or os.environ.get("RELOAD", "false").lower() == "true"

    print_banner(host, port)

    uvicorn.run(
        "app.main:app",
        host=host,
        port=port,
        reload=reload,
        log_level="info",
    )


if __name__ == "__main__":
    main()
