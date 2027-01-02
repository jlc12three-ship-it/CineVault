const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { once } = require('node:events');
const { mock } = require('node:test');
const { proofFor, requestTicket } = require('../tv-reconnect');
const { bootRequest, readBootSettings, saveBootSettings, startBootHost } = require('../boot-streaming');

function request(url, options = {}) {
  return fetch(url, { ...options, headers: { ...options.headers, Connection: 'close' } })
    .catch(error => { throw Error('Request failed for ' + new URL(url).pathname, { cause: error }); });
}

async function check() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cinevault-boot-test-'));
  const media = path.join(directory, 'Movies');
  const outside = path.join(directory, 'outside.mp4');
  const allowed = path.join(media, 'Local film.mp4');
  const linked = path.join(media, 'Traversal check.mp4');
  const token = '4'.repeat(64);
  const key = '7'.repeat(48);
  const tvSecret = 'ab'.repeat(32);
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
  const newAddress = '127.0.0.2';
  const newOrigin = 'http://' + newAddress + ':' + port;
  let host;
  mock.method(os, 'networkInterfaces', () => ({ test: [{ address: newAddress, family: 'IPv4', internal: false }] }));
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
    assert.equal((await (await request(origin + '/discovery')).json()).id, id);
    await assert.rejects(bootRequest({ token: 'f'.repeat(64) }, 'status', {}, port), /unavailable/);
    assert.equal((await bootRequest(settings, 'status', {}, port)).running, true);
    const connection = await request(origin + '/connect', { method: 'POST', headers: { 'X-CineVault-Key': key } });
    const Cookie = connection.headers.get('set-cookie').split(';')[0];
    const remember = headers => request(origin + '/tv/remember', {
      method: 'POST', headers: { 'X-CineVault-TV-Pairing': tvSecret, ...headers }
    });
    assert.equal((await remember()).status, 401, 'Enrollment needs an existing paired session');
    assert.equal((await remember({ Cookie })).status, 204);
    const catalogue = await (await request(origin + '/catalogue', { headers: { Cookie } })).json();
    assert.equal(catalogue.some(item => item.title === 'Unshared film'), false);
    const film = catalogue.find(item => item.title === 'Local film');
    const streamed = await request(origin + '/stream/' + film.id, { headers: { Cookie, Range: 'bytes=0-5' } });
    assert.equal(streamed.status, 206);
    assert.equal(await streamed.text(), 'shared');
    if (createdLink) {
      const link = catalogue.find(item => item.title.startsWith('Symlink'));
      assert.equal((await request(origin + '/stream/' + link.id, { headers: { Cookie } })).status, 404);
    }
    await bootRequest(settings, 'viewing', {
      profileId: 'default',
      changes: [{ kind: 'progress', key: film.id, baseRevision: 0, value: { position: 41, duration: 120 } }]
    }, port);
    await host.stop();
    host = await startBootHost(directory, 'ffmpeg', { port });
    assert.equal((await request(newOrigin + '/catalogue')).status, 401, 'The new address starts without the old cookie');
    assert.equal(await requestTicket(newAddress, port, id, 'c'.repeat(64)), null);
    assert.equal(await requestTicket(newAddress, port, '1357d900-7df8-48cc-ba8c-9f409df63807', tvSecret), null);
    const imitator = http.createServer((_request, response) => {
      response.end(JSON.stringify({ id, challenge: 'a'.repeat(32), proof: 'b'.repeat(64) }));
    }).listen(0, '127.0.0.1');
    await once(imitator, 'listening');
    try {
      assert.equal(await requestTicket('127.0.0.1', imitator.address().port, id, tvSecret), null,
        'A matching PC ID alone must not establish a session');
    } finally {
      await new Promise(resolve => imitator.close(resolve));
    }
    const claim = (ticket, destination = newOrigin) => request(destination + '/connect',
      { method: 'POST', headers: { 'X-CineVault-Ticket': ticket } });
    const freshTicket = await requestTicket(newAddress, port, id, tvSecret);
    assert.match(freshTicket, /^[a-f0-9]{64}$/);
    const connectionAtNewAddress = await claim(freshTicket);
    assert.equal(connectionAtNewAddress.status, 204);
    assert.equal((await claim(freshTicket)).status, 401, 'Reject a replay of the ticket');
    const newCookie = connectionAtNewAddress.headers.get('set-cookie').split(';')[0];
    const view = await (await request(newOrigin + '/library-state', { headers: { Cookie: newCookie } })).json();
    assert.equal(view.progress[film.id].value.position, 41, 'Pairing and play position survive reboot and an address change');
    const nonce = 'd'.repeat(32);
    const legacy = await (await request(newOrigin + '/tv/reconnect', {
      method: 'POST', headers: { 'X-CineVault-Device': 'legacy', 'X-CineVault-Nonce': nonce }
    })).json();
    const oldSecret = Cookie.slice('cvMobile='.length);
    assert.equal(legacy.proof, proofFor(oldSecret, 'server', id, nonce, legacy.challenge));
    assert.equal((await claim(proofFor(oldSecret, 'ticket', id, nonce, legacy.challenge))).status, 204,
      'Existing Android TV installations can use their original paired cookie after the address moves');
    await host.stop();
    host = undefined;
    await fs.writeFile(path.join(directory, 'mobile-stream-key'), '9'.repeat(48));
    host = await startBootHost(directory, 'ffmpeg', { port });
    assert.equal((await request(newOrigin + '/catalogue', { headers: { Cookie } })).status, 401);
    assert.equal(await requestTicket(newAddress, port, id, tvSecret), null, 'Resetting access also revokes TV pairing');
    await saveBootSettings(directory, { ...settings, entries: [] });
    assert.equal((await bootRequest(settings, 'refresh', {}, port)).count, 0);
    await saveBootSettings(directory, { ...settings, enabled: false });
    await host.stop();
    host = undefined;
    assert.equal(await startBootHost(directory, 'ffmpeg', { port }), null);
    console.log('Boot host: local media access, authenticated TV address changes, pairing and progress after restart passed.');
  } finally {
    await host?.stop();
    mock.restoreAll();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
