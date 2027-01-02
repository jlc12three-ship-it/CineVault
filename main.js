const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, net: electronNet, shell, Tray } = require('electron');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const net = require('node:net');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const { framePositions, frameSignature } = require('./film-matching');
const { hasReachedMovieCredits } = require('./playback-progress');
const { fingerprintPattern, fingerprintStamp, mediaFingerprint } = require('./media-fingerprint');
const { port: streamingPort, readBootSettings, saveBootSettings, bootRequest } = require('./boot-streaming');

const filmExtension = /\.(mp4|mkv|avi|mov|wmv|m4v|webm|mpg|mpeg|ts|m2ts|flv)$/i;
const model = 'qwen2.5:7b';
const execFileAsync = promisify(execFile);
const runtime = app.isPackaged ? path.join(process.resourcesPath, 'runtime') : path.join(__dirname, 'runtime');
const userData = app.getPath('userData');
const bootFolder = path.join(userData, 'boot-runtime');
const bootScript = app.isPackaged && process.platform === 'win32' ? path.join(bootFolder, 'stream-at-boot.ps1') : null;
const backgroundArgument = '--background-streaming';
const loginItem = { name: 'CineVaultStreaming', args: [backgroundArgument] };
let window;
let tray;
let desktopReady = false;
let showAtStartup = !process.argv.includes(backgroundArgument);
let quitting = false;
let streamingShutdown;
let libraryRoots = [];
const rootLimits = { movie: 4, tv: 4, misc: 1 };
const verifiedLibraryScans = new Map();

function configuredRoot(directory) {
  return libraryRoots.find(root => root.path.toLowerCase() === directory.toLowerCase());
}

function rootForFile(file) {
  return libraryRoots.reduce((closest, root) => {
    const relative = path.relative(root.path, file);
    const inside = relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    return inside && (!closest || root.path.length > closest.path.length) ? root : closest;
  }, null);
}

async function storeLibraryRoots(roots) {
  const file = path.join(app.getPath('userData'), 'film-folder.json');
  await fs.writeFile(file + '.next', JSON.stringify(roots));
  await fs.rename(file + '.next', file);
  libraryRoots = roots;
}
let ollama;
let serverReady;
let modelReady;

ipcMain.handle('poster-thumbnail', async (event, file) => {
  if (event.sender !== window?.webContents || typeof file !== 'string' || !/^\/[A-Za-z0-9_-]+\.jpe?g$/i.test(file)) {
    throw Error('Invalid poster path.');
  }
  const response = await fetch('https://image.tmdb.org/t/p/w92' + file, {
    redirect: 'error', signal: AbortSignal.timeout(5000)
  });
  if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'image/jpeg') {
    await response.body?.cancel();
    throw Error('Poster thumbnail unavailable.');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 256 * 1024) throw Error('Poster thumbnail is too large.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return 'data:image/jpeg;base64,' + Buffer.concat(chunks).toString('base64');
});

require('./search-index').registerLibrarySearch(() => window);

ipcMain.handle('window-control', (event, action) => {
  if (event.sender !== window?.webContents) return;
  if (action === 'minimize') window.minimize();
  if (action === 'maximize') {
    if (window.isFullScreen()) window.setFullScreen(false);
    else if (window.isMaximized()) window.unmaximize();
    else window.maximize();
  }
  if (action === 'close') window.close();
});

ipcMain.handle('library', () => ({
  folder: libraryRoots.find(root => root.kind === 'movie')?.path,
  roots: libraryRoots,
  version: app.getVersion()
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

let choosingLibraryRoot = false;
ipcMain.handle('choose', async (event, kind = 'movie') => {
  if (event.sender !== window?.webContents || !Object.hasOwn(rootLimits, kind) || choosingLibraryRoot) return null;
  choosingLibraryRoot = true;
  try {
    if (libraryRoots.filter(root => root.kind === kind).length >= rootLimits[kind]) throw Error('All folder slots for this category are in use.');
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
    if (result.canceled) return null;
    const directory = await fs.realpath(result.filePaths[0]);
    if (configuredRoot(directory)) throw Error('This folder is already assigned.');
    await storeLibraryRoots([...libraryRoots, { path: directory, kind }]);
    return directory;
  } finally {
    choosingLibraryRoot = false;
  }
});

ipcMain.handle('remove-library-root', async (event, directory) => {
  if (event.sender !== window?.webContents || typeof directory !== 'string' || choosingLibraryRoot) return false;
  choosingLibraryRoot = true;
  try {
    const root = configuredRoot(directory);
    if (!root) return false;
    await storeLibraryRoots(libraryRoots.filter(item => item !== root));
    return true;
  } finally { choosingLibraryRoot = false; }
});

ipcMain.handle('drive-available', async (event, directory) => {
  if (event.sender !== window?.webContents) return false;
  const root = typeof directory === 'string' ? configuredRoot(directory) : libraryRoots.find(item => item.kind === 'movie');
  if (!root) return false;
  return fs.stat(root.path).then(stat => stat.isDirectory(), () => false);
});

ipcMain.handle('scan', async (_event, requestedPath, cached) => {
  const base = await fs.realpath(requestedPath);
  const root = configuredRoot(base);
  if (!root) throw new Error('Choose this folder in Settings before scanning.');
  const rootSnapshot = libraryRoots;
  const original = await fs.stat(base);
  if (!original.isDirectory()) throw new Error('The selected film folder is unavailable.');
  verifiedLibraryScans.delete(root.path);
  async function verifyRoot() {
    let current;
    try {
      if (libraryRoots === rootSnapshot && await fs.realpath(requestedPath) === base) {
        current = await fs.stat(base);
      }
    } catch {
      // A disconnected drive can disappear between resolving the path and reading it.
    }
    if (!current?.isDirectory() || current.dev !== original.dev || current.ino !== original.ino || libraryRoots !== rootSnapshot) {
      throw new Error('The film folder changed or disconnected during scanning. Scan again when it is available.');
    }
  }
  const assignedRoots = new Set(rootSnapshot.map(item => item.path.toLowerCase()));
  const tree = { path: base, children: [] };
  const directories = [tree];
  async function readDirectory(directory) {
    for (const entry of await fs.readdir(directory.path, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const childPath = path.join(directory.path, entry.name);
        if (assignedRoots.has(childPath.toLowerCase())) continue;
        const child = { path: childPath, children: [] };
        directories.push(child);
        directory.children.push(child);
      } else if (entry.isFile() && filmExtension.test(entry.name)) {
        directory.children.push(path.join(directory.path, entry.name));
      }
    }
  }
  for (let index = 0; index < directories.length;) {
    const batch = directories.slice(index, index + 4);
    index += batch.length;
    await Promise.all(batch.map(readDirectory));
  }
  await verifyRoot();
  const films = [];
  const pending = [tree];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === 'string') {
      const { name, ext } = path.parse(item);
      films.push({ path: item, title: name, format: ext.slice(1).toUpperCase(), libraryRoot: root.path, libraryKind: root.kind });
    } else {
      // Build the catalogue in the same depth-first order as the directory entries.
      for (let index = item.children.length - 1; index >= 0; index--) pending.push(item.children[index]);
    }
  }
  const previous = new Map();
  for (const film of Array.isArray(cached) ? cached : []) {
    if (typeof film?.path === 'string') previous.set(film.path.toLowerCase(), film);
  }
  const now = Date.now();
  const evidenceRetryDelay = 15 * 60 * 1000;
  const hasRuntime = evidence => Number.isFinite(evidence?.runtime) && evidence.runtime > 0;
  let next = 0;
  async function scanEvidence() {
    while (next < films.length && libraryRoots === rootSnapshot) {
      const film = films[next++];
      try {
        const stat = await fs.stat(film.path);
        if (!stat.isFile()) continue;
        film.fileSignature = stat.size + ':' + stat.mtimeMs;
        const stamp = fingerprintStamp(stat);
        film.fingerprintStamp = stamp;
        const old = previous.get(film.path.toLowerCase());
        const unchanged = old?.fingerprintStamp === stamp;
        if (unchanged) {
          if (fingerprintPattern.test(old.contentFingerprint)) film.contentFingerprint = old.contentFingerprint;
          film.localEvidence = old.localEvidence;
          if (!hasRuntime(film.localEvidence) && Number.isFinite(old.evidenceRetryAfter) &&
              old.evidenceRetryAfter > now && old.evidenceRetryAfter <= now + evidenceRetryDelay) {
            film.evidenceRetryAfter = old.evidenceRetryAfter;
          }
        }
        const needsEvidence = !hasRuntime(film.localEvidence) && !film.evidenceRetryAfter;
        if (!needsEvidence && film.contentFingerprint) continue;
        const file = await libraryFilmPath(film.path);
        if (!film.contentFingerprint) film.contentFingerprint = await mediaFingerprint(file, stat).catch(() => undefined);
        if (needsEvidence) {
          const evidence = await probeFilmEvidence(file).catch(() => undefined);
          const current = await fs.stat(film.path).catch(() => null);
          if (!current?.isFile() || fingerprintStamp(current) !== stamp) {
            delete film.contentFingerprint;
            delete film.localEvidence;
            continue;
          }
          if (evidence) film.localEvidence = { ...film.localEvidence, ...evidence };
          if (!hasRuntime(film.localEvidence)) film.evidenceRetryAfter = Date.now() + evidenceRetryDelay;
        }
      } catch {
        // Keep unreadable files in the catalogue for a later retry.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, films.length) }, scanEvidence));
  await verifyRoot();
  verifiedLibraryScans.set(root.path, { rootSnapshot, original });
  return films;
});

async function libraryFilmPath(requestedPath) {
  if (typeof requestedPath !== 'string' || !rootForFile(requestedPath)) {
    throw new Error('Film is outside the selected library.');
  }
  const file = await fs.realpath(requestedPath);
  if (!rootForFile(file) || !filmExtension.test(file)) {
    throw new Error('Film is outside the selected library.');
  }
  return file;
}

async function stillScanned(root) {
  const scan = verifiedLibraryScans.get(root.path);
  if (scan?.rootSnapshot !== libraryRoots) return false;
  const current = await fs.stat(root.path).catch(() => null);
  return current?.isDirectory() && current.dev === scan.original.dev && current.ino === scan.original.ino;
}

ipcMain.handle('validate-drive-moves', async (event, moves) => {
  verifyMobileSender(event);
  if (!Array.isArray(moves) || moves.length > 64) throw Error('Invalid library moves.');
  async function verify(move) {
    const { from, to, stamp, replacementStamp } = move || {};
    if (typeof from !== 'string' || typeof to !== 'string' || typeof stamp !== 'string' ||
        (replacementStamp !== undefined && typeof replacementStamp !== 'string') ||
        from.toLowerCase() === to.toLowerCase() || !filmExtension.test(from) || !filmExtension.test(to)) return false;
    const source = rootForFile(from), destination = rootForFile(to);
    if (!source || !destination || source.kind !== destination.kind) return false;
    try {
      if (!await stillScanned(source) || !await stillScanned(destination)) return false;
      const target = await fs.stat(await libraryFilmPath(to));
      if (!target.isFile() || fingerprintStamp(target) !== stamp) return false;
      if (replacementStamp) {
        const replacement = await fs.stat(await libraryFilmPath(from));
        if (!replacement.isFile() || fingerprintStamp(replacement) !== replacementStamp) return false;
      } else {
        try {
          await fs.lstat(from);
          return false;
        } catch (error) {
          if (error.code !== 'ENOENT') return false;
        }
      }
      return Boolean(await stillScanned(source) && await stillScanned(destination));
    } catch {
      return false;
    }
  }
  const checked = [];
  for (let start = 0; start < moves.length; start += 4) {
    checked.push(...await Promise.all(moves.slice(start, start + 4).map(verify)));
  }
  return checked;
});

const { createMobileStreaming, mobileCatalogueIds, viewingMediaIdentity } = require('./mobile-streaming');
const { createMobileTranscode } = require('./mobile-transcode');
const { createSceneSearch } = require('./scene-search');
const streamingFfmpeg = path.join(runtime, 'ffmpeg', 'ffmpeg.exe');
const searchDesktopScenes = createSceneSearch(createMobileTranscode(streamingFfmpeg, libraryFilmPath));
const companionSearches = new Map();
const { createHouseholdProfiles } = require('./household-profiles');
let householdProfiles = createHouseholdProfiles(userData);
let bootSettings;
let streamingOperations = Promise.resolve();
let streamingKey;
function loadStreamingKey() {
  streamingKey ??= (async () => {
    const file = path.join(app.getPath('userData'), 'mobile-stream-key');
    const saved = await fs.readFile(file, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    if (/^[a-f0-9]{48}$/.test(saved)) return saved;
    const key = require('node:crypto').randomBytes(24).toString('hex');
    await fs.writeFile(file + '.next', key, { mode: 0o600 });
    await fs.rename(file + '.next', file);
    return key;
  })().catch(error => { streamingKey = undefined; throw error; });
  return streamingKey;
}
let streamingDiscoveryId;
function loadStreamingDiscoveryId() {
  streamingDiscoveryId ??= (async () => {
    const file = path.join(app.getPath('userData'), 'mobile-discovery-id');
    const saved = await fs.readFile(file, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    if (/^[a-f0-9-]{36}$/.test(saved)) return saved;
    const id = randomUUID();
    await fs.writeFile(file + '.next', id);
    await fs.rename(file + '.next', file);
    return id;
  })().catch(error => { streamingDiscoveryId = undefined; throw error; });
  return streamingDiscoveryId;
}
const mobileStreaming = createMobileStreaming(
  libraryFilmPath, __dirname, streamingFfmpeg,
  { port: streamingPort, pairingDirectory: userData, loadKey: loadStreamingKey, loadDiscoveryId: loadStreamingDiscoveryId,
    get profiles() { return householdProfiles; }, search: searchCompanionLibrary }
);

function streamOperation(work) {
  const result = streamingOperations.then(work);
  streamingOperations = result.catch(() => {});
  return result;
}

async function windowsBootTask(mode) {
  if (!bootScript) throw Error('Windows startup streaming is available in the installed app.');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (mode === 'Request') {
    await fs.mkdir(path.join(bootFolder, 'runtime'), { recursive: true });
    for (const name of ['stream-at-boot.ps1', 'boot-runner.cjs']) {
      await fs.copyFile(path.join(__dirname, 'scripts', name), path.join(bootFolder, name));
    }
    const program = await fs.readFile(path.join(__dirname, 'scripts', 'register-boot.ps1'), 'utf8');
    const literal = value => "'" + value.replaceAll("'", "''") + "'";
    const registration = '& {\n' + program + '\n} -InstallExe ' + literal(process.execPath) +
      ' -DataDirectory ' + literal(userData) + ' -RunnerScript ' + literal(bootScript) + ' -OwnerSid ';
    // Pass the reviewed registrar by value. The elevated process never executes
    // one of the writable scripts in the owner's boot-runtime folder.
    const elevate = "$command = " + literal(registration) + " + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value\n" +
      "$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))\n" +
      "$child = Start-Process -FilePath " + literal(powershell) +
      " -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand',$encoded -Verb RunAs -Wait -PassThru\n" +
      "exit $child.ExitCode";
    await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(elevate, 'utf16le').toString('base64')], { windowsHide: true, timeout: 120_000 });
    return;
  }
  await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', bootScript,
    '-Mode', mode, '-DataDirectory', userData], { windowsHide: true, timeout: 120_000 });
}

async function waitForBootHost(settings, ready = true) {
  const deadline = Date.now() + 20_000;
  do {
    const status = await bootRequest(settings, 'status').catch(() => null);
    if (ready ? status : !status) return status;
    await new Promise(resolve => setTimeout(resolve, 350));
  } while (Date.now() < deadline);
  throw Error(ready ? 'Windows could not start CineVault streaming. Check the Windows startup task.' :
    'The Windows startup host is still stopping. Try again shortly.');
}

async function syncBootCatalogue(entries, start = false) {
  bootSettings = { ...bootSettings, entries };
  await saveBootSettings(userData, bootSettings);
  try {
    return await bootRequest(bootSettings, 'refresh');
  } catch (error) {
    if (!start) throw error;
    await windowsBootTask('Start').catch(() => {});
    await waitForBootHost(bootSettings);
    return bootRequest(bootSettings, 'refresh');
  }
}

async function stopBootHost() {
  if (!bootSettings?.enabled) return;
  const stopped = { ...bootSettings, enabled: false };
  await saveBootSettings(userData, stopped);
  await waitForBootHost(bootSettings, false);
  await windowsBootTask('WaitStopped');
  bootSettings = stopped;
  householdProfiles = createHouseholdProfiles(userData);
}

async function getHouseholdProfile(profileId) {
  return bootSettings?.enabled ? bootRequest(bootSettings, 'profile', { profileId }) : householdProfiles.get(profileId);
}

ipcMain.handle('mobile-stream-boot', (event, enabled, entries) => {
  verifyMobileSender(event);
  if (!bootScript || typeof enabled !== 'boolean') throw Error('Windows startup streaming is unavailable.');
  return streamOperation(async () => {
    const catalogue = allowedMobileEntries(entries);
    if (!enabled) {
      await stopBootHost();
      return mobileStatusWithQr(await mobileStreaming.start(catalogue));
    }
    if (bootSettings?.enabled) return mobileStatusWithQr(await syncBootCatalogue(catalogue, true));
    if (!catalogue.length) throw Error('Add a local film or TV folder before enabling Windows startup streaming.');
    await Promise.all([loadStreamingKey(), loadStreamingDiscoveryId()]);
    const previous = bootSettings;
    const next = { version: 1, enabled: true, entries: catalogue, token: require('node:crypto').randomBytes(32).toString('hex') };
    await mobileStreaming.stop();
    try {
      await saveBootSettings(userData, next);
      bootSettings = next;
      await windowsBootTask('Request');
      const status = await waitForBootHost(next);
      app.setLoginItemSettings({ ...loginItem, openAtLogin: false });
      return mobileStatusWithQr(status);
    } catch {
      if (bootSettings?.enabled) await stopBootHost();
      if (previous) await saveBootSettings(userData, previous);
      await mobileStreaming.start(catalogue);
      throw Error('Windows startup streaming was not enabled. CineVault will stream after sign-in.');
    }
  });
});

function verifyMobileSender(event) {
  if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame) {
    throw Error('Mobile streaming controls are available in CineVault Settings.');
  }
}

function searchCompanionLibrary(query, profile) {
  const contents = window?.webContents;
  if (!contents || contents.isDestroyed() || companionSearches.size >= 2) return [];
  return new Promise(resolve => {
    const id = randomUUID();
    const complete = paths => {
      clearTimeout(timeout);
      companionSearches.delete(id);
      resolve(paths);
    };
    const timeout = setTimeout(() => complete([]), 1200);
    companionSearches.set(id, complete);
    try { contents.send('companion-search-request', { id, query, profileId: profile.id, kids: profile.kids }); }
    catch { complete([]); }
  });
}

ipcMain.on('companion-search-result', (event, id, paths) => {
  if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame) return;
  companionSearches.get(id)?.(Array.isArray(paths) ? paths.slice(0, 200) : []);
});
ipcMain.handle('search-dialogue', (event, files, query) => {
  verifyMobileSender(event);
  if (!Array.isArray(files)) throw Error('Select a library title to search its subtitles.');
  const entries = files.slice(0, 8).flatMap((file, index) =>
    typeof file === 'string' && rootForFile(file) && filmExtension.test(file)
      ? [{ id: String(index), file }] : []);
  return searchDesktopScenes(entries, query);
});

ipcMain.handle('viewing-keys', async (event, entries) => {
  verifyMobileSender(event);
  const key = await loadStreamingKey();
  return [...mobileCatalogueIds(key, allowedMobileEntries(entries))];
});
ipcMain.handle('household-profiles', event => {
  verifyMobileSender(event);
  if (bootSettings?.enabled) return bootRequest(bootSettings, 'profiles');
  return householdProfiles.list();
});
ipcMain.handle('save-household-profile', (event, draft) => {
  verifyMobileSender(event);
  if (bootSettings?.enabled) return bootRequest(bootSettings, 'saveProfile', { draft });
  return householdProfiles.save(draft);
});
ipcMain.handle('viewing-state', async (event, changes, profileId) => {
  verifyMobileSender(event);
  if (bootSettings?.enabled) return bootRequest(bootSettings, 'viewing', { changes, profileId });
  const store = await householdProfiles.state(profileId);
  return changes === undefined ? store.snapshot() : store.apply(changes);
});

async function mobileStatusWithQr(status) {
  const qrCode = require('qrcode');
  const qrCodes = await Promise.all(status.urls.map(url =>
    qrCode.toDataURL(url, { width: 240, margin: 4 })));
  return { ...status, qrCodes, startAtLogin: mobileLoginStatus(), bootSupported: Boolean(bootScript),
    bootEnabled: Boolean(bootSettings?.enabled) };
}

function mobileLoginStatus() {
  if (process.platform !== 'win32' || !app.isPackaged) return null;
  const { openAtLogin, executableWillLaunchAtLogin } = app.getLoginItemSettings({ args: loginItem.args });
  return openAtLogin && executableWillLaunchAtLogin;
}

ipcMain.handle('mobile-stream-login', (event, enabled) => {
  verifyMobileSender(event);
  if (typeof enabled !== 'boolean' || mobileLoginStatus() === null) return null;
  app.setLoginItemSettings({ ...loginItem, openAtLogin: enabled });
  return mobileLoginStatus();
});

ipcMain.handle('mobile-stream-status', async event => {
  verifyMobileSender(event);
  const status = bootSettings?.enabled
    ? await bootRequest(bootSettings, 'status').catch(() => ({ running: false, urls: [], count: 0 }))
    : mobileStreaming.status();
  return mobileStatusWithQr(status);
});
ipcMain.handle('mobile-stream-start', (event, entries) => {
  verifyMobileSender(event);
  return streamOperation(async () => {
    const catalogue = allowedMobileEntries(entries);
    return mobileStatusWithQr(bootSettings?.enabled
      ? await syncBootCatalogue(catalogue, true) : await mobileStreaming.start(catalogue));
  });
});
function allowedMobileEntries(entries) {
  if (!Array.isArray(entries)) throw Error('Could not read the CineVault library.');
  return entries.filter(entry => typeof entry?.path === 'string' && filmExtension.test(entry.path) &&
    ['movie', 'tv'].includes(rootForFile(entry.path)?.kind));
}
ipcMain.handle('mobile-stream-refresh', (event, entries) => {
  verifyMobileSender(event);
  return streamOperation(() => bootSettings?.enabled
    ? syncBootCatalogue(allowedMobileEntries(entries)) : mobileStreaming.update(allowedMobileEntries(entries)));
});
ipcMain.handle('mobile-stream-stop', event => {
  verifyMobileSender(event);
  return streamOperation(async () => {
    await stopBootHost();
    return mobileStatusWithQr(await mobileStreaming.stop());
  });
});
ipcMain.handle('mobile-stream-copy', async (event, index, mode) => {
  verifyMobileSender(event);
  const status = bootSettings?.enabled ? await bootRequest(bootSettings, 'status') : mobileStreaming.status();
  const url = status.urls[index];
  if (url) clipboard.writeText(mode === 'tv' ? new URL('/tv', url).href : url);
});

async function readMovieEvidence(file) {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const windowSize = 16 * 1024;
    let windowStart = -1;
    let windowBytes = Buffer.alloc(0);
    async function read(position, length) {
      if (position < 0 || position + length > size) return null;
      if (position < windowStart || position + length > windowStart + windowBytes.length) {
        // Read nearby MP4 box headers together without loading a complete box.
        const bytes = Buffer.allocUnsafe(Math.min(size - position, windowSize));
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, position);
        windowStart = position;
        windowBytes = bytes.subarray(0, bytesRead);
      }
      const offset = position - windowStart;
      return offset + length <= windowBytes.length ? windowBytes.subarray(offset, offset + length) : null;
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
        if (header.toString('latin1', 4, 8) === name) return { start: offset + headerSize, end: offset + length };
        offset += length;
      }
      return null;
    }
    const movie = await findBox(0, size, 'moov');
    if (!movie) return null;
    const evidence = {};
    const header = await findBox(movie.start, movie.end, 'mvhd');
    const data = header && await read(header.start, Math.min(32, header.end - header.start));
    if (data && data.length >= 20 && (data[0] === 0 || data[0] === 1 && data.length >= 32)) {
      const wide = data[0] === 1;
      const timescale = data.readUInt32BE(wide ? 20 : 12);
      const ticks = wide ? data.readBigUInt64BE(24) : BigInt(data.readUInt32BE(16));
      if (timescale && ticks > 0n && ticks !== (wide ? 0xffffffffffffffffn : 0xffffffffn)) {
        evidence.runtime = Number(ticks) / timescale / 60;
      }
    }
    const userData = await findBox(movie.start, movie.end, 'udta');
    const metadata = await findBox(movie.start, movie.end, 'meta') ||
      (userData && await findBox(userData.start, userData.end, 'meta'));
    const tags = metadata && await findBox(metadata.start + 4, metadata.end, 'ilst');
    if (tags) {
      for (const [name, key] of [['©nam', 'title'], ['©day', 'tagYear']]) {
        const tag = await findBox(tags.start, tags.end, name);
        const value = tag && await findBox(tag.start, tag.end, 'data');
        if (!value || value.end - value.start <= 8 || value.end - value.start > 1032) continue;
        const bytes = await read(value.start + 8, value.end - value.start - 8);
        const text = bytes?.toString('utf8').replace(/\0/g, '').trim();
        if (text) evidence[key] = key === 'tagYear' ? text.match(/^\d{4}(?=\D|$)/)?.[0] : text;
      }
    }
    return evidence;
  } finally {
    await handle.close();
  }
}

let filmEvidenceScript;
function localFilmEvidenceScript() {
  filmEvidenceScript ??= (async () => {
    const script = await fs.readFile(path.join(__dirname, 'film-evidence.lua'));
    const directory = path.join(app.getPath('userData'), 'playback-scripts');
    await fs.mkdir(directory, { recursive: true });
    const target = path.join(directory, 'film-evidence.lua');
    await fs.writeFile(target, script);
    return target;
  })().catch(error => {
    filmEvidenceScript = null;
    throw error;
  });
  return filmEvidenceScript;
}

async function probeFilmEvidence(file) {
  const evidence = /\.(mp4|m4v|mov)$/i.test(file) ? await readMovieEvidence(file).catch(() => null) || {} : {};
  if (evidence.runtime) return { ...evidence, tagProbe: true };
  try {
    const script = await localFilmEvidenceScript();
    const { stdout, stderr } = await execFileAsync(path.join(runtime, 'mpv', 'mpv.com'), [
      '--no-config', '--load-scripts=no', '--no-resume-playback', '--no-audio',
      '--vo=null', '--untimed', '--frames=1', '--script=' + script,
      '--term-playing-msg=CINEVAULT_DURATION=${=duration}',
      '--', file
    ], { timeout: 7000, maxBuffer: 128 * 1024, windowsHide: true });
    const output = stdout + '\n' + stderr;
    const duration = Number(output.match(/CINEVAULT_DURATION=(\d+(?:\.\d+)?)/)?.[1]);
    const rawTags = output.match(/CINEVAULT_TAGS=(.+)/)?.[1];
    const tags = rawTags ? JSON.parse(rawTags) : {};
    const year = tags.date?.match(/^(?:18|19|20)\d{2}(?=\D|$)/)?.[0];
    if (Number.isFinite(duration) && duration > 0) evidence.runtime = duration / 60;
    if (typeof tags.title === 'string' && tags.title.trim()) evidence.title ||= tags.title.trim();
    if (year) evidence.tagYear ||= year;
    return { ...evidence, tagProbe: Boolean(rawTags) };
  } catch (error) {
    if (!Object.keys(evidence).length) throw error;
    return evidence;
  }
}

ipcMain.handle('probe-film', async (_event, requestedPath) => probeFilmEvidence(await libraryFilmPath(requestedPath)));

async function readFilmFrame(file, seconds, width) {
  const output = await fs.mkdtemp(path.join(app.getPath('temp'), 'cinevault-frame-'));
  try {
    await execFileAsync(path.join(runtime, 'mpv', 'mpv.com'), [
      '--no-config', '--load-scripts=no', '--no-resume-playback', '--no-audio', '--sid=no',
      '--vo=image', '--vo-image-format=jpg', '--vo-image-outdir=' + output,
      '--vf=lavfi=[scale=' + width + ':-2]', '--hr-seek=yes', '--start=' + seconds, '--frames=1', '--untimed', '--', file
    ], { timeout: 9000, maxBuffer: 128 * 1024, windowsHide: true });
    const frame = (await fs.readdir(output)).find(name => /^\d+\.jpg$/.test(name));
    return frame ? await fs.readFile(path.join(output, frame)) : null;
  } finally {
    await fs.rm(output, { recursive: true, force: true }).catch(() => {});
  }
}

ipcMain.handle('probe-title-frame', async (_event, requestedPath, seconds) => {
  if (![12, 30, 60, 100].includes(seconds)) throw Error('Invalid title-card position.');
  const frame = await readFilmFrame(await libraryFilmPath(requestedPath), seconds, 960);
  return frame ? 'data:image/jpeg;base64,' + frame.toString('base64') : null;
});

ipcMain.handle('probe-reference-frame', async (event, requestedPath, seconds) => {
  verifyMobileSender(event);
  if (!framePositions.includes(seconds)) throw Error('Invalid reference frame position.');
  const frame = await readFilmFrame(await libraryFilmPath(requestedPath), seconds, 192);
  if (!frame) return null;
  const image = nativeImage.createFromBuffer(frame);
  if (image.isEmpty()) return null;
  return frameSignature(image.resize({ width: 24, height: 24, quality: 'best' }).toBitmap());
});

const playbackSessions = new Map();

function observePlayback(proc, pipe, webContents, filmPath, viewingIdentity, profileId, markBeforeCredits) {
  const sessionKey = profileId + '\0' + viewingIdentity;
  let socket, retry, stopped = false, attempts = 0, position, duration, lastSent = 0, ended = false, reachedCredits = false;
  const report = (complete = false, final = false) => {
    if (playbackSessions.get(sessionKey) !== proc || webContents.isDestroyed()) return;
    if (!complete && !Number.isFinite(position)) return;
    webContents.send('playback-progress', { path: filmPath, viewingIdentity, profileId, position, duration, complete, final });
    lastSent = Date.now();
  };
  function connect() {
    socket = net.createConnection(pipe);
    socket.setEncoding('utf8');
    socket.once('connect', () => {
      for (const [id, name] of ['time-pos', 'duration'].entries()) {
        socket.write(JSON.stringify({ command: ['observe_property', id + 1, name] }) + '\n');
      }
    });
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.event === 'property-change' && Number.isFinite(event.data)) {
          if (event.name === 'time-pos') position = event.data;
          if (event.name === 'duration') duration = event.data;
          if (!ended && !reachedCredits) {
            if (markBeforeCredits && hasReachedMovieCredits(position, duration)) {
              reachedCredits = true;
              report(true);
            } else if (Date.now() - lastSent >= 8000) report();
          }
        } else if (event.event === 'end-file' && event.reason === 'eof') {
          ended = true;
          report(true, true);
        }
      }
    });
    socket.on('error', () => {
      if (!stopped && ++attempts < 30) retry = setTimeout(connect, 200);
    });
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(retry);
    socket?.destroy();
    if (!ended) report(reachedCredits, true);
    if (playbackSessions.get(sessionKey) === proc) playbackSessions.delete(sessionKey);
  }
  playbackSessions.set(sessionKey, proc);
  proc.once('error', stop);
  // Give the IPC stream time to deliver a final end-file event after process exit.
  proc.once('exit', () => setTimeout(stop, 200));
  connect();
}

let cinemaScriptPath;
function prepareCinemaScript() {
  if (!cinemaScriptPath) {
    cinemaScriptPath = (async () => {
      const destination = path.join(app.getPath('userData'), 'cinema-player-' + app.getVersion() + '.lua');
      const source = await fs.readFile(path.join(__dirname, 'cinema-player.lua'));
      await fs.writeFile(destination, source);
      return destination;
    })().catch(() => {
      cinemaScriptPath = undefined;
      return null;
    });
  }
  return cinemaScriptPath;
}

function playerPresentationOptions(scriptPath, quality) {
  const controls = {
    layout: 'bottombar',
    seekbarstyle: 'knob',
    seekbarhandlesize: 0.7,
    scalewindowed: 1.12,
    boxalpha: 35,
    hidetimeout: 2000,
    fadeduration: 220,
    fadein: 'yes',
    background_color: '#141219',
    buttons_color: '#f7ead5',
    title_color: '#f7ead5',
    timecode_color: '#e6ba72',
    time_pos_color: '#ffe3a9',
    custom_button_1_content: 'Info',
    custom_button_1_mbtn_left_command: 'script-binding stats/display-stats-toggle',
    custom_button_2_content: 'Sync',
    custom_button_2_mbtn_left_command: 'cycle-values video-sync audio display-resample'
  };
  const scriptOptions = Object.entries(controls).map(([key, value]) => `osc-${key}=${value}`);
  const softwareDecoding = quality === 'software';
  return [
    ...(quality === 'high' ? ['--profile=high-quality'] : []),
    '--fullscreen',
    '--cursor-autohide=2500',
    softwareDecoding ? '--hwdec=no' : '--hwdec=auto',
    softwareDecoding ? '--video-sync=audio' : '--video-sync=display-resample',
    '--title=${media-title} — CineVault',
    '--autofit-larger=90%x85%',
    ...(scriptPath ? ['--osc=no', '--osd-bar=no', '--script=' + scriptPath] : ['--script-opts=' + scriptOptions.join(',')])
  ];
}

function playbackPreviewPath(file) {
  const hash = createHash('sha256').update(file.toLowerCase()).digest('hex');
  return path.join(app.getPath('userData'), 'playback-previews', hash + '.jpg');
}

ipcMain.handle('playback-preview', async (event, file, viewingIdentity) => {
  verifyMobileSender(event);
  if (typeof file !== 'string' || !rootForFile(file)) return null;
  const preview = nativeImage.createFromPath(playbackPreviewPath(viewingMediaIdentity(file, viewingIdentity)));
  return preview.isEmpty() ? null : 'data:image/jpeg;base64,' + preview.toJPEG(80).toString('base64');
});

const playbackLogos = new Map();

function getPlayerLogo(logoPath) {
  if (typeof logoPath !== 'string' || !/^\/[a-zA-Z0-9_.-]+\.(?:png|jpe?g|webp)$/i.test(logoPath)) return Promise.resolve(null);
  if (playbackLogos.has(logoPath)) return playbackLogos.get(logoPath);
  if (playbackLogos.size >= 24) playbackLogos.delete(playbackLogos.keys().next().value);
  const request = loadPlayerLogo(logoPath);
  playbackLogos.set(logoPath, request);
  void request.then(bitmap => {
    if (!bitmap && playbackLogos.get(logoPath) === request) playbackLogos.delete(logoPath);
  });
  return request;
}

async function loadPlayerLogo(logoPath) {
  try {
    const response = await electronNet.fetch('https://image.tmdb.org/t/p/w500' + logoPath, {
      redirect: 'error', signal: AbortSignal.timeout(8000)
    });
    if (!response.ok || !response.body) return null;
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > 2 * 1024 * 1024) return null;
      chunks.push(chunk);
    }
    const image = nativeImage.createFromBuffer(Buffer.concat(chunks));
    if (image.isEmpty()) return null;
    const size = image.getSize(1);
    const ratio = Math.min(1, 480 / size.width, 160 / size.height);
    const logo = image.resize({ width: Math.max(1, Math.round(size.width * ratio)) });
    const { width, height } = logo.getSize(1);
    const bitmap = logo.toBitmap({ scaleFactor: 1 });
    if (!width || !height || bitmap.length !== width * height * 4) return null;
    const header = Buffer.from(String(width).padStart(4, '0') + ' ' + String(height).padStart(4, '0') + '\n');
    return Buffer.concat([header, bitmap]);
  } catch {
    return null;
  }
}

const posterColourCache = new Map();

async function samplePosterColour(posterPath) {
  if (posterColourCache.has(posterPath)) return posterColourCache.get(posterPath);
  try {
    const response = await electronNet.fetch('https://image.tmdb.org/t/p/w92' + posterPath, {
      redirect: 'error', signal: AbortSignal.timeout(3500)
    });
    if (!response.ok || !response.body) return null;
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > 256 * 1024) return null;
      chunks.push(chunk);
    }
    const image = nativeImage.createFromBuffer(Buffer.concat(chunks));
    if (image.isEmpty()) return null;
    const pixels = image.resize({ width: 12, height: 12 }).toBitmap();
    const sums = [0, 0, 0];
    let alpha = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      sums[0] += pixels[offset + 2];
      sums[1] += pixels[offset + 1];
      sums[2] += pixels[offset];
      alpha += pixels[offset + 3];
    }
    if (!alpha) return null;
    const colour = sums.map(total => Math.min(255, Math.round(total * 255 / alpha)));
    if (posterColourCache.size >= 96) posterColourCache.delete(posterColourCache.keys().next().value);
    posterColourCache.set(posterPath, colour);
    return colour;
  } catch {
    return null;
  }
}

ipcMain.handle('poster-colours', async (event, paths) => {
  if (event.sender !== window?.webContents || !Array.isArray(paths)) return [];
  const posters = [...new Set(paths.slice(0, 24))].filter(value =>
    typeof value === 'string' && /^\/[a-zA-Z0-9_.-]+\.(?:png|jpe?g|webp)$/i.test(value));
  const colours = [];
  for (let index = 0; index < posters.length; index += 6) {
    colours.push(...(await Promise.all(posters.slice(index,index+6).map(samplePosterColour))).filter(Boolean));
  }
  return colours;
});

ipcMain.handle('warm-playback-logo', async (event, logoPath) => {
  if (event.sender !== window?.webContents) return;
  await getPlayerLogo(logoPath);
});

async function stagePlayerLogo(logoPath, output) {
  const bitmap = await getPlayerLogo(logoPath);
  if (!bitmap) return;
  await fs.writeFile(output + '.next', bitmap);
  await fs.rename(output + '.next', output);
}

ipcMain.handle('play', async (event, requestedPath, resumeAt, presentation) => {
  verifyMobileSender(event);
  const profile = await getHouseholdProfile(presentation?.profileId);
  const root = typeof requestedPath === 'string' && rootForFile(requestedPath);
  if (!root) return { status: 'folder' };
  let file;
  try {
    file = await libraryFilmPath(requestedPath);
  } catch (error) {
    if (!configuredRoot(root.path)) return { status: 'folder' };
    const connected = await fs.stat(root.path).then(stat => stat.isDirectory(), () => false);
    if (!connected) return { status: 'offline' };
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return { status: 'missing' };
    return { status: error.code ? 'player' : 'folder' };
  }

  const pipe = '\\\\.\\pipe\\cinevault-' + randomUUID();
  const viewingIdentity = viewingMediaIdentity(requestedPath, presentation?.viewingIdentity);
  const scene = presentation?.scene === true;
  const start = Number.isFinite(resumeAt) && (scene ? resumeAt > 0 : resumeAt >= 15)
    ? ['--start=' + (scene ? resumeAt.toFixed(3) : Math.floor(resumeAt))] : [];
  const scriptPath = await prepareCinemaScript();
  const workspace = scriptPath ? await fs.mkdtemp(path.join(app.getPath('temp'), 'cinevault-play-')).catch(() => null) : null;
  const capture = workspace ? path.join(workspace, 'preview.jpg') : '';
  const logo = workspace && presentation?.logo ? path.join(workspace, 'title.bgra') : '';
  const title = typeof presentation?.title === 'string' ? presentation.title.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 160) : '';
  const proc = spawn(path.join(runtime, 'mpv', 'mpv.exe'), [
    '--force-window=yes', '--no-resume-playback', '--input-ipc-server=' + pipe,
    ...playerPresentationOptions(scriptPath, presentation?.quality), ...start,
    ...(title ? ['--force-media-title=' + title] : []),
    '--screenshot-format=jpg', '--', file
  ], { stdio: 'ignore', windowsHide: true, env: { ...process.env, CINEVAULT_LOGO: logo, CINEVAULT_CAPTURE: capture,
    CINEVAULT_KIDS: profile.kids || presentation?.kids === true ? '1' : '0', CINEVAULT_RESUME: scene || start.length ? '1' : '0' } });
  if (logo) void stagePlayerLogo(presentation.logo, logo).catch(() => {});
  proc.once('error', () => {
    if (workspace) void fs.rm(workspace, { recursive: true, force: true }).catch(() => {});
  });
  proc.once('exit', async code => {
    if (workspace) {
      try {
        const still = nativeImage.createFromPath(capture);
        if (!still.isEmpty()) {
          const destination = playbackPreviewPath(viewingIdentity);
          await fs.mkdir(path.dirname(destination), { recursive: true });
          await fs.writeFile(destination, still.resize({ width: 640 }).toJPEG(84));
          if (!event.sender.isDestroyed()) event.sender.send('playback-preview-saved', viewingIdentity);
        }
      } catch { /* Artwork is optional. */ }
      await fs.rm(workspace, { recursive: true, force: true }).catch(() => {});
    }
    if (code === 7 && !event.sender.isDestroyed()) {
      event.sender.send('playback-return-home', profile.id);
      if (event.sender === window?.webContents) window.focus();
    }
  });
  if (event.sender === window?.webContents) observePlayback(proc, pipe, event.sender, requestedPath, viewingIdentity, profile.id,
    presentation?.movie === true && root.kind !== 'tv' && root.kind !== 'misc');
  const failed = await new Promise(resolve => {
    const timer = setTimeout(() => finish(false), 1200);
    function finish(result) {
      clearTimeout(timer);
      proc.removeListener('exit', onExit);
      resolve(result);
    }
    function onExit(code) { finish(code !== 0 && code !== 7); }
    proc.once('exit', onExit);
    proc.once('error', () => finish(true));
  });
  proc.unref();
  if (failed) return { status: 'player' };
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

function openDesktopWindow() {
  showAtStartup = true;
  if (!desktopReady || !window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function keepStreamingInTray() {
  if (tray) return true;
  if (process.platform !== 'win32') return false;
  try {
    const icon = nativeImage.createFromPath(path.join(__dirname, 'preview', 'app-icon.png'));
    tray = new Tray(icon.resize({ width: 24, height: 24 }));
    tray.setToolTip('CineVault');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open CineVault', click: openDesktopWindow },
      { label: 'Quit CineVault', click: () => app.quit() }
    ]));
    tray.on('double-click', openDesktopWindow);
    return true;
  } catch {
    tray?.destroy();
    tray = undefined;
    return false;
  }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, commandLine) => {
    if (!commandLine.includes(backgroundArgument)) openDesktopWindow();
  });
  app.whenReady().then(async () => {
    if (bootScript) bootSettings = await readBootSettings(userData).catch(() => null);
    const storedRoots = await fs.readFile(path.join(app.getPath('userData'), 'film-folder.json'), 'utf8')
      .then(JSON.parse).catch(() => null);
    libraryRoots = typeof storedRoots === 'string' ? [{ path: storedRoots, kind: 'movie' }]
      : Array.isArray(storedRoots) ? storedRoots.filter(root => typeof root?.path === 'string' && Object.hasOwn(rootLimits, root.kind)) : [];
    window = new BrowserWindow({
      width: 1450, height: 950, show: false, frame: false, autoHideMenuBar: true, title: 'CineVault', backgroundColor: '#101113',
      icon: path.join(__dirname, 'build', 'icon.ico'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    window.on('close', event => {
      if (quitting || !mobileStreaming.isRunning() || !keepStreamingInTray()) return;
      event.preventDefault();
      window.hide();
    });
    window.webContents.session.webRequest.onBeforeSendHeaders({
      urls: ['https://www.youtube-nocookie.com/embed/*']
    }, (details, callback) => {
      const requestHeaders = details.requestHeaders;
      if (details.webContentsId === window.webContents.id && details.resourceType === 'subFrame' &&
          /^https:\/\/www\.youtube-nocookie\.com\/embed\/[\w-]{11}(?:\?|$)/.test(details.url)) {
        requestHeaders.Referer = 'https://local.cinevault.desktop/';
      }
      callback({ requestHeaders });
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      if ([
        'https://github.com/settings/personal-access-tokens/new',
        'https://github.com/jlc12three-ship-it/CineVault/releases/latest'
      ].includes(url) ||
          /^https:\/\/github\.com\/jlc12three-ship-it\/CineVault\/releases\/tag\/v\d+\.\d+\.\d+$/.test(url) ||
          /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/.test(url) ||
          /^https:\/\/www\.youtube\.com\/results\?search_query=[^&#]+$/.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    window.webContents.on('will-navigate', event => event.preventDefault());
    require('./updates').registerUpdates(window, async () => {
      if (!bootSettings?.enabled) return;
      await windowsBootTask('Stop');
      await windowsBootTask('WaitStopped');
      return () => windowsBootTask('Start');
    });
    window.setMenuBarVisibility(false);
    await window.loadFile('index.html');
    desktopReady = true;
    if (showAtStartup || !keepStreamingInTray()) {
      window.maximize();
      window.show();
    }
  }).catch(error => {
    dialog.showErrorBox('CineVault could not start', error.message);
    app.quit();
  });
  app.on('before-quit', event => {
    quitting = true;
    ollama?.kill();
    if (!mobileStreaming.isRunning()) return;
    event.preventDefault();
    streamingShutdown ??= mobileStreaming.stop().catch(() => {}).finally(() => app.quit());
  });
  app.on('window-all-closed', () => app.quit());
}


