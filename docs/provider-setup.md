# Provider setup

Provider integrations are opt-in. A clean setup uses `DEMO_MODE=true`,
`LLM_PROVIDER=mock`, and `STT_PROVIDER=mock`; no LLM or speech provider request
is made in that mode, even if a provider is named in local configuration.

## 1. Prepare local configuration

From the backend repository root, copy the example and keep it local:

```powershell
Copy-Item .env.example .env
```

The API-key entries in `.env.example` are intentionally empty. Put credentials
only in your untracked local `.env` or process environment. Never commit or
paste credentials into source code, issues, logs, or test fixtures.

To keep using the offline-safe adapters, leave `DEMO_MODE=true`,
`LLM_PROVIDER=mock`, and `STT_PROVIDER=mock`. In demo mode, the application
does not call Gemini, an OpenAI-compatible endpoint, or Whisper.

## 2. Opt into a live LLM provider

Live provider calls require `DEMO_MODE=false`, an explicit `LLM_PROVIDER`, and
the credential for that provider. Remove any deprecated `MOCK_MODE` override
from the environment and `.env`; when present, it takes precedence over
`DEMO_MODE`.

For Gemini:

```dotenv
DEMO_MODE=false
LLM_PROVIDER=gemini
GEMINI_API_KEY=
LLM_MODEL=gemini-2.0-flash
```

For an OpenAI-compatible endpoint:

```dotenv
DEMO_MODE=false
LLM_PROVIDER=openai_compatible
LLM_BASE_URL=https://api.openai.com/v1
LLM_MODEL=gpt-4o-mini
OPENAI_API_KEY=
```

For another OpenAI-compatible service, set its documented base URL and use the
matching `GROQ_API_KEY` or `OPENROUTER_API_KEY` instead. Set exactly the
provider configuration and credential you intend to use.

## 3. Configure speech transcription

For OpenAI Whisper, set `STT_PROVIDER=openai_whisper` and provide an
`OPENAI_API_KEY` (or the legacy `AI_API_KEY`):

```dotenv
STT_PROVIDER=openai_whisper
STT_MODEL=whisper-1
OPENAI_API_KEY=
```

For Groq Whisper, set `STT_PROVIDER=groq_whisper` and provide `GROQ_API_KEY`.
The default model is `whisper-large-v3`; it can be changed with
`GROQ_STT_MODEL`:

```dotenv
STT_PROVIDER=groq_whisper
GROQ_STT_MODEL=whisper-large-v3
GROQ_API_KEY=
```

The Groq adapter sends audio to
`https://api.groq.com/openai/v1/audio/transcriptions`. A non-demo deployment
using this provider requires the Groq credential, while OpenAI Whisper requires
the OpenAI credential. Keep the chosen provider and credential aligned.

## 4. Validate configuration without credentials

Provider unit tests use `httpx.MockTransport` responses and synthetic test-only
credential strings. They do not contact provider services:

```powershell
python -m pytest -q tests/test_provider_backed_paths.py
```

The tests cover the default mock configuration, mocked success responses for
Gemini, an OpenAI-compatible chat endpoint, OpenAI Whisper, and Groq Whisper; missing credentials;
timeouts; HTTP 401 and 429 responses; malformed JSON and response shapes; and
the safe error/logging boundary.

Provider keys are sent only in request headers. Application errors and logs
include safe status/provider metadata, not credential values or upstream error
bodies.

## Not verified with real credentials

No real provider credentials were used for this implementation review or its
tests. The tests verify request construction, response parsing, and error
handling against mocked HTTP responses only. They do not verify that a real
account, API key, model name, quota, network path, or provider-side behavior
works. Do not treat passing tests as evidence of a successful live provider
request.
