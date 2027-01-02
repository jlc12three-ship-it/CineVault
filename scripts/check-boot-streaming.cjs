const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const { mock } = require('node:test');
const { bootRequest, readBootSettings, saveBootSettings, startBootHost } = require('../boot-streaming');

async function check() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cinevault-boot-test-'));
  const media = path.join(directory, 'Movies');
  const outside = path.join(directory, 'outside.mp4');
  const allowed = path.join(media, 'Local film.mp4');
  const linked = path.join(media, 'Traversal check.mp4');
  const token = '4'.repeat(64);
  const key = '7'.repeat(48);
  const id = '5ee314c6-ae07-4b2c-a0af-e354cf313ed7';
  const settings = {
    version: 1, enabled: true, token,
    entries: [
      { path: allowed, title: 'Local film', kidsAllowed: true },
      { path: linked, title: 'Symlink must not expose the target' },
      { path: outside, title: 'Unshared film' }
    ]
  };
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  let host;
  mock.method(os, 'networkInterfaces', () => ({}));
  try {
    assert.equal(await startBootHost(directory, 'ffmpeg', { port }), null);
    const actualMedia = path.join(directory, 'Assigned media');
    await fs.mkdir(actualMedia);
    await fs.symlink(actualMedia, media, process.platform === 'win32' ? 'junction' : 'dir');
    await fs.writeFile(allowed, 'shared film bytes');
    await fs.writeFile(outside, 'private file');
    let createdLink = true;
    try { await fs.symlink(outside, linked); }
    catch (error) {
      if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
      createdLink = false;
    }
    await fs.writeFile(path.join(directory, 'film-folder.json'), JSON.stringify([{ path: media, kind: 'movie' }]));
    await fs.writeFile(path.join(directory, 'mobile-stream-key'), key);
    await fs.writeFile(path.join(directory, 'mobile-discovery-id'), id);
    await saveBootSettings(directory, settings);
    assert.deepEqual(await readBootSettings(directory), settings);
    host = await startBootHost(directory, 'ffmpeg', { port });
    assert.equal((await (await fetch(origin + '/discovery')).json()).id, id);
    await assert.rejects(bootRequest({ token: 'f'.repeat(64) }, 'status', {}, port), /unavailable/);
    assert.equal((await bootRequest(settings, 'status', {}, port)).running, true);
    const connection = await fetch(origin + '/connect', { method: 'POST', headers: { 'X-CineVault-Key': key } });
    const Cookie = connection.headers.get('set-cookie').split(';')[0];
    const catalogue = await (await fetch(origin + '/catalogue', { headers: { Cookie } })).json();
    assert.equal(catalogue.some(item => item.title === 'Unshared film'), false);
    const film = catalogue.find(item => item.title === 'Local film');
    const streamed = await fetch(origin + '/stream/' + film.id, { headers: { Cookie, Range: 'bytes=0-5' } });
    assert.equal(streamed.status, 206);
    assert.equal(await streamed.text(), 'shared');
    if (createdLink) {
      const link = catalogue.find(item => item.title.startsWith('Symlink'));
      assert.equal((await fetch(origin + '/stream/' + link.id, { headers: { Cookie } })).status, 404);
    }
    await bootRequest(settings, 'viewing', {
      profileId: 'default',
      changes: [{ kind: 'progress', key: film.id, baseRevision: 0, value: { position: 41, duration: 120 } }]
    }, port);
    await host.stop();
    host = await startBootHost(directory, 'ffmpeg', { port });
    const view = await (await fetch(origin + '/library-state', { headers: { Cookie } })).json();
    assert.equal(view.progress[film.id].value.position, 41, 'Pairing and viewing state must survive host restart');
    await saveBootSettings(directory, { ...settings, entries: [] });
    assert.equal((await bootRequest(settings, 'refresh', {}, port)).count, 0);
    await saveBootSettings(directory, { ...settings, enabled: false });
    await host.stop();
    host = undefined;
    assert.equal(await startBootHost(directory, 'ffmpeg', { port }), null);
    console.log('Boot host: loopback controls, local media access, pairing, progress and restart checks passed.');
  } finally {
    await host?.stop();
    mock.restoreAll();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
