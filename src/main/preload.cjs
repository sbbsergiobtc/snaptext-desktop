const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('snaptext', {
  // Overlay
  onOverlayInit: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('overlay:init', listener);
    return () => ipcRenderer.removeListener('overlay:init', listener);
  },
  submitSelection: (rect) => ipcRenderer.send('overlay:submit', rect),
  cancelSelection: () => ipcRenderer.send('overlay:cancel'),

  // HUD
  onHudState: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('hud:state', listener);
    return () => ipcRenderer.removeListener('hud:state', listener);
  },
  copyText: (text) => ipcRenderer.invoke('app:copy-text', text),
  saveFile: (payload) => ipcRenderer.invoke('app:save-file', payload),
  startCapture: () => ipcRenderer.invoke('app:start-capture'),
  openSettings: () => ipcRenderer.invoke('app:open-settings'),
  closeHud: () => ipcRenderer.send('hud:close'),
  setPinned: (pinned) => ipcRenderer.invoke('hud:set-pinned', pinned),

  // Settings & History
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (partial) => ipcRenderer.invoke('settings:update', partial),
  onSettingsUpdated: (cb) => {
    const listener = (_e, next) => cb(next);
    ipcRenderer.on('settings:updated', listener);
    return () => ipcRenderer.removeListener('settings:updated', listener);
  },
  getHistory: () => ipcRenderer.invoke('history:get'),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  deleteHistoryItem: (id) => ipcRenderer.invoke('history:delete', id),
  onHistoryUpdated: (cb) => {
    const listener = (_e, items) => cb(items);
    ipcRenderer.on('history:updated', listener);
    return () => ipcRenderer.removeListener('history:updated', listener);
  },
  captureClipboard: () => ipcRenderer.invoke('app:capture-clipboard'),
  setHotkeyPaused: (paused) => ipcRenderer.invoke('hotkey:set-paused', paused),
});
