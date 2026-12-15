import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  forbidOnly: true,
  fullyParallel: true,
  retries: 0,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'test-evidence/html-report', open: 'never' }],
    ['json', { outputFile: 'test-evidence/results.json' }],
  ],
  outputDir: 'test-evidence/test-results',
  workers: 1,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL: 'http://127.0.0.1:4173',
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  webServer: [
    {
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
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 4174 --strictPort',
      url: 'http://127.0.0.1:4174',
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        VITE_API_CLIENT_MODE: 'live',
        VITE_API_BASE_URL: 'http://127.0.0.1:4174',
      },
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 4175 --strictPort',
      url: 'http://127.0.0.1:4175',
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        VITE_API_CLIENT_MODE: 'demo',
        VITE_API_BASE_URL: '',
        VITE_API_MOCK_SCENARIO: 'timeout-recovery',
        VITE_API_DEMO_EXECUTION_TRACE: '1',
      },
    },
  ],
});
