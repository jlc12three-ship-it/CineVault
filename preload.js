const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  windowControl: action => ipcRenderer.invoke('window-control', action),
  complete: args => ipcRenderer.invoke('ai-complete', args),
  choose: () => ipcRenderer.invoke('choose'),
  library: () => ipcRenderer.invoke('library'),
  driveAvailable: () => ipcRenderer.invoke('drive-available'),
  scan: (directory, cached) => ipcRenderer.invoke('scan', directory, cached),
  probeTitleFrame: (file, seconds) => ipcRenderer.invoke('probe-title-frame', file, seconds),
  posterThumbnail: file => ipcRenderer.invoke('poster-thumbnail', file),
  probeFilm: file => ipcRenderer.invoke('probe-film', file),
  play: file => ipcRenderer.invoke('play', file),
  onUpdate: callback => ipcRenderer.on('update-status', (_event, status) => callback(status)),
  connectUpdate: token => ipcRenderer.invoke('update-connect', token),
  checkUpdate: () => ipcRenderer.invoke('update-check'),
  downloadUpdate: () => ipcRenderer.invoke('update-download'),
  installUpdate: () => ipcRenderer.invoke('update-install')
});

