/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_CLIENT_MODE?: 'mock' | 'backend-mock' | 'live';
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_API_MOCK_SCENARIO?:
    'success' | 'session-not-found' | 'server-error' | 'network-failure' | 'transient-error';
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
