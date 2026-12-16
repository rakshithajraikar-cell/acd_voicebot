# Windows desktop app

The Electron shell packages the existing frontend with a PyInstaller-built
FastAPI backend. It binds the backend to `127.0.0.1:8765`, waits for the
backend `/health` response before opening the UI, and terminates its child
processes when the app exits. The app remains in the Windows notification area
when its window is hidden.

## Requirements

- Windows 10 or later (x64)
- Node.js and npm
- Python matching the backend's supported dependencies
- The backend repository checkout, used only while building the executable
- An internet connection on first launch to download the local wake-word model

## Build the installer

From the frontend repository, set the path to the backend checkout. Use a
Python virtual environment with the backend requirements and PyInstaller
installed:

```powershell
$env:VOICEBOT_BACKEND_SOURCE = 'D:\INTERNSHIP BACKEND'
Set-Location $env:VOICEBOT_BACKEND_SOURCE
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt pyinstaller

Set-Location 'D:\voice Anti.worktrees\pr-6-1ee9a5ea'
npm ci
npm run desktop:dist
```

`desktop:dist` builds the frontend with a live API URL pointing at the local
backend, packages the backend as `backend.exe` with its private runtime files,
and creates the NSIS installer under `release/`. The installer creates a
desktop shortcut and Start Menu shortcut. It can be installed per-user and
permits choosing the install directory.

The backend packager uses only the backend entrypoint, Python package, and
template directory. It does not collect `.env`, `.env.*`, or arbitrary files
from the backend checkout. The installer resources contain the built frontend,
Electron shell, and `backend.exe`; no provider keys are needed or bundled.

For iterative development, first build `desktop/bin/backend/backend.exe` with
`npm run desktop:backend`, then run `npm run desktop:dev`. The package step
requires the same `VOICEBOT_BACKEND_SOURCE` value.

## First launch and provider configuration

The app creates `%APPDATA%\VoiceBot\.env` on first launch with empty
credential fields and live providers configured: OpenAI-compatible Qwen
(`qwen/qwen3.8-27b`) through OpenRouter and Groq Whisper. It opens the
configuration file and waits for you to save credentials before starting.
Startup fails closed if provider credentials are missing or invalid; it does
not silently fall back to mock mode. The installer contains no keys.

Copy the `OPENROUTER_API_KEY` and `GROQ_API_KEY` values into the per-user file
using a local editor; never paste credentials into chat or source files. Keep
`DEMO_MODE=false`, `LLM_PROVIDER=openai_compatible`,
`LLM_BASE_URL=https://openrouter.ai/api/v1`, `LLM_MODEL=qwen/qwen3.8-27b`,
and `STT_PROVIDER=groq_whisper`. Do not add a `MOCK_MODE` override.

The Electron desktop app starts in the system tray and listens for "Hey
Copilot" using the Vosk small English model. The model (about 40 MB) is
downloaded on first launch to `%APPDATA%\VoiceBot\WakeModel`; wake detection
runs locally and does not transmit microphone audio. The tray menu can pause
or resume wake detection, open the app, or quit it. Windows may place the tray
icon under the hidden-icons `^` menu.

After the wake phrase, the app opens and starts a live voice session and
recording. Wait until the recording indicator appears before speaking the
request. Stop the recording and choose **Upload audio for transcription** to
send it to the configured backend/provider. Existing workflow approval
prompts remain in effect. The Vosk model is Apache-2.0 licensed. The app does
not auto-start with Windows.

The backend reads `.env` from `%APPDATA%\VoiceBot` because Electron launches
it with that working directory. Notes and exports are kept in the `Notes` and
`Exports` subdirectories there. Workspace search and DOCX edits are restricted
to `WORKSPACE_ROOT`; set that value in the per-user file to the exact folder
you intend to permit (for example, your project or `SAVE Files` directory).
If omitted, the per-user app-data directory is used. The Electron main process
removes provider-related and workspace environment overrides inherited from
the launching shell so the backend reads the per-user configuration.

Live workflow tools save approved notes, search session/workspace context,
export new DOCX files without overwriting existing files, and apply an exact
unique text replacement to an existing DOCX only after approval. Paths outside
the configured workspace are rejected; deletes and unsupported export formats
are not enabled. Approvals are in-memory and are not restart-persistent.

## Local API and microphone

The desktop frontend is built with `VITE_API_CLIENT_MODE=live` and
`VITE_API_BASE_URL=http://127.0.0.1:8765`. The backend binds to loopback only;
it is not exposed on the LAN. FastAPI's local CORS policy supports the
Electron `file://` renderer, and the backend local-authorization boundary
continues to require a loopback client.

The window uses context isolation, no Node integration, and sandboxing. Its
permission handler grants audio capture only to the app window and denies
other permission requests. The operating system may still require the user to
grant microphone access in Windows privacy settings.

The tray wake listener uses the microphone continuously while enabled, but
only for local wake-phrase detection. When the main voice recording is
active, the wake listener stops to release the microphone. If the wake model
cannot be downloaded or the microphone is unavailable, the tray status reports
that wake detection is unavailable; the app's normal manual controls remain
available. To use Groq for transcriptions, configure `STT_PROVIDER=groq_whisper`
and `GROQ_API_KEY` in the per-user `.env`.

## Tests and verification

```powershell
npm run test:desktop
$env:DEMO_MODE = 'true'
$env:MOCK_MODE = 'true'
$env:LLM_PROVIDER = 'mock'
$env:STT_PROVIDER = 'mock'
npm test -- --minWorkers=1 --maxWorkers=1
```

Run the backend suite from its checkout with the same mock settings:

```powershell
python -m pytest -q
```

After installation, launch the desktop shortcut, confirm that the app reaches
the workspace after `/health` is ready, and check the tray menu status. Say
"Hey Copilot", wait for the recording indicator, then test the recording and
explicit upload flow. Close the window to hide the app; choose **Quit** in the
tray menu to stop wake detection and the local backend. A fixed local port is
used; an unavailable port or failed health check produces a startup error
window.
