import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolApprovalDemo } from './ToolApprovalDemo';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ToolApprovalDemo', () => {
  it.each([
    ['Simulate approve', 'Approval simulated, not real backend enforcement.', 'approved'],
    ['Simulate reject', 'Rejection simulated, not real backend enforcement.', 'rejected'],
  ])(
    'supports keyboard-only %s and returns focus to the request control',
    async (action, result, decision) => {
      const user = userEvent.setup();
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      render(<ToolApprovalDemo />);

      expect(screen.getByText(/Simulated, not real backend enforcement/)).toBeInTheDocument();
      expect(screen.getByText(/This local preview sends no decision/)).toBeInTheDocument();
      await user.tab();
      const trigger = screen.getByRole('button', { name: 'Open mock approval preview' });
      expect(trigger).toHaveFocus();
      await user.keyboard('{Enter}');

      const announcement = screen.getByRole('status', {
        name: 'Approval preview announcements',
      });
      expect(announcement).toHaveTextContent(
        'Local approval preview opened. Simulated, not real backend enforcement.',
      );
      expect(screen.getByRole('group', { name: 'Mock approval preview' })).toHaveTextContent(
        'Awaiting your choice in this simulation.',
      );
      await user.tab();
      expect(screen.getByRole('button', { name: 'Simulate approve' })).toHaveFocus();
      if (action === 'Simulate reject') {
        await user.tab();
        expect(screen.getByRole('button', { name: 'Simulate reject' })).toHaveFocus();
      }
      await user.keyboard(' ');

      const status = screen.getByRole('group', { name: 'Mock approval result' });
      await waitFor(() => expect(status).toHaveTextContent(result));
      expect(status).toHaveTextContent('Simulated, not real backend enforcement');
      expect(announcement).toHaveTextContent(
        `Local approval preview choice recorded: ${decision}. Simulated, not real backend enforcement.`,
      );
      if (action === 'Simulate reject') {
        expect(status).toHaveTextContent('Rejection simulated, not real backend enforcement.');
        expect(status).toHaveTextContent(/local rejection does not prove backend safety/i);
        expect(status).toHaveTextContent(/no tool was executed/i);
        expect(fetchSpy).not.toHaveBeenCalled();
      }
      expect(trigger).toHaveFocus();
      expect(screen.queryByRole('button', { name: action })).not.toBeInTheDocument();
      expect(status.querySelector('svg')).toBeInTheDocument();
    },
  );
});
