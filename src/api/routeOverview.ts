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
      'Microphone capture and explicit-consent upload are integrated. The backend supports live OpenAI Whisper and Groq Whisper providers; the active provider depends on private backend configuration.',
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
    status: 'live',
    statusLabel: 'Live',
    endpoint: 'POST /api/v1/sessions/{id}/pipeline/run',
    reason:
      'Conversational requests flow through the pipeline reasoning gateway, which supports configured live LLM providers and returns the answer to the frontend.',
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
    status: 'degraded',
    statusLabel: 'Scoped live tools',
    endpoint: 'Backend executor boundary',
    reason:
      'Live mode performs approved local note saves, DOCX exports, scoped DOCX text edits, and read-only search. Demo mode simulates actions; other external tools are not connected.',
  },
  {
    id: 'approvals',
    name: 'Approvals',
    status: 'degraded',
    statusLabel: 'Degraded',
    endpoint: 'POST /api/v1/approvals',
    reason:
      'The UI submits decisions to the backend approval route. Live DOCX exports and edits and note saves execute only after approval; approval state is in-memory and not restart-persistent.',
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
  'Voice transcription': 'Live provider adapters available; selected provider comes from private backend config',
  Context: 'No screen data sent; privacy route not integrated',
  Chat: 'Pipeline reasoning is connected; live provider depends on backend configuration',
  'Agent planning': 'Pipeline reasoning events are integrated',
  'Tool execution': 'Scoped local tools execute in live mode; demo mode simulates them',
  Approvals: 'Backend decisions gate real local file actions in live mode',
  'Session retrieval': 'Integrated: session lifecycle and SSE replay',
  Health: 'Integrated',
};
