const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  minimize: () => ipcRenderer.invoke('window-minimize'),
  hide: () => ipcRenderer.invoke('window-hide'),
  close: () => ipcRenderer.invoke('window-close'),
  expand: () => ipcRenderer.invoke('window-expand'),
  collapse: () => ipcRenderer.invoke('window-collapse'),
  toggleMode: () => ipcRenderer.invoke('window-toggle-mode'),
  getMode: () => ipcRenderer.invoke('window-get-mode'),
  getBounds: () => ipcRenderer.invoke('window-get-bounds'),
  setPosition: (x, y) => ipcRenderer.send('window-set-position', x, y),
  showLauncherMenu: () => ipcRenderer.send('show-launcher-menu'),
  togglePin: (shouldPin) => ipcRenderer.invoke('window-toggle-pin', shouldPin),
  getPinned: () => ipcRenderer.invoke('window-get-pinned'),
  onModeChanged: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('assistant-mode-changed', listener);
    return () => ipcRenderer.removeListener('assistant-mode-changed', listener);
  }
});
