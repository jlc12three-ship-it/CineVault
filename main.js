const { app, BrowserWindow, dialog, ipcMain, Menu } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');

const filmExtension = /\.(mp4|mkv|avi|mov|wmv|m4v|webm|mpg|mpeg|ts|m2ts|flv)$/i;
const model = 'qwen2.5:7b';
const runtime = app.isPackaged ? path.join(process.resourcesPath, 'runtime') : path.join(__dirname, 'runtime');
let window;
let filmRoot;
let ollama;
let serverReady;
let modelReady;
let tmdbCredential = process.env.CINEVAULT_TMDB_KEY?.trim() || '';
try {
  tmdbCredential ||= require('./tmdb-config.json').credential;
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}

ipcMain.handle('library', () => ({
  folder: filmRoot,
  version: app.getVersion(),
  tmdbCredential
}));

function localAI(address, route, options = {}) {
  return fetch(address + route, options);
}

async function reservePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function startOllama() {
  const port = await reservePort();
  const host = '127.0.0.1:' + port;
  const address = 'http://' + host;
  const models = path.join(app.getPath('userData'), 'models');
  await fs.mkdir(models, { recursive: true });
  const child = spawn(path.join(runtime, 'ollama', 'ollama.exe'), ['serve'], {
    env: { ...process.env, OLLAMA_HOST: host, OLLAMA_MODELS: models, OLLAMA_NO_CLOUD: '1' },
    stdio: 'ignore',
    windowsHide: true
  });
  ollama = child;
  let failure;
  child.on('error', error => { failure = error; });
  child.once('close', () => {
    if (ollama === child) {
      ollama = undefined;
      serverReady = undefined;
      modelReady = undefined;
    }
  });
  for (let attempt = 0; attempt < 80; attempt++) {
    if (failure) throw failure;
    if (child.exitCode !== null || child.signalCode !== null) break;
    const response = await localAI(address, '/api/version', { signal: AbortSignal.timeout(500) }).catch(() => null);
    if (response?.ok) return address;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  child.kill();
  throw new Error('CineVault could not start its bundled local AI engine.');
}

async function jsonRequest(address, route, body, timeout) {
  const response = await localAI(address, route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout)
  });
  const result = await response.json();
  if (!response.ok || result.error) throw new Error(result.error || 'Local AI returned HTTP ' + response.status);
  return result;
}

async function prepareModel(address) {
  const response = await localAI(address, '/api/tags', { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('CineVault could not read the available local models.');
  const { models } = await response.json();
  if (models.some(item => item.name === model)) return;

  if (!window.isDestroyed()) {
    window.setProgressBar(2);
    window.setTitle('CineVault · Downloading Qwen 2.5 7B');
  }
  try {
    const result = await jsonRequest(address, '/api/pull', { model, stream: false }, 60 * 60 * 1000);
    if (result.status !== 'success') throw new Error('The Qwen model download did not complete.');
  } finally {
    if (!window.isDestroyed()) {
      window.setProgressBar(-1);
      window.setTitle('CineVault');
    }
  }
}

ipcMain.handle('choose', async () => {
  const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
  if (result.canceled) return null;
  const directory = await fs.realpath(result.filePaths[0]);
  await fs.writeFile(path.join(app.getPath('userData'), 'film-folder.json'), JSON.stringify(directory));
  filmRoot = directory;
  return directory;
});

ipcMain.handle('scan', async (_event, requestedPath) => {
  const base = await fs.realpath(requestedPath);
  if (base !== filmRoot) throw new Error('Choose your Films folder in Settings before scanning.');
  const films = [];
  async function walk(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile() && filmExtension.test(file)) {
        films.push({ path: file, title: path.parse(file).name, format: path.extname(file).slice(1).toUpperCase() });
      }
    }
  }
  await walk(base);
  return films;
});

ipcMain.handle('play', async (_event, requestedPath) => {
  if (!filmRoot) throw new Error('Choose your Films folder first.');
  const file = await fs.realpath(requestedPath);
  const relative = path.relative(filmRoot, file);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || !filmExtension.test(file)) {
    throw new Error('Film is outside the selected library.');
  }
  const proc = spawn(path.join(runtime, 'mpv', 'mpv.exe'), [
    '--force-window=yes', '--save-position-on-quit', '--', file
  ], { stdio: 'ignore', windowsHide: true });
  await new Promise((resolve, reject) => {
    proc.once('spawn', resolve);
    proc.once('error', reject);
  });
  proc.unref();
});

ipcMain.handle('ai-complete', async (_event, args) => {
  serverReady ??= startOllama().catch(error => {
    serverReady = undefined;
    throw error;
  });
  const address = await serverReady;
  modelReady ??= prepareModel(address).catch(error => {
    modelReady = undefined;
    throw error;
  });
  await modelReady;
  const result = await jsonRequest(address, '/api/chat', {
    model, messages: args.messages, stream: false, format: 'json', keep_alive: '30m',
    options: { temperature: 0.1, num_predict: 1200, num_ctx: 4096 }
  }, 180000);
  return { choices: [{ message: { content: result.message.content } }] };
});

function addUpdateMenu() {
  const supported = app.isPackaged && process.platform === 'win32';
  const updater = supported ? require('electron-updater').autoUpdater : null;
  let status = { phase: 'idle' };
  function show(phase, info = {}) {
    status = { phase, current: app.getVersion(), ...info };
    window.webContents.send('update-status', status);
  }

  if (updater) {
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.on('download-progress', ({ percent }) => {
      show('downloading', { version: status.version, percent });
    });
  }

  ipcMain.handle('update-check', async () => {
    if (['checking', 'downloading', 'ready'].includes(status.phase)) {
      show(status.phase, status);
      return;
    }
    show('checking');
    if (!updater) return show('error', { detail: 'Update checks are available in the installed Windows app.' });
    if (!process.env.GH_TOKEN) {
      return show('error', { detail: 'This release feed is private. Launch CineVault with a read-only GH_TOKEN, or install the latest setup from GitHub Releases.' });
    }
    try {
      const result = await updater.checkForUpdates();
      if (result?.isUpdateAvailable) show('available', { version: result.updateInfo.version });
      else show('current');
    } catch {
      show('error', { detail: 'Check your connection and GitHub repository access, then try again.' });
    }
  });

  ipcMain.handle('update-download', async () => {
    if (status.phase !== 'available') return;
    const { version } = status;
    show('downloading', { version, percent: 0 });
    try {
      await updater.downloadUpdate();
      show('ready', { version });
    } catch {
      show('error', { detail: 'The update download failed. Check your connection and try again.' });
    }
  });
  ipcMain.handle('update-install', () => {
    if (status.phase === 'ready') updater.quitAndInstall(false, true);
  });

  const { MenuItem } = require('electron');
  const menu = Menu.getApplicationMenu();
  menu.append(new MenuItem({
    label: 'Updates',
    submenu: [{ label: 'Check for Updates…', click: () => window.webContents.send('update-status', { phase: 'open' }) }]
  }));
  Menu.setApplicationMenu(menu);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(async () => {
    filmRoot = await fs.readFile(path.join(app.getPath('userData'), 'film-folder.json'), 'utf8')
      .then(JSON.parse).catch(() => undefined);
    window = new BrowserWindow({
      width: 1450, height: 950, title: 'CineVault', backgroundColor: '#101113',
      icon: path.join(__dirname, 'build', 'icon.ico'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    addUpdateMenu();
    await window.loadFile('index.html');
  }).catch(error => {
    dialog.showErrorBox('CineVault could not start', error.message);
    app.quit();
  });
  app.on('before-quit', () => ollama?.kill());
  app.on('window-all-closed', () => app.quit());
}
