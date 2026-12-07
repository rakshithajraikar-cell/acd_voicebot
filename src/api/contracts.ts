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
// MOCK-ONLY ASSUMPTION: confirm with backend
export type ApprovalDecisionStatus = string;

// MOCK-ONLY ASSUMPTION: confirm with backend
export type ApprovalDecisionRequest = Readonly<{
  session_id?: string | null;
  action_id: string;
  approved: boolean;
  reason?: string | null;
}>;

// MOCK-ONLY ASSUMPTION: confirm with backend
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

// MOCK-ONLY ASSUMPTION: backend has not defined a client idempotency or request key format or header name
export type IdempotencyKey = string;

// MOCK-ONLY ASSUMPTION: backend has not defined client request options or an Idempotency-Key header
export type ApiRequestOptions = Readonly<{
  idempotencyKey?: IdempotencyKey;
}>;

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
  // MOCK-ONLY ASSUMPTION: confirm with backend
  payload: Readonly<Record<string, unknown>>;
  timestamp: ApiTimestamp;
}>;

export type PipelineRunRequest = Readonly<{
  input_text?: string | null;
  audio_base64?: string | null;
  // MOCK-ONLY ASSUMPTION: confirm with backend
  risk_override?: string | null;
}>;

export type PipelineStepResult = Readonly<{
  module: string;
  status: string;
  // MOCK-ONLY ASSUMPTION: confirm with backend
  output: Readonly<Record<string, unknown>>;
}>;

export type PipelineRunResponse = Readonly<{
  session_id: string;
  status: string;
  correlation_id: string | null;
  request_id: string | null;
  transcript: string;
  ai_response: string;
  // MOCK-ONLY ASSUMPTION: confirm with backend
  workflow: Readonly<Record<string, unknown>>;
  steps: readonly PipelineStepResult[];
  total_latency_ms: number;
}>;

// MOCK-ONLY ASSUMPTION: confirm with backend (client-normalized session model from BackendSessionResponse)
export type SessionMutationResponse = Session;
export type SessionRetrievalRequest = Readonly<{ session_id: SessionId }>;
// MOCK-ONLY ASSUMPTION: confirm with backend (client-normalized session model from BackendSessionResponse)
export type SessionRetrievalResponse = Session;
export type HealthCheckRequest = void;

export type HealthCheckResponse = Readonly<{
  status: string;
  service?: string;
  version?: string;
  environment?: string;
  mock_mode?: boolean;
}>;
