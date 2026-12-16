'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const commands = [
  [process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-b']],
  [process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--mode', 'desktop']],
];

for (const [command, args] of commands) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      VITE_API_CLIENT_MODE: 'live',
      VITE_API_BASE_URL: 'http://127.0.0.1:8765',
    },
  });
  if (result.error) {
    console.error('Desktop frontend build could not start.');
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}
