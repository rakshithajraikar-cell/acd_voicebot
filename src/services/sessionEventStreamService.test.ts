import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, SessionEventStreamHandlers } from '../api/client';
import type { SessionStreamMessage, TranscriptEvent } from '../types';
import { useSessionEventStream } from '../hooks/useSessionEventStream';
import { subscribeToSessionEventStream } from './sessionEventStreamService';

const transcriptEvent: TranscriptEvent = {
  type: 'user',
  id: 'event-1',
  segmentId: 'segment-1',
  isFinal: true,
  revision: 1,
  timestamp: '2026-11-21T10:00:00.000Z',
  speaker: 'You',
  text: 'Hello',
};
const streamMessage: SessionStreamMessage = {
  eventId: 'event-1',
  sequence: 1,
  event: transcriptEvent,
};

describe('session event stream service', () => {
  it('deduplicates replayed IDs and reports connection lifecycle changes', () => {
    let handlers: SessionEventStreamHandlers | undefined;
    const unsubscribe = vi.fn();
    const client: Pick<ApiClient, 'subscribeToSessionEvents'> = {
      subscribeToSessionEvents: vi.fn((request, nextHandlers) => {
        void request;
        handlers = nextHandlers;
        return unsubscribe;
      }),
    };
    const onEvent = vi.fn();
    const onStatusChange = vi.fn();
    const onError = vi.fn();

    const subscription = subscribeToSessionEventStream(
      client,
      { session_id: 'session-001' },
      { onEvent, onStatusChange, onError },
    );

    expect(onStatusChange).toHaveBeenNthCalledWith(1, 'connecting');
    handlers?.onStatusChange?.('connected');
    handlers?.onStatusChange?.('reconnecting');
    handlers?.onStatusChange?.('connected');
    handlers?.onEvent(streamMessage);
    handlers?.onEvent(streamMessage);

    expect(onEvent).toHaveBeenCalledOnce();
    expect(onStatusChange).toHaveBeenNthCalledWith(4, 'connected');

    subscription.close();
    subscription.close();
    handlers?.onEvent({
      eventId: 'event-after-close',
      sequence: 2,
      event: { ...transcriptEvent, id: 'event-after-close' },
    });

    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(onStatusChange).toHaveBeenLastCalledWith('disconnected');
    expect(onEvent).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it('closes the stream when a session ends or the owning component unmounts', () => {
    const cleanups: Array<ReturnType<typeof vi.fn>> = [];
    const client: Pick<ApiClient, 'subscribeToSessionEvents'> = {
      subscribeToSessionEvents: vi.fn(() => {
        const cleanup = vi.fn();
        cleanups.push(cleanup);
        return cleanup;
      }),
    };
    const onEvent = vi.fn();
    const { rerender, unmount } = renderHook(
      ({ enabled, sessionId }: { enabled: boolean; sessionId: string | null }) =>
        useSessionEventStream({ client, enabled, sessionId, onEvent }),
      { initialProps: { enabled: true, sessionId: 'session-001' } },
    );

    expect(client.subscribeToSessionEvents).toHaveBeenCalledOnce();
    rerender({ enabled: false, sessionId: 'session-001' });
    expect(cleanups[0]).toHaveBeenCalledOnce();

    rerender({ enabled: true, sessionId: 'session-002' });
    expect(client.subscribeToSessionEvents).toHaveBeenCalledTimes(2);
    unmount();
    expect(cleanups[1]).toHaveBeenCalledOnce();
  });
});
