import { createApiClient } from './client';
import type { ApiClientConfiguration, ClientMode, DemoScenario, MockApiScenario } from './client';

type ClientEnvironment = Readonly<{
  VITE_API_CLIENT_MODE?: string;
  VITE_API_BASE_URL?: string;
  VITE_API_MOCK_SCENARIO?: string;
  VITE_API_DEMO_SCENARIO?: string; // MOCK-ONLY ASSUMPTION: confirm with backend
  VITE_API_BACKEND_MOCK_REPLAY?: string; // MOCK-ONLY ASSUMPTION: confirm with backend
  VITE_API_DEMO_STREAM?: string; // MOCK-ONLY ASSUMPTION: confirm with backend
  VITE_API_DEMO_EXECUTION_TRACE?: string;
}>;

function isMockScenario(value: string): value is MockApiScenario {
  return (
    value === 'success' ||
    value === 'session-not-found' ||
    value === 'server-error' ||
    value === 'network-failure' ||
    value === 'transient-error'
  );
}

function isDemoScenario(value: string): value is DemoScenario {
  return value === 'completion' || value === 'rejection' || value === 'timeout-recovery';
}

function resolveClientMode(rawMode: string | undefined): ClientMode {
  if (rawMode === undefined) {
    return 'demo';
  }
  if (rawMode === 'demo' || rawMode === 'live') {
    return rawMode;
  }
  throw new Error(`Unsupported VITE_API_CLIENT_MODE: ${rawMode}. Expected "demo" or "live".`);
}

function resolveLiveBaseUrl(rawBaseUrl: string | undefined): string {
  const trimmed = rawBaseUrl?.trim();
  if (!trimmed) {
    throw new Error('VITE_API_BASE_URL is required when VITE_API_CLIENT_MODE is "live".');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid VITE_API_BASE_URL: ${trimmed}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported VITE_API_BASE_URL protocol: ${parsed.protocol}`);
  }
  return trimmed.replace(/\/+$/, '');
}

/**
 * Resolves explicit client mode ("demo" or "live") from Vite environment variables.
 * Demo mode requires no backend URL and no API keys; live mode never falls back to mock.
 */
export function resolveApiClientConfiguration(
  environment: ClientEnvironment,
): ApiClientConfiguration {
  const mode = resolveClientMode(environment.VITE_API_CLIENT_MODE);
  if (mode === 'live') {
    return {
      mode: 'live',
      baseUrl: resolveLiveBaseUrl(environment.VITE_API_BASE_URL),
    };
  }

  const replayScenario = environment.VITE_API_BACKEND_MOCK_REPLAY;
  if (replayScenario !== undefined && replayScenario !== 'disconnect-once') {
    throw new Error(`Unsupported VITE_API_BACKEND_MOCK_REPLAY: ${replayScenario}`);
  }

  const demoStream = environment.VITE_API_DEMO_STREAM;
  if (demoStream !== undefined && demoStream !== 'fixture' && demoStream !== 'events') {
    throw new Error(`Unsupported VITE_API_DEMO_STREAM: ${demoStream}`);
  }

  const executionTrace = environment.VITE_API_DEMO_EXECUTION_TRACE;
  if (executionTrace !== undefined && executionTrace !== '0' && executionTrace !== '1') {
    throw new Error(`Unsupported VITE_API_DEMO_EXECUTION_TRACE: ${executionTrace}`);
  }

  const configuredScenario = environment.VITE_API_MOCK_SCENARIO ?? 'success';
  const configuredDemoScenario = environment.VITE_API_DEMO_SCENARIO;
  if (configuredDemoScenario !== undefined && !isDemoScenario(configuredDemoScenario)) {
    throw new Error(`Unsupported VITE_API_DEMO_SCENARIO: ${configuredDemoScenario}`);
  }

  let scenario: MockApiScenario = 'success';
  let demoScenario: DemoScenario | undefined = configuredDemoScenario;
  if (isDemoScenario(configuredScenario)) {
    demoScenario = configuredScenario;
  } else if (isMockScenario(configuredScenario)) {
    scenario = configuredScenario;
  } else {
    throw new Error(`Unsupported VITE_API_MOCK_SCENARIO: ${configuredScenario}`);
  }

  return {
    mode: 'demo',
    scenario,
    ...(demoScenario ? { demoScenario } : {}),
    ...(replayScenario === 'disconnect-once' ? { simulateDisconnectReplay: true } : {}),
    ...(demoStream === 'events' ? { streamEvents: true } : {}),
    ...(executionTrace === '1' ? { traceMockExecutions: true } : {}),
  };
}

export const apiClientConfiguration = resolveApiClientConfiguration(import.meta.env);
export const apiClient = createApiClient(apiClientConfiguration);
