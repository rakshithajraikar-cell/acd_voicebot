"""PyInstaller entrypoint that lets Pydantic load the per-user .env as configured."""

import os
import sys


def main() -> None:
    if sys.argv[1:] == ["--wake-listener"]:
        from app.wake_listener import run_wake_listener

        raise SystemExit(run_wake_listener())

    import uvicorn

    from app.main import app

    uvicorn.run(
        app,
        host=os.environ.get("HOST", "127.0.0.1"),
        port=int(os.environ.get("PORT", "8765")),
        log_level="info",
    )


if __name__ == "__main__":
    main()
