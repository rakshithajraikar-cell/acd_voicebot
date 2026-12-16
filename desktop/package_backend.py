"""Build a key-free Windows backend executable from a separate backend checkout."""

from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[1]
BACKEND_SOURCE = Path(
    os.environ.get(
        "VOICEBOT_BACKEND_SOURCE",
        r"D:\INTERNSHIP BACKEND",
    )
).expanduser().resolve()
OUTPUT_DIRECTORY = ROOT / "desktop" / "bin"
WORK_DIRECTORY = ROOT / "desktop" / ".work" / "pyinstaller"


def main() -> int:
    entrypoint = ROOT / "desktop" / "backend_entry.py"
    app_package = BACKEND_SOURCE / "app"
    templates = app_package / "templates"
    if not entrypoint.is_file() or not app_package.is_dir():
        print("Backend source not found. Set VOICEBOT_BACKEND_SOURCE to the backend checkout.", file=sys.stderr)
        return 2
    if not templates.is_dir():
        print("Backend templates directory is missing.", file=sys.stderr)
        return 2

    if shutil.which("pyinstaller") is None:
        print(
            "PyInstaller is required. Install it with: python -m pip install pyinstaller",
            file=sys.stderr,
        )
        return 2

    OUTPUT_DIRECTORY.mkdir(parents=True, exist_ok=True)
    WORK_DIRECTORY.mkdir(parents=True, exist_ok=True)
    command = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--name",
        "backend",
        "--distpath",
        str(OUTPUT_DIRECTORY),
        "--workpath",
        str(WORK_DIRECTORY),
        "--specpath",
        str(WORK_DIRECTORY),
        "--paths",
        str(BACKEND_SOURCE),
        "--add-data",
        f"{templates};app/templates",
        "--collect-submodules",
        "app",
        "--collect-submodules",
        "uvicorn",
        "--collect-binaries",
        "vosk",
        str(entrypoint),
    ]
    environment = os.environ.copy()
    environment["PYINSTALLER_CONFIG_DIR"] = str(WORK_DIRECTORY / "config")
    environment.pop("PYTHONPATH", None)
    return subprocess.run(command, cwd=BACKEND_SOURCE, env=environment, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())
