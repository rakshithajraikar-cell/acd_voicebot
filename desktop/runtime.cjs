'use strict';

const fs = require('node:fs');
const path = require('node:path');

const CONFIG_TEMPLATE = [
  'DEMO_MODE=false',
  'MOCK_MODE=false',
  'VOICEBOT_LIVE_ONLY=true',
  'LLM_PROVIDER=ollama',
  'LLM_MODEL=qwen2.5:3b',
  'LLM_BASE_URL=http://127.0.0.1:11434/v1',
  'STT_PROVIDER=vosk',
  'AI_API_KEY=',
  'GEMINI_API_KEY=',
  'OPENAI_API_KEY=',
  'GROQ_API_KEY=',
  'OPENROUTER_API_KEY=',
  '# WORKSPACE_ROOT=C:\\path\\to\\your\\workspace',
  '',
].join('\n');

const USER_CONFIG_NAMES = new Set([
  'DEMO_MODE',
  'MOCK_MODE',
  'LLM_PROVIDER',
  'LLM_MODEL',
  'LLM_BASE_URL',
  'STT_PROVIDER',
  'STT_MODEL',
  'GROQ_STT_MODEL',
  'WORKSPACE_ROOT',
  'VOICEBOT_LIVE_ONLY',
  'AI_API_KEY',
  'GEMINI_API_KEY',
  'OPENAI_API_KEY',
  'GROQ_API_KEY',
  'OPENROUTER_API_KEY',
]);

function ensureConfigFile(configDirectory) {
  fs.mkdirSync(configDirectory, { recursive: true });
  const configPath = path.join(configDirectory, '.env');
  try {
    fs.writeFileSync(configPath, CONFIG_TEMPLATE, { flag: 'wx', mode: 0o600 });
    return { configPath, firstRun: true };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return { configPath, firstRun: false };
  }
}

function backendEnvironment(parentEnvironment, port, configDirectory) {
  const childEnvironment = { ...parentEnvironment };
  for (const name of USER_CONFIG_NAMES) delete childEnvironment[name];
  for (const name of Object.keys(childEnvironment)) {
    if (/^(?:VITE_)?(?:.*_)?API_KEY$/.test(name)) delete childEnvironment[name];
  }
  childEnvironment.HOST = '127.0.0.1';
  childEnvironment.PORT = String(port);
  childEnvironment.NOTES_DIR = path.join(configDirectory, 'Notes');
  childEnvironment.EXPORTS_DIR = path.join(configDirectory, 'Exports');
  childEnvironment.VOICEBOT_DATA_DIR = configDirectory;
  if (parentEnvironment.VOICEBOT_TEST_ALLOW_DEMO === '1') {
    delete childEnvironment.VOICEBOT_TEST_ALLOW_DEMO;
    delete childEnvironment.VOICEBOT_LIVE_ONLY;
  } else {
    childEnvironment.DEMO_MODE = 'false';
    childEnvironment.MOCK_MODE = 'false';
    childEnvironment.VOICEBOT_LIVE_ONLY = 'true';
  }
  return childEnvironment;
}

function isVoiceBotHealthResponse(response, requireLive = false) {
  return response !== null &&
    typeof response === 'object' &&
    response.status === 'ok' &&
    response.service === 'voice-copilot-backend' &&
    (!requireLive || response.mock_mode === false);
}

module.exports = {
  CONFIG_TEMPLATE,
  backendEnvironment,
  ensureConfigFile,
  isVoiceBotHealthResponse,
};
