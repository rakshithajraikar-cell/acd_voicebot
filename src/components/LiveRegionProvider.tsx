import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { LiveRegionContext } from './liveRegionContext';

export function LiveRegionProvider({ children }: Readonly<{ children: ReactNode }>) {
  const [statusMessage, setStatusMessage] = useState('');
  const [alertMessage, setAlertMessage] = useState('');
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingStatusRef = useRef<string[]>([]);
  const pendingStatusSetRef = useRef(new Set<string>());
  const lastStatusMessageRef = useRef('');
  const lastAlertMessageRef = useRef('');

  const announceStatus = useCallback((message: string) => {
    const normalized = message.replace(/\s+/g, ' ').trim();
    if (
      !normalized ||
      lastStatusMessageRef.current === normalized ||
      pendingStatusSetRef.current.has(normalized)
    ) {
      return;
    }

    pendingStatusRef.current.push(normalized);
    pendingStatusSetRef.current.add(normalized);
    if (statusTimerRef.current !== null) clearTimeout(statusTimerRef.current);
    statusTimerRef.current = setTimeout(() => {
      const messages = pendingStatusRef.current.splice(0);
      pendingStatusSetRef.current.clear();
      statusTimerRef.current = null;
      lastStatusMessageRef.current = messages[messages.length - 1] ?? '';
      setStatusMessage(messages.join(' '));
    }, 250);
  }, []);

  const announceAlert = useCallback((message: string) => {
    const normalized = message.replace(/\s+/g, ' ').trim();
    if (!normalized || lastAlertMessageRef.current === normalized) return;
    pendingStatusRef.current = [];
    pendingStatusSetRef.current.clear();
    if (statusTimerRef.current !== null) {
      clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }
    setStatusMessage('');
    lastAlertMessageRef.current = normalized;
    setAlertMessage(normalized);
  }, []);
  const clearAlert = useCallback(() => {
    lastAlertMessageRef.current = '';
    setAlertMessage('');
  }, []);
  const contextValue = useMemo(
    () => ({ announceStatus, announceAlert, clearAlert }),
    [announceAlert, announceStatus, clearAlert],
  );

  useEffect(
    () => () => {
      if (statusTimerRef.current !== null) clearTimeout(statusTimerRef.current);
    },
    [],
  );

  return (
    <LiveRegionContext.Provider value={contextValue}>
      {children}
      <div
        className="visually-hidden"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-label="Application updates"
      >
        {statusMessage}
      </div>
      <div
        className="visually-hidden"
        role={alertMessage ? 'alert' : undefined}
        aria-live="assertive"
        aria-atomic="true"
        aria-label={alertMessage ? 'Application errors' : undefined}
      >
        {alertMessage}
      </div>
    </LiveRegionContext.Provider>
  );
}
