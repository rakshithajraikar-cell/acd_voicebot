export {};

declare global {
  interface Window {
    desktopAgent?: Readonly<{
      onWakeWordDetected: (callback: () => void) => () => void;
      setVoiceFlowActive: (active: boolean) => void;
    }>;
  }
}
