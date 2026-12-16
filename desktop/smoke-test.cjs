'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('@playwright/test');
const { ensureConfigFile } = require('./runtime.cjs');

const installedExecutable = process.env.VOICEBOT_INSTALLED_EXE;
const testRoot = process.env.VOICEBOT_TEST_DIR;
if (!installedExecutable || !testRoot) {
  throw new Error('Set VOICEBOT_INSTALLED_EXE and VOICEBOT_TEST_DIR for the installed-app smoke test.');
}

async function waitForBackend(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch('http://127.0.0.1:8765/health', {
        signal: AbortSignal.timeout(1_000),
      });
      if (response.ok) {
        const health = await response.json();
        if (health.service === 'voice-copilot-backend' && health.status === 'ok') return;
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  throw new Error('The packaged backend did not become healthy.');
}

async function assertBackendStopped() {
  await new Promise((resolve) => setTimeout(resolve, 500));
  let response;
  try {
    response = await fetch('http://127.0.0.1:8765/health', {
      signal: AbortSignal.timeout(1_000),
    });
  } catch {
    return;
  }
  assert.equal(response.ok, false, 'backend still responds after closing the desktop app');
}

async function main() {
  const userAppData = path.join(testRoot, 'appdata');
  const userDesktop = path.join(testRoot, 'desktop');
  fs.mkdirSync(userDesktop, { recursive: true });
  const config = ensureConfigFile(path.join(userAppData, 'VoiceBot'));
  fs.writeFileSync(
    config.configPath,
    'DEMO_MODE=true\nLLM_PROVIDER=mock\nSTT_PROVIDER=mock\n',
    { mode: 0o600 },
  );
  const appEnvironment = {
    ...process.env,
    APPDATA: userAppData,
    USERPROFILE: testRoot,
    DEMO_MODE: 'true',
    MOCK_MODE: 'true',
    LLM_PROVIDER: 'mock',
    STT_PROVIDER: 'mock',
    VOICEBOT_TEST_ALLOW_DEMO: '1',
    VOICEBOT_DISABLE_WAKE_WORD: '1',
  };
  for (const name of [
    'AI_API_KEY',
    'GEMINI_API_KEY',
    'OPENAI_API_KEY',
    'GROQ_API_KEY',
    'OPENROUTER_API_KEY',
  ]) {
    delete appEnvironment[name];
  }

  let app;
  try {
    app = await electron.launch({
      executablePath: installedExecutable,
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
      env: appEnvironment,
      timeout: 45_000,
    });
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.getByRole('button', { name: /New session/i }).first().waitFor();
    await waitForBackend();
    console.log('installed_app_opens=PASS');
    console.log('packaged_backend_health=PASS');

    await page.getByRole('button', { name: /New session/i }).first().click();
    await page.getByRole('button', { name: 'Start session' }).click();
    await page.getByRole('button', { name: 'End or stop session' }).waitFor();
    console.log('session_starts=PASS');

    await page.getByRole('button', { name: /Start recording · request microphone/i }).click();
    await page.getByRole('button', { name: 'Discard recording' }).waitFor({ timeout: 15_000 });
    console.log('microphone_capture=PASS (Chromium fake audio device)');
  } finally {
    if (app) await app.close();
  }

  await assertBackendStopped();
  console.log('backend_stops_on_app_close=PASS');
}

main().catch((error) => {
  console.error(`desktop_smoke_test=FAIL (${error.message})`);
  process.exitCode = 1;
});
