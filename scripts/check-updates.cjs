const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const releaseUrl = 'https://api.github.com/repos/jlc12three-ship-it/CineVault/releases/latest';
const version = '0.24.98';
const name = 'CineVault-App-' + version + '.asar';
const manifestName = 'cinevault-app-update.json';
const compatibility = 'test-runtime';
const patch = Buffer.from('CineVault update fixture');
const manifest = {
  version, name, size: patch.length, runtimeCompatibility: compatibility,
  sha256: crypto.createHash('sha256').update(patch).digest('hex')
};
const assetUrl = file => 'https://github.com/jlc12three-ship-it/CineVault/releases/download/v' + version + '/' + file;
const release = {
  tag_name: 'v' + version,
  assets: [name, manifestName].map((file, index) => ({
    name: file, id: index + 1, browser_download_url: assetUrl(file),
    size: file === name ? patch.length : Buffer.byteLength(JSON.stringify(manifest))
  }))
};

async function fixture(t, { localPatch, limitPublic = false, offline = false, body = patch } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'CineVault update test '));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const resources = path.join(root, 'resources');
  const ffmpeg = path.join(resources, 'runtime', 'ffmpeg');
  const directory = path.join(root, 'updates');
  await fs.mkdir(ffmpeg, { recursive: true });
  await fs.mkdir(directory);
  await fs.writeFile(path.join(ffmpeg, 'ffmpeg.exe'), '');
  await fs.writeFile(path.join(resources, 'update-runtime.json'), JSON.stringify({ compatibility }));
  const destination = path.join(directory, name);
  if (localPatch !== undefined) await fs.writeFile(destination, localPatch);
  const statuses = [];
  const requests = [];
  const handlers = new Map();
  const electron = {
    app: { isPackaged: true, getVersion: () => '0.24.97', getPath: () => root },
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    Menu: { getApplicationMenu: () => ({ append() {} }), setApplicationMenu() {} },
    MenuItem: class {},
    safeStorage: { isEncryptionAvailable: () => false }
  };
  const module = { exports: {} };
  const source = await fs.readFile(path.join(__dirname, '..', 'updates.js'), 'utf8');
  vm.runInNewContext(source, {
    module, URL, AbortSignal,
    process: { platform: 'win32', resourcesPath: resources, env: { GH_TOKEN: 'test-token' } },
    require: id => id === 'electron' ? electron : require(id),
    async fetch(url, options = {}) {
      const authorization = options.headers?.Authorization;
      requests.push({ url: String(url), authorization });
      if (String(url) === releaseUrl) {
        if (offline) throw Error('Offline fixture');
        if (limitPublic && !authorization) {
          return new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } });
        }
        return Response.json(release);
      }
      assert.equal(authorization, undefined, 'Assets must be fetched without a GitHub token');
      if (String(url) === assetUrl(manifestName)) return Response.json(manifest);
      if (String(url) === assetUrl(name)) return new Response(body);
      throw Error('Unexpected URL');
    }
  });
  module.exports.registerUpdates({
    isDestroyed: () => false,
    webContents: { send: (_channel, status) => statuses.push(status) }
  });
  await handlers.get('update-check')();
  return { statuses, requests, destination };
}

test('public update checks ignore saved credentials when GitHub is available', async t => {
  const result = await fixture(t);
  assert.equal(result.requests[0].authorization, undefined);
  assert.equal(result.statuses.at(-1).phase, 'ready');
  assert.deepEqual(await fs.readFile(result.destination), patch);
});

test('a saved credential is used only after a public rate limit', async t => {
  const result = await fixture(t, { limitPublic: true });
  assert.deepEqual(result.requests.slice(0, 2).map(item => item.authorization), [undefined, 'Bearer test-token']);
  assert.equal(result.statuses.at(-1).phase, 'ready');
});

test('a verified package from an earlier launch is reused', async t => {
  const result = await fixture(t, { localPatch: patch });
  assert.ok(!result.requests.some(item => item.url === assetUrl(name)));
  assert.equal(result.statuses.at(-1).phase, 'ready');
});

test('a corrupt cached package of the expected size is replaced', async t => {
  const result = await fixture(t, { localPatch: Buffer.alloc(patch.length) });
  assert.ok(result.requests.some(item => item.url === assetUrl(name)));
  assert.equal(result.statuses.at(-1).phase, 'ready');
  assert.deepEqual(await fs.readFile(result.destination), patch);
});

test('corruption during download cannot stage an update', async t => {
  const result = await fixture(t, { body: Buffer.alloc(patch.length) });
  assert.equal(result.statuses.at(-1).phase, 'error');
  assert.match(result.statuses.at(-1).detail, /integrity check/);
  await assert.rejects(fs.access(result.destination), { code: 'ENOENT' });
  await assert.rejects(fs.access(result.destination + '.part'), { code: 'ENOENT' });
});

test('an offline startup reports the failure without looking up credentials', async t => {
  const result = await fixture(t, { offline: true });
  assert.equal(result.requests.length, 1);
  assert.equal(result.statuses.at(-1).phase, 'error');
  assert.equal(result.statuses.at(-1).canConnect, false);
});
