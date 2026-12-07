import { ApiClientError, type ApiClient, type SessionEventStreamStatus } from '../api/client';
import type { SessionRetrievalRequest } from '../api/contracts';
import type { SessionStreamMessage } from '../types';

const maxRememberedEventIds = 5000;

export type SessionEventStreamSubscription = Readonly<{
  close: () => void;
}>;

export type SessionEventStreamCallbacks = Readonly<{
  onEvent: (message: SessionStreamMessage) => void;
  onStatusChange: (status: SessionEventStreamStatus) => void;
  onError: (error: ApiClientError) => void;
}>;

type SessionEventStreamClient = Pick<ApiClient, 'subscribeToSessionEvents'>;

/**
 * Subscribes to a session stream, suppresses replayed event IDs, and exposes
 * connection state independently of the transport implementation.
 */
export function subscribeToSessionEventStream(
  client: SessionEventStreamClient,
  request: SessionRetrievalRequest,
  callbacks: SessionEventStreamCallbacks,
): SessionEventStreamSubscription {
  let closed = false;
  let status: SessionEventStreamStatus = 'connecting';
  let unsubscribe: (() => void) | null = null;
  const seenEventIds = new Set<string>();
  const eventIdOrder: string[] = [];

  function setStatus(nextStatus: SessionEventStreamStatus): void {
    if (closed && nextStatus !== 'disconnected') return;
    if (status === nextStatus) return;
    status = nextStatus;
    callbacks.onStatusChange(nextStatus);
  }

  function close(): void {
    if (closed) return;
    closed = true;
    try {
      unsubscribe?.();
    } finally {
      setStatus('disconnected');
    }
  }

  callbacks.onStatusChange(status);
  try {
    unsubscribe = client.subscribeToSessionEvents(request, {
      onEvent(message) {
        if (closed || seenEventIds.has(message.eventId)) return;
        callbacks.onEvent(message);
        seenEventIds.add(message.eventId);
        eventIdOrder.push(message.eventId);
        if (eventIdOrder.length > maxRememberedEventIds) {
          const oldestEventId = eventIdOrder.shift();
          if (oldestEventId !== undefined) seenEventIds.delete(oldestEventId);
        }
      },
      onStatusChange: setStatus,
      onError(error) {
        if (!closed) callbacks.onError(error);
      },
    });
  } catch (error) {
    closed = true;
    setStatus('disconnected');
    callbacks.onError(
      error instanceof ApiClientError
        ? error
        : new ApiClientError(
            'network',
            undefined,
            undefined,
            error instanceof Error ? error.message : 'Could not subscribe to session events.',
            error,
          ),
    );
  }

  return { close };
}
