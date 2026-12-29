const { app, ipcMain, Menu, MenuItem, safeStorage, shell } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

const repository = 'https://api.github.com/repos/jlc12three-ship-it/CineVault';
const patchLimit = 100 * 1024 * 1024;

async function requestRelease(token) {
  const response = await fetch(repository + '/releases/latest', {
    headers: {
      Accept: 'application/vnd.github+json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      'User-Agent': 'CineVault'
    },
    redirect: 'error',
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const rateLimited = response.status === 429 ||
      (response.status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' ||
        response.headers.has('retry-after')));
    const message = rateLimited ? 'GitHub is limiting update checks. Try again later.' :
      'GitHub could not check for updates (HTTP ' + response.status + ').';
    throw Object.assign(new Error(message), { rateLimited });
  }
  return response;
}

async function latestRelease(readToken) {
  try {
    return await requestRelease('');
  } catch (error) {
    if (!error.rateLimited) throw error;
    const token = await readToken();
    if (!token) throw error;
    try {
      return await requestRelease(token);
    } catch {
      throw error;
    }
  }
}

function getAsset(release, name) {
  return release.assets.find(asset => asset.name === name && Number.isSafeInteger(asset.id));
}

async function downloadAsset(asset, timeout = 120000) {
  const url = new URL(asset.browser_download_url);
  if (url.origin !== 'https://github.com' ||
      !url.pathname.startsWith('/jlc12three-ship-it/CineVault/releases/download/')) {
    throw Error('Invalid release asset URL.');
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw Error('Release download failed: ' + response.status);
  return response;
}

async function matchesManifest(file, manifest) {
  let stats;
  try {
    stats = await fs.stat(file);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  if (!stats.isFile() || stats.size !== manifest.size) return false;
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex') === manifest.sha256;
}

function versionParts(version) {
  if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) throw Error('Invalid release version.');
  return version.split('.').map(Number);
}

function isNewer(candidate, current) {
  const installed = versionParts(current);
  const difference = versionParts(candidate).map((part, i) => part - installed[i]).find(part => part !== 0);
  return difference > 0;
}

function registerUpdates(window) {
  const supported = app.isPackaged && process.platform === 'win32';
  const current = app.getVersion();
  const directory = path.join(app.getPath('userData'), 'updates');
  const credentialFile = path.join(directory, 'github-token.dat');
  const errorFile = path.join(directory, 'install-error.txt');
  let status = { phase: 'idle' };
  let releasePatch;

  function offerInstaller(release, version) {
    const name = 'CineVault-Setup-' + version + '.exe';
    const asset = getAsset(release, name);
    if (!asset || !Number.isSafeInteger(asset.size) || asset.size < 1 ||
        !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) {
      return show('full', { version });
    }
    releasePatch = { version, asset, fullInstall: true, manifest: {
      name, size: asset.size, sha256: asset.digest.slice(7)
    } };
    return downloadUpdate();
  }

  function show(phase, details = {}) {
    status = { phase, current, ...details };
    if (!window.isDestroyed()) window.webContents.send('update-status', status);
  }
  const busy = () => ['checking', 'downloading', 'installing'].includes(status.phase);
  async function token() {
    if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
    if (!safeStorage.isEncryptionAvailable()) return '';
    try {
      return safeStorage.decryptString(await fs.readFile(credentialFile));
    } catch {
      return '';
    }
  }
  async function check() {
    if (busy() || status.phase === 'ready') return show(status.phase, status);
    show('checking');
    if (!supported) return show('error', { detail: 'Update checks are available in the installed Windows app.' });
    try {
      const lastFailure = await fs.readFile(errorFile, 'utf8').catch(() => '');
      if (lastFailure) {
        // Keep failure diagnostics until the user explicitly retries.
        return show('error', { detail: 'The update could not be installed. ' + lastFailure.trim() });
      }
      const [response, hasRuntime] = await Promise.all([
        latestRelease(token),
        fs.access(path.join(process.resourcesPath, 'runtime', 'ffmpeg', 'ffmpeg.exe'))
          .then(() => true, () => false)
      ]);
      const release = await response.json();
      const version = release.tag_name.replace(/^v/, '');
      if (!isNewer(version, current)) {
        if (version === current && !hasRuntime) return offerInstaller(release, version);
        return show('current');
      }

      const manifestAsset = getAsset(release, 'cinevault-app-update.json');
      if (!hasRuntime || !manifestAsset || manifestAsset.size > 4096) return offerInstaller(release, version);
      const [manifestResponse, runtimeConfig] = await Promise.all([
        downloadAsset(manifestAsset),
        fs.readFile(path.join(process.resourcesPath, 'update-runtime.json'), 'utf8')
      ]);
      const manifest = await manifestResponse.json();
      const runtime = JSON.parse(runtimeConfig);
      if ((manifest.runtimeCompatibility || manifest.compatibility) !== runtime.compatibility) {
        return offerInstaller(release, version);
      }
      const name = 'CineVault-App-' + version + '.asar';
      const asset = getAsset(release, name);
      if (!asset || manifest.version !== version || manifest.name !== name ||
          !Number.isSafeInteger(manifest.size) || manifest.size < 1 || manifest.size > patchLimit ||
          asset.size !== manifest.size || !/^[0-9a-f]{64}$/.test(manifest.sha256)) {
        throw Error('The app update files are incomplete or invalid.');
      }
      releasePatch = { version, manifest, asset };
      await downloadUpdate();
    } catch (error) {
      show('error', { detail: error.message, canConnect: error.rateLimited === true });
    }
  }

  ipcMain.handle('update-check', async () => {
    if (status.phase === 'error') await fs.rm(errorFile, { force: true });
    await check();
  });
  ipcMain.handle('update-connect', async (_event, entered) => {
    if (!supported || busy() || status.phase === 'ready') return;
    const key = typeof entered === 'string' ? entered.trim() : '';
    if (!/^github_pat_[A-Za-z0-9_]{20,250}$/.test(key)) {
      return show('connect', { detail: 'Enter a fine-grained GitHub access token.' });
    }
    show('checking');
    try {
      if (!safeStorage.isEncryptionAvailable()) throw Error('Windows credential encryption is unavailable.');
      await requestRelease(key);
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(credentialFile, safeStorage.encryptString(key));
      status = { phase: 'idle' };
      await check();
    } catch (error) {
      show('connect', { detail: error.message });
    }
  });
  async function downloadUpdate() {
    if (!releasePatch || status.phase === 'downloading' || status.phase === 'installing' || status.phase === 'ready') return;
    const { version, manifest, asset, fullInstall } = releasePatch;
    const destination = path.join(directory, manifest.name);
    const temporary = destination + '.part';
    show('downloading', { version, percent: 0 });
    try {
      await fs.mkdir(directory, { recursive: true });
      if (await matchesManifest(destination, manifest)) {
        show('ready', { version, fullInstall });
        return;
      }
      const response = await downloadAsset(asset, fullInstall ? 30 * 60 * 1000 : undefined);
      let bytes = 0;
      const hash = crypto.createHash('sha256');
      let percent = 0;
      await pipeline(response.body, new Transform({
        transform(chunk, _encoding, callback) {
          bytes += chunk.length;
          if (bytes > manifest.size) return callback(Error('The download exceeded its expected size.'));
          hash.update(chunk);
          const progress = Math.floor(100 * bytes / manifest.size);
          if (progress > percent) {
            percent = progress;
            show('downloading', { version, percent });
          }
          callback(null, chunk);
        }
      }), createWriteStream(temporary));
      if (bytes !== manifest.size || hash.digest('hex') !== manifest.sha256) {
        throw Error('The download failed its integrity check.');
      }
      await fs.rename(temporary, destination);
      show('ready', { version, fullInstall });
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      show('error', { detail: error.message });
    }
  }
  ipcMain.handle('update-install', async () => {
    if (status.phase !== 'ready') return;
    const { version, manifest, fullInstall } = releasePatch;
    show('installing', { version });
    try {
      if (fullInstall) {
        const installer = path.join(directory, manifest.name);
        if (!await matchesManifest(installer, manifest)) {
          throw Error('The downloaded installer failed its integrity check. Check for updates to download it again.');
        }
        const launchError = await shell.openPath(installer);
        if (launchError) throw Error(launchError);
        app.quit();
        return;
      }
      const script = path.join(process.resourcesPath, 'install-update.ps1');
      const startupLog = path.join(directory, 'install-log.txt');
      const previousSize = await fs.stat(startupLog).then(stat => stat.size, error => {
        if (error.code !== 'ENOENT') throw error;
        return 0;
      });
      const launchLog = path.join(directory, 'helper-launch.log');
      const launchId = 'launch-' + crypto.randomUUID();
      const launcher = path.join(directory, launchId + '.lnk');
      const launchScript = path.join(directory, launchId + '.ps1');
      const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const quote = value => "'" + value.replaceAll("'", "''") + "'";
      const environment = {
        CINEVAULT_UPDATE_EXE: process.execPath,
        CINEVAULT_UPDATE_SOURCE: path.join(directory, manifest.name),
        CINEVAULT_UPDATE_HASH: manifest.sha256,
        CINEVAULT_UPDATE_PID: String(process.pid)
      };
      const command = [
        "$ErrorActionPreference = 'Stop'",
        'if (!(Test-Path -LiteralPath ' + quote(launcher) + ')) { exit 1 }',
        ...Object.entries(environment).map(([key, value]) => '$env:' + key + ' = ' + quote(value)),
        'try {',
        '  Add-Content -LiteralPath ' + quote(launchLog) + " -Value 'PowerShell command started'",
        '  & ' + quote(script),
        '} catch {',
        '  Add-Content -LiteralPath ' + quote(launchLog) + ' -Value $_.Exception.Message',
        '  exit 1',
        '}'
      ].join('\r\n');
      await fs.rm(launchLog, { force: true });
      let ready = false;
      try {
        // PowerShell 5.1 needs a BOM for non-ASCII Windows profile and installation paths.
        await fs.writeFile(launchScript, Buffer.from('\uFEFF' + command, 'utf16le'), { flag: 'wx' });
        const created = shell.writeShortcutLink(launcher, {
          target: powershell,
          cwd: directory,
          args: '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + launchScript + '"'
        });
        if (!created) throw Error('Windows could not create the update launcher.');
        // Launch PowerShell directly through the Windows shell without a command prompt.
        const launchError = await shell.openPath(launcher);
        if (launchError) throw Error(launchError);
        for (let attempt = 0; attempt < 100; attempt++) {
          const log = await fs.readFile(startupLog).catch(error => {
            if (error.code !== 'ENOENT') throw error;
            return Buffer.alloc(0);
          });
          if (log.subarray(previousSize).includes('Update helper started')) {
            ready = true;
            break;
          }
          await delay(200);
        }
        if (!ready) {
          const launch = await fs.readFile(launchLog, 'utf8').catch(() => '');
          const detail = launch.trim().split(/\r?\n/).at(-1);
          throw Error('The Windows update helper did not start. ' + (detail || 'PowerShell did not record a launch.'));
        }
      } finally {
        await Promise.all([launcher, launchScript].map(file => fs.rm(file, { force: true }).catch(() => {})));
      }
      if (ready) app.quit();
    } catch (error) {
      show('error', { detail: error.message });
    }
  });
  const menu = Menu.getApplicationMenu();
  menu.append(new MenuItem({
    label: 'Updates',
    submenu: [{ label: 'Check for Updates…', click: () => window.webContents.send('update-status', { phase: 'open' }) }]
  }));
  Menu.setApplicationMenu(menu);
}

module.exports = { registerUpdates };
