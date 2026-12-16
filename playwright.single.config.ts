import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: ['accessibility.spec.ts', 'keyboard-responsive-journeys.spec.ts'],
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: 'http://127.0.0.1:4173',
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 1000 },
    launchOptions: {
      args: [
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--no-sandbox',
        '--js-flags=--max-old-space-size=768',
      ],
    },
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      VITE_API_CLIENT_MODE: 'demo',
      VITE_API_BASE_URL: '',
      VITE_API_MOCK_SCENARIO: 'success',
      VITE_API_BACKEND_MOCK_REPLAY: 'disconnect-once',
      VITE_API_DEMO_EXECUTION_TRACE: '1',
    },
  },
});
