import { CircleAlert, Radio } from 'lucide-react';
import type { ClientMode } from '../api/client';

export const DEMO_BANNER_TEXT = 'DEMO MODE: simulated data, not real backend enforcement';
export const BACKEND_DEMO_BANNER_TEXT =
  'BACKEND DEMO MODE: provider and tool actions are simulated; no real note is written.';
export const LIVE_INDICATOR_TEXT = 'LIVE';

type ModeBannerProps = Readonly<{
  mode: ClientMode;
  compact?: boolean;
  backendDemoMode?: boolean;
}>;

/**
 * Displays an accessible mode disclosure using icon + text (never color alone).
 * Renders the persistent demo banner in demo mode, and a LIVE indicator in live mode.
 */
export function ModeBanner({
  mode,
  compact = false,
  backendDemoMode = false,
}: ModeBannerProps) {
  if (mode === 'live' && backendDemoMode) {
    return (
      <p className={`mode-indicator mode-indicator-demo${compact ? ' mode-indicator-compact' : ''}`} role="note">
        <CircleAlert size={13} aria-hidden="true" />
        <span>{BACKEND_DEMO_BANNER_TEXT}</span>
      </p>
    );
  }

  if (mode === 'live') {
    return (
      <span
        className={`mode-indicator mode-indicator-live${compact ? ' mode-indicator-compact' : ''}`}
        aria-label="Live backend mode"
      >
        <Radio size={13} aria-hidden="true" />
        <span>{LIVE_INDICATOR_TEXT}</span>
      </span>
    );
  }

  return (
    <p
      className={`mode-indicator mode-indicator-demo${compact ? ' mode-indicator-compact' : ''}`}
      role="note"
    >
      <CircleAlert size={13} aria-hidden="true" />
      <span>{DEMO_BANNER_TEXT}</span>
    </p>
  );
}
