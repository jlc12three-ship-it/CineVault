const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  windowControl: action => ipcRenderer.invoke('window-control', action),
  complete: args => ipcRenderer.invoke('ai-complete', args),
  choose: kind => ipcRenderer.invoke('choose', kind),
  removeLibraryRoot: directory => ipcRenderer.invoke('remove-library-root', directory),
  mobileStatus: () => ipcRenderer.invoke('mobile-stream-status'),
  startMobileStreaming: entries => ipcRenderer.invoke('mobile-stream-start', entries),
  refreshMobileStreaming: entries => ipcRenderer.invoke('mobile-stream-refresh', entries),
  stopMobileStreaming: () => ipcRenderer.invoke('mobile-stream-stop'),
  copyMobileLink: index => ipcRenderer.invoke('mobile-stream-copy', index),
  library: () => ipcRenderer.invoke('library'),
  driveAvailable: directory => ipcRenderer.invoke('drive-available', directory),
  scan: (directory, cached) => ipcRenderer.invoke('scan', directory, cached),
  probeTitleFrame: (file, seconds) => ipcRenderer.invoke('probe-title-frame', file, seconds),
  posterThumbnail: file => ipcRenderer.invoke('poster-thumbnail', file),
  probeFilm: file => ipcRenderer.invoke('probe-film', file),
  play: (file, resumeAt, presentation) => ipcRenderer.invoke('play', file, resumeAt, presentation),
  warmPlaybackLogo: logo => ipcRenderer.invoke('warm-playback-logo', logo),
  posterColours: paths => ipcRenderer.invoke('poster-colours', paths),
  playbackPreview: file => ipcRenderer.invoke('playback-preview', file),
  onPlaybackPreview: callback => ipcRenderer.on('playback-preview-saved', (_event, file) => callback(file)),
  onPlaybackReturnHome: callback => ipcRenderer.on('playback-return-home', () => callback()),
  onPlaybackProgress: callback => ipcRenderer.on('playback-progress', (_event, progress) => callback(progress)),
  onUpdate: callback => ipcRenderer.on('update-status', (_event, status) => callback(status)),
  connectUpdate: token => ipcRenderer.invoke('update-connect', token),
  checkUpdate: () => ipcRenderer.invoke('update-check'),
  downloadUpdate: () => ipcRenderer.invoke('update-download'),
  installUpdate: () => ipcRenderer.invoke('update-install')
});

