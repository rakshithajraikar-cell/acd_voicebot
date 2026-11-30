import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { WorkflowStep } from '../types';
import { WorkflowProgress } from './WorkflowProgress';

const workflowSteps: WorkflowStep[] = [
  {
    workflowId: 'workflow-1',
    stepId: 'understand',
    stepTitle: 'Understand request',
    status: 'running',
    createdAt: '2026-11-21T10:00:00.000Z',
    updatedAt: '2026-11-21T10:00:00.000Z',
    startedAt: '2026-11-21T10:00:00.000Z',
    detail: 'Reading the request.',
  },
  {
    workflowId: 'workflow-1',
    stepId: 'draft',
    stepTitle: 'Draft agenda',
    status: 'succeeded',
    createdAt: '2026-11-21T10:00:02.000Z',
    updatedAt: '2026-11-21T10:00:03.000Z',
    finishedAt: '2026-11-21T10:00:03.000Z',
    detail: 'Preparing the agenda.',
  },
];

describe('WorkflowProgress', () => {
  it('shows each workflow step once and updates its latest streamed status', () => {
    render(<WorkflowProgress steps={workflowSteps} sessionActive />);

    const steps = screen.getByRole('list', { name: 'Workflow steps' });
    const items = within(steps).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveAttribute('data-step-id', 'understand');
    expect(items[0]).toHaveClass('workflow-step-running');
    expect(items[0]).toHaveTextContent('Running');
    expect(items[0]).toHaveTextContent('Updated');
    expect(items[0]).toHaveTextContent('Started');
    expect(items[1]).toHaveAttribute('data-step-id', 'draft');
    expect(items[1]).toHaveClass('workflow-step-succeeded');
    expect(items[1]).toHaveTextContent('Succeeded');
    expect(items[1]).toHaveTextContent('Finished');
    expect(items[0]).not.toHaveTextContent('Succeeded');
  });

  it('renders approval as a distinct explicit step status', () => {
    render(
      <WorkflowProgress
        steps={[
          {
            workflowId: 'workflow-1',
            stepId: 'approval',
            stepTitle: 'Confirm action',
            status: 'awaiting-approval',
            createdAt: '2026-11-21T10:00:00.000Z',
            updatedAt: '2026-11-21T10:00:01.000Z',
            detail: 'Waiting for your approval.',
          },
        ]}
        sessionActive
      />,
    );

    expect(screen.getByRole('listitem')).toHaveClass('workflow-step-awaiting-approval');
    expect(screen.getByRole('listitem')).toHaveTextContent('Awaiting approval');
  });

  it('explains why progress is empty before the session starts', () => {
    render(<WorkflowProgress steps={[]} sessionActive={false} />);

    expect(screen.getByRole('status')).toHaveTextContent(
      'Start a session to see workflow progress.',
    );
  });
});
