'use strict';

const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
  Tray,
} = require('electron');
const {
  backendEnvironment,
  ensureConfigFile,
  isVoiceBotHealthResponse,
} = require('./runtime.cjs');

const BACKEND_PORT = 8765;
const BACKEND_URL = `http://127.0.0.1:${BACKEND_PORT}`;
const STARTUP_TIMEOUT_MS = 30_000;
let backendProcess;
let wakeListenerProcess;
let mainWindow;
let tray;
let isQuitting = false;
let firstRunConfigPath;
let configDirectory;
let wakeModelDirectory;
let backendExecutablePath;
let wakeEnabled = process.env.VOICEBOT_DISABLE_WAKE_WORD !== '1';
let voiceFlowActive = false;
let wakePausedForVoice = false;
let wakeStatus = wakeEnabled ? 'starting' : 'paused';

const runtimeCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'academia-copilot-cache-'));
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disable-gpu-program-cache');
app.setPath('userData', path.join(app.getPath('appData'), 'VoiceBot', 'ElectronUserData'));
app.setPath('sessionData', runtimeCacheDir);
app.commandLine.appendSwitch('disk-cache-dir', path.join(runtimeCacheDir, 'Cache'));

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.whenReady().then(startApplication).catch(() => showBackendFailure());
}

app.on('second-instance', () => {
  showMainWindow();
});

app.on('activate', showMainWindow);
ipcMain.on('desktop-agent:voice-flow-active', (_event, active) => {
  if (typeof active !== 'boolean') return;
  voiceFlowActive = active;
  if (active) {
    wakePausedForVoice = true;
    void stopWakeListener();
  } else {
    wakePausedForVoice = false;
    startWakeListener();
  }
  refreshTrayMenu();
});
app.on('before-quit', (event) => {
  if (isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  Promise.all([stopWakeListener(), stopBackend()]).finally(() => {
    if (runtimeCacheDir) {
      try {
        fs.rmSync(runtimeCacheDir, { recursive: true, force: true });
      } catch {
        // Ignore locked temp cache cleanup failures on exit.
      }
    }
    app.exit(0);
  });
});

async function startApplication() {
  app.setAppUserModelId('com.academia.voicecopilot');
  configDirectory = path.join(app.getPath('appData'), 'VoiceBot');
  wakeModelDirectory = path.join(configDirectory, 'WakeModel');
  const config = ensureConfigFile(configDirectory);
  if (config.firstRun) firstRunConfigPath = config.configPath;
  createTray();
  if (firstRunConfigPath && !(await showFirstRunMessage(firstRunConfigPath))) return;

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const appWindow = BrowserWindow.fromWebContents(webContents);
    const requestsAudio = Array.isArray(details?.mediaTypes) && details.mediaTypes.includes('audio');
    callback(Boolean(appWindow && permission === 'media' && requestsAudio));
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission, _origin, details) => {
    const appWindow = webContents && BrowserWindow.fromWebContents(webContents);
    const requestsAudio = Array.isArray(details?.mediaTypes) && details.mediaTypes.includes('audio');
    return Boolean(appWindow && permission === 'media' && requestsAudio);
  });

  backendExecutablePath = app.isPackaged
    ? path.join(process.resourcesPath, 'backend', 'backend.exe')
    : path.join(__dirname, 'bin', 'backend', 'backend.exe');
  if (!fs.existsSync(backendExecutablePath)) {
    await showBackendFailure('The packaged backend executable is missing. Rebuild or reinstall the app.');
    return;
  }

  try {
    await startBackend(backendExecutablePath, configDirectory);
    await createMainWindow();
    startWakeListener();
  } catch {
    await showBackendFailure(
      `The local backend could not start or did not become healthy. Check the live-provider settings and credentials in:\n${path.join(configDirectory, '.env')}`,
    );
  }
}

async function clearStaleBackendOnPort() {
  try {
    const response = await fetch(`${BACKEND_URL}/health`, {
      signal: AbortSignal.timeout(800),
    });
    if (response.ok || response.status > 0) {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/IM', 'backend.exe', '/F'], { stdio: 'ignore' });
      }
    }
  } catch {
    // Port is free.
  }
}

async function startBackend(backendPath, configDirectory) {
  await clearStaleBackendOnPort();
  return new Promise((resolve, reject) => {
    try {
      backendProcess = spawn(backendPath, [], {
        cwd: configDirectory,
        env: backendEnvironment(process.env, BACKEND_PORT, configDirectory),
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch {
      reject(new Error('backend-start-failed'));
      return;
    }

    let settled = false;
    const fail = () => {
      if (settled) return;
      settled = true;
      clearInterval(pollTimer);
      clearTimeout(deadlineTimer);
      reject(new Error('backend-start-failed'));
    };
    backendProcess.once('error', fail);
    backendProcess.once('exit', fail);

    const pollTimer = setInterval(async () => {
      if (settled) return;
      try {
        const response = await fetch(`${BACKEND_URL}/health`, {
          signal: AbortSignal.timeout(1_500),
        });
        if (!response.ok) return;
        const payload = await response.json();
        if (
          !isVoiceBotHealthResponse(
            payload,
            process.env.VOICEBOT_TEST_ALLOW_DEMO !== '1',
          ) ||
          backendProcess.exitCode !== null
        ) return;
        settled = true;
        clearInterval(pollTimer);
        clearTimeout(deadlineTimer);
        backendProcess.removeListener('error', fail);
        backendProcess.removeListener('exit', fail);
        resolve();
      } catch {
        // Keep polling until the child exits or the bounded startup deadline expires.
      }
    }, 350);

    const deadlineTimer = setTimeout(fail, STARTUP_TIMEOUT_MS);
  });
}

async function createMainWindow() {
  const {
    width: workWidth,
    height: workHeight,
    x: workX,
    y: workY,
  } = screen.getPrimaryDisplay().workArea;
  const windowWidth = 340;
  const windowHeight = Math.min(480, Math.max(380, workHeight - 24));
  const x = workX + workWidth - windowWidth - 12;
  const y = workY + workHeight - windowHeight - 12;

  mainWindow = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    x,
    y,
    minWidth: 300,
    minHeight: 380,
    maxWidth: 960,
    maxHeight: 1100,
    title: 'Academia AI Voice Co-Pilot',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    hideMainWindow();
  });
  const frontendPath = path.join(app.getAppPath(), 'dist', 'index.html');
  await mainWindow.loadFile(frontendPath);
}

function createTray() {
  const iconPath = path.join(app.getAppPath(), 'desktop', 'assets', 'app.ico');
  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) throw new Error('tray-icon-unavailable');
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  tray.on('click', () => {
    if (mainWindow?.isVisible()) hideMainWindow();
    else showMainWindow();
  });
  tray.on('double-click', showMainWindow);
  refreshTrayMenu();
}

function refreshTrayMenu() {
  if (!tray) return;
  tray.setToolTip(`Academia Voice Co-Pilot - ${wakeStatus}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Voice Co-Pilot', click: showMainWindow },
    {
      label: wakeEnabled ? 'Pause Hey Copilot wake phrase' : 'Enable Hey Copilot wake phrase',
      click: toggleWakeListener,
    },
    { label: `Wake phrase: ${wakeStatus}`, enabled: false },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
}

function setWakeStatus(status) {
  wakeStatus = status;
  refreshTrayMenu();
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function hideMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (voiceFlowActive) {
    showMainWindow();
    tray?.displayBalloon({
      title: 'Voice capture is active',
      content: 'Stop or discard the current recording before hiding the assistant.',
    });
    return;
  }
  mainWindow.hide();
}

function toggleWakeListener() {
  wakeEnabled = !wakeEnabled;
  if (!wakeEnabled) {
    wakePausedForVoice = false;
    setWakeStatus('paused');
    void stopWakeListener();
  } else if (voiceFlowActive) {
    wakePausedForVoice = true;
    setWakeStatus('waiting for voice input to finish');
  } else {
    wakePausedForVoice = false;
    startWakeListener();
  }
  refreshTrayMenu();
}

function startWakeListener() {
  if (
    !wakeEnabled ||
    voiceFlowActive ||
    wakePausedForVoice ||
    wakeListenerProcess ||
    !backendExecutablePath ||
    !configDirectory ||
    isQuitting
  ) {
    return;
  }

  const childEnvironment = backendEnvironment(process.env, BACKEND_PORT, configDirectory);
  childEnvironment.VOICEBOT_WAKE_MODEL_DIR = wakeModelDirectory;
  let child;
  try {
    child = spawn(backendExecutablePath, ['--wake-listener'], {
      cwd: configDirectory,
      env: childEnvironment,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    setWakeStatus('unavailable');
    return;
  }
  wakeListenerProcess = child;
  setWakeStatus('preparing local wake model');
  let outputBuffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    outputBuffer += chunk;
    let newlineIndex = outputBuffer.indexOf('\n');
    while (newlineIndex >= 0) {
      const line = outputBuffer.slice(0, newlineIndex);
      outputBuffer = outputBuffer.slice(newlineIndex + 1);
      handleWakeListenerMessage(child, line);
      newlineIndex = outputBuffer.indexOf('\n');
    }
  });
  child.once('error', () => {
    if (wakeListenerProcess !== child) return;
    wakeListenerProcess = null;
    wakeEnabled = false;
    setWakeStatus('unavailable');
  });
  child.once('exit', (code) => {
    if (wakeListenerProcess === child) wakeListenerProcess = null;
    if (wakeEnabled && !voiceFlowActive && !wakePausedForVoice && !isQuitting) {
      setWakeStatus(code === 0 ? 'stopped' : 'unavailable');
    }
  });
}

function handleWakeListenerMessage(child, line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (wakeListenerProcess !== child) return;
  if (message.event === 'ready') {
    setWakeStatus('listening locally for Hey Copilot');
  } else if (message.event === 'error') {
    wakeEnabled = false;
    setWakeStatus(message.code === 'wake_microphone_unavailable'
      ? 'microphone unavailable'
      : 'wake phrase unavailable');
  } else if (message.event === 'wake_word_detected') {
    wakePausedForVoice = true;
    voiceFlowActive = true;
    setWakeStatus('wake phrase detected');
    void stopWakeListener().then(() => {
      showMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('desktop-agent:wake-word-detected');
      }
    });
  }
}

function stopWakeListener() {
  const child = wakeListenerProcess;
  if (!child) return Promise.resolve();
  wakeListenerProcess = null;
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(forceTimer);
      resolve();
    };
    const forceTimer = setTimeout(() => {
      if (child.exitCode === null) child.kill();
      finish();
    }, 2_000);
    child.once('exit', finish);
    child.kill();
  });
}

async function showFirstRunMessage(configPath) {
  await shell.openPath(configPath);
  const result = await dialog.showMessageBox({
    type: 'info',
    title: 'Set up live providers',
    message: 'Add your provider credentials before starting the desktop assistant.',
    detail: `The app is configured for OpenAI-compatible Qwen and Groq Whisper and will not fall back to mock mode. Copy the required credential values into this private file, save it, then continue:\n${configPath}\n\nThe installer contains no API keys. Do not paste credentials into chat or source files.`,
    buttons: ['Continue after saving', 'Exit'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (result.response === 1) {
    app.quit();
    return false;
  }
  return true;
}

async function showBackendFailure(message = 'The local backend could not start or did not become healthy.') {
  const errorWindow = new BrowserWindow({
    width: 520,
    height: 300,
    resizable: false,
    title: 'Voice Co-Pilot startup error',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  errorWindow.on('closed', () => app.quit());
  const safeMessage = escapeHtml(message);
  const html = `<!doctype html><meta charset="utf-8"><title>Startup error</title><style>body{font:16px Segoe UI,sans-serif;background:#f5f7fb;color:#17233c;padding:32px}h1{font-size:22px}p{line-height:1.55}</style><h1>Voice Co-Pilot could not start</h1><p>${safeMessage}</p><p>Close the app, check that the local port is available, and try again. No credentials were included in this error.</p>`;
  await errorWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function stopBackend() {
  if (!backendProcess || backendProcess.exitCode !== null || backendProcess.killed) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const child = backendProcess;
    const fallback = setTimeout(() => {
      if (child.exitCode === null) child.kill();
      resolve();
    }, 4_000);
    child.once('exit', () => {
      clearTimeout(fallback);
      resolve();
    });
    child.kill();
  });
}
