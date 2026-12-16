import { act, fireEvent, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithLiveRegions as render } from '../testUtils';
import { useLiveRegions } from './liveRegionContext';

function AnnouncementControls() {
  const { announceAlert, announceStatus, clearAlert } = useLiveRegions();
  return (
    <>
      <button onClick={() => announceStatus('Transcript received.')}>Announce transcript</button>
      <button onClick={() => announceStatus('Plan ready.')}>Announce stage</button>
      <button onClick={() => announceStatus('Retrying…')}>Announce retry</button>
      <button onClick={() => announceStatus('Request timed out.')}>Announce timeout status</button>
      <button onClick={() => announceAlert('Request timed out.')}>Announce failure</button>
      <button onClick={clearAlert}>Clear failure</button>
    </>
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe('LiveRegionProvider', () => {
  it('keeps one polite status region mounted and batches unique announcements', () => {
    vi.useFakeTimers();
    render(<AnnouncementControls />);

    const status = screen.getByRole('status', { name: 'Application updates' });
    expect(status).toBeEmptyDOMElement();
    expect(status).toHaveAttribute('aria-live', 'polite');

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Announce transcript' }));
      fireEvent.click(screen.getByRole('button', { name: 'Announce transcript' }));
      fireEvent.click(screen.getByRole('button', { name: 'Announce stage' }));
      vi.advanceTimersByTime(250);
    });

    expect(status).toHaveTextContent('Transcript received. Plan ready.');
    expect(status.textContent?.match(/Transcript received\./g)).toHaveLength(1);
  });

  it('keeps failures until recovery explicitly clears them and allows a later retry failure', () => {
    vi.useFakeTimers();
    render(<AnnouncementControls />);

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Announce timeout status' }));
      fireEvent.click(screen.getByRole('button', { name: 'Announce failure' }));
      vi.advanceTimersByTime(250);
    });

    expect(screen.getByRole('alert', { name: 'Application errors' })).toHaveTextContent(
      'Request timed out.',
    );
    expect(screen.getByRole('status', { name: 'Application updates' })).toHaveTextContent(
      '',
    );

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Announce retry' }));
    });
    expect(screen.getByRole('alert', { name: 'Application errors' })).toHaveTextContent(
      'Request timed out.',
    );
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Clear failure' })));
    expect(screen.queryByRole('alert', { name: 'Application errors' })).not.toBeInTheDocument();
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Announce failure' })));
    expect(screen.getByRole('alert', { name: 'Application errors' })).toHaveTextContent(
      'Request timed out.',
    );
  });
});
