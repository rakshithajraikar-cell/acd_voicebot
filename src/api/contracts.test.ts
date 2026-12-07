import { describe, expect, it } from 'vitest';
import { API_ROUTES } from './contracts';
import type {
  ApiErrorPayload,
  ApprovalDecisionRequest,
  ApprovalDecisionResponse,
  BackendSessionEvent,
  BackendSessionResponse,
  HealthCheckRequest,
  PipelineRunResponse,
  SessionCreationRequest,
  SessionRetrievalRequest,
} from './contracts';
import { createSession } from '../models/session';
import type { PendingApprovalRequest, SessionStreamMessage, WorkflowStep } from '../types';

describe('documented API contracts', () => {
  it('records the verified backend session, event, pipeline, and health routes', () => {
    expect(API_ROUTES).toEqual({
      sessions: '/api/v1/sessions',
      session: '/api/v1/sessions/{session_id}',
      sessionStart: '/api/v1/sessions/{session_id}/resume',
      sessionEnd: '/api/v1/sessions/{session_id}/stop',
      sessionEvents: '/api/v1/sessions/{session_id}/events/stream',
      sessionEventsReplay: '/api/v1/sessions/{session_id}/events/replay',
      sessionPipeline: '/api/v1/sessions/{session_id}/pipeline/run',
      approvalDecision: '/api/v1/approvals',
      health: '/api/v1/health',
    });
  });

  it('uses the documented session path parameter and standard error shape', () => {
    const request: SessionRetrievalRequest = { session_id: 'session-001' };
    const healthRequest: HealthCheckRequest = undefined;
    const error: ApiErrorPayload = {
      error: {
        code: 'INVALID_REQUEST',
        message: 'The request is invalid.',
        message_safe_for_user: 'The request is invalid.',
        retryable: false,
        correlation_id: 'corr-001',
        request_id: 'req-001',
        details_redacted: {},
      },
    };

    expect(request.session_id).toBe('session-001');
    expect(healthRequest).toBeUndefined();
    expect(error.error.request_id).toBe('req-001');
  });

  it('type-checks mock session, event, workflow, approval, decision, and result shapes', () => {
    const request: SessionCreationRequest = { title: 'Document summary demo' };
    const localSession = createSession('session-mock', request.title);
    const backendSession: BackendSessionResponse = {
      session_id: localSession.id,
      state: 'created',
      user_id: null,
      created_at: localSession.createdAt,
      updated_at: localSession.createdAt,
      expires_at: '2026-11-22T10:00:00.000Z',
      metadata: { title: localSession.title },
      event_count: 1,
      is_terminal: false,
      command_idempotent: true,
    };
    const event: BackendSessionEvent = {
      event_id: 'event-1',
      seq: 1,
      session_id: backendSession.session_id,
      event_type: 'tool_approval_required',
      payload: { action_id: 'action-1', tool_name: 'save_note', risk_level: 'B' },
      timestamp: backendSession.created_at,
    };
    const approval: PendingApprovalRequest = {
      eventId: event.event_id,
      sessionId: event.session_id,
      actionId: 'action-1',
      toolName: 'save_note',
      riskLevel: 'B',
      message: 'Save the generated summary as a note.',
    };
    const streamMessage: SessionStreamMessage = {
      eventId: event.event_id,
      sequence: event.seq,
      event: {
        type: 'workflow',
        id: event.event_id,
        workflowId: 'workflow-1',
        stepId: 'approval',
        stepTitle: 'Save summary as note',
        status: 'awaiting-approval',
        timestamp: event.timestamp,
      },
      approvalRequest: approval,
    };
    const workflowStep: WorkflowStep = {
      workflowId: 'workflow-1',
      stepId: 'approval',
      stepTitle: 'Save summary as note',
      status: 'awaiting-approval',
      createdAt: event.timestamp,
      updatedAt: event.timestamp,
      detail: approval.message,
    };
    const decision: ApprovalDecisionRequest = {
      session_id: backendSession.session_id,
      action_id: approval.actionId,
      approved: true,
      reason: 'User approved the mock preview.',
    };
    const decisionResponse: ApprovalDecisionResponse = {
      action_id: decision.action_id,
      status: 'simulated_completed',
      message: 'Mock summary ready. No note was persisted.',
    };
    const result: PipelineRunResponse = {
      session_id: backendSession.session_id,
      status: 'waiting_approval',
      correlation_id: 'correlation-1',
      request_id: 'request-1',
      transcript: 'Summarize the selected document and save the summary as a note.',
      ai_response: 'Mock summary.',
      workflow: { approval_required: true, action_id: approval.actionId },
      steps: [
        { module: 'audio', status: 'succeeded', output: {} },
        { module: 'transcription', status: 'succeeded', output: {} },
        { module: 'reasoning', status: 'succeeded', output: {} },
        { module: 'workflow', status: 'awaiting_approval', output: {} },
      ],
      total_latency_ms: 0,
    };

    expect(streamMessage.approvalRequest).toEqual(approval);
    expect(workflowStep.status).toBe('awaiting-approval');
    expect(decisionResponse.status).toBe('simulated_completed');
    expect(result.workflow.approval_required).toBe(true);
  });
});
