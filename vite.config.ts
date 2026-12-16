import { configDefaults, defineConfig } from 'vitest/config';
import type { Connect, Plugin } from 'vite';
import react from '@vitejs/plugin-react';

type MockExecutionTrace = Readonly<{
  callCount: number;
  actionId: string;
  sessionId: string;
  idempotencyKey: string | null;
}>;

type MockExecutionRequest = {
  method?: string;
  setEncoding(encoding: string): void;
  on(event: 'data', listener: (chunk: string) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
};

function isMockExecutionRequest(
  value: Connect.IncomingMessage,
): value is Connect.IncomingMessage & MockExecutionRequest {
  return (
    typeof value.method === 'string' &&
    typeof value.setEncoding === 'function' &&
    typeof value.on === 'function'
  );
}

function isMockExecutionTrace(value: unknown): value is MockExecutionTrace {
  if (typeof value !== 'object' || value === null) return false;
  const trace = value as Record<string, unknown>;
  return (
    Number.isInteger(trace.callCount) &&
    typeof trace.actionId === 'string' &&
    typeof trace.sessionId === 'string' &&
    (typeof trace.idempotencyKey === 'string' || trace.idempotencyKey === null)
  );
}

function mockExecutionTracePlugin(): Plugin {
  const traces: MockExecutionTrace[] = [];

  return {
    name: 'mock-execution-trace',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__test__/mock-executions', (request, response, next) => {
        if (!isMockExecutionRequest(request)) {
          next(new Error('Mock execution trace middleware received an unsupported request.'));
          return;
        }

        if (request.method === 'GET') {
          response.statusCode = 200;
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify(traces));
          return;
        }

        if (request.method === 'DELETE') {
          traces.length = 0;
          response.statusCode = 204;
          response.end();
          return;
        }

        if (request.method !== 'POST') {
          response.statusCode = 405;
          response.setHeader('Allow', 'GET, POST, DELETE');
          response.end();
          return;
        }

        let body = '';
        request.setEncoding('utf8');
        request.on('data', (chunk: string) => {
          body += chunk;
        });
        request.on('end', () => {
          let trace: unknown;
          try {
            trace = JSON.parse(body);
          } catch {
            response.statusCode = 400;
            response.end('Invalid mock execution trace JSON.');
            return;
          }

          if (!isMockExecutionTrace(trace)) {
            response.statusCode = 400;
            response.end('Invalid mock execution trace payload.');
            return;
          }

          traces.push(trace);
          response.statusCode = 204;
          response.end();
        });
        request.on('error', (error: Error) => next(error));
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: mode === 'desktop' ? './' : '/',
  plugins: [react(), mockExecutionTracePlugin()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    clearMocks: true,
    exclude: [...configDefaults.exclude, 'e2e/**', 'desktop/**'],
  },
}));
