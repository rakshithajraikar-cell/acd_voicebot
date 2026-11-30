import { useCallback, useEffect, useRef, useState } from 'react';
import { type ApiClient, type ApiClientError, type SessionEventStreamStatus } from '../api/client';
import type { SessionStreamMessage } from '../types';
import { subscribeToSessionEventStream } from '../services/sessionEventStreamService';

type SessionEventStreamClient = Pick<ApiClient, 'subscribeToSessionEvents'>;

type UseSessionEventStreamOptions = Readonly<{
  client: SessionEventStreamClient;
  sessionId: string | null;
  enabled: boolean;
  onEvent: (message: SessionStreamMessage) => void;
}>;

type SessionEventStreamState = Readonly<{
  status: SessionEventStreamStatus | 'reconnected';
  error: ApiClientError | null;
}>;

type ConnectionHistory = { sessionId: string | null; hasConnected: boolean };

export function useSessionEventStream({
  client,
  sessionId,
  enabled,
  onEvent,
}: UseSessionEventStreamOptions): SessionEventStreamState & Readonly<{ reconnect: () => void }> {
  const [state, setState] = useState<SessionEventStreamState>({
    status: 'disconnected',
    error: null,
  });
  const subscribedSessionIdRef = useRef<string | null>(null);
  const connectionHistoryRef = useRef<ConnectionHistory>({ sessionId: null, hasConnected: false });
  const [reconnectAttempt, setReconnectAttempt] = useState(0);

  useEffect(() => {
    if (!sessionId || !enabled) {
      subscribedSessionIdRef.current = null;
      connectionHistoryRef.current = { sessionId: null, hasConnected: false };
      setState({ status: 'disconnected', error: null });
      return;
    }

    if (connectionHistoryRef.current.sessionId !== sessionId) {
      connectionHistoryRef.current = { sessionId, hasConnected: false };
    }

    let active = true;
    subscribedSessionIdRef.current = sessionId;
    setState({ status: 'connecting', error: null });
    const subscription = subscribeToSessionEventStream(
      client,
      { session_id: sessionId },
      {
        onEvent,
        onStatusChange(status) {
          if (active) {
            const wasConnected = connectionHistoryRef.current.hasConnected;
            if (status === 'connected') connectionHistoryRef.current.hasConnected = true;
            setState((current) => {
              const isReconnect = status === 'connected' && wasConnected;
              return {
                status: isReconnect && current.status !== 'connected' ? 'reconnected' : status,
                error: status === 'connected' ? null : current.error,
              };
            });
          }
        },
        onError(error) {
          if (active) setState((current) => ({ ...current, error }));
        },
      },
    );

    return () => {
      active = false;
      subscription.close();
    };
  }, [client, enabled, onEvent, reconnectAttempt, sessionId]);

  const reconnect = useCallback(() => {
    setReconnectAttempt((attempt) => attempt + 1);
  }, []);

  const status =
    enabled && sessionId && subscribedSessionIdRef.current !== sessionId
      ? 'connecting'
      : state.status;

  return { ...state, status, reconnect };
}
