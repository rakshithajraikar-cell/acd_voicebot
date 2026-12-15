/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_CLIENT_MODE?: 'demo' | 'live';
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_API_MOCK_SCENARIO?:
    | 'success'
    | 'session-not-found'
    | 'server-error'
    | 'network-failure'
    | 'transient-error'
    | 'completion'
    | 'rejection'
    | 'timeout-recovery';
  readonly VITE_API_DEMO_SCENARIO?: 'completion' | 'rejection' | 'timeout-recovery'; // MOCK-ONLY ASSUMPTION: confirm with backend
  readonly VITE_API_BACKEND_MOCK_REPLAY?: 'disconnect-once'; // MOCK-ONLY ASSUMPTION: confirm with backend
  readonly VITE_API_DEMO_STREAM?: 'fixture' | 'events'; // MOCK-ONLY ASSUMPTION: confirm with backend
  readonly VITE_API_DEMO_EXECUTION_TRACE?: '0' | '1';
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
