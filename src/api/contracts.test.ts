import { describe, expect, it } from 'vitest';
import { API_ROUTES } from './contracts';
import type { ApiErrorPayload, HealthCheckRequest, SessionRetrievalRequest } from './contracts';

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
});
