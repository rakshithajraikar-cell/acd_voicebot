import { useEffect, useRef } from 'react';
import { CheckCircle2, Circle, CircleAlert, CircleX, Clock3, LoaderCircle } from 'lucide-react';
import type { ClientMode } from '../api/client';
import type { WorkflowStep, WorkflowStepStatus } from '../types';
import { ModeBanner } from './ModeBanner';
import { useLiveRegions } from './liveRegionContext';

type WorkflowProgressProps = Readonly<{
  steps: readonly WorkflowStep[];
  sessionActive: boolean;
  isSimulated?: boolean;
  mode?: ClientMode;
}>;

type StageVisualKind =
  'pending' | 'in-progress' | 'ready' | 'approval' | 'success' | 'rejected' | 'failed';

type StageMeta = Readonly<{
  label: string;
  description: string;
  kind: StageVisualKind;
}>;

const stageMetadata: Record<WorkflowStepStatus, StageMeta> = {
  pending: {
    label: 'Pending',
    description: 'Waiting to start this step.',
    kind: 'pending',
  },
  listening: {
    label: 'Listening',
    description: 'Listening for your voice input…',
    kind: 'in-progress',
  },
  typing: {
    label: 'Typing',
    description: 'Preparing your typed request…',
    kind: 'in-progress',
  },
  transcript_received: {
    label: 'Transcript received',
    description: 'Captured your request text.',
    kind: 'ready',
  },
  processing: {
    label: 'Processing',
    description: 'Processing your request…',
    kind: 'in-progress',
  },
  running: {
    label: 'Running',
    description: 'Processing your request…',
    kind: 'in-progress',
  },
  plan_ready: {
    label: 'Plan ready',
    description: 'Prepared the workflow plan for review.',
    kind: 'ready',
  },
  approval_requested: {
    label: 'Approval requested',
    description: 'Waiting for your decision before continuing.',
    kind: 'approval',
  },
  'awaiting-approval': {
    label: 'Awaiting approval',
    description: 'Waiting for your decision before continuing.',
    kind: 'approval',
  },
  completed: {
    label: 'Completed',
    description: 'Completed this workflow stage.',
    kind: 'success',
  },
  succeeded: {
    label: 'Succeeded',
    description: 'Completed this workflow step.',
    kind: 'success',
  },
  rejected: {
    label: 'Rejected',
    description: 'Stopped at your request; no action was executed.',
    kind: 'rejected',
  },
  failed: {
    label: 'Failed',
    description: 'This step failed and did not complete.',
    kind: 'failed',
  },
};

function WorkflowStatusIcon({ kind }: { kind: StageVisualKind }) {
  if (kind === 'in-progress') {
    return <LoaderCircle className="loading-spinner" size={15} aria-hidden="true" />;
  }
  if (kind === 'success' || kind === 'ready') {
    return <CheckCircle2 size={15} aria-hidden="true" />;
  }
  if (kind === 'rejected') {
    return <CircleX size={15} aria-hidden="true" />;
  }
  if (kind === 'failed' || kind === 'approval') {
    return <CircleAlert size={15} aria-hidden="true" />;
  }
  return <Circle size={15} aria-hidden="true" />;
}

function formatTimestamp(timestamp: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp));
}

function getStageMeta(step: WorkflowStep): StageMeta {
  const baseMeta = stageMetadata[step.status];
  const isExecutionStep =
    step.stepId === 'tool-execution' || step.stepId.startsWith('tool-execution-');
  if (!isExecutionStep) return baseMeta;

  if (step.status === 'running' || step.status === 'processing') {
    return {
      label: 'Executing',
      description: 'Executing the approved action…',
      kind: 'in-progress',
    };
  }
  if (step.status === 'succeeded' || step.status === 'completed') {
    return {
      label: 'Action completed',
      description: 'The approved action completed.',
      kind: 'success',
    };
  }
  if (step.status === 'failed') {
    return {
      label: 'Failed',
      description: 'The action execution failed.',
      kind: 'failed',
    };
  }
  return baseMeta;
}

export function WorkflowProgress({
  steps,
  sessionActive,
  isSimulated = false,
  mode,
}: WorkflowProgressProps) {
  const effectiveMode: ClientMode = mode ?? (isSimulated ? 'demo' : 'live');
  const previousStepsRef = useRef<readonly WorkflowStep[]>([]);
  const hasMountedRef = useRef(false);
  const announcementTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { announceAlert, announceStatus, clearAlert } = useLiveRegions();

  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      previousStepsRef.current = steps;
      return;
    }

    if (steps.length === 0) {
      previousStepsRef.current = [];
      if (announcementTimerRef.current !== null) {
        clearTimeout(announcementTimerRef.current);
        announcementTimerRef.current = null;
      }
      return;
    }

    const prevByKey = new Map(
      previousStepsRef.current.map((s) => [`${s.workflowId}\u0000${s.stepId}`, s]),
    );
    const changed = steps.filter((step) => {
      const prev = prevByKey.get(`${step.workflowId}\u0000${step.stepId}`);
      return !prev || prev.status !== step.status;
    });
    previousStepsRef.current = steps;

    if (changed.length === 0) return;
    const latest = changed[changed.length - 1];
    const meta = getStageMeta(latest);
    const statusText = meta.kind === 'in-progress' ? `${meta.label}…` : meta.label;
    const message = `${latest.stepTitle}: ${statusText}`;

    if (latest.status === 'failed') {
      if (announcementTimerRef.current !== null) {
        clearTimeout(announcementTimerRef.current);
        announcementTimerRef.current = null;
      }
      announceAlert(message);
    } else {
      if (latest.status === 'running' || latest.status === 'succeeded') {
        clearAlert();
      }
      if (announcementTimerRef.current !== null) clearTimeout(announcementTimerRef.current);
      announcementTimerRef.current = setTimeout(() => {
        announceStatus(message);
        announcementTimerRef.current = null;
      }, 250);
    }
  }, [announceAlert, announceStatus, clearAlert, steps]);

  useEffect(
    () => () => {
      if (announcementTimerRef.current !== null) clearTimeout(announcementTimerRef.current);
    },
    [],
  );

  return (
    <section className="panel workflow-panel" aria-labelledby="workflow-heading">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">{effectiveMode === 'demo' ? 'DEMO WORKFLOW' : 'LIVE WORKFLOW'}</p>
          <h2 id="workflow-heading">Progress</h2>
        </div>
        <ModeBanner mode={effectiveMode} compact />
      </div>
      {isSimulated && (
        <p className="panel-description">
          Simulated, not real backend enforcement. Local workflow and rejection previews do not
          prove backend safety.
        </p>
      )}
      {steps.length > 0 ? (
        <>
          <p className="workflow-plan-ready">
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>
              Plan ready · {steps.length} {steps.length === 1 ? 'step' : 'steps'}
            </span>
          </p>
          <ol className="workflow-step-list" aria-label="Workflow steps">
            {steps.map((step, index) => {
              const meta = getStageMeta(step);
              const isInProgress = meta.kind === 'in-progress';
              const description = step.detail?.trim() || meta.description;
              const statusText = isInProgress ? `${meta.label}…` : meta.label;

              return (
                <li
                  className={`workflow-step workflow-step-${step.status}`}
                  data-step-id={step.stepId}
                  data-workflow-id={step.workflowId}
                  key={JSON.stringify([step.workflowId, step.stepId])}
                >
                  <span className="workflow-step-number" aria-hidden="true">
                    {index + 1}
                  </span>
                  <span className="workflow-step-copy">
                    <strong>{step.stepTitle}</strong>
                    <span className="workflow-step-description">{description}</span>
                    {effectiveMode === 'demo' && (
                      <span className="workflow-step-simulated">
                        Simulated
                      </span>
                    )}
                    <span className="workflow-step-time">
                      <Clock3 size={11} aria-hidden="true" />
                      <time dateTime={step.updatedAt}>
                        Updated {formatTimestamp(step.updatedAt)}
                      </time>
                    </span>
                    {step.startedAt && (
                      <span className="workflow-step-time">
                        Started{' '}
                        <time dateTime={step.startedAt}>{formatTimestamp(step.startedAt)}</time>
                      </span>
                    )}
                    {step.finishedAt && (
                      <span className="workflow-step-time">
                        Finished{' '}
                        <time dateTime={step.finishedAt}>{formatTimestamp(step.finishedAt)}</time>
                      </span>
                    )}
                    <span className="workflow-step-status">
                      <WorkflowStatusIcon kind={meta.kind} />
                      <span>{statusText}</span>
                    </span>
                  </span>
                </li>
              );
            })}
          </ol>
        </>
      ) : (
        <p className="workflow-empty">
          {sessionActive
            ? 'Workflow steps will appear here as the session is processed.'
            : 'Start a session to see workflow progress.'}
        </p>
      )}
    </section>
  );
}
