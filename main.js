const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');

const filmExtension = /\.(mp4|mkv|avi|mov|wmv|m4v|webm|mpg|mpeg|ts|m2ts|flv)$/i;
const model = 'qwen2.5:7b';
const execFileAsync = promisify(execFile);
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

ipcMain.handle('window-control', (event, action) => {
  if (event.sender !== window?.webContents) return;
  if (action === 'minimize') window.minimize();
  if (action === 'maximize') window.isMaximized() ? window.unmaximize() : window.maximize();
  if (action === 'close') window.close();
});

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

async function libraryFilmPath(requestedPath) {
  if (!filmRoot) throw new Error('Choose your Films folder first.');
  const file = await fs.realpath(requestedPath);
  const relative = path.relative(filmRoot, file);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || !filmExtension.test(file)) {
    throw new Error('Film is outside the selected library.');
  }
  return file;
}

async function readMovieDuration(file) {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    async function read(position, length) {
      const bytes = Buffer.alloc(length);
      const result = await handle.read(bytes, 0, length, position);
      return result.bytesRead === length ? bytes : null;
    }
    async function findBox(start, end, name) {
      for (let offset = start, boxes = 0; offset + 8 <= end && boxes < 10000; boxes++) {
        const header = await read(offset, 8);
        if (!header) return null;
        let length = header.readUInt32BE();
        let headerSize = 8;
        if (length === 1) {
          if (offset + 16 > end) return null;
          const extended = await read(offset + 8, 8);
          if (!extended) return null;
          length = Number(extended.readBigUInt64BE());
          headerSize = 16;
        } else if (length === 0) {
          length = end - offset;
        }
        if (!Number.isSafeInteger(length) || length < headerSize || length > end - offset) return null;
        if (header.toString('ascii', 4, 8) === name) return { start: offset + headerSize, end: offset + length };
        offset += length;
      }
      return null;
    }
    const movie = await findBox(0, size, 'moov');
    if (!movie) return null;
    const header = await findBox(movie.start, movie.end, 'mvhd');
    if (!header || header.end - header.start < 20) return null;
    const data = await read(header.start, Math.min(32, header.end - header.start));
    if (!data || ![0, 1].includes(data[0]) || data[0] === 1 && data.length < 32) return null;
    const wide = data[0] === 1;
    const timescale = data.readUInt32BE(wide ? 20 : 12);
    const ticks = wide ? data.readBigUInt64BE(24) : BigInt(data.readUInt32BE(16));
    if (!timescale || ticks === (wide ? 0xffffffffffffffffn : 0xffffffffn)) return null;
    const seconds = Number(ticks) / timescale;
    return seconds > 0 && Number.isFinite(seconds) ? seconds : null;
  } finally {
    await handle.close();
  }
}

ipcMain.handle('probe-film', async (_event, requestedPath) => {
  const file = await libraryFilmPath(requestedPath);
  const seconds = /\.(mp4|m4v|mov)$/i.test(file) ? await readMovieDuration(file) : null;
  if (seconds) return { runtime: seconds / 60 };
  const { stdout, stderr } = await execFileAsync(path.join(runtime, 'mpv', 'mpv.com'), [
    '--no-config', '--load-scripts=no', '--no-resume-playback', '--no-audio',
    '--vo=null', '--untimed', '--frames=1',
    '--term-playing-msg=CINEVAULT_DURATION=${=duration}',
    '--', file
  ], { timeout: 7000, maxBuffer: 128 * 1024, windowsHide: true });
  const duration = Number((stdout + '\n' + stderr).match(/CINEVAULT_DURATION=(\d+(?:\.\d+)?)/)?.[1]);
  return Number.isFinite(duration) && duration > 0 ? { runtime: duration / 60 } : {};
});

ipcMain.handle('play', async (_event, requestedPath) => {
  const file = await libraryFilmPath(requestedPath);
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
      width: 1450, height: 950, frame: false, autoHideMenuBar: true, title: 'CineVault', backgroundColor: '#101113',
      icon: path.join(__dirname, 'build', 'icon.ico'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    window.webContents.session.webRequest.onBeforeSendHeaders({
      urls: ['https://www.youtube-nocookie.com/embed/*']
    }, (details, callback) => {
      const requestHeaders = details.requestHeaders;
      if (details.webContentsId === window.webContents.id && details.resourceType === 'subFrame' &&
          /^https:\/\/www\.youtube-nocookie\.com\/embed\/[\w-]{11}(?:\?|$)/.test(details.url)) {
        requestHeaders.Referer = 'https://' + require('./package.json').build.appId + '/';
      }
      callback({ requestHeaders });
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      if ([
        'https://github.com/settings/personal-access-tokens/new',
        'https://github.com/jlc12three-ship-it/CineVault/releases/latest'
      ].includes(url) ||
          /^https:\/\/github\.com\/jlc12three-ship-it\/CineVault\/releases\/tag\/v\d+\.\d+\.\d+$/.test(url) ||
          /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    window.webContents.on('will-navigate', event => event.preventDefault());
    require('./updates').registerUpdates(window);
    window.setMenuBarVisibility(false);
    await window.loadFile('index.html');
  }).catch(error => {
    dialog.showErrorBox('CineVault could not start', error.message);
    app.quit();
  });
  app.on('before-quit', () => ollama?.kill());
  app.on('window-all-closed', () => app.quit());
}
