import type { Session } from '../models/session';

export type SessionId = string;
export type RequestId = string;
export type ApiTimestamp = string;

export type BackendSessionState =
  'created' | 'active' | 'paused' | 'stopping' | 'completed' | 'failed' | 'expired';

export type BackendSessionResponse = Readonly<{
  session_id: string;
  state: BackendSessionState;
  user_id: string | null;
  created_at: ApiTimestamp;
  updated_at: ApiTimestamp;
  expires_at: ApiTimestamp;
  metadata: Readonly<Record<string, unknown>>;
  event_count: number;
  is_terminal: boolean;
  command_idempotent: boolean;
}>;

export type ApiErrorPayload = Readonly<{
  error: Readonly<{
    code: string;
    message: string;
    message_safe_for_user: string;
    request_id?: RequestId | null;
    correlation_id: string;
    retryable?: boolean;
    details_redacted?: Readonly<Record<string, unknown>>;
  }>;
}>;

export type ApprovalDecisionError = ApiErrorPayload;
export type ApprovalDecisionStatus = string;

export type ApprovalDecisionRequest = Readonly<{
  session_id?: string | null;
  action_id: string;
  approved: boolean;
  reason?: string | null;
}>;

export type ApprovalDecisionResponse = Readonly<{
  action_id: string;
  status: ApprovalDecisionStatus;
  message: string;
}>;

export const API_ROUTES = {
  sessions: '/api/v1/sessions',
  session: '/api/v1/sessions/{session_id}',
  sessionStart: '/api/v1/sessions/{session_id}/resume',
  sessionEnd: '/api/v1/sessions/{session_id}/stop',
  sessionEvents: '/api/v1/sessions/{session_id}/events/stream',
  sessionEventsReplay: '/api/v1/sessions/{session_id}/events/replay',
  sessionPipeline: '/api/v1/sessions/{session_id}/pipeline/run',
  approvalDecision: '/api/v1/approvals',
  health: '/api/v1/health',
} as const;

export type SessionCreationRequest = Readonly<{
  title: string;
}>;

export type BackendSessionCreationRequest = Readonly<{
  user_id?: string;
  metadata: Readonly<Record<string, unknown>>;
}>;

export type BackendSessionEvent = Readonly<{
  event_id: string;
  seq: number;
  session_id: string;
  event_type: string;
  payload: Readonly<Record<string, unknown>>;
  timestamp: ApiTimestamp;
}>;

export type PipelineRunRequest = Readonly<{
  input_text?: string | null;
  audio_base64?: string | null;
  risk_override?: string | null;
}>;

export type PipelineStepResult = Readonly<{
  module: string;
  status: string;
  output: Readonly<Record<string, unknown>>;
}>;

export type PipelineRunResponse = Readonly<{
  session_id: string;
  status: string;
  correlation_id: string | null;
  request_id: string | null;
  transcript: string;
  ai_response: string;
  workflow: Readonly<Record<string, unknown>>;
  steps: readonly PipelineStepResult[];
  total_latency_ms: number;
}>;

export type SessionMutationResponse = Session;
export type SessionRetrievalRequest = Readonly<{ session_id: SessionId }>;
export type SessionRetrievalResponse = Session;
export type HealthCheckRequest = void;

export type HealthCheckResponse = Readonly<{
  status: string;
  service?: string;
  version?: string;
  environment?: string;
  mock_mode?: boolean;
}>;
