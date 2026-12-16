import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { WorkflowStep } from '../types';
import { WorkflowProgress } from './WorkflowProgress';
import { renderWithLiveRegions } from '../testUtils';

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

    expect(screen.getByText('Plan ready · 2 steps')).toBeInTheDocument();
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

    expect(screen.getByText('Start a session to see workflow progress.')).toBeInTheDocument();
  });

  it('renders every extended stage with a clear label, description, icon, and non-bare in-progress text', () => {
    const stages: Array<{
      status: WorkflowStep['status'];
      expectedLabel: string;
      expectedDescription: string;
      inProgress?: boolean;
    }> = [
      {
        status: 'listening',
        expectedLabel: 'Listening…',
        expectedDescription: 'Listening for your voice input…',
        inProgress: true,
      },
      {
        status: 'typing',
        expectedLabel: 'Typing…',
        expectedDescription: 'Preparing your typed request…',
        inProgress: true,
      },
      {
        status: 'transcript_received',
        expectedLabel: 'Transcript received',
        expectedDescription: 'Captured your request text.',
      },
      {
        status: 'processing',
        expectedLabel: 'Processing…',
        expectedDescription: 'Processing your request…',
        inProgress: true,
      },
      {
        status: 'plan_ready',
        expectedLabel: 'Plan ready',
        expectedDescription: 'Prepared the workflow plan for review.',
      },
      {
        status: 'approval_requested',
        expectedLabel: 'Approval requested',
        expectedDescription: 'Waiting for your decision before continuing.',
      },
      {
        status: 'completed',
        expectedLabel: 'Completed',
        expectedDescription: 'Completed this workflow stage.',
      },
      {
        status: 'rejected',
        expectedLabel: 'Rejected',
        expectedDescription: 'Stopped at your request; no action was executed.',
      },
      {
        status: 'failed',
        expectedLabel: 'Failed',
        expectedDescription: 'This step failed and did not complete.',
      },
    ];

    render(
      <WorkflowProgress
        steps={stages.map((stage, idx) => ({
          workflowId: 'workflow-extended',
          stepId: `step-${idx}`,
          stepTitle: `Stage ${stage.status}`,
          status: stage.status,
          createdAt: '2026-12-06T10:00:00.000Z',
          updatedAt: '2026-12-06T10:00:01.000Z',
        }))}
        sessionActive
      />,
    );

    const items = within(screen.getByRole('list', { name: 'Workflow steps' })).getAllByRole(
      'listitem',
    );
    expect(items).toHaveLength(stages.length);

    stages.forEach((stage, idx) => {
      const item = items[idx];
      expect(item).toHaveClass(`workflow-step-${stage.status}`);
      expect(item).toHaveTextContent(stage.expectedLabel);
      expect(item).toHaveTextContent(stage.expectedDescription);
      expect(item.querySelector('.workflow-step-status svg')).not.toBeNull();
      if (stage.inProgress) {
        expect(item.querySelector('.workflow-step-status')).toHaveTextContent(/…$/);
      }
    });
  });

  it('renders execution as a separate step with Executing…, Action completed, and Failed statuses', async () => {
    const { rerender } = renderWithLiveRegions(
      <WorkflowProgress
        steps={[
          {
            workflowId: 'wf-exec',
            stepId: 'act-1',
            stepTitle: 'file_export',
            status: 'succeeded',
            createdAt: '2026-12-06T10:00:00.000Z',
            updatedAt: '2026-12-06T10:00:01.000Z',
            detail: 'Approval decision recorded.',
          },
          {
            workflowId: 'wf-exec',
            stepId: 'tool-execution',
            stepTitle: 'file_export execution',
            status: 'running',
            createdAt: '2026-12-06T10:00:02.000Z',
            updatedAt: '2026-12-06T10:00:02.000Z',
          },
        ]}
        sessionActive
      />,
    );

    let items = within(screen.getByRole('list', { name: 'Workflow steps' })).getAllByRole(
      'listitem',
    );
    expect(items[0]).toHaveTextContent('Succeeded');
    expect(items[1]).toHaveTextContent('Executing…');

    rerender(
      <WorkflowProgress
        steps={[
          {
            workflowId: 'wf-exec',
            stepId: 'act-1',
            stepTitle: 'file_export',
            status: 'succeeded',
            createdAt: '2026-12-06T10:00:00.000Z',
            updatedAt: '2026-12-06T10:00:01.000Z',
            detail: 'Approval decision recorded.',
          },
          {
            workflowId: 'wf-exec',
            stepId: 'tool-execution',
            stepTitle: 'file_export execution',
            status: 'succeeded',
            createdAt: '2026-12-06T10:00:02.000Z',
            updatedAt: '2026-12-06T10:00:03.000Z',
          },
        ]}
        sessionActive
      />,
    );

    items = within(screen.getByRole('list', { name: 'Workflow steps' })).getAllByRole('listitem');
    expect(items[1]).toHaveTextContent('Action completed');

    rerender(
      <WorkflowProgress
        steps={[
          {
            workflowId: 'wf-exec',
            stepId: 'tool-execution',
            stepTitle: 'file_export execution',
            status: 'failed',
            createdAt: '2026-12-06T10:00:02.000Z',
            updatedAt: '2026-12-06T10:00:03.000Z',
          },
        ]}
        sessionActive
      />,
    );

    expect(screen.getByRole('listitem')).toHaveTextContent('Failed');
    await waitFor(() =>
      expect(screen.getByRole('alert', { name: 'Application errors' })).toHaveTextContent(
        'file_export execution: Failed',
      ),
    );
    expect(screen.getByRole('status', { name: 'Application updates' })).toHaveAttribute(
      'aria-live',
      'polite',
    );
  });

  it('labels every demo workflow step as simulated and omits labels in live mode', () => {
    const { rerender } = render(
      <WorkflowProgress steps={workflowSteps} sessionActive isSimulated mode="demo" />,
    );
    const items = within(
      screen.getByRole('list', { name: 'Workflow steps' }),
    ).getAllByRole('listitem');
    items.forEach((item) => expect(within(item).getByText('Simulated')).toBeInTheDocument());

    rerender(<WorkflowProgress steps={workflowSteps} sessionActive mode="live" />);
    const liveItems = within(
      screen.getByRole('list', { name: 'Workflow steps' }),
    ).getAllByRole('listitem');
    liveItems.forEach((item) =>
      expect(within(item).queryByText('Simulated')).not.toBeInTheDocument(),
    );
  });
});
