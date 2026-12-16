import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TranscriptTimeline } from './TranscriptTimeline';
import { upsertTranscriptEvent } from '../stores/transcriptStore';
import { transcriptFixture } from '../fixtures/transcript';
import type { TranscriptEvent } from '../types';
import { renderWithLiveRegions } from '../testUtils';

const events: TranscriptEvent[] = [
  {
    type: 'assistant',
    id: 'assistant-b',
    segmentId: 'assistant-b',
    isFinal: true,
    revision: 1,
    timestamp: '2026-10-30T10:42:00.000Z',
    speaker: 'Co-Pilot',
    text: 'Assistant event B',
  },
  {
    type: 'system',
    id: 'system-a',
    segmentId: 'system-a',
    isFinal: true,
    revision: 1,
    timestamp: '2026-10-30T10:41:00.000Z',
    speaker: 'System',
    text: 'Session started.',
  },
  {
    type: 'user',
    id: 'user-a',
    segmentId: 'user-a',
    isFinal: true,
    revision: 1,
    timestamp: '2026-10-30T10:42:00.000Z',
    speaker: 'You',
    text: 'User event',
  },
  {
    type: 'assistant',
    id: 'assistant-a',
    segmentId: 'assistant-a',
    isFinal: true,
    revision: 1,
    timestamp: '2026-10-30T10:42:00.000Z',
    speaker: 'Co-Pilot',
    text: 'Assistant event A',
  },
];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('TranscriptTimeline', () => {
  it('shows a friendly empty state when there are no events', () => {
    render(<TranscriptTimeline events={[]} />);

    expect(screen.getByText('No transcript yet')).toBeInTheDocument();
    expect(screen.getByText('Start a session to see events here.')).toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'Conversation transcript' }),
    ).not.toBeInTheDocument();
  });

  it('sorts events by timestamp and id without mutating its input', () => {
    const originalOrder = events.map((event) => event.id);
    render(<TranscriptTimeline events={events} />);

    const region = screen.getByRole('region', { name: 'Conversation transcript' });
    expect(region).toHaveAttribute('tabIndex', '0');
    const items = within(region).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Session started.'),
      expect.stringContaining('Assistant event A'),
      expect.stringContaining('Assistant event B'),
      expect.stringContaining('You'),
    ]);
    expect(events.map((event) => event.id)).toEqual(originalOrder);
  });

  it('makes the transcript region keyboard reachable', async () => {
    const user = userEvent.setup();
    render(<TranscriptTimeline events={events} />);

    await user.tab();

    expect(screen.getByRole('region', { name: 'Conversation transcript' })).toHaveFocus();
  });

  it('shows speaker labels, readable timestamps, and distinct event styles', () => {
    render(<TranscriptTimeline events={events} />);

    const items = within(
      screen.getByRole('region', { name: 'Conversation transcript' }),
    ).getAllByRole('listitem');
    expect(items).toHaveLength(events.length);
    items.forEach((item) => {
      expect(
        item.querySelector('.timeline-notice-speaker, .transcript-meta strong'),
      ).toHaveTextContent(/^(You|Assistant|System)$/);
      const timestamp = item.querySelector('time');
      expect(timestamp).toBeInTheDocument();
      expect(timestamp).toHaveAttribute('dateTime');
      expect(timestamp).not.toHaveTextContent(/^\d{4}-\d{2}-\d{2}T/);
      expect(within(item).queryByText(/Confidence:/)).not.toBeInTheDocument();
    });
    expect(items[0]).toHaveClass('transcript-system');
    expect(items[0]).toHaveTextContent('System');
    expect(items[0].querySelector('time')).toHaveAttribute('dateTime', events[1].timestamp);
    expect(items[1]).toHaveClass('transcript-assistant');
    expect(items[1]).toHaveTextContent('Assistant');
    expect(items[1].querySelector('time')).toHaveAttribute('dateTime', events[3].timestamp);
    expect(items[1].querySelector('time')?.textContent).toMatch(/\d{1,2}:\d{2}/);
    expect(items[1].querySelector('time')?.textContent).not.toBe(events[3].timestamp);
    expect(items[3]).toHaveClass('transcript-user');
    expect(items[3]).toHaveTextContent('You');
  });

  it('updates interim text silently and announces only final or revised final segments', () => {
    vi.useFakeTimers();
    const interim: TranscriptEvent = {
      type: 'user',
      id: 'user-interim',
      segmentId: 'live-user-segment',
      isFinal: false,
      revision: 1,
      timestamp: '2026-10-30T10:42:00.000Z',
      speaker: 'You',
      text: 'Schedule the design',
    };
    const final: TranscriptEvent = {
      ...interim,
      id: 'user-final',
      isFinal: true,
      revision: 2,
      text: 'Schedule the design review tomorrow.',
    };
    let transcript = upsertTranscriptEvent([], interim);
    const { rerender } = renderWithLiveRegions(<TranscriptTimeline events={transcript} />);
    const region = screen.getByRole('region', { name: 'Conversation transcript' });
    const interimRow = within(region).getByRole('listitem');
    const announcement = screen.getByRole('status', { name: 'Application updates' });
    expect(interimRow).toHaveAttribute('data-segment-id', 'live-user-segment');
    expect(interimRow).toHaveAttribute('data-final', 'false');
    expect(interimRow).toHaveClass('transcript-item-interim');
    expect(interimRow).not.toHaveClass('transcript-item-final');
    expect(within(interimRow).getByText('Listening · interim')).toBeInTheDocument();
    expect(within(interimRow).queryByText('Transcript received')).not.toBeInTheDocument();
    expect(within(interimRow).getByText('You')).toBeInTheDocument();
    expect(within(interimRow).getByRole('time')).toHaveAttribute('dateTime', interim.timestamp);
    expect(within(interimRow).getByRole('time')).not.toHaveTextContent(interim.timestamp);
    const interimDisplayTime = within(interimRow).getByRole('time').textContent;

    const revisedInterim = {
      ...interim,
      id: 'user-interim-revision',
      text: 'Schedule the design review',
    };
    transcript = upsertTranscriptEvent(transcript, revisedInterim);
    rerender(<TranscriptTimeline events={transcript} />);
    expect(within(region).getByRole('listitem')).toBe(interimRow);
    expect(interimRow).toHaveAttribute('data-revision', '2');
    expect(interimRow).toHaveTextContent('Schedule the design review');
    expect(announcement).toBeEmptyDOMElement();

    act(() => vi.advanceTimersByTime(600));
    const latestInterim = {
      ...revisedInterim,
      id: 'user-interim-revision-2',
      text: 'Schedule the design review tomorrow',
    };
    transcript = upsertTranscriptEvent(transcript, latestInterim);
    rerender(<TranscriptTimeline events={transcript} />);
    expect(within(region).getAllByRole('listitem')).toHaveLength(1);
    expect(interimRow).toHaveAttribute('data-revision', '3');
    act(() => vi.advanceTimersByTime(800));
    expect(announcement).toBeEmptyDOMElement();

    const finalEvent = {
      ...final,
      id: 'user-final',
      timestamp: '2026-10-30T10:43:05.000Z',
      text: 'Schedule the design review tomorrow.',
    };
    transcript = upsertTranscriptEvent(transcript, finalEvent);
    rerender(<TranscriptTimeline events={transcript} />);

    const finalRows = within(region).getAllByRole('listitem');
    expect(finalRows).toHaveLength(1);
    expect(finalRows[0]).toBe(interimRow);
    expect(finalRows[0]).toHaveAttribute('data-final', 'true');
    expect(finalRows[0]).toHaveAttribute('data-revision', '4');
    expect(finalRows[0]).not.toHaveClass('transcript-item-interim');
    expect(finalRows[0]).toHaveClass('transcript-item-final');
    expect(finalRows[0]).toHaveTextContent('Schedule the design review tomorrow.');
    expect(within(finalRows[0]).getByText('Transcript received')).toBeInTheDocument();
    expect(within(finalRows[0]).getByText('Revised')).toBeInTheDocument();
    expect(within(finalRows[0]).getByText('Revised').querySelector('svg')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
    expect(within(finalRows[0]).queryByText('Listening · interim')).not.toBeInTheDocument();
    expect(within(finalRows[0]).getByText('You')).toBeInTheDocument();
    expect(within(finalRows[0]).getByRole('time')).toHaveAttribute(
      'dateTime',
      finalEvent.timestamp,
    );
    expect(within(finalRows[0]).getByRole('time')).not.toHaveTextContent(finalEvent.timestamp);
    expect(within(finalRows[0]).getByRole('time').textContent).not.toBe(interimDisplayTime);
    expect(announcement).toBeEmptyDOMElement();
    act(() => vi.advanceTimersByTime(550));
    expect(announcement).toHaveTextContent('You: Schedule the design review tomorrow.');

    const revisedFinal = {
      ...finalEvent,
      id: 'user-final-revised',
      revision: 5,
      revisedAt: '2026-10-30T10:44:00.000Z',
      timestamp: '2026-10-30T10:44:00.000Z',
      text: 'Schedule the design review tomorrow at 3.',
    };
    rerender(<TranscriptTimeline events={[revisedFinal]} />);
    act(() => vi.advanceTimersByTime(550));
    expect(announcement).toHaveTextContent(
      'Transcript revised. You: Schedule the design review tomorrow at 3.',
    );
  });

  it('marks a revised final segment and announces its updated text politely', async () => {
    const originalFinal: TranscriptEvent = {
      type: 'user',
      id: 'final-original',
      segmentId: 'final-revision-segment',
      isFinal: true,
      revision: 1,
      timestamp: '2026-10-30T10:42:00.000Z',
      speaker: 'You',
      text: 'Schedule the design review.',
    };
    const revisedFinalInput: TranscriptEvent = {
      ...originalFinal,
      id: 'final-revised',
      timestamp: '2026-10-30T10:43:00.000Z',
      text: 'Schedule the design review for tomorrow.',
    };
    const { rerender } = renderWithLiveRegions(<TranscriptTimeline events={[originalFinal]} />);
    const region = screen.getByRole('region', { name: 'Conversation transcript' });
    const originalRow = within(region).getByRole('listitem');
    const announcement = screen.getByRole('status', { name: 'Application updates' });

    const updatedFinals = upsertTranscriptEvent([originalFinal], revisedFinalInput);
    const updatedFinal = updatedFinals[0];
    if (!updatedFinal) throw new Error('Revised transcript segment was not returned.');
    rerender(<TranscriptTimeline events={[updatedFinal]} />);

    const updatedRow = within(region).getByRole('listitem');
    expect(updatedRow).toBe(originalRow);
    expect(updatedRow).toHaveAttribute('data-revision', '2');
    expect(updatedFinal.revision).toBe(originalFinal.revision + 1);
    expect(updatedFinal.revisedAt).toBe(revisedFinalInput.timestamp);
    expect(within(region).getAllByRole('listitem')).toHaveLength(1);
    expect(updatedRow).toHaveTextContent('Schedule the design review for tomorrow.');
    expect(within(updatedRow).getByText('Revised')).toBeInTheDocument();
    await waitFor(() =>
      expect(announcement).toHaveTextContent(
        'Transcript revised. You: Schedule the design review for tomorrow.',
      ),
    );
  });

  it('renders supplied confidence separately from revision state and hides absent values', () => {
    const withConfidence: TranscriptEvent = {
      type: 'user',
      id: 'confident-segment',
      segmentId: 'confident-segment',
      isFinal: true,
      revision: 2,
      revisedAt: '2026-10-30T10:43:00.000Z',
      timestamp: '2026-10-30T10:43:00.000Z',
      speaker: 'You',
      text: 'Schedule the design review for tomorrow.',
      confidence: 0.92,
    };
    const withoutConfidence: TranscriptEvent = {
      ...withConfidence,
      id: 'no-confidence-segment',
      segmentId: 'no-confidence-segment',
      revision: 1,
      revisedAt: undefined,
      text: 'No confidence value was supplied.',
      confidence: undefined,
    };
    render(<TranscriptTimeline events={[withConfidence, withoutConfidence]} />);

    const region = screen.getByRole('region', { name: 'Conversation transcript' });
    const [revisedRow, plainRow] = within(region).getAllByRole('listitem');
    expect(within(revisedRow).getByText('Confidence: 92%')).toBeInTheDocument();
    expect(within(revisedRow).getByLabelText('Confidence: 92%')).toBeInTheDocument();
    expect(within(revisedRow).getByText('Revised')).toBeInTheDocument();
    expect(within(plainRow).queryByText(/Confidence:/)).not.toBeInTheDocument();
    expect(within(plainRow).queryByText('Revised')).not.toBeInTheDocument();
  });

  it('keeps one visible confidence label through interim, revised, and final updates', () => {
    const initial: TranscriptEvent = {
      type: 'user',
      id: 'confidence-interim',
      segmentId: 'confidence-transition',
      isFinal: false,
      revision: 1,
      timestamp: '2026-10-30T10:42:00.000Z',
      speaker: 'You',
      text: 'Schedule the',
      confidence: 0.94,
    };
    const revision: TranscriptEvent = {
      ...initial,
      id: 'confidence-revision',
      revision: 2,
      revisedAt: '2026-10-30T10:42:01.000Z',
      timestamp: '2026-10-30T10:42:01.000Z',
      text: 'Schedule the design review',
      confidence: undefined,
    };
    const final: TranscriptEvent = {
      ...revision,
      id: 'confidence-final',
      revision: 3,
      isFinal: true,
      revisedAt: '2026-10-30T10:42:02.000Z',
      timestamp: '2026-10-30T10:42:02.000Z',
      text: 'Schedule the design review tomorrow.',
    };
    let transcript = upsertTranscriptEvent([], initial);
    const { rerender } = render(<TranscriptTimeline events={transcript} />);
    const region = screen.getByRole('region', { name: 'Conversation transcript' });
    const row = within(region).getByRole('listitem');
    const expectOneConfidence = () => {
      expect(within(row).getAllByText('Confidence: 94%')).toHaveLength(1);
      expect(within(region).getAllByRole('listitem')).toHaveLength(1);
    };
    expectOneConfidence();

    transcript = upsertTranscriptEvent(transcript, revision);
    rerender(<TranscriptTimeline events={transcript} />);
    expect(within(region).getByRole('listitem')).toBe(row);
    expectOneConfidence();

    transcript = upsertTranscriptEvent(transcript, final);
    rerender(<TranscriptTimeline events={transcript} />);
    expect(within(region).getByRole('listitem')).toBe(row);
    expect(row).toHaveAttribute('data-final', 'true');
    expectOneConfidence();
  });

  it('shows only confidence values explicitly supplied by the mock transcript fixture', () => {
    render(<TranscriptTimeline events={transcriptFixture} />);
    const region = screen.getByRole('region', { name: 'Conversation transcript' });
    const confidenceLabels = within(region).getAllByText(/Confidence:/);

    expect(confidenceLabels.map((label) => label.textContent)).toEqual([
      'Confidence: 94%',
      'Confidence: 88%',
      'Confidence: 91%',
    ]);
    expect(within(region).getAllByRole('listitem')).toHaveLength(transcriptFixture.length);
    within(region)
      .getAllByRole('listitem')
      .filter((item) => !item.textContent?.includes('Confidence:'))
      .forEach((item) => expect(within(item).queryByText(/confidence/i)).not.toBeInTheDocument());
  });

  it('labels demo transcripts as simulated and live transcripts without simulated labels', () => {
    const firstEvent = events[0];
    const { rerender } = render(
      <TranscriptTimeline events={[firstEvent]} isSimulated />,
    );
    const region = screen.getByRole('region', { name: 'Conversation transcript' });
    expect(within(region).getAllByText('Simulated').length).toBeGreaterThan(0);

    rerender(<TranscriptTimeline events={[firstEvent]} isSimulated={false} />);
    expect(within(region).queryByText('Simulated')).not.toBeInTheDocument();
  });

  it('speaks a final assistant response only on request and lets the user stop playback', async () => {
    let spokenText = '';
    const speak = vi.fn((utterance: SpeechSynthesisUtterance) => {
      spokenText = utterance.text;
    });
    const cancel = vi.fn();

    vi.stubGlobal(
      'SpeechSynthesisUtterance',
      class {
        text: string;

        onend: ((event: SpeechSynthesisEvent) => void) | null = null;

        onerror: ((event: SpeechSynthesisErrorEvent) => void) | null = null;

        constructor(text: string) {
          this.text = text;
        }
      },
    );
    vi.stubGlobal('speechSynthesis', { speak, cancel });

    const user = userEvent.setup();
    render(<TranscriptTimeline events={events} />);

    const region = screen.getByRole('region', { name: 'Conversation transcript' });
    const assistantRow = within(region).getByText('Assistant event A').closest('li');
    const userRow = within(region).getByText('User event').closest('li');
    if (!assistantRow || !userRow) throw new Error('Expected assistant and user transcript rows.');

    const button = within(assistantRow).getByRole('button', {
      name: 'Speak assistant response',
    });
    expect(speak).not.toHaveBeenCalled();
    expect(within(userRow).queryByRole('button', { name: /speak/i })).not.toBeInTheDocument();

    await user.click(button);
    expect(spokenText).toBe('Assistant event A');
    expect(speak).toHaveBeenCalledTimes(1);
    expect(
      within(assistantRow).getByRole('button', { name: 'Stop speaking assistant response' }),
    ).toBeInTheDocument();

    await user.click(
      within(assistantRow).getByRole('button', { name: 'Stop speaking assistant response' }),
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(
      within(assistantRow).getByRole('button', { name: 'Speak assistant response' }),
    ).toBeInTheDocument();
  });

  it('automatically speaks newly arriving assistant responses unless auto-speak is turned off', async () => {
    const spokenTexts: string[] = [];
    const speak = vi.fn((utterance: SpeechSynthesisUtterance) => {
      spokenTexts.push(utterance.text);
    });
    const cancel = vi.fn();

    vi.stubGlobal(
      'SpeechSynthesisUtterance',
      class {
        text: string;

        onend: ((event: SpeechSynthesisEvent) => void) | null = null;

        onerror: ((event: SpeechSynthesisErrorEvent) => void) | null = null;

        constructor(text: string) {
          this.text = text;
        }
      },
    );
    vi.stubGlobal('speechSynthesis', { speak, cancel });

    const { rerender } = render(<TranscriptTimeline events={events} />);
    expect(speak).not.toHaveBeenCalled();

    const newReply: TranscriptEvent = {
      type: 'assistant',
      id: 'seg-auto-reply',
      segmentId: 'seg-auto-reply',
      isFinal: true,
      revision: 1,
      timestamp: '2026-10-30T10:42:05.000Z',
      speaker: 'Co-Pilot',
      text: 'AI Co-Pilot Answer: Here is the spoken reply.',
    };
    rerender(<TranscriptTimeline events={[...events, newReply]} />);

    expect(speak).toHaveBeenCalledTimes(1);
    expect(spokenTexts).toEqual(['Here is the spoken reply.']);
  });

  it('disables speech playback and explains the fallback when browser speech is unavailable', () => {
    vi.stubGlobal('SpeechSynthesisUtterance', undefined);
    vi.stubGlobal('speechSynthesis', undefined);

    render(<TranscriptTimeline events={events} />);

    expect(
      screen.getAllByRole('button', { name: 'Speak assistant response' })[0],
    ).toBeDisabled();
    expect(
      screen.getByText(
        'Browser speech output is unavailable. Assistant responses remain available as text.',
      ),
    ).toBeInTheDocument();
  });

  it('deduplicates repeated segment IDs while keeping interim and final transcripts distinct and chronological', () => {
    const rawEvents: TranscriptEvent[] = [
      {
        type: 'user',
        id: 'seg-2-final',
        segmentId: 'seg-2',
        isFinal: true,
        revision: 2,
        timestamp: '2026-10-30T10:42:10.000Z',
        speaker: 'You',
        text: 'Second utterance finalized.',
      },
      {
        type: 'user',
        id: 'seg-2-stale-interim',
        segmentId: 'seg-2',
        isFinal: false,
        revision: 1,
        timestamp: '2026-10-30T10:42:08.000Z',
        speaker: 'You',
        text: 'Second utterance',
      },
      {
        type: 'user',
        id: 'seg-1-interim',
        segmentId: 'seg-1',
        isFinal: false,
        revision: 1,
        timestamp: '2026-10-30T10:42:01.000Z',
        speaker: 'You',
        text: 'First utterance interim',
      },
      {
        type: 'user',
        id: 'seg-3-interim',
        segmentId: 'seg-3',
        isFinal: false,
        revision: 1,
        timestamp: '2026-10-30T10:42:15.000Z',
        speaker: 'You',
        text: 'Third utterance interim',
      },
    ];

    render(<TranscriptTimeline events={rawEvents} />);
    const items = within(
      screen.getByRole('region', { name: 'Conversation transcript' }),
    ).getAllByRole('listitem');
    expect(items).toHaveLength(3);

    expect(items[0]).toHaveAttribute('data-segment-id', 'seg-1');
    expect(items[0]).toHaveClass('transcript-item-interim');
    expect(within(items[0]).getByText('Listening · interim')).toBeInTheDocument();

    expect(items[1]).toHaveAttribute('data-segment-id', 'seg-2');
    expect(items[1]).toHaveClass('transcript-item-final');
    expect(items[1]).toHaveTextContent('Second utterance finalized.');
    expect(within(items[1]).getByText('Transcript received')).toBeInTheDocument();
    expect(within(items[1]).queryByText('Listening · interim')).not.toBeInTheDocument();

    expect(items[2]).toHaveAttribute('data-segment-id', 'seg-3');
    expect(items[2]).toHaveClass('transcript-item-interim');
  });
});
