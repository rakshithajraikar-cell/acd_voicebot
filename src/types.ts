export type TranscriptEvent =
  | Readonly<{
      type: 'user';
      id: string;
      segmentId: string;
      isFinal: boolean;
      revision: number;
      revisedAt?: string;
      timestamp: string;
      speaker: 'You';
      text: string;
      confidence?: number;
    }>
  | Readonly<{
      type: 'assistant';
      id: string;
      segmentId: string;
      isFinal: boolean;
      revision: number;
      revisedAt?: string;
      timestamp: string;
      speaker: 'Co-Pilot';
      text: string;
      confidence?: number;
    }>
  | Readonly<{
      type: 'system';
      id: string;
      segmentId: string;
      isFinal: boolean;
      revision: number;
      revisedAt?: string;
      timestamp: string;
      speaker: 'System';
      text: string;
      confidence?: number;
    }>;

export type WorkflowStepStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'awaiting-approval'
  | 'listening' // MOCK-ONLY ASSUMPTION: confirm with backend
  | 'typing' // MOCK-ONLY ASSUMPTION: confirm with backend
  | 'transcript_received' // MOCK-ONLY ASSUMPTION: confirm with backend
  | 'processing' // MOCK-ONLY ASSUMPTION: confirm with backend
  | 'plan_ready' // MOCK-ONLY ASSUMPTION: confirm with backend
  | 'approval_requested' // MOCK-ONLY ASSUMPTION: confirm with backend
  | 'completed'
  | 'rejected'; // MOCK-ONLY ASSUMPTION: confirm with backend

export type WorkflowEvent = Readonly<{
  type: 'workflow';
  id: string;
  workflowId: string;
  correlationId?: string;
  stepId: string;
  stepTitle: string;
  status: WorkflowStepStatus;
  timestamp: string;
  detail?: string;
}>;

export type WorkflowStep = Readonly<{
  workflowId: string;
  stepId: string;
  stepTitle: string;
  status: WorkflowStepStatus;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  detail?: string;
}>;

export type PendingApprovalRequest = Readonly<{
  eventId: string;
  sessionId: string;
  actionId: string;
  toolName: string;
  riskLevel: string;
  message: string;
  operationSummary?: string;
  affectedResource?: string;
  preview?: string;
  workflowId?: string;
  stepId?: string;
  correlationId?: string;
}>;

export type SessionStreamEvent = TranscriptEvent | WorkflowEvent;

/** Replay-stable stream envelope; sequence is contiguous within a session. */
export type SessionStreamMessage = Readonly<{
  eventId: string;
  sequence: number;
  event: SessionStreamEvent;
  relatedEvents?: readonly SessionStreamEvent[];
  approvalRequest?: PendingApprovalRequest;
}>;
