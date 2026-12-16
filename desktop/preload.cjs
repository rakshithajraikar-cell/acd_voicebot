'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopAgent', {
  onWakeWordDetected(callback) {
    const listener = () => callback();
    ipcRenderer.on('desktop-agent:wake-word-detected', listener);
    return () => ipcRenderer.removeListener('desktop-agent:wake-word-detected', listener);
  },
  setVoiceFlowActive(active) {
    if (typeof active === 'boolean') {
      ipcRenderer.send('desktop-agent:voice-flow-active', active);
    }
  },
});
