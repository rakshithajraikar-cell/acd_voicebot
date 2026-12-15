import { describe, expect, it } from 'vitest';
import {
  apiCapabilities,
  apiRouteOverview,
  apiRouteStatuses,
  type CapabilityStatusKind,
} from './routeOverview';

describe('API Route and Capability Status Overview', () => {
  const validStatuses: readonly CapabilityStatusKind[] = [
    'live',
    'mock-only',
    'blocked',
    'degraded',
  ];

  it('defines valid statuses and clear non-empty reasons for every capability', () => {
    expect(apiCapabilities.length).toBeGreaterThanOrEqual(8);

    for (const cap of apiCapabilities) {
      expect(validStatuses).toContain(cap.status);
      expect(cap.name.trim().length).toBeGreaterThan(0);
      expect(cap.statusLabel.trim().length).toBeGreaterThan(0);
      expect(cap.reason.trim().length).toBeGreaterThan(15);
    }
  });

  it('covers all four status categories: live, mock-only, blocked, and degraded', () => {
    const presentStatuses = new Set(apiCapabilities.map((c) => c.status));

    expect(presentStatuses.has('live')).toBe(true);
    expect(presentStatuses.has('mock-only')).toBe(true);
    expect(presentStatuses.has('blocked')).toBe(true);
    expect(presentStatuses.has('degraded')).toBe(true);
  });

  it('marks core live backend capabilities correctly', () => {
    const health = apiCapabilities.find((c) => c.id === 'health');
    const lifecycle = apiCapabilities.find((c) => c.id === 'session-retrieval');
    const planning = apiCapabilities.find((c) => c.id === 'agent-planning');

    expect(health?.status).toBe('live');
    expect(lifecycle?.status).toBe('live');
    expect(planning?.status).toBe('live');
  });

  it('marks voice transcription and approvals as degraded with truthful reasons', () => {
    const voice = apiCapabilities.find((c) => c.id === 'voice-transcription');
    const approvals = apiCapabilities.find((c) => c.id === 'approvals');

    expect(voice?.status).toBe('degraded');
    expect(voice?.reason).toContain('mock mode');

    expect(approvals?.status).toBe('degraded');
    expect(approvals?.reason).toContain('workflow executor');
  });

  it('marks tool execution mock-only and context privacy blocked with truthful reasons', () => {
    const toolExec = apiCapabilities.find((c) => c.id === 'tool-execution');
    const context = apiCapabilities.find((c) => c.id === 'context');

    expect(toolExec?.status).toBe('mock-only');
    expect(toolExec?.reason).toContain('no external tool side effects');

    expect(context?.status).toBe('blocked');
    expect(context?.reason).toContain('excluded by default');
  });

  it('maintains backwards-compatible apiRouteOverview and apiRouteStatuses', () => {
    for (const route of apiRouteOverview) {
      const statusText = apiRouteStatuses[route];
      expect(typeof statusText).toBe('string');
      expect(statusText.length).toBeGreaterThan(0);
    }
  });
});
