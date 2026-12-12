const { app, ipcMain, Menu, MenuItem, safeStorage, shell } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const repository = 'https://api.github.com/repos/jlc12three-ship-it/CineVault';
const patchLimit = 100 * 1024 * 1024;

async function request(url, token, accept = 'application/vnd.github+json') {
  const response = await fetch(url, {
    headers: { Accept: accept, ...(token ? { Authorization: 'Bearer ' + token } : {}), 'User-Agent': 'CineVault' },
    redirect: 'manual', signal: AbortSignal.timeout(120000)
  });
  if ([301, 302, 303, 307, 308].includes(response.status) && accept === 'application/octet-stream') {
    const download = new URL(response.headers.get('location'));
    if (download.protocol !== 'https:') throw Error('Invalid release download URL.');
    const asset = await fetch(download, { redirect: 'error', signal: AbortSignal.timeout(120000) });
    if (asset.ok) return asset;
    throw Error('GitHub could not serve this download.');
  }
  if (response.ok) return response;
  if ([401, 403, 404].includes(response.status)) throw Error('GitHub could not open the private release. Check the token and its repository access.');
  throw Error('GitHub returned HTTP ' + response.status + '.');
}

function getAsset(release, name) {
  return release.assets.find(asset => asset.name === name && Number.isSafeInteger(asset.id));
}

async function downloadAsset(asset, token) {
  if (!token) {
    const url = new URL(asset.browser_download_url);
    if (url.origin !== 'https://github.com' || !url.pathname.startsWith('/jlc12three-ship-it/CineVault/releases/download/')) throw Error('Invalid release asset URL.');
    const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (!response.ok) throw Error('Release download failed: ' + response.status);
    return response;
  }
  return request(repository + '/releases/assets/' + asset.id, token, 'application/octet-stream');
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
      const key = await token();
      
      const response = await request(repository + '/releases/latest', key);
      const release = await response.json();
      const version = release.tag_name.replace(/^v/, '');
      if (!isNewer(version, current)) return show('current');

      const manifestAsset = getAsset(release, 'cinevault-app-update.json');
      if (!manifestAsset || manifestAsset.size > 4096) return show('full', { version });
      const manifest = await (await downloadAsset(manifestAsset, key)).json();
      const runtime = JSON.parse(await fs.readFile(path.join(process.resourcesPath, 'update-runtime.json'), 'utf8'));
      if (manifest.compatibility !== runtime.compatibility) return show('full', { version });
      const name = 'CineVault-App-' + version + '.asar';
      const asset = getAsset(release, name);
      if (!asset || manifest.version !== version || manifest.name !== name ||
          !Number.isSafeInteger(manifest.size) || manifest.size < 1 || manifest.size > patchLimit ||
          asset.size !== manifest.size || !/^[0-9a-f]{64}$/.test(manifest.sha256)) {
        throw Error('The app update files are incomplete or invalid.');
      }
      releasePatch = { version, manifest, asset };
      show('available', { version, size: manifest.size });
    } catch (error) {
      show('error', { detail: error.message, canConnect: true });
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
      await request(repository + '/releases/latest', key);
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(credentialFile, safeStorage.encryptString(key));
      status = { phase: 'idle' };
      await check();
    } catch (error) {
      show('connect', { detail: error.message });
    }
  });
  ipcMain.handle('update-download', async () => {
    if (status.phase !== 'available') return;
    const { version, manifest, asset } = releasePatch;
    show('downloading', { version, percent: 0 });
    try {
      const response = await downloadAsset(asset, await token());
      const chunks = [];
      let bytes = 0;
      const hash = crypto.createHash('sha256');
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > manifest.size) throw Error('The download exceeded its expected size.');
        hash.update(chunk);
        chunks.push(chunk);
        show('downloading', { version, percent: 100 * bytes / manifest.size });
      }
      if (bytes !== manifest.size || hash.digest('hex') !== manifest.sha256) {
        throw Error('The download failed its integrity check.');
      }
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, manifest.name), Buffer.concat(chunks));
      show('ready', { version });
    } catch (error) {
      show('error', { detail: error.message });
    }
  });
  ipcMain.handle('update-install', async () => {
    if (status.phase !== 'ready') return;
    const { version, manifest } = releasePatch;
    show('installing', { version });
    try {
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
