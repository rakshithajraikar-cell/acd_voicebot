import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../api/client';
import type { ApprovalDecisionResponse } from '../api/contracts';
import type { PendingApprovalRequest } from '../types';
import { ApprovalDecisionDialog } from './ApprovalDecisionDialog';
import { renderWithLiveRegions as render } from '../testUtils';

const request: PendingApprovalRequest = {
  eventId: 'event-approval-1',
  sessionId: 'session-001',
  actionId: 'action-001',
  toolName: 'Draft agenda',
  riskLevel: 'medium',
  message: 'Create a draft agenda for review.',
  operationSummary: 'Create a draft agenda for review.',
  affectedResource: 'agenda.md',
  workflowId: 'workflow-session-001',
  stepId: 'action-001',
  correlationId: 'corr-approval-1',
};

const response: ApprovalDecisionResponse = {
  action_id: request.actionId,
  status: 'rejected_by_user',
  tool_status: 'cancelled',
  session_id: request.sessionId,
  workflow_id: request.workflowId,
  step_id: request.stepId,
  correlation_id: request.correlationId,
  message: 'The request was rejected.',
};

describe('ApprovalDecisionDialog', () => {
  it('uses a modal focus loop and restores focus to its trigger on Escape', async () => {
    const user = userEvent.setup();
    const client = { submitApprovalDecision: vi.fn().mockResolvedValue(response) };
    render(<ApprovalDecisionDialog request={request} client={client} />);

    expect(
      screen.getByRole('button', {
        name: 'Approve action: Create a draft agenda for review.',
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('button', {
        name: 'Reject action: Create a draft agenda for review.',
      }),
    ).toBeVisible();

    const trigger = screen.getByRole('button', { name: 'Review Draft agenda request' });
    await user.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Review tool approval' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'approval-dialog-title');
    expect(dialog).toHaveAttribute(
      'aria-describedby',
      'approval-dialog-description approval-dialog-warning',
    );
    expect(screen.getByRole('heading', { name: 'Review tool approval' })).toHaveFocus();
    expect(within(dialog).getByText('medium')).toBeInTheDocument();
    expect(
      within(dialog).getByText('Create a draft agenda for review.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('agenda.md')).toBeInTheDocument();

    await user.keyboard('{Shift>}{Tab}{/Shift}');
    expect(screen.getByRole('button', { name: 'Close review' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: /Reject action/ })).toHaveFocus();
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('keeps focus inside the open dialog when another element receives focus', async () => {
    const user = userEvent.setup();
    const client = { submitApprovalDecision: vi.fn().mockResolvedValue(response) };
    const { container } = render(
      <>
        <button type="button">Outside focus target</button>
        <ApprovalDecisionDialog request={request} client={client} />
      </>,
    );

    await user.click(screen.getByRole('button', { name: 'Review Draft agenda request' }));
    const dialog = screen.getByRole('dialog', { name: 'Review tool approval' });
    const outsideButton = screen.getByRole('button', { name: 'Outside focus target' });
    outsideButton.focus();

    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(container.contains(document.activeElement)).toBe(true);
  });

  it('moves focus to the result heading on Escape when the opener no longer exists', async () => {
    const user = userEvent.setup();
    const approvedResponse: ApprovalDecisionResponse = {
      action_id: request.actionId,
      status: 'approved_and_executed',
      tool_status: 'executed',
      session_id: request.sessionId,
      workflow_id: request.workflowId,
      step_id: request.stepId,
      correlation_id: request.correlationId,
      message: 'The approved action completed.',
    };
    const client = { submitApprovalDecision: vi.fn().mockResolvedValue(approvedResponse) };
    render(<ApprovalDecisionDialog request={request} client={client} />);

    await user.click(screen.getByRole('button', { name: 'Review Draft agenda request' }));
    const dialog = screen.getByRole('dialog', { name: 'Review tool approval' });
    await user.click(within(dialog).getByRole('button', { name: /Approve action/ }));
    await screen.findByText(/Decision recorded · approved_and_executed/);
    const trigger = screen.getByRole('button', { name: 'Review Draft agenda request' });
    trigger.remove();
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText(/Decision recorded · approved_and_executed/)).toHaveFocus();
  });

  it('sends the required rejected decision and displays the backend response without claiming safety', async () => {
    const user = userEvent.setup();
    const submitApprovalDecision = vi.fn().mockResolvedValue(response);
    render(<ApprovalDecisionDialog request={request} client={{ submitApprovalDecision }} />);

    await user.click(screen.getByRole('button', { name: 'Review Draft agenda request' }));
    await user.click(screen.getByRole('button', { name: /Reject action/ }));

    await waitFor(() => {
      expect(submitApprovalDecision).toHaveBeenCalledWith(
        {
          session_id: request.sessionId,
          action_id: request.actionId,
          approved: false,
        },
        expect.objectContaining({ idempotencyKey: expect.any(String) }),
      );
    });
    expect(await screen.findByText(/Rejected\. No action was taken\./)).toBeInTheDocument();
    expect(await screen.findByText('The request was rejected.')).toBeInTheDocument();
    expect(
      screen.getByText('Approval state is held in memory and is lost on backend restart.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start a new request' })).toBeEnabled();
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Application updates' })).toHaveTextContent(
        'Request rejected.',
      ),
    );
    expect(screen.queryByRole('button', { name: /Reject action/ })).not.toBeInTheDocument();
  });

  it('submits approval, announces loading, and shows the backend response', async () => {
    const user = userEvent.setup();
    let resolveDecision: (value: ApprovalDecisionResponse) => void = () => {};
    const pendingDecision = new Promise<ApprovalDecisionResponse>((resolve) => {
      resolveDecision = resolve;
    });
    const approvedResponse: ApprovalDecisionResponse = {
      action_id: request.actionId,
      status: 'approved_and_executed',
      tool_status: 'executed',
      session_id: request.sessionId,
      workflow_id: request.workflowId,
      step_id: request.stepId,
      correlation_id: request.correlationId,
      message: 'The backend returned an approval response.',
    };
    const submitApprovalDecision = vi.fn().mockReturnValue(pendingDecision);
    render(<ApprovalDecisionDialog request={request} client={{ submitApprovalDecision }} />);

    await user.click(screen.getByRole('button', { name: 'Review Draft agenda request' }));
    await user.click(screen.getByRole('button', { name: /Approve action/ }));

    expect(submitApprovalDecision).toHaveBeenCalledWith(
      {
        session_id: request.sessionId,
        action_id: request.actionId,
        approved: true,
      },
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Application updates' })).toHaveTextContent(
        'Sending approval decision…',
      ),
    );
    expect(screen.queryByRole('button', { name: /Approve action/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reject action/ })).not.toBeInTheDocument();

    await act(async () => {
      resolveDecision(approvedResponse);
      await pendingDecision;
    });

    expect(
      await screen.findByText('The backend returned an approval response.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Approval state is held in memory and is lost on backend restart.'),
    ).toBeInTheDocument();
  });

  it('shows a safe backend error and does not offer a duplicate resubmission', async () => {
    const user = userEvent.setup();
    const errorPayload = {
      error: {
        code: 'INVALID_STATE_TRANSITION',
        message: 'The approval cannot be applied.',
        message_safe_for_user: 'This approval is no longer pending.',
        correlation_id: 'corr-approval-1',
        retryable: false,
        details_redacted: {},
      },
    };
    const submitApprovalDecision = vi
      .fn()
      .mockRejectedValue(new ApiClientError('http', 409, errorPayload));
    render(<ApprovalDecisionDialog request={request} client={{ submitApprovalDecision }} />);

    await user.click(screen.getByRole('button', { name: 'Review Draft agenda request' }));
    await user.click(screen.getByRole('button', { name: /Reject action/ }));

    await waitFor(() =>
      expect(screen.getByRole('alert', { name: 'Application errors' })).toHaveTextContent(
        'Approval decision failed. This approval is no longer pending.',
      ),
    );
    expect(screen.getAllByText(/backend state may be unknown/i).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Reject action/ })).not.toBeInTheDocument();
    expect(submitApprovalDecision).toHaveBeenCalledOnce();
  });

  it('does not resubmit the same action if it is replayed with a new event ID', async () => {
    const user = userEvent.setup();
    const submitApprovalDecision = vi.fn().mockResolvedValue(response);
    const client = { submitApprovalDecision };
    const { rerender } = render(<ApprovalDecisionDialog request={request} client={client} />);

    await user.click(screen.getByRole('button', { name: 'Review Draft agenda request' }));
    await user.click(screen.getByRole('button', { name: /Reject action/ }));
    expect(await screen.findByText('The request was rejected.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close review' }));

    rerender(
      <ApprovalDecisionDialog
        request={{ ...request, eventId: 'event-approval-replayed' }}
        client={client}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Review Draft agenda request' }));

    expect(submitApprovalDecision).toHaveBeenCalledOnce();
    expect(screen.getByText('The request was rejected.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reject action/ })).not.toBeInTheDocument();
  });

  it('does not show an old response after the pending approval changes', async () => {
    const user = userEvent.setup();
    let resolveDecision: (value: ApprovalDecisionResponse) => void = () => {};
    const pendingDecision = new Promise<ApprovalDecisionResponse>((resolve) => {
      resolveDecision = resolve;
    });
    const submitApprovalDecision = vi.fn().mockReturnValue(pendingDecision);
    const client = { submitApprovalDecision };
    const { rerender } = render(<ApprovalDecisionDialog request={request} client={client} />);

    await user.click(screen.getByRole('button', { name: 'Review Draft agenda request' }));
    await user.click(screen.getByRole('button', { name: /Reject action/ }));
    await waitFor(() => expect(submitApprovalDecision).toHaveBeenCalledOnce());

    const nextRequest: PendingApprovalRequest = {
      ...request,
      eventId: 'event-approval-2',
      actionId: 'action-002',
      toolName: 'Create calendar event',
    };
    rerender(<ApprovalDecisionDialog request={nextRequest} client={client} />);
    expect(
      await screen.findByRole('button', { name: 'Review Create calendar event request' }),
    ).toBeInTheDocument();

    await act(async () => {
      resolveDecision(response);
      await pendingDecision;
    });

    expect(screen.queryByText('The request was rejected.')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Review Create calendar event request' }));
    expect(screen.getByRole('button', { name: /Approve action/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Reject action/ })).toBeEnabled();
  });

  it('reports a mismatched response as an error instead of accepting a stale decision', async () => {
    const user = userEvent.setup();
    const submitApprovalDecision = vi.fn().mockResolvedValue({
      ...response,
      action_id: 'different-action',
    });
    render(<ApprovalDecisionDialog request={request} client={{ submitApprovalDecision }} />);

    await user.click(screen.getByRole('button', { name: 'Review Draft agenda request' }));
    await user.click(screen.getByRole('button', { name: /Reject action/ }));

    await waitFor(() =>
      expect(screen.getByRole('alert', { name: 'Application errors' })).toHaveTextContent(
        'Approval decision failed. The backend response did not match this approval request.',
      ),
    );
    expect(screen.queryByText('The request was rejected.')).not.toBeInTheDocument();
  });

  it('does not accept an approval response without the confirmed tool outcome', async () => {
    const user = userEvent.setup();
    const approvedDecisionOnly: ApprovalDecisionResponse = {
      action_id: request.actionId,
      status: 'approved',
      message: 'Approval recorded.',
    };
    const submitApprovalDecision = vi.fn().mockResolvedValue(approvedDecisionOnly);
    const onDecisionRecorded = vi.fn();
    render(
      <ApprovalDecisionDialog
        request={request}
        client={{ submitApprovalDecision }}
        onDecisionRecorded={onDecisionRecorded}
      />,
    );

    expect(screen.getByText('Approval requested')).toBeInTheDocument();
    expect(screen.getByText('Awaiting approval')).toBeInTheDocument();
    expect(screen.getByText('Create a draft agenda for review.')).toBeInTheDocument();
    expect(screen.getByText('medium')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Approve action/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Reject action/ })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /Approve action/ }));
    await waitFor(() =>
      expect(screen.getByRole('alert', { name: 'Application errors' })).toHaveTextContent(
        'Approval decision failed. The backend did not confirm the requested approval outcome.',
      ),
    );
    expect(onDecisionRecorded).not.toHaveBeenCalled();
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('guards double-clicks and repeated Enter presses on Approve with a single idempotent submission', async () => {
    const user = userEvent.setup();
    let resolveDecision!: (value: ApprovalDecisionResponse) => void;
    const submitApprovalDecision = vi.fn(
      () =>
        new Promise<ApprovalDecisionResponse>((resolve) => {
          resolveDecision = resolve;
        }),
    );

    render(<ApprovalDecisionDialog request={request} client={{ submitApprovalDecision }} />);

    const approveButton = screen.getByRole('button', { name: /Approve action/ });
    approveButton.focus();
    await user.keyboard('{Enter}{Enter}{Enter}');

    expect(submitApprovalDecision).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Approve action/ })).not.toBeInTheDocument(),
    );

    await user.click(screen.getByRole('button', { name: 'Review Draft agenda request' }));
    expect(screen.queryByRole('button', { name: /Approve action/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reject action/ })).not.toBeInTheDocument();

    await act(async () => {
      resolveDecision({
        action_id: request.actionId,
        status: 'approved_and_executed',
        tool_status: 'executed',
        session_id: request.sessionId,
        workflow_id: request.workflowId,
        step_id: request.stepId,
        correlation_id: request.correlationId,
        message: 'Executed once.',
      });
    });

    expect(await screen.findByText('Executed once.')).toBeInTheDocument();
    expect(submitApprovalDecision).toHaveBeenCalledTimes(1);
  });

  it('orders Tab stops with Review request first, then Reject action, then Approve action', async () => {
    const user = userEvent.setup();
    render(
      <ApprovalDecisionDialog
        request={request}
        client={{ submitApprovalDecision: vi.fn() }}
      />,
    );

    await user.tab();
    expect(screen.getByRole('button', { name: 'Review Draft agenda request' })).toHaveFocus();

    await user.tab();
    expect(screen.getByRole('button', { name: /Reject action/ })).toHaveFocus();

    await user.tab();
    expect(screen.getByRole('button', { name: /Approve action/ })).toHaveFocus();
  });
});
