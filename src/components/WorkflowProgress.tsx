import { CheckCircle2, Circle, CircleAlert, Clock3, LoaderCircle } from 'lucide-react';
import type { WorkflowStep, WorkflowStepStatus } from '../types';

type WorkflowProgressProps = Readonly<{
  steps: readonly WorkflowStep[];
  sessionActive: boolean;
}>;

const statusLabels: Record<WorkflowStepStatus, string> = {
  pending: 'Pending',
  running: 'Running',
  succeeded: 'Succeeded',
  failed: 'Failed',
  'awaiting-approval': 'Awaiting approval',
};

function WorkflowStatusIcon({ status }: { status: WorkflowStepStatus }) {
  if (status === 'running') {
    return <LoaderCircle className="loading-spinner" size={15} aria-hidden="true" />;
  }
  if (status === 'succeeded') return <CheckCircle2 size={15} aria-hidden="true" />;
  if (status === 'failed') return <CircleAlert size={15} aria-hidden="true" />;
  if (status === 'awaiting-approval') return <CircleAlert size={15} aria-hidden="true" />;
  return <Circle size={15} aria-hidden="true" />;
}

function formatTimestamp(timestamp: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp));
}

export function WorkflowProgress({ steps, sessionActive }: WorkflowProgressProps) {
  return (
    <section className="panel workflow-panel" aria-labelledby="workflow-heading">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">LIVE WORKFLOW</p>
          <h2 id="workflow-heading">Progress</h2>
        </div>
      </div>
      {steps.length > 0 ? (
        <ol className="workflow-step-list" aria-label="Workflow steps">
          {steps.map((step, index) => (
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
                <span>{step.detail ?? statusLabels[step.status]}</span>
                <span className="workflow-step-time">
                  <Clock3 size={11} aria-hidden="true" />
                  <time dateTime={step.updatedAt}>Updated {formatTimestamp(step.updatedAt)}</time>
                </span>
                {step.startedAt && (
                  <span className="workflow-step-time">
                    Started <time dateTime={step.startedAt}>{formatTimestamp(step.startedAt)}</time>
                  </span>
                )}
                {step.finishedAt && (
                  <span className="workflow-step-time">
                    Finished{' '}
                    <time dateTime={step.finishedAt}>{formatTimestamp(step.finishedAt)}</time>
                  </span>
                )}
                <span className="workflow-step-status">
                  <WorkflowStatusIcon status={step.status} />
                  {statusLabels[step.status]}
                </span>
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="workflow-empty" role="status">
          {sessionActive
            ? 'Workflow steps will appear here as the session is processed.'
            : 'Start a session to see workflow progress.'}
        </p>
      )}
    </section>
  );
}
