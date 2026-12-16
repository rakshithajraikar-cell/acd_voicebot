import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  BackendMockApiClient,
  HttpApiClient,
  type SessionEventStreamHandlers,
} from '../api/client';
import type { IdempotencyKey } from '../api/contracts';
import { resolveApiClientConfiguration } from '../api/configuredClient';
import App from '../App';

function setupBrowserAudioEnvironment() {
  const track = { stop: vi.fn(), kind: 'audio', enabled: true };
  const stream = {
    getTracks: vi.fn(() => [track]),
    getAudioTracks: vi.fn(() => [track]),
  } as unknown as MediaStream;

  class MockAudioContext {
    sampleRate = 16000;
    state: AudioContextState = 'running';
    destination = {};
    resume = vi.fn().mockResolvedValue(undefined);
    close = vi.fn().mockResolvedValue(undefined);
    createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
    createScriptProcessor = vi.fn(() => ({
      onaudioprocess: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
    createGain = vi.fn(() => ({
      gain: { value: 0 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
  }

  const getUserMedia = vi.fn().mockResolvedValue(stream);
  const originalMediaDevices = navigator.mediaDevices;
  const originalAudioContext = window.AudioContext;

  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia },
    configurable: true,
    writable: true,
  });
  window.AudioContext = MockAudioContext as unknown as typeof AudioContext;

  return {
    getUserMedia,
    track,
    restore: () => {
      Object.defineProperty(navigator, 'mediaDevices', {
        value: originalMediaDevices,
        configurable: true,
        writable: true,
      });
      window.AudioContext = originalAudioContext;
    },
  };
}

class SpyMockApiClient extends BackendMockApiClient {
  constructor(
    private readonly executeSpy: ReturnType<typeof vi.fn>,
    options: ConstructorParameters<typeof BackendMockApiClient>[0] = {},
  ) {
    super(options);
  }

  protected override executeMockAction(
    actionId: string,
    sessionId: string,
    idempotencyKey?: IdempotencyKey,
  ) {
    this.executeSpy(actionId, sessionId, idempotencyKey);
    return super.executeMockAction(actionId, sessionId, idempotencyKey);
  }
}

async function startLiveAppSession(
  user: ReturnType<typeof userEvent.setup>,
  client: SpyMockApiClient,
) {
  let streamHandlers: SessionEventStreamHandlers | undefined;
  vi.spyOn(client, 'subscribeToSessionEvents').mockImplementation((_request, handlers) => {
    streamHandlers = handlers;
    handlers.onStatusChange?.('connected');
    return () => handlers.onStatusChange?.('disconnected');
  });

  render(<App client={client} mode="live" />);

  await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
  const startButton = await screen.findByRole('button', { name: 'Start session' });
  await waitFor(() => expect(startButton).toBeEnabled());
  await user.click(startButton);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
  );
  await waitFor(() => expect(streamHandlers).toBeDefined());

  return { streamHandlers: streamHandlers! };
}

describe('Voice Co-Pilot behavior-focused user journeys', () => {
  it('covers typing and listening labels, transcript received, processing, plan ready, approval requested, and approve then completed', async () => {
    const user = userEvent.setup();
    const audioEnv = setupBrowserAudioEnvironment();
    const executionSpy = vi.fn();
    const client = new SpyMockApiClient(executionSpy, {
      createId: () => 'session-happy',
      journeyOutcome: 'completion',
    });

    try {
      const { streamHandlers } = await startLiveAppSession(user, client);

      // 1. Typing label: idle before typing, shows "Typing" when typing
      const inputStage = screen.getByLabelText('Input stage');
      expect(inputStage).not.toHaveTextContent('Listening…');
      const textbox = screen.getByRole('textbox', { name: 'Text request input' });
      await user.type(textbox, 'Summarize the document and save a note.');
      expect(inputStage).toHaveTextContent('Typing');

      // 2. Listening label: shown only after explicitly starting the microphone
      const voicePanel = screen.getByRole('region', { name: 'Voice input' });
      await user.click(
        within(voicePanel).getByRole('button', { name: /Start recording · request microphone/ }),
      );
      expect(audioEnv.getUserMedia).toHaveBeenCalledOnce();
      expect(inputStage).toHaveTextContent('Listening…');
      expect(within(voicePanel).getByText(/Listening… Recording/)).toBeInTheDocument();
      await user.click(within(voicePanel).getByRole('button', { name: 'Discard recording' }));
      expect(inputStage).not.toHaveTextContent('Listening…');

      // 3. Transcript received: interim then final in Conversation transcript
      act(() => {
        streamHandlers.onEvent({
          eventId: 'evt-interim',
          sequence: 1,
          event: {
            type: 'user',
            id: 'evt-interim',
            segmentId: 'seg-user-1',
            isFinal: false,
            revision: 1,
            timestamp: '2026-12-06T10:00:00.000Z',
            speaker: 'You',
            text: 'Summarize the document',
          },
        });
      });

      const transcriptRegion = await screen.findByRole('region', {
        name: 'Conversation transcript',
      });
      expect(within(transcriptRegion).getByText('Listening · interim')).toBeInTheDocument();
      expect(within(transcriptRegion).queryByText('Transcript received')).not.toBeInTheDocument();

      act(() => {
        streamHandlers.onEvent({
          eventId: 'evt-final',
          sequence: 2,
          event: {
            type: 'user',
            id: 'evt-final',
            segmentId: 'seg-user-1',
            isFinal: true,
            revision: 2,
            timestamp: '2026-12-06T10:00:01.000Z',
            speaker: 'You',
            text: 'Summarize the document and save a note.',
          },
        });
      });

      expect(within(transcriptRegion).getByText('Transcript received')).toBeInTheDocument();
      expect(
        within(transcriptRegion).getByText('Summarize the document and save a note.'),
      ).toBeInTheDocument();
      expect(within(transcriptRegion).queryByText('Listening · interim')).not.toBeInTheDocument();

      // 4. Processing -> 5. Plan ready
      const progressRegion = screen.getByRole('region', { name: 'Progress' });
      act(() => {
        streamHandlers.onEvent({
          eventId: 'evt-processing',
          sequence: 3,
          event: {
            type: 'workflow',
            id: 'evt-processing',
            workflowId: 'demo-completion-wf',
            stepId: 'read-doc',
            stepTitle: 'Read document',
            status: 'processing',
            timestamp: '2026-12-06T10:00:02.000Z',
          },
        });
      });
      expect(within(progressRegion).getByText('Processing…')).toBeInTheDocument();
      expect(within(progressRegion).getByText('Processing your request…')).toBeInTheDocument();

      act(() => {
        streamHandlers.onEvent({
          eventId: 'evt-plan',
          sequence: 4,
          event: {
            type: 'workflow',
            id: 'evt-plan',
            workflowId: 'wf-1',
            stepId: 'read-doc',
            stepTitle: 'Read document',
            status: 'plan_ready',
            timestamp: '2026-12-06T10:00:03.000Z',
            detail: 'Summary plan ready for review.',
          },
        });
      });
      expect(within(progressRegion).getByText('Plan ready')).toBeInTheDocument();
      expect(within(progressRegion).getByText(/Plan ready ·/)).toBeInTheDocument();
      expect(
        within(progressRegion).getByText('Summary plan ready for review.'),
      ).toBeInTheDocument();

      // 6. Approval requested (via runPipeline returning waiting_approval)
      await user.click(screen.getByRole('button', { name: 'Send request' }));
      const approvalRegion = screen.getByRole('region', { name: 'Tool approval' });

      // MockApiClient.runPipeline returns action_id without tool_name unless provided,
      // so verify streamed tool_approval_required triggers Approval requested cleanly:
      act(() => {
        streamHandlers.onEvent({
          eventId: 'evt-approval',
          sequence: 5,
          event: {
            type: 'workflow',
            id: 'evt-approval',
            workflowId: 'demo-completion-wf',
            stepId: 'mock-action-session-happy',
            stepTitle: 'save_note',
            status: 'awaiting-approval',
            timestamp: '2026-12-06T10:00:04.000Z',
            detail: 'Save summary as a note.',
          },
          approvalRequest: {
            eventId: 'evt-approval',
            sessionId: 'session-happy',
            actionId: 'mock-action-session-happy',
            toolName: 'save_note',
            riskLevel: 'B',
            message: 'Save summary as a note.',
            operationSummary: 'Save summary as a note.',
            affectedResource: 'workspace/summary-note.md',
            workflowId: 'demo-completion-wf',
            stepId: 'mock-action-session-happy',
            correlationId: 'demo-completion-correlation',
          },
        });
      });

      expect(within(approvalRegion).getByText('Approval requested')).toBeInTheDocument();
      expect(within(approvalRegion).getByText('Awaiting approval')).toBeInTheDocument();
      expect(
        within(approvalRegion).getByText('Save summary as a note.'),
      ).toBeInTheDocument();
      expect(within(approvalRegion).getByText('B')).toBeInTheDocument();

      // 7. Approve then completed (verifying executionSpy is called once)
      expect(executionSpy).not.toHaveBeenCalled();
      await user.click(within(approvalRegion).getByRole('button', { name: /Approve action/ }));
      await waitFor(() => expect(executionSpy).toHaveBeenCalledTimes(1));
      expect(executionSpy).toHaveBeenCalledWith(
        'mock-action-session-happy',
        'session-happy',
        expect.stringMatching(/^req-approval-/),
      );
      act(() => {
        streamHandlers.onEvent({
          eventId: 'evt-approval-resolved',
          sequence: 6,
          event: {
            type: 'workflow',
            id: 'evt-approval-resolved',
            workflowId: 'demo-completion-wf',
            stepId: 'mock-action-session-happy',
            stepTitle: 'save_note',
            status: 'succeeded',
            timestamp: '2026-12-06T10:00:05.000Z',
            detail: 'Approval decision recorded.',
          },
          relatedEvents: [
            {
              type: 'workflow',
              id: 'evt-action-completed',
              workflowId: 'demo-completion-wf',
              stepId: 'tool-execution',
              stepTitle: 'save_note execution',
              status: 'succeeded',
              timestamp: '2026-12-06T10:00:06.000Z',
              detail: 'Action completed.',
            },
          ],
        });
      });
      expect(await within(progressRegion).findByText('Action completed')).toBeInTheDocument();
    } finally {
      audioEnv.restore();
    }
  }, 10000);

  it('rejects without ever calling the execution spy and offers Start a new request recovery', async () => {
    const user = userEvent.setup();
    const executionSpy = vi.fn();
    const client = new SpyMockApiClient(executionSpy, {
      createId: () => 'session-reject',
      journeyOutcome: 'rejection',
    });

    const { streamHandlers } = await startLiveAppSession(user, client);

    await user.type(
      screen.getByRole('textbox', { name: 'Text request input' }),
      'Delete archived notes.',
    );
    await user.click(screen.getByRole('button', { name: 'Send request' }));

    act(() => {
      streamHandlers.onEvent({
        eventId: 'evt-rej-approval',
        sequence: 1,
        event: {
          type: 'workflow',
          id: 'evt-rej-approval',
          workflowId: 'demo-rejection-wf',
          stepId: 'mock-action-session-reject',
          stepTitle: 'delete_notes',
          status: 'awaiting-approval',
          timestamp: '2026-12-06T10:00:01.000Z',
          detail: 'Delete archived notes.',
        },
        approvalRequest: {
          eventId: 'evt-rej-approval',
          sessionId: 'session-reject',
          actionId: 'mock-action-session-reject',
          toolName: 'delete_notes',
          riskLevel: 'C',
          message: 'Delete archived notes.',
          operationSummary: 'Delete archived notes.',
          affectedResource: 'workspace/archived-notes',
          workflowId: 'demo-rejection-wf',
          stepId: 'mock-action-session-reject',
          correlationId: 'demo-rejection-correlation',
        },
      });
    });

    const approvalRegion = screen.getByRole('region', { name: 'Tool approval' });
    const progressRegion = screen.getByRole('region', { name: 'Progress' });

    await user.click(within(approvalRegion).getByRole('button', { name: /Reject action/ }));

    const rejectionMatches = await within(approvalRegion).findAllByText(
      /Rejected\. No action was taken\./,
    );
    expect(rejectionMatches.length).toBeGreaterThanOrEqual(1);
    act(() => {
      streamHandlers.onEvent({
        eventId: 'evt-rej-resolved',
        sequence: 2,
        event: {
          type: 'workflow',
          id: 'evt-rej-resolved',
          workflowId: 'demo-rejection-wf',
          stepId: 'mock-action-session-reject',
          stepTitle: 'delete_notes',
          status: 'rejected',
          timestamp: '2026-12-06T10:00:02.000Z',
          detail: 'Approval rejected; action will not execute.',
        },
      });
    });
    expect(within(progressRegion).getByText('Rejected')).toBeInTheDocument();
    expect(within(progressRegion).queryByText('Action completed')).not.toBeInTheDocument();
    expect(executionSpy).not.toHaveBeenCalled();

    await user.click(within(approvalRegion).getByRole('button', { name: 'Start a new request' }));
    expect(screen.getByRole('textbox', { name: 'Text request input' })).toHaveFocus();
  });

  it('covers timeout with retry, offline Check connection, and generic failure with Retry or Edit request', async () => {
    const user = userEvent.setup();
    const executionSpy = vi.fn();
    const client = new SpyMockApiClient(executionSpy, {
      createId: () => 'session-failures',
      journeyOutcome: 'timeout',
    });

    await startLiveAppSession(user, client);

    const progressRegion = screen.getByRole('region', { name: 'Progress' });
    await user.type(
      screen.getByRole('textbox', { name: 'Text request input' }),
      'Summarize project risks.',
    );
    await user.click(screen.getByRole('button', { name: 'Send request' }));

    // 1. Timeout on first attempt (MockApiClient journeyOutcome: 'timeout')
    await waitFor(() =>
      expect(document.querySelector('.live-backend-failure-pipeline')).toHaveTextContent(
        'Request timed out',
      ),
    );
    const timeoutAlert = document.querySelector<HTMLElement>('.live-backend-failure-pipeline');
    if (!timeoutAlert) throw new Error('Pipeline timeout panel was not rendered.');
    expect(within(timeoutAlert).getByText('Request timed out')).toBeInTheDocument();
    expect(within(progressRegion).queryByText(/Plan ready/)).not.toBeInTheDocument();

    // Retry succeeds on second attempt
    await user.click(within(timeoutAlert).getByRole('button', { name: 'Retry live connection' }));
    expect(await within(progressRegion).findByText(/Plan ready/)).toBeInTheDocument();

    // 2. Offline / network error shows "Check connection" and Retry
    vi.spyOn(client, 'runPipeline').mockRejectedValueOnce(
      new ApiClientError('network', undefined, undefined, 'Connection dropped.'),
    );
    await user.click(screen.getByRole('button', { name: 'Run sample workflow' }));

    await waitFor(() =>
      expect(document.querySelector('.live-backend-failure-pipeline')).toHaveTextContent(
        'Check connection',
      ),
    );
    const offlineAlert = document.querySelector<HTMLElement>('.live-backend-failure-pipeline');
    if (!offlineAlert) throw new Error('Pipeline offline panel was not rendered.');
    expect(within(offlineAlert).getByText(/Check connection/)).toBeInTheDocument();
    expect(
      within(offlineAlert).getByRole('button', { name: 'Retry live connection' }),
    ).toBeEnabled();

    // 3. Generic processing failure shows message + Retry or Edit request
    vi.spyOn(client, 'runPipeline').mockRejectedValueOnce(
      new ApiClientError(
        'http',
        500,
        {
          error: {
            code: 'PIPELINE_FAILED',
            message: 'Backend error',
            message_safe_for_user: 'Unable to process request right now.',
            correlation_id: 'corr-generic',
          },
        },
        'Unable to process request right now.',
      ),
    );
    await user.click(within(offlineAlert).getByRole('button', { name: 'Retry live connection' }));

    await waitFor(() =>
      expect(document.querySelector('.live-backend-failure-pipeline')).toHaveTextContent(
        'HTTP error 500',
      ),
    );
    const errorAlert = document.querySelector<HTMLElement>('.live-backend-failure-pipeline');
    if (!errorAlert) throw new Error('Pipeline error panel was not rendered.');
    expect(within(errorAlert).getByText('HTTP error 500')).toBeInTheDocument();
    expect(errorAlert).toHaveTextContent('Unable to process request right now.');
    expect(within(errorAlert).getByRole('button', { name: 'Retry live connection' })).toBeEnabled();
    expect(within(errorAlert).getByRole('button', { name: 'Switch to demo mode' })).toBeEnabled();

    expect(executionSpy).not.toHaveBeenCalled();
  });

  it('selects deterministic demo scenarios via visible control ("completion", "rejection", "timeout-recovery") with no backend URL or API keys', async () => {
    const user = userEvent.setup();
    render(<App mode="demo" />);

    const scenarioSelect = screen.getByRole('combobox', { name: 'Demo scenario' });
    const runScenarioButton = screen.getByRole('button', { name: 'Run demo scenario' });

    // 1. Completion scenario: transcript -> plan -> approval -> Approve -> execution -> success
    await user.selectOptions(scenarioSelect, 'completion');
    expect(screen.getByText('demo-session-completion')).toBeInTheDocument();
    await user.click(runScenarioButton);

    const transcriptRegion = await screen.findByRole(
      'region',
      { name: 'Conversation transcript' },
      { timeout: 4000 },
    );
    const progressRegion = screen.getByRole('region', { name: 'Progress' });
    const approvalRegion = screen.getByRole('region', { name: 'Tool approval' });
    expect(await within(transcriptRegion).findByText('Transcript received')).toBeInTheDocument();
    expect(await within(progressRegion).findByText(/^Plan ready ·/)).toBeInTheDocument();
    expect(await within(approvalRegion).findByText('Approval requested')).toBeInTheDocument();
    await user.click(within(approvalRegion).getByRole('button', { name: /Approve action/ }));
    expect(
      await within(progressRegion).findByText('Action completed', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(
      await within(transcriptRegion).findByText(/Summary note completed in demo mode/),
    ).toBeInTheDocument();

    // 2. Timeout-recovery scenario: approval times out -> explicit same-key Retry succeeds
    await user.selectOptions(scenarioSelect, 'timeout-recovery');
    expect(screen.getByText('demo-session-timeout-recovery')).toBeInTheDocument();
    await user.click(runScenarioButton);

    const retryTranscriptRegion = await screen.findByRole(
      'region',
      { name: 'Conversation transcript' },
      { timeout: 4000 },
    );
    const retryApprovalRegion = await screen.findByRole('region', { name: 'Tool approval' });
    expect(
      await within(retryTranscriptRegion).findByText('Transcript received'),
    ).toBeInTheDocument();
    expect(await within(progressRegion).findByText(/^Plan ready ·/)).toBeInTheDocument();
    expect(await within(retryApprovalRegion).findByText('Approval requested')).toBeInTheDocument();
    await user.click(within(retryApprovalRegion).getByRole('button', { name: /Approve action/ }));

    await within(retryApprovalRegion).findByText('Decision request timed out');
    const timeoutAlert = within(retryApprovalRegion)
      .getByText('Decision request timed out')
      .closest<HTMLElement>('.approval-backend-error');
    if (!timeoutAlert) throw new Error('Approval timeout panel was not rendered.');
    expect(within(timeoutAlert).getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(await within(retryTranscriptRegion).findByText('Transcript received')).toBeInTheDocument();
    expect(await within(progressRegion).findByText(/^Plan ready ·/)).toBeInTheDocument();

    await user.click(within(timeoutAlert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Retrying…')).toBeInTheDocument();
    expect(
      await within(progressRegion).findByText('Action completed', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
  }, 12000);

  it('verifies rejection demo scenario completes with "Rejected. No action was taken." and zero execution calls', async () => {
    const user = userEvent.setup();
    const executionSpy = vi.fn();
    const rejectionClient = new SpyMockApiClient(executionSpy, {
      demoScenario: 'rejection',
      deferStreamUntilPipeline: true,
      createId: () => 'demo-session-rejection',
    });
    render(<App client={rejectionClient} mode="demo" demoScenario="rejection" />);

    const runScenarioButton = screen.getByRole('button', { name: 'Run demo scenario' });
    await user.click(runScenarioButton);

    const transcriptRegion = await screen.findByRole(
      'region',
      { name: 'Conversation transcript' },
      { timeout: 4000 },
    );
    const progressRegion = screen.getByRole('region', { name: 'Progress' });
    const approvalRegion = screen.getByRole('region', { name: 'Tool approval' });
    expect(await within(transcriptRegion).findByText('Transcript received')).toBeInTheDocument();
    expect(await within(progressRegion).findByText(/^Plan ready ·/)).toBeInTheDocument();
    expect(await within(approvalRegion).findByText('Approval requested')).toBeInTheDocument();

    await user.click(within(approvalRegion).getByRole('button', { name: /Reject action/ }));
    const rejectionMatches = await within(approvalRegion).findAllByText(
      /Rejected\. No action was taken\./,
    );
    expect(rejectionMatches.length).toBeGreaterThanOrEqual(1);
    expect(within(progressRegion).getByText('Rejected')).toBeInTheDocument();
    expect(within(progressRegion).queryByText('Executing…')).not.toBeInTheDocument();
    expect(within(progressRegion).queryByText('Action completed')).not.toBeInTheDocument();
    expect(executionSpy).not.toHaveBeenCalled();
  });
});

describe('Execution-spy behavior contracts across demo and live modes', () => {
  it('runs demo mode with zero env vars, shows the persistent demo banner, and completes with exactly one execution', async () => {
    const user = userEvent.setup();
    const config = resolveApiClientConfiguration({});
    expect(config.mode).toBe('demo');

    const executionSpy = vi.fn();
    const client = new SpyMockApiClient(executionSpy, {
      demoScenario: 'completion',
      deferStreamUntilPipeline: true,
      createId: () => 'demo-session-completion',
    });

    render(<App client={client} mode={config.mode} />);

    // Persistent accessible banner on workspace, approval preview, and progress/results
    const bannerText = 'DEMO MODE: simulated data, not real backend enforcement';
    expect(screen.getByLabelText('Application mode')).toHaveTextContent(bannerText);
    const executionLog = screen.getByRole('region', { name: 'Mock execution log' });
    expect(within(executionLog).getByText('Executions: 0')).toBeInTheDocument();
    const approvalRegion = screen.getByRole('region', { name: 'Tool approval' });
    const progressRegion = screen.getByRole('region', { name: 'Progress' });
    expect(within(approvalRegion).getAllByRole('note')[0]).toHaveTextContent(bannerText);
    expect(within(progressRegion).getAllByRole('note')[0]).toHaveTextContent(bannerText);

    await user.click(screen.getByRole('button', { name: 'Run demo scenario' }));

    const transcriptRegion = await screen.findByRole(
      'region',
      { name: 'Conversation transcript' },
      { timeout: 4000 },
    );
    expect(await within(transcriptRegion).findByText('Transcript received')).toBeInTheDocument();
    expect(within(transcriptRegion).getAllByText('Simulated').length).toBeGreaterThan(0);
    expect(await within(progressRegion).findByText(/^Plan ready ·/)).toBeInTheDocument();
    const workflowSteps = within(progressRegion).getByRole('list', { name: 'Workflow steps' });
    expect(within(workflowSteps).getAllByText('Simulated').length).toBeGreaterThan(0);
    expect(await within(approvalRegion).findByText('Approval requested')).toBeInTheDocument();
    expect(within(approvalRegion).getByText('Simulated')).toBeInTheDocument();
    expect(executionSpy).not.toHaveBeenCalled();

    await user.click(within(approvalRegion).getByRole('button', { name: /Approve action/ }));
    expect(
      await within(progressRegion).findByText('Action completed', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(within(approvalRegion).getAllByRole('note')[0]).toHaveTextContent(bannerText);
    expect(
      within(approvalRegion).getByText(
        'Approval decision recorded. Simulated, not real backend enforcement.',
      ),
    ).toBeInTheDocument();
    expect(within(workflowSteps).getAllByText('Simulated').length).toBeGreaterThan(0);
    expect(executionSpy).toHaveBeenCalledTimes(1);
    expect(client.getExecutionCount()).toBe(1);
    expect(within(executionLog).getByText('Executions: 1')).toBeInTheDocument();
    expect(within(executionLog).getByRole('listitem')).toHaveTextContent(
      'Action ID: mock-action-demo-session-completion',
    );
    expect(within(executionLog).getByRole('listitem')).toHaveTextContent(
      'Request key: req-approval-',
    );
  });

  it('rejects cleanly in demo mode with zero executions', async () => {
    const user = userEvent.setup();
    const config = resolveApiClientConfiguration({});
    const executionSpy = vi.fn();
    const client = new SpyMockApiClient(executionSpy, {
      demoScenario: 'rejection',
      deferStreamUntilPipeline: true,
      createId: () => 'demo-session-rejection',
    });

    render(<App client={client} mode={config.mode} demoScenario="rejection" />);

    expect(screen.getByLabelText('Application mode')).toHaveTextContent(
      'DEMO MODE: simulated data, not real backend enforcement',
    );

    await user.click(screen.getByRole('button', { name: 'Run demo scenario' }));

    const approvalRegion = screen.getByRole('region', { name: 'Tool approval' });
    const progressRegion = screen.getByRole('region', { name: 'Progress' });
    const executionLog = screen.getByRole('region', { name: 'Mock execution log' });
    expect(
      await within(approvalRegion).findByText('Approval requested', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(within(approvalRegion).getByText('Simulated')).toBeInTheDocument();

    await user.click(within(approvalRegion).getByRole('button', { name: /Reject action/ }));
    expect(
      (await within(approvalRegion).findAllByText(/Rejected\. No action was taken\./)).length,
    ).toBeGreaterThanOrEqual(1);
    expect(within(progressRegion).getByText('Rejected')).toBeInTheDocument();
    expect(within(progressRegion).queryByText('Action completed')).not.toBeInTheDocument();
    expect(executionSpy).not.toHaveBeenCalled();
    expect(client.getExecutionCount()).toBe(0);
    expect(within(executionLog).getByText('Executions: 0')).toBeInTheDocument();
  });

  it('recovers from an approval timeout with one same-key retry and one execution', async () => {
    const user = userEvent.setup();
    const executionSpy = vi.fn();
    const client = new SpyMockApiClient(executionSpy, {
      demoScenario: 'timeout-recovery',
      deferStreamUntilPipeline: true,
      createId: () => 'demo-session-timeout-spy',
    });
    const approvalSpy = vi.spyOn(client, 'submitApprovalDecision');

    render(<App client={client} mode="demo" demoScenario="timeout-recovery" />);

    await user.click(screen.getByRole('button', { name: 'Run demo scenario' }));

    const transcriptRegion = await screen.findByRole(
      'region',
      { name: 'Conversation transcript' },
      { timeout: 4000 },
    );
    const progressRegion = screen.getByRole('region', { name: 'Progress' });
    const approvalRegion = screen.getByRole('region', { name: 'Tool approval' });
    expect(await within(progressRegion).findByText(/^Plan ready ·/)).toBeInTheDocument();
    expect(await within(approvalRegion).findByText('Approval requested')).toBeInTheDocument();

    await user.click(within(approvalRegion).getByRole('button', { name: /Approve action/ }));
    await within(approvalRegion).findByText(
      'Decision request timed out',
      {},
      { timeout: 4000 },
    );
    const timeoutAlert = within(approvalRegion)
      .getByText('Decision request timed out')
      .closest<HTMLElement>('.approval-backend-error');
    if (!timeoutAlert) throw new Error('Approval timeout panel was not rendered.');
    const executionLog = screen.getByRole('region', { name: 'Mock execution log' });
    expect(within(executionLog).getByText('Executions: 0')).toBeInTheDocument();
    expect(within(transcriptRegion).getByText(/Summarize project risks/)).toBeInTheDocument();
    expect(within(progressRegion).getByText(/^Plan ready ·/)).toBeInTheDocument();
    const retryButton = within(timeoutAlert).getByRole('button', { name: 'Retry' });
    expect(retryButton).toBeEnabled();
    expect(executionSpy).not.toHaveBeenCalled();
    const firstRequestKey = approvalSpy.mock.calls[0]?.[1]?.idempotencyKey;
    expect(firstRequestKey).toEqual(expect.stringMatching(/^req-approval-/));
    retryButton.focus();
    expect(retryButton).toHaveFocus();

    await user.click(retryButton);
    expect(await screen.findByText('Retrying…')).toBeInTheDocument();
    expect(approvalSpy).toHaveBeenCalledTimes(2);
    expect(approvalSpy.mock.calls[1]?.[1]?.idempotencyKey).toBe(firstRequestKey);
    expect(
      await within(progressRegion).findByText('Action completed', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(executionSpy).toHaveBeenCalledTimes(1);
    expect(client.getExecutionCount()).toBe(1);
    expect(within(executionLog).getByText('Executions: 1')).toBeInTheDocument();
    expect(within(executionLog).getByRole('listitem')).toHaveTextContent(
      'Action ID: mock-action-demo-session-timeout-spy',
    );
  });

  it('guards double-clicking Approve so execution runs at most once', async () => {
    const user = userEvent.setup();
    const executionSpy = vi.fn();
    const client = new SpyMockApiClient(executionSpy, {
      demoScenario: 'completion',
      deferStreamUntilPipeline: true,
      createId: () => 'demo-session-dblclick-spy',
    });

    render(<App client={client} mode="demo" demoScenario="completion" />);

    await user.click(screen.getByRole('button', { name: 'Run demo scenario' }));

    const approvalRegion = screen.getByRole('region', { name: 'Tool approval' });
    const progressRegion = screen.getByRole('region', { name: 'Progress' });
    const approveButton = await within(approvalRegion).findByRole(
      'button',
      { name: /Approve action/ },
      { timeout: 4000 },
    );

    await user.dblClick(approveButton);
    expect(
      await within(progressRegion).findByText('Action completed', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(executionSpy).toHaveBeenCalledTimes(1);
    expect(client.getExecutionCount()).toBe(1);
  });

  it('shows live backend failures as role="alert" error states and never produces mock or success output', async () => {
    const user = userEvent.setup();
    const liveConfig = resolveApiClientConfiguration({
      VITE_API_CLIENT_MODE: 'live',
      VITE_API_BASE_URL: 'https://live.example.test',
    });
    expect(liveConfig.mode).toBe('live');
    if (liveConfig.mode !== 'live') {
      throw new Error('Expected live mode configuration.');
    }

    const unexpectedExecutionSpy = vi.fn();
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/sessions')) {
        return new Response(
          JSON.stringify({
            session_id: 'live-spy-session-1',
            state: 'created',
            user_id: null,
            created_at: '2026-12-06T10:00:00.000Z',
            updated_at: '2026-12-06T10:00:00.000Z',
            expires_at: '2026-12-06T11:00:00.000Z',
            event_count: 0,
            is_terminal: false,
            command_idempotent: false,
            metadata: { title: 'Live spy session' },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/v1/sessions/live-spy-session-1/resume')) {
        return new Response(
          JSON.stringify({
            session_id: 'live-spy-session-1',
            state: 'active',
            user_id: null,
            created_at: '2026-12-06T10:00:00.000Z',
            updated_at: '2026-12-06T10:00:05.000Z',
            expires_at: '2026-12-06T11:00:00.000Z',
            event_count: 1,
            is_terminal: false,
            command_idempotent: false,
            metadata: { title: 'Live spy session' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/v1/sessions/live-spy-session-1')) {
        return new Response(
          JSON.stringify({
            session_id: 'live-spy-session-1',
            state: 'active',
            user_id: null,
            created_at: '2026-12-06T10:00:00.000Z',
            updated_at: '2026-12-06T10:00:05.000Z',
            expires_at: '2026-12-06T11:00:00.000Z',
            event_count: 1,
            is_terminal: false,
            command_idempotent: false,
            metadata: { title: 'Live spy session' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/v1/health')) {
        return new Response(JSON.stringify({ status: 'healthy' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/approvals')) {
        unexpectedExecutionSpy();
      }
      throw new TypeError('Failed to fetch');
    });

    const client = new HttpApiClient({
      baseUrl: liveConfig.baseUrl,
      fetchImpl,
      eventSourceFactory: () => {
        throw new Error('SSE unavailable');
      },
    });
    vi.spyOn(client, 'subscribeToSessionEvents').mockImplementation((_req, handlers) => {
      handlers.onStatusChange?.('connected');
      return () => handlers.onStatusChange?.('disconnected');
    });

    render(<App client={client} mode={liveConfig.mode} />);

    expect(screen.getByLabelText('Application mode')).toHaveTextContent('LIVE');
    expect(screen.queryByText(/DEMO MODE/)).not.toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: 'New session' })[0]);
    const startButton = await screen.findByRole('button', { name: 'Start session' });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'End or stop session' })).toBeEnabled(),
      { timeout: 3000 },
    );

    const assertNeverMockOrSuccess = () => {
      expect(screen.queryByText(/Sample workflow submitted/)).not.toBeInTheDocument();
      expect(screen.queryByText(/^Plan ready/)).not.toBeInTheDocument();
      expect(screen.queryByText('Approval requested')).not.toBeInTheDocument();
      expect(screen.queryByText('Action completed')).not.toBeInTheDocument();
      expect(
        screen.queryByText('DEMO MODE: simulated data, not real backend enforcement'),
      ).not.toBeInTheDocument();
      expect(unexpectedExecutionSpy).not.toHaveBeenCalled();
    };

    // 1. Network error in live mode
    fetchImpl.mockRejectedValueOnce(new TypeError('Network unreachable'));
    await user.type(
      screen.getByRole('textbox', { name: 'Text request input' }),
      'Run live request.',
    );
    await user.click(screen.getByRole('button', { name: 'Send request' }));

    await waitFor(() =>
      expect(document.querySelector('.live-backend-failure-pipeline')).toHaveTextContent(
        'Network connection failed',
      ),
    );
    const networkAlert = document.querySelector<HTMLElement>('.live-backend-failure-pipeline');
    if (!networkAlert) throw new Error('Pipeline connection failure panel was not rendered.');
    expect(await screen.findByRole('alert')).toHaveTextContent('Network connection failed');
    expect(networkAlert).toHaveTextContent('Check connection');
    expect(networkAlert).toHaveTextContent('Network unreachable');
    assertNeverMockOrSuccess();

    // 2. Timeout in live mode
    fetchImpl.mockRejectedValueOnce(new DOMException('Signal timed out', 'TimeoutError'));
    await user.click(within(networkAlert).getByRole('button', { name: 'Retry live connection' }));

    await waitFor(() =>
      expect(document.querySelector('.live-backend-failure-pipeline')).toHaveTextContent(
        'Request timed out',
      ),
    );
    const timeoutAlert = document.querySelector<HTMLElement>('.live-backend-failure-pipeline');
    if (!timeoutAlert) throw new Error('Pipeline timeout panel was not rendered.');
    expect(await screen.findByRole('alert')).toHaveTextContent('timed out');
    assertNeverMockOrSuccess();

    // 3. HTTP error in live mode
    fetchImpl.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 'PIPELINE_ERROR',
            message: 'Backend failed',
            message_safe_for_user: 'Live backend processing failed.',
            correlation_id: 'corr-live-fail',
          },
        }),
        { status: 500, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await user.click(within(timeoutAlert).getByRole('button', { name: 'Retry live connection' }));

    await waitFor(() =>
      expect(document.querySelector('.live-backend-failure-pipeline')).toHaveTextContent(
        'HTTP error 500',
      ),
    );
    const httpAlert = document.querySelector<HTMLElement>('.live-backend-failure-pipeline');
    if (!httpAlert) throw new Error('Pipeline HTTP failure panel was not rendered.');
    expect(httpAlert).toHaveTextContent('HTTP error 500');
    expect(httpAlert).toHaveTextContent('Live backend processing failed.');
    assertNeverMockOrSuccess();
  });
});
