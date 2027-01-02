const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createMobileStreaming } = require('./mobile-streaming');
const { createHouseholdProfiles } = require('./household-profiles');

const port = 47831;
const maxCatalogueBytes = 32 * 1024 * 1024;
const tokenPattern = /^[a-f0-9]{64}$/;
const filmExtension = /\.(mp4|mkv|avi|mov|wmv|m4v|webm|mpg|mpeg|ts|m2ts|flv)$/i;
const settingsPath = directory => path.join(directory, 'boot-streaming.json');

function bootSettings(json) {
  if (json?.version !== 1 || typeof json.enabled !== 'boolean' ||
      !tokenPattern.test(json.token || '') || !Array.isArray(json.entries)) {
    throw Error('CineVault’s Windows startup settings are unreadable.');
  }
  return json;
}

async function readBootSettings(directory) {
  try {
    const file = settingsPath(directory);
    if ((await fs.stat(file)).size > maxCatalogueBytes) throw Error('The shared catalogue is too large.');
    return bootSettings(JSON.parse(await fs.readFile(file, 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function saveBootSettings(directory, settings) {
  const file = settingsPath(directory);
  const temporary = file + '.' + randomUUID() + '.next';
  const data = JSON.stringify(bootSettings(settings));
  if (Buffer.byteLength(data) > maxCatalogueBytes) throw Error('The shared catalogue is too large.');
  await fs.mkdir(directory, { recursive: true });
  try {
    await fs.writeFile(temporary, data, { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

async function localBootRoots(directory) {
  const stored = JSON.parse(await fs.readFile(path.join(directory, 'film-folder.json'), 'utf8'));
  const roots = typeof stored === 'string' ? [{ path: stored, kind: 'movie' }] : stored;
  if (!Array.isArray(roots)) return [];
  return roots.filter(root => ['movie', 'tv'].includes(root?.kind) && isLocalPath(root.path))
    .map(root => path.resolve(root.path));
}

function isLocalPath(file) {
  return typeof file === 'string' && path.isAbsolute(file) &&
    (process.platform !== 'win32' || /^[A-Z]:[\\/]/i.test(file));
}

function withinRoots(roots, file) {
  if (!isLocalPath(file) || !filmExtension.test(file)) return false;
  return roots.some(root => {
    const relative = path.relative(root, file);
    return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  });
}

async function startBootHost(directory, ffmpeg, options = {}) {
  const settings = await readBootSettings(directory);
  if (!settings?.enabled) return null;
  const roots = () => localBootRoots(directory);
  async function contentFile(requested) {
    const allowed = await roots();
    const matchingRoots = allowed.filter(root => withinRoots([root], requested));
    if (matchingRoots.length) {
      const [canonical, ...canonicalRoots] = await Promise.all([
        fs.realpath(requested), ...matchingRoots.map(root => fs.realpath(root))
      ]);
      if (withinRoots(canonicalRoots, canonical)) return canonical;
    }
    throw Error('Film is outside the local CineVault library.');
  }
  async function entries(config) {
    const allowed = await roots();
    return config.entries.filter(entry => withinRoots(allowed, entry?.path));
  }
  async function identity(name, pattern) {
    const value = await fs.readFile(path.join(directory, name), 'utf8');
    if (!pattern.test(value)) throw Error('Open CineVault to initialise the existing pairing details.');
    return value;
  }
  const profiles = createHouseholdProfiles(directory);
  const streaming = createMobileStreaming(contentFile, __dirname, ffmpeg, {
    port: options.port ?? port,
    pairingDirectory: directory,
    profiles,
    loadKey: () => identity('mobile-stream-key', /^[a-f0-9]{48}$/),
    loadDiscoveryId: () => identity('mobile-discovery-id', /^[a-f0-9-]{36}$/),
    controlToken: settings.token,
    async control({ command, profileId, changes, draft }) {
      if (command === 'status') return streaming.status();
      if (command === 'refresh') {
        const next = await readBootSettings(directory);
        if (!next?.enabled || next.token !== settings.token) throw Error('CineVault startup settings changed.');
        return streaming.update(await entries(next));
      }
      if (command === 'profiles') return profiles.list();
      if (command === 'profile') return profiles.get(profileId);
      if (command === 'saveProfile') return profiles.save(draft);
      if (command === 'viewing') {
        const store = await profiles.state(profileId);
        return changes === undefined ? store.snapshot() : store.apply(changes);
      }
      throw Error('Unknown CineVault host operation.');
    }
  });
  await streaming.start(await entries(settings));
  let checking = false;
  let stamp;
  const monitor = setInterval(async () => {
    if (checking) return;
    checking = true;
    try {
      const file = await fs.stat(settingsPath(directory), { bigint: true }).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      const updated = file && file.ino + ':' + file.mtimeNs + ':' + file.size;
      if (updated === stamp) return;
      stamp = updated;
      const next = await readBootSettings(directory);
      if (!next?.enabled || next.token !== settings.token) {
        await stop();
        options.onExit?.();
      }
    } catch (error) {
      await stop();
      options.onExit?.(error);
    } finally {
      checking = false;
    }
  }, options.monitorInterval ?? 1000);
  function stop() {
    clearInterval(monitor);
    return streaming.stop();
  }
  return { stop };
}

async function bootRequest(settings, command, payload = {}, controlPort = port) {
  const response = await fetch('http://127.0.0.1:' + controlPort + '/desktop-host', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + settings.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, command }),
    signal: AbortSignal.timeout(3000)
  });
  if (!response.ok) throw Error(await response.text() || 'The CineVault Windows startup host is unavailable.');
  return response.json();
}

module.exports = { port, readBootSettings, saveBootSettings, startBootHost, bootRequest };
