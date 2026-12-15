import type {
  SessionStreamMessage,
  TranscriptEvent,
  WorkflowEvent,
  WorkflowStep,
  WorkflowStepStatus,
} from '../types';

export function upsertTranscriptEvent(
  events: readonly TranscriptEvent[],
  incomingEvent: TranscriptEvent,
): TranscriptEvent[] {
  const existingIndex = events.findIndex((event) => event.segmentId === incomingEvent.segmentId);
  if (existingIndex === -1) {
    return [...events, incomingEvent];
  }

  const existingEvent = events[existingIndex];
  if (existingEvent.isFinal && !incomingEvent.isFinal) {
    return [...events];
  }

  const incrementsRevision = !incomingEvent.isFinal || existingEvent.text !== incomingEvent.text;
  const { confidence: incomingConfidence, ...eventWithoutConfidence } = incomingEvent;
  const updatedEvent: TranscriptEvent = {
    ...eventWithoutConfidence,
    ...(incomingConfidence !== undefined
      ? { confidence: incomingConfidence }
      : existingEvent.confidence !== undefined
        ? { confidence: existingEvent.confidence }
        : {}),
    revision: incrementsRevision
      ? Math.max(existingEvent.revision + 1, incomingEvent.revision)
      : existingEvent.revision,
    ...(incrementsRevision
      ? { revisedAt: incomingEvent.revisedAt ?? incomingEvent.timestamp }
      : existingEvent.revisedAt
        ? { revisedAt: existingEvent.revisedAt }
        : {}),
  };
  const updatedEvents = events.filter((event) => event.segmentId !== incomingEvent.segmentId);
  updatedEvents.splice(existingIndex, 0, updatedEvent);
  return updatedEvents;
}

const activeWorkflowStatuses: readonly WorkflowStepStatus[] = [
  'running',
  'awaiting-approval',
  'listening',
  'typing',
  'transcript_received',
  'processing',
  'plan_ready',
  'approval_requested',
];

const terminalWorkflowStatuses: readonly WorkflowStepStatus[] = [
  'succeeded',
  'failed',
  'completed',
  'rejected',
];

const workflowTransitions: Record<WorkflowStepStatus, readonly WorkflowStepStatus[]> = {
  pending: [...activeWorkflowStatuses, ...terminalWorkflowStatuses],
  listening: [
    'transcript_received',
    'processing',
    'plan_ready',
    'approval_requested',
    'awaiting-approval',
    'running',
    ...terminalWorkflowStatuses,
  ],
  typing: [
    'transcript_received',
    'processing',
    'plan_ready',
    'approval_requested',
    'awaiting-approval',
    'running',
    ...terminalWorkflowStatuses,
  ],
  transcript_received: [
    'processing',
    'plan_ready',
    'approval_requested',
    'awaiting-approval',
    'running',
    ...terminalWorkflowStatuses,
  ],
  processing: [
    'plan_ready',
    'approval_requested',
    'awaiting-approval',
    'running',
    ...terminalWorkflowStatuses,
  ],
  plan_ready: ['approval_requested', 'awaiting-approval', 'running', ...terminalWorkflowStatuses],
  approval_requested: ['processing', 'running', ...terminalWorkflowStatuses],
  running: ['plan_ready', 'approval_requested', 'awaiting-approval', ...terminalWorkflowStatuses],
  'awaiting-approval': ['processing', 'running', ...terminalWorkflowStatuses],
  succeeded: [],
  failed: [],
  completed: [],
  rejected: [],
};

function isStartedWorkflowStatus(status: WorkflowStepStatus): boolean {
  return activeWorkflowStatuses.includes(status);
}

function isTerminalWorkflowStatus(status: WorkflowStepStatus): boolean {
  return terminalWorkflowStatuses.includes(status);
}

function canTransitionWorkflowStatus(
  current: WorkflowStepStatus,
  next: WorkflowStepStatus,
): boolean {
  return current === next || workflowTransitions[current].includes(next);
}

export function upsertWorkflowStep(
  steps: readonly WorkflowStep[],
  incomingEvent: WorkflowEvent,
): WorkflowStep[] {
  const existingIndex = steps.findIndex(
    (step) => step.workflowId === incomingEvent.workflowId && step.stepId === incomingEvent.stepId,
  );
  if (existingIndex === -1) {
    return [
      ...steps,
      {
        workflowId: incomingEvent.workflowId,
        stepId: incomingEvent.stepId,
        stepTitle: incomingEvent.stepTitle,
        status: incomingEvent.status,
        createdAt: incomingEvent.timestamp,
        updatedAt: incomingEvent.timestamp,
        ...(isStartedWorkflowStatus(incomingEvent.status)
          ? { startedAt: incomingEvent.timestamp }
          : {}),
        ...(isTerminalWorkflowStatus(incomingEvent.status)
          ? { finishedAt: incomingEvent.timestamp }
          : {}),
        ...(incomingEvent.detail !== undefined ? { detail: incomingEvent.detail } : {}),
      },
    ];
  }

  const existingStep = steps[existingIndex];
  if (!canTransitionWorkflowStatus(existingStep.status, incomingEvent.status)) return [...steps];

  const updatedSteps = [...steps];
  updatedSteps[existingIndex] = {
    ...existingStep,
    stepTitle: incomingEvent.stepTitle,
    status: incomingEvent.status,
    updatedAt: incomingEvent.timestamp,
    ...(existingStep.startedAt === undefined && isStartedWorkflowStatus(incomingEvent.status)
      ? { startedAt: incomingEvent.timestamp }
      : {}),
    ...(existingStep.finishedAt === undefined && isTerminalWorkflowStatus(incomingEvent.status)
      ? { finishedAt: incomingEvent.timestamp }
      : {}),
    ...(incomingEvent.detail !== undefined ? { detail: incomingEvent.detail } : {}),
  };
  return updatedSteps;
}

export type SessionStreamStoreState = Readonly<{
  transcriptEvents: readonly TranscriptEvent[];
  workflowSteps: readonly WorkflowStep[];
  appliedEventIds: ReadonlySet<string>;
  lastAppliedSequence: number;
  pendingEvents: ReadonlyMap<number, SessionStreamMessage>;
  transcriptRevisionBySegment: ReadonlyMap<string, number>;
}>;

export type SessionStreamStoreAction =
  | Readonly<{ type: 'stream-message'; message: SessionStreamMessage }>
  | Readonly<{ type: 'merge-fixture-transcript'; events: readonly TranscriptEvent[] }>
  | Readonly<{ type: 'reset' }>;

export function createSessionStreamStoreState(): SessionStreamStoreState {
  return {
    transcriptEvents: [],
    workflowSteps: [],
    appliedEventIds: new Set(),
    lastAppliedSequence: 0,
    pendingEvents: new Map(),
    transcriptRevisionBySegment: new Map(),
  };
}

export function sessionStreamStoreReducer(
  state: SessionStreamStoreState,
  action: SessionStreamStoreAction,
): SessionStreamStoreState {
  if (action.type === 'reset') return createSessionStreamStoreState();
  if (action.type === 'merge-fixture-transcript') {
    const transcriptRevisionBySegment = new Map(state.transcriptRevisionBySegment);
    for (const event of action.events) {
      transcriptRevisionBySegment.set(
        event.segmentId,
        Math.max(transcriptRevisionBySegment.get(event.segmentId) ?? 0, event.revision),
      );
    }
    return {
      ...state,
      transcriptRevisionBySegment,
      transcriptEvents: action.events.reduce<TranscriptEvent[]>(upsertTranscriptEvent, [
        ...state.transcriptEvents,
      ]),
    };
  }

  const { message } = action;
  if (
    state.appliedEventIds.has(message.eventId) ||
    [...state.pendingEvents.values()].some((pending) => pending.eventId === message.eventId) ||
    message.sequence <= state.lastAppliedSequence
  ) {
    return state;
  }

  const existingAtSequence = state.pendingEvents.get(message.sequence);
  if (existingAtSequence) return state;

  const pendingEvents = new Map(state.pendingEvents);
  pendingEvents.set(message.sequence, message);
  const appliedEventIds = new Set(state.appliedEventIds);
  let transcriptEvents = state.transcriptEvents;
  let workflowSteps = state.workflowSteps;
  let lastAppliedSequence = state.lastAppliedSequence;
  const transcriptRevisionBySegment = new Map(state.transcriptRevisionBySegment);

  while (pendingEvents.has(lastAppliedSequence + 1)) {
    const nextMessage = pendingEvents.get(lastAppliedSequence + 1);
    if (!nextMessage) break;
    pendingEvents.delete(nextMessage.sequence);
    if (!appliedEventIds.has(nextMessage.eventId)) {
      for (const event of [nextMessage.event, ...(nextMessage.relatedEvents ?? [])]) {
        if (event.type === 'workflow') {
          workflowSteps = upsertWorkflowStep(workflowSteps, event);
        } else {
          const lastRevision = transcriptRevisionBySegment.get(event.segmentId) ?? 0;
          if (event.revision >= lastRevision) {
            transcriptEvents = upsertTranscriptEvent(transcriptEvents, event);
            transcriptRevisionBySegment.set(event.segmentId, event.revision);
          }
        }
      }
      appliedEventIds.add(nextMessage.eventId);
    }
    lastAppliedSequence = nextMessage.sequence;
  }

  return {
    transcriptEvents,
    workflowSteps,
    appliedEventIds,
    lastAppliedSequence,
    pendingEvents,
    transcriptRevisionBySegment,
  };
}
