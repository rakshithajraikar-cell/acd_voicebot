export type CapabilityStatusKind = 'live' | 'mock-only' | 'blocked' | 'degraded';

export const apiRouteOverview = [
  'Voice transcription',
  'Context',
  'Chat',
  'Agent planning',
  'Tool execution',
  'Approvals',
  'Session retrieval',
  'Health',
] as const;

export type ApiCapability = Readonly<{
  id: string;
  name: (typeof apiRouteOverview)[number];
  status: CapabilityStatusKind;
  statusLabel: string;
  reason: string;
  endpoint?: string;
}>;

export const apiCapabilities: readonly ApiCapability[] = [
  {
    id: 'voice-transcription',
    name: 'Voice transcription',
    status: 'degraded',
    statusLabel: 'Degraded',
    endpoint: 'POST /api/v1/sessions/{id}/pipeline/run (audio payload)',
    reason:
      'Microphone capture (16 kHz PCM) and explicit-consent upload are live in the UI, but the backend transcription gateway runs in mock mode returning canned text.',
  },
  {
    id: 'context',
    name: 'Context',
    status: 'blocked',
    statusLabel: 'Blocked',
    endpoint: 'Backend privacy policy',
    reason:
      'Screen context is excluded by default in the frontend for user privacy; backend privacy contract and server-side preference enforcement are not implemented.',
  },
  {
    id: 'chat',
    name: 'Chat',
    status: 'mock-only',
    statusLabel: 'Mock-only',
    endpoint: 'N/A',
    reason:
      'No dedicated standalone chat route exists on the backend; conversational interactions flow exclusively through the pipeline reasoning gateway.',
  },
  {
    id: 'agent-planning',
    name: 'Agent planning',
    status: 'live',
    statusLabel: 'Live',
    endpoint: 'POST /api/v1/sessions/{id}/pipeline/run',
    reason:
      'Verified against running backend; orchestrator pipeline executes reasoning gateway, returning structured AI responses and workflow steps.',
  },
  {
    id: 'tool-execution',
    name: 'Tool execution',
    status: 'mock-only',
    statusLabel: 'Mock-only',
    endpoint: 'Backend executor boundary',
    reason:
      'The live pipeline and approval routes reach the backend WorkflowGateway; the supplied backend uses a mock executor with no external tool side effects.',
  },
  {
    id: 'approvals',
    name: 'Approvals',
    status: 'degraded',
    statusLabel: 'Degraded',
    endpoint: 'POST /api/v1/approvals',
    reason:
      'The UI submits decisions to the backend approval route, which resolves them through its mock WorkflowGateway; no external workflow executor or durable production action is connected.',
  },
  {
    id: 'session-retrieval',
    name: 'Session retrieval',
    status: 'live',
    statusLabel: 'Live',
    endpoint: 'POST /api/v1/sessions, POST /resume, POST /stop, GET /{id}',
    reason:
      'Verified against running backend; session creation, resume, stop, and SSE event streaming with from_seq replay cursor are fully integrated.',
  },
  {
    id: 'health',
    name: 'Health',
    status: 'live',
    statusLabel: 'Live',
    endpoint: 'GET /api/v1/health',
    reason:
      'Verified against running backend; returns operational service status and mock mode flag.',
  },
] as const;

export const apiRouteStatuses: Readonly<Record<(typeof apiRouteOverview)[number], string>> = {
  'Voice transcription': 'Audio capture and upload wired; backend uses mock transcription',
  Context: 'No screen data sent; privacy route not integrated',
  Chat: 'Not connected to the backend',
  'Agent planning': 'Pipeline reasoning events are integrated',
  'Tool execution': 'Backend WorkflowGateway is connected; tool effects are mock-only',
  Approvals: 'Decision submission uses the backend mock WorkflowGateway',
  'Session retrieval': 'Integrated: session lifecycle and SSE replay',
  Health: 'Integrated',
};
