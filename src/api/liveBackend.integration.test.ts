import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiClientError, HttpApiClient, type SessionEventStreamStatus } from './client';
import App from '../App';
import type { SessionStreamMessage } from '../types';

const BACKEND_URL =
  (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env
    ?.VITE_API_BASE_URL || 'http://127.0.0.1:8000';
const LIVE_BACKEND_ENABLED = (() => {
  const flag = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } })
    .process?.env?.LIVE_BACKEND;
  return flag === '1' || flag === 'true';
})();
const describeLiveBackend = describe.skipIf(!LIVE_BACKEND_ENABLED);
const NOTES_DIRECTORY = (
  globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }
).process?.env?.NOTES_DIR;
type NodeFsModule = {
  readdirSync: (path: string) => string[];
  default?: NodeFsModule;
};
const fsModuleName = 'node:fs';
const fsPromise: Promise<NodeFsModule> = import(/* @vite-ignore */ fsModuleName);

type NodeIncomingMessage = {
  on: (event: string, listener: (arg?: unknown) => void) => void;
};

type NodeClientRequest = {
  on: (event: string, listener: () => void) => void;
  end: () => void;
  destroy: () => void;
};

type NodeHttpModule = {
  request: (
    options: Record<string, unknown>,
    callback: (res: NodeIncomingMessage) => void,
  ) => NodeClientRequest;
  default?: NodeHttpModule;
};

const httpModuleName = 'node:http';
const httpPromise: Promise<NodeHttpModule> = import(/* @vite-ignore */ httpModuleName);

interface CustomEventSource {
  url: string;
  readyState: number;
  onopen: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  addEventListener: (type: string, listener: (event: Event) => void) => void;
  removeEventListener: (type: string, listener: (event: Event) => void) => void;
  close: () => void;
}

/**
 * Real HTTP EventSource implementation using Node's native HTTP client,
 * connecting directly to the running backend's SSE endpoint.
 */
function createRealHttpEventSource(urlStr: string): EventSource {
  const url = new URL(urlStr);
  const listeners = new Map<string, Set<(event: MessageEvent) => void>>();
  let closed = false;
  let activeReq: NodeClientRequest | null = null;

  const es: CustomEventSource = {
    url: urlStr,
    readyState: 0,
    onopen: null,
    onerror: null,
    onmessage: null,
    addEventListener: (type: string, listener: (event: Event) => void) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener as (event: MessageEvent) => void);
    },
    removeEventListener: (type: string, listener: (event: Event) => void) => {
      listeners.get(type)?.delete(listener as (event: MessageEvent) => void);
    },
    close: () => {
      closed = true;
      es.readyState = 2;
      activeReq?.destroy();
    },
  };

  httpPromise
    .then((mod) => {
      if (closed) return;
      const http = mod.default ?? mod;

      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
          },
        },
        (res) => {
          es.readyState = 1;
          es.onopen?.(new Event('open'));
          let buffer = '';

          res.on('data', (chunk: unknown) => {
            if (closed) return;
            buffer += (chunk as { toString: () => string }).toString();
            const parts = buffer.split('\n\n');
            buffer = parts.pop() ?? '';

            for (const rawMessage of parts) {
              if (!rawMessage.trim()) continue;
              let eventType = 'message';
              let data = '';
              let lastEventId = '';

              for (const line of rawMessage.split('\n')) {
                if (line.startsWith('event:')) {
                  eventType = line.slice(6).trim();
                } else if (line.startsWith('data:')) {
                  data = line.slice(5).trim();
                } else if (line.startsWith('id:')) {
                  lastEventId = line.slice(3).trim();
                }
              }

              const messageEvent = new MessageEvent(eventType, {
                data,
                lastEventId,
              });

              const handlers = listeners.get(eventType);
              if (handlers) {
                handlers.forEach((h) => h(messageEvent));
              }
            }
          });

          res.on('error', () => {
            if (!closed) es.onerror?.(new Event('error'));
          });
        },
      );

      req.on('error', () => {
        if (!closed) es.onerror?.(new Event('error'));
      });

      req.end();
      activeReq = req;
    })
    .catch(() => {
      if (!closed) {
        es.readyState = 2;
        es.onerror?.(new Event('error'));
      }
    });

  return es as unknown as EventSource;
}

function createLiveClient(fetchImpl?: typeof fetch): HttpApiClient {
  return new HttpApiClient({
    baseUrl: BACKEND_URL,
    fetchImpl,
    eventSourceFactory: createRealHttpEventSource,
  });
}

async function submitSaveNoteRequest(
  user: ReturnType<typeof userEvent.setup>,
  content: string,
): Promise<HTMLElement> {
  const newSessionButton = screen.getAllByRole('button', { name: 'New session' })[0];
  if (!newSessionButton) throw new Error('The New session control was not rendered.');
  await user.click(newSessionButton);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Creating session' })).not.toBeInTheDocument(),
  );

  const startButton = await screen.findByRole('button', { name: 'Start session' });
  await waitFor(() => expect(startButton).toBeEnabled());
  await user.click(startButton);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
  );

  const requestInput = await screen.findByRole('textbox', { name: 'Text request input' });
  await waitFor(() => expect(requestInput).toBeEnabled());
  await user.type(requestInput, `Please save note: ${content}`);
  await user.click(screen.getByRole('button', { name: 'Send request' }));

  const approval = await screen.findByRole('region', { name: 'Tool approval' });
  await within(approval).findByText('Approval requested');
  return approval;
}

async function openApprovalReview(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  const approval = screen.getByRole('region', { name: 'Tool approval' });
  await user.click(within(approval).getByRole('button', { name: /Review .* request/ }));
  return screen.findByRole('dialog', { name: 'Review tool approval' });
}

async function getBackendExecutionCount(): Promise<number> {
  const response = await fetch(`${BACKEND_URL}/api/v1/health/aggregate`);
  expect(response.ok).toBe(true);
  const payload: unknown = await response.json();
  if (typeof payload !== 'object' || payload === null || !('checks' in payload)) {
    throw new Error('Backend aggregate health response has no checks object.');
  }
  const checks = payload.checks;
  if (typeof checks !== 'object' || checks === null || !('workflow_gateway' in checks)) {
    throw new Error('Backend aggregate health response has no workflow gateway status.');
  }
  const workflow = checks.workflow_gateway;
  if (
    typeof workflow !== 'object' ||
    workflow === null ||
    !('executed_tools_count' in workflow) ||
    typeof workflow.executed_tools_count !== 'number'
  ) {
    throw new Error('Backend workflow health response has no execution count.');
  }
  return workflow.executed_tools_count;
}

async function assertBackendDemoMode(): Promise<void> {
  const health = await createLiveClient().healthCheck();
  expect(health.mock_mode).toBe(true);
  expect(await readNoteFiles()).toEqual([]);
}

async function readNoteFiles(): Promise<string[]> {
  if (!NOTES_DIRECTORY) {
    throw new Error('NOTES_DIR must point to an isolated directory for live-backend tests.');
  }
  const fs = await fsPromise;
  return (fs.default ?? fs).readdirSync(NOTES_DIRECTORY);
}

describeLiveBackend('Started Backend End-to-End Integration Test', () => {
  const client = new HttpApiClient({
    baseUrl: BACKEND_URL,
    eventSourceFactory: createRealHttpEventSource,
  });

  describeLiveBackend('Live UI approval journeys against the backend demo adapter', () => {
    it('completes an approved note through the live UI and backend approval route without writing a file', async () => {
      await assertBackendDemoMode();
      const executionsBefore = await getBackendExecutionCount();
      const approvalRequests: string[] = [];
      const nativeFetch = globalThis.fetch.bind(globalThis);
      const fetchImpl: typeof fetch = async (input, init) => {
        const requestUrl =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (requestUrl.endsWith('/api/v1/approvals')) approvalRequests.push(requestUrl);
        return nativeFetch(input, init);
      };
      const user = userEvent.setup();
      const { unmount } = render(
        React.createElement(App, { client: createLiveClient(fetchImpl), mode: 'live' }),
      );

      try {
        await waitFor(() =>
          expect(screen.getByLabelText('Application mode')).toHaveTextContent('LIVE'),
        );
        await submitSaveNoteRequest(user, 'Completion journey integration note.');
        const dialog = await openApprovalReview(user);
        await user.click(within(dialog).getByRole('button', { name: /Approve action/ }));

        expect(
          await screen.findByText(/Decision recorded · approved_and_executed/),
        ).toBeInTheDocument();
        expect(approvalRequests).toHaveLength(1);
        expect(await getBackendExecutionCount()).toBe(executionsBefore + 1);
        expect(await readNoteFiles()).toEqual([]);
      } finally {
        unmount();
      }
    }, 15_000);

    it('rejects a note through the live backend approval route without dispatching or writing', async () => {
      await assertBackendDemoMode();
      const executionsBefore = await getBackendExecutionCount();
      const approvalRequests: string[] = [];
      const nativeFetch = globalThis.fetch.bind(globalThis);
      const fetchImpl: typeof fetch = async (input, init) => {
        const requestUrl =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (requestUrl.endsWith('/api/v1/approvals')) approvalRequests.push(requestUrl);
        return nativeFetch(input, init);
      };
      const user = userEvent.setup();
      const { unmount } = render(
        React.createElement(App, { client: createLiveClient(fetchImpl), mode: 'live' }),
      );

      try {
        await waitFor(() =>
          expect(screen.getByLabelText('Application mode')).toHaveTextContent('LIVE'),
        );
        const approval = await submitSaveNoteRequest(user, 'Rejection journey integration note.');
        const dialog = await openApprovalReview(user);
        await user.click(within(dialog).getByRole('button', { name: /Reject action/ }));

        expect(
          await within(approval).findByText(/Rejected\. No action was taken\./),
        ).toBeInTheDocument();
        expect(approvalRequests).toHaveLength(1);
        expect(await getBackendExecutionCount()).toBe(executionsBefore);
        expect(await readNoteFiles()).toEqual([]);
      } finally {
        unmount();
      }
    }, 15_000);

    it('recovers from a pre-dispatch approval timeout, with zero writes until retry', async () => {
      await assertBackendDemoMode();
      const executionsBefore = await getBackendExecutionCount();
      const nativeFetch = globalThis.fetch.bind(globalThis);
      let approvalAttempts = 0;
      let backendApprovalRequests = 0;
      const fetchImpl: typeof fetch = async (input, init) => {
        const requestUrl =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (requestUrl.endsWith('/api/v1/approvals')) {
          approvalAttempts += 1;
          if (approvalAttempts === 1) {
            return new Response(
              JSON.stringify({ error: { code: 'GATEWAY_TIMEOUT', message: 'Timed out' } }),
              { status: 504, headers: { 'Content-Type': 'application/json' } },
            );
          }
          backendApprovalRequests += 1;
        }
        return nativeFetch(input, init);
      };
      const user = userEvent.setup();
      const { unmount } = render(
        React.createElement(App, { client: createLiveClient(fetchImpl), mode: 'live' }),
      );

      try {
        await waitFor(() =>
          expect(screen.getByLabelText('Application mode')).toHaveTextContent('LIVE'),
        );
        await submitSaveNoteRequest(user, 'Timeout recovery integration note.');
        const dialog = await openApprovalReview(user);
        await user.click(within(dialog).getByRole('button', { name: /Approve action/ }));

        const timeoutHeading = await screen.findByText('Decision request timed out');
        expect(timeoutHeading).toBeInTheDocument();
        const retryButton = screen.getByRole('button', { name: 'Retry' });
        expect(retryButton).toBeEnabled();
        expect(await getBackendExecutionCount()).toBe(executionsBefore);
        expect(await readNoteFiles()).toEqual([]);

        await user.click(retryButton);
        expect(
          await screen.findByText(/Decision recorded · approved_and_executed/),
        ).toBeInTheDocument();
        expect(approvalAttempts).toBe(2);
        expect(backendApprovalRequests).toBe(1);
        expect(await getBackendExecutionCount()).toBe(executionsBefore + 1);
        expect(await readNoteFiles()).toEqual([]);
      } finally {
        unmount();
      }
    }, 15_000);
  });

  it('runs the full lifecycle against the started backend: health check, session create, resume, SSE event stream, workflow steps, approval decision, audio upload, failure cases, and stop', async () => {
    const idempotencyKeyPrefix = `live-integration-${globalThis.crypto.randomUUID()}`;

    // 1. Health check against started backend
    const health = await client.healthCheck();
    expect(health.status).toBe('ok');
    expect(health.service).toBe('voice-copilot-backend');

    // 2. Session creation on real backend (POST /api/v1/sessions)
    const createSessionRequest = {
      title: 'End-to-End Live Backend Integration Session',
    };
    const createKey = `${idempotencyKeyPrefix}-create`;
    const session = await client.createSession(createSessionRequest, { idempotencyKey: createKey });
    const repeatedCreate = await client.createSession(createSessionRequest, {
      idempotencyKey: createKey,
    });
    expect(session.id).toMatch(/^session-[a-f0-9]+$/);
    expect(session.title).toBe('End-to-End Live Backend Integration Session');
    expect(session.status).toBe('ready');
    expect(repeatedCreate.id).toBe(session.id);

    // 3. Start / resume session on real backend (POST /api/v1/sessions/{id}/resume)
    const activeSession = await client.startSession(
      { session_id: session.id },
      { idempotencyKey: `${idempotencyKeyPrefix}-resume` },
    );
    expect(activeSession.id).toBe(session.id);
    expect(activeSession.status).toBe('active');

    // 4. Connect to live SSE event stream on real backend
    const receivedMessages: SessionStreamMessage[] = [];
    const statusChanges: SessionEventStreamStatus[] = [];

    const unsubscribe = client.subscribeToSessionEvents(
      { session_id: session.id },
      {
        onEvent: (msg) => {
          receivedMessages.push(msg);
        },
        onStatusChange: (status) => {
          statusChanges.push(status);
        },
        onError: (err) => {
          console.error('SSE Error:', err);
        },
      },
    );

    // Give SSE time to connect
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(statusChanges).toContain('connected');

    // 5. Run pipeline on real backend triggering Audio -> STT -> Reasoning -> Workflow Policy
    // Use prompt containing "export" to trigger Risk Level C (Sensitive Action requiring human approval)
    const pipelineResponse = await client.runPipeline({
      session_id: session.id,
      input_text: 'Please export the assignment summary to PDF format',
    });

    expect(pipelineResponse.session_id).toBe(session.id);
    expect(pipelineResponse.transcript).toBe('Please export the assignment summary to PDF format');
    expect(pipelineResponse.status).toBe('waiting_approval');
    expect(pipelineResponse.steps).toHaveLength(4);
    expect(pipelineResponse.steps[0].module).toBe('audio');
    expect(pipelineResponse.steps[1].module).toBe('transcription');
    expect(pipelineResponse.steps[2].module).toBe('reasoning');
    expect(pipelineResponse.steps[3].module).toBe('workflow');
    expect(pipelineResponse.workflow.approval_required).toBe(true);

    const actionId = String(pipelineResponse.workflow.action_id);
    expect(actionId).toMatch(/^act-[a-f0-9]+/);
    expect(pipelineResponse.workflow).toMatchObject({
      session_id: session.id,
      tool_name: 'file_export',
      risk_level: 'C',
      approval_required: true,
      workflow_id: `workflow-${session.id}`,
      step_id: actionId,
      correlation_id: pipelineResponse.correlation_id,
    });
    expect(pipelineResponse.workflow.operation_summary).toBe('Export file as PDF');
    expect(pipelineResponse.workflow.affected_resource).toBe('lecture_notes.pdf');

    // Wait for SSE broadcast of events to arrive from backend
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(receivedMessages.length).toBeGreaterThanOrEqual(4);

    const approvalEvent = receivedMessages.find((m) => m.approvalRequest !== undefined);
    expect(approvalEvent).toBeDefined();
    expect(approvalEvent?.approvalRequest?.actionId).toBe(actionId);
    expect(approvalEvent?.approvalRequest?.toolName).toBe('file_export');
    expect(approvalEvent?.approvalRequest?.riskLevel).toBe('C');
    expect(approvalEvent?.approvalRequest?.operationSummary).toBe('Export file as PDF');
    expect(approvalEvent?.approvalRequest?.affectedResource).toBe('lecture_notes.pdf');
    expect(approvalEvent?.approvalRequest?.workflowId).toBe(`workflow-${session.id}`);
    expect(approvalEvent?.approvalRequest?.stepId).toBe(actionId);
    expect(approvalEvent?.approvalRequest?.correlationId).toBe(pipelineResponse.correlation_id);

    // 6. Submit approval decision on real backend (POST /api/v1/approvals)
    // 6a. Decision: Approve
    const approveResponse = await client.submitApprovalDecision({
      session_id: session.id,
      action_id: actionId,
      approved: true,
      reason: 'Approved for integration verification.',
    });
    expect(approveResponse.action_id).toBe(actionId);
    expect(approveResponse.status).toBe('approved_and_executed');
    expect(approveResponse.tool_status).toBe('executed');
    expect(approveResponse.session_id).toBe(session.id);
    expect(approveResponse.workflow_id).toBe(`workflow-${session.id}`);
    expect(approveResponse.step_id).toBe(actionId);
    expect(approveResponse.correlation_id).toBe(pipelineResponse.correlation_id);
    expect(approveResponse.message).toContain('Human approved action');
    expect(approveResponse.message).toContain('execution completed');
    await waitFor(() => {
      expect(
        receivedMessages.some(
          (message) =>
            message.event.type === 'workflow' &&
            message.event.stepId === actionId &&
            message.event.status === 'succeeded' &&
            message.event.correlationId === pipelineResponse.correlation_id &&
            message.relatedEvents?.some(
              (related) =>
                related.type === 'workflow' &&
                related.stepId === 'tool-execution' &&
                related.status === 'succeeded' &&
                related.correlationId === pipelineResponse.correlation_id,
            ),
        ),
      ).toBe(true);
    });

    // The backend rejects an opposite decision after an action is resolved.
    await expect(
      client.submitApprovalDecision({
        session_id: session.id,
        action_id: actionId,
        approved: false,
        reason: 'Rejected after approval for conflict verification.',
      }),
    ).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 409,
      apiError: { error: { code: 'STALE_APPROVAL_DECISION' } },
    });

    // 6b. Reject a different pending action.
    const rejectionPipeline = await client.runPipeline({
      session_id: session.id,
      input_text: 'Please export a separate assignment summary to PDF format',
    });
    expect(rejectionPipeline.status).toBe('waiting_approval');
    const rejectionActionId = String(rejectionPipeline.workflow.action_id);
    expect(rejectionActionId).toMatch(/^act-[a-f0-9]+/);
    expect(rejectionActionId).not.toBe(actionId);
    expect(rejectionPipeline.workflow.session_id).toBe(session.id);
    expect(rejectionPipeline.workflow.workflow_id).toBe(`workflow-${session.id}`);
    expect(rejectionPipeline.workflow.step_id).toBe(rejectionActionId);
    expect(rejectionPipeline.workflow.correlation_id).toBe(rejectionPipeline.correlation_id);

    const rejectResponse = await client.submitApprovalDecision({
      session_id: session.id,
      action_id: rejectionActionId,
      approved: false,
      reason: 'Rejected for integration verification.',
    });
    expect(rejectResponse.action_id).toBe(rejectionActionId);
    expect(rejectResponse.status).toBe('rejected_by_user');
    expect(rejectResponse.tool_status).toBe('cancelled');
    expect(rejectResponse.session_id).toBe(session.id);
    expect(rejectResponse.workflow_id).toBe(`workflow-${session.id}`);
    expect(rejectResponse.step_id).toBe(rejectionActionId);
    expect(rejectResponse.correlation_id).toBe(rejectionPipeline.correlation_id);
    expect(rejectResponse.message).toContain('Action was rejected');
    expect(rejectResponse.message).toContain('No execution was performed');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await waitFor(() => {
      expect(
        receivedMessages.some(
          (message) =>
            message.event.type === 'workflow' &&
            message.event.stepId === rejectionActionId &&
            message.event.status === 'rejected' &&
            message.event.correlationId === rejectionPipeline.correlation_id,
        ),
      ).toBe(true);
    });

    // 7. Audio upload path through real backend pipeline
    // Sends base64-encoded PCM audio
    const audioPipelineResponse = await client.runPipeline({
      session_id: session.id,
      audio_base64: 'AAECAwQFBgcICQoLDA0ODw==',
    });
    expect(audioPipelineResponse.session_id).toBe(session.id);
    expect(audioPipelineResponse.steps.some((s) => s.module === 'audio')).toBe(true);

    // 8. Result or failure verification against real backend
    // Requesting a non-existent session must fail with typed ErrorEnvelope 404
    await expect(client.getSession({ session_id: 'session-non-existent-999999' })).rejects.toThrow(
      ApiClientError,
    );

    try {
      await client.getSession({ session_id: 'session-non-existent-999999' });
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.status).toBe(404);
      expect(apiErr.apiError?.error.code).toBe('SESSION_NOT_FOUND');
      expect(apiErr.apiError?.error.correlation_id).toBeDefined();
      expect(apiErr.apiError?.error.message_safe_for_user).toContain('not found');
    }

    // 9. Stop / end session on real backend (POST /api/v1/sessions/{id}/stop)
    const endedSession = await client.endSession(
      { session_id: session.id },
      { idempotencyKey: `${idempotencyKeyPrefix}-stop` },
    );
    expect(endedSession.id).toBe(session.id);
    expect(endedSession.status).toBe('ended');

    // Cleanup SSE stream connection
    unsubscribe();
  }, 20_000);
});

describeLiveBackend('Live Text-Pipeline Action Smoke Test', () => {
  const client = new HttpApiClient({
    baseUrl: BACKEND_URL,
    eventSourceFactory: createRealHttpEventSource,
  });

  it('smoke test: verifies live text-pipeline action calls the real backend and returns a clear success response', async () => {
    // 1. Create session on the real backend
    const session = await client.createSession({
      title: 'Smoke Test Live Text Pipeline Session',
    });
    expect(session.id).toMatch(/^session-[a-f0-9]+$/);
    expect(session.status).toBe('ready');

    // 2. Start session on the real backend
    const activeSession = await client.startSession({ session_id: session.id });
    expect(activeSession.id).toBe(session.id);
    expect(activeSession.status).toBe('active');

    // 3. Call live text-pipeline action against the real backend
    const promptText = 'Help me plan a focused product design review.';
    const response = await client.runPipeline({
      session_id: session.id,
      input_text: promptText,
    });

    // 4. Verify clear success: real backend executed all pipeline stages
    expect(response.session_id).toBe(session.id);
    expect(response.status).toBe('completed');
    expect(response.transcript).toBe(promptText);
    expect(response.ai_response).toBeDefined();
    expect(response.ai_response.length).toBeGreaterThan(0);
    expect(response.ai_response).toContain('AI Co-Pilot Answer:');
    expect(response.steps).toHaveLength(4);
    expect(response.steps.map((s) => s.module)).toEqual([
      'audio',
      'transcription',
      'reasoning',
      'workflow',
    ]);
    expect(response.total_latency_ms).toBeGreaterThan(0);
    expect(response.correlation_id).toBeDefined();

    // 5. Clean up real backend session
    const ended = await client.endSession({ session_id: session.id });
    expect(ended.status).toBe('ended');
  }, 10_000);

  it('smoke test: verifies live text-pipeline action calls the real backend and returns a clear typed error when session is invalid', async () => {
    const invalidSessionId = 'session-invalid-smoke-999999';

    try {
      await client.runPipeline({
        session_id: invalidSessionId,
        input_text: 'Help me plan a focused product design review.',
      });
      expect.fail('Expected runPipeline to fail for non-existent session');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.status).toBe(404);
      expect(apiErr.apiError).toBeDefined();
      expect(apiErr.apiError?.error.code).toBe('SESSION_NOT_FOUND');
      expect(apiErr.apiError?.error.message_safe_for_user).toBe(
        `Session '${invalidSessionId}' not found.`,
      );
      expect(apiErr.apiError?.error.correlation_id).toBeDefined();
    }
  }, 10_000);

  it('smoke test: verifies live UI text-pipeline action calls real backend and updates UI status on success', async () => {
    const user = userEvent.setup();
    const { unmount } = render(React.createElement(App, { client, mode: 'live' }));

    try {
      // Create session on real backend via UI
      const newSessionBtn = screen.getAllByRole('button', { name: 'New session' })[0];
      await user.click(newSessionBtn);

      const startButton = await screen.findByRole('button', { name: 'Start session' });
      await waitFor(() => expect(startButton).toBeEnabled());
      await user.click(startButton);

      // Verify "Run sample workflow" is rendered and enabled
      const runPipelineBtn = await screen.findByRole('button', { name: 'Run sample workflow' });
      await waitFor(() => expect(runPipelineBtn).toBeEnabled());

      // Trigger live text-pipeline action calling real backend
      await user.click(runPipelineBtn);

      // Verify clear success feedback from backend
      const successStatus = await screen.findByText(
        'Sample workflow submitted. Progress will appear from backend events.',
      );
      expect(successStatus).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByRole('status', { name: 'Application updates' })).toHaveTextContent(
          'Sample workflow submitted. Progress will appear from backend events.',
        ),
      );
    } finally {
      unmount();
    }
  }, 15_000);

  it('smoke test: verifies live UI text-pipeline action surfaces clear error feedback when pipeline execution fails', async () => {
    const user = userEvent.setup();
    const errorClient = Object.assign(Object.create(client), {
      runPipeline: async () => {
        throw new ApiClientError(
          'http',
          500,
          {
            error: {
              code: 'PIPELINE_ERROR',
              message: 'Internal gateway error',
              message_safe_for_user: 'Pipeline service temporarily unavailable.',
              retryable: false,
              correlation_id: 'corr-simulated',
              request_id: 'req-simulated',
            },
          },
          'Pipeline service temporarily unavailable.',
        );
      },
    });

    const { unmount } = render(React.createElement(App, { client: errorClient, mode: 'live' }));
    try {
      const errorNewSessionBtn = screen.getAllByRole('button', { name: 'New session' })[0];
      await user.click(errorNewSessionBtn);

      const errorStartBtn = await screen.findByRole('button', { name: 'Start session' });
      await waitFor(() => expect(errorStartBtn).toBeEnabled());
      await user.click(errorStartBtn);

      const errorRunBtn = await screen.findByRole('button', { name: 'Run sample workflow' });
      await waitFor(() => expect(errorRunBtn).toBeEnabled());
      await user.click(errorRunBtn);

      const errorAlert = await screen.findByRole('alert');
      expect(errorAlert).toHaveTextContent(
        'Could not run the sample workflow. Pipeline service temporarily unavailable.',
      );
    } finally {
      unmount();
    }
  }, 15_000);
});
