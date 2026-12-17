const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { mock } = require('node:test');
const vm = require('node:vm');
const { createLibraryState } = require('../mobile-library-state');
const { createMobileStreaming, mobileMediaId } = require('../mobile-streaming');

async function checkClient(directory, key) {
  const source = await fs.readFile(path.join(__dirname, '..', 'viewing-sync.js'), 'utf8');
  const store = createLibraryState(path.join(directory, 'client-state.json'));
  function client(send = changes => store.apply(changes), saved = new Map()) {
    let last;
    const localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
    const create = vm.runInNewContext(source + '\ncreateViewingSync', { localStorage });
    return {
      api: create({ read: () => store.snapshot(), send, onState: state => { last = state; }, storageKey: 'pending' }),
      seen: () => last
    };
  }
  let sendStarted, releaseSend;
  const started = new Promise(resolve => { sendStarted = resolve; });
  const gate = new Promise(resolve => { releaseSend = resolve; });
  const phone = client(async changes => {
    sendStarted();
    await gate;
    return store.apply(changes);
  });
  const tv = client();
  await phone.api.refresh();
  const add = phone.api.publish('list', key, true, { action: 'phone-add', replace: true });
  await started;
  const remove = phone.api.publish('list', key, false, { action: 'phone-remove', replace: true });
  releaseSend();
  await Promise.all([add, remove]);
  await tv.api.refresh();
  assert.equal(tv.seen().list[key].value, false);
  assert.equal(tv.seen().list[key].action, 'phone-remove');

  await phone.api.migrate([{ kind: 'progress', key, value: { position: 90, duration: 1600 }, updated: 10 }]);
  const oldSession = { action: 'old-device', baseRevision: phone.api.revision('progress', key) };
  await tv.api.refresh();
  assert.equal(tv.seen().progress[key].value.position, 90);
  await tv.api.publish('progress', key, null, { action: 'start-over', replace: true });
  await phone.api.refresh();
  await phone.api.publish('progress', key, { position: 300, duration: 1600 }, oldSession);
  assert.equal((await store.snapshot()).progress[key].value, null);
  assert.equal(phone.seen().progress[key].value, null);

  const queued = new Map();
  const offline = client(() => Promise.reject(Error('offline')), queued);
  await offline.api.refresh();
  await offline.api.publish('list', key, true, { action: 'offline-save', replace: true });
  const reconnected = client(changes => store.apply(changes), queued);
  await reconnected.api.refresh();
  assert.equal((await store.snapshot()).list[key].value, true);
}

async function check() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cinevault-library-state-'));
  const file = path.join(directory, 'state.json');
  const store = createLibraryState(file);
  const pairingKey = 'f4'.repeat(24);
  const film = path.join(directory, 'Movie.mp4');
  const show = path.join(directory, 'Show S01E01.mp4');
  const filmId = mobileMediaId(pairingKey, film);
  const oldId = mobileMediaId(pairingKey, path.join(directory, 'Not available.mp4'));
  let server;
  try {
    await checkClient(directory, filmId);
    const initial = await store.snapshot();
    assert.deepEqual(initial, { revision: 0, progress: {}, list: {} });
    const progress = (position, baseRevision, action, extra = {}) => ({
      kind: 'progress', key: filmId, value: position === null ? null : { position, duration: 3600 },
      baseRevision, action, ...extra
    });
    const first = await store.apply([progress(90, 0, 'legacy1', { seed: true, updated: 10 })]);
    const migrated = await store.apply([progress(300, 0, 'legacy2', { seed: true, updated: 20 })]);
    assert.equal(first.progress[filmId].value.position, 90);
    assert.equal(migrated.progress[filmId].value.position, 300);
    const reset = await store.apply([progress(null, migrated.progress[filmId].revision, 'reset1')]);
    const stale = await store.apply([progress(500, migrated.progress[filmId].revision, 'oldsession')]);
    assert.deepEqual(stale, reset);
    const reseeded = await store.apply([progress(120, 0, 'legacy3', { seed: true, updated: 50 })]);
    assert.deepEqual(reseeded, reset);
    assert.equal(reseeded.progress[filmId].value, null);
    assert.equal(reseeded.progress[filmId].action, 'reset1');
    assert.deepEqual(await createLibraryState(file).snapshot(), reset);

    const changeList = (key, value, baseRevision) => ({ kind: 'list', key, value, baseRevision });
    const [added, rejected] = await Promise.all([
      store.apply([changeList(filmId, true, 0), changeList(oldId, true, 0)]),
      store.apply([changeList(filmId, false, 0)])
    ]);
    assert.deepEqual(added, rejected);
    assert.equal(added.list[filmId].value, true);
    await assert.rejects(store.apply([changeList(filmId, 'yes', added.list[filmId].revision)]), { status: 400 });
    assert.deepEqual(await store.snapshot(), added);

    const preview = path.join(directory, 'preview');
    await fs.mkdir(preview);
    await Promise.all([
      fs.writeFile(path.join(preview, 'CineVault-Mobile.html'), '<head></head><body></body>'),
      fs.writeFile(path.join(preview, 'mobile-library.js'), ''),
      fs.writeFile(path.join(preview, 'mobile-player-controls.js'), ''),
      fs.writeFile(path.join(preview, 'app-icon.png'), ''),
      fs.writeFile(path.join(directory, 'viewing-sync.js'), '/* client */')
    ]);
    mock.method(os, 'networkInterfaces', () => ({
      test: [{ family: 'IPv4', internal: false, address: '192.168.1.2' }]
    }));
    server = createMobileStreaming(async media => media, directory, 'ffmpeg', {
      loadKey: async () => pairingKey, libraryState: store
    });
    const { urls } = await server.start([
      { path: film, title: 'Movie' }, { path: show, title: 'Show', kind: 'tv', showKey: 'show-title' }
    ]);
    const origin = 'http://127.0.0.1:' + new URL(urls[0]).port;
    const endpoint = origin + '/library-state';
    assert.match(await (await fetch(origin)).text(), /viewing-sync\.js.*mobile-library\.js/);
    assert.equal(await (await fetch(origin + '/viewing-sync.js')).text(), '/* client */');
    assert.equal((await fetch(endpoint)).status, 401);
    const paired = await fetch(origin + '/connect', { method: 'POST', headers: { 'X-CineVault-Key': pairingKey } });
    const headers = { Cookie: paired.headers.get('set-cookie').split(';')[0] };
    const current = await (await fetch(endpoint, { headers })).json();
    assert.equal(current.list[filmId].value, true);
    assert.equal(current.list[oldId], undefined);
    assert.equal((await fetch(endpoint, { headers: { ...headers, Origin: 'http://example.org' } })).status, 403);
    const post = changes => fetch(endpoint, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ changes })
    });
    const malformed = await fetch(endpoint, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{'
    });
    assert.equal(malformed.status, 400);
    const oversized = await fetch(endpoint, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: ' '.repeat(256 * 1024 + 1)
    });
    assert.equal(oversized.status, 413);
    const ignored = await post([changeList(oldId, false, added.list[oldId].revision)]);
    assert.equal(ignored.status, 200);
    assert.deepEqual(await ignored.json(), current);
    const updated = await (await post([
      changeList(oldId, false, added.list[oldId].revision),
      changeList('show:show-title', true, 0)
    ])).json();
    assert.equal(updated.list['show:show-title'].value, true);
    const persisted = await createLibraryState(file).snapshot();
    assert.ok(persisted.list['show:show-title']);
    assert.equal(persisted.list[oldId].value, true);

    const invalidFile = path.join(directory, 'invalid.json');
    await fs.writeFile(invalidFile, '{"version":99}');
    await assert.rejects(createLibraryState(invalidFile).apply([changeList(filmId, true, 0)]));
    assert.equal(await fs.readFile(invalidFile, 'utf8'), '{"version":99}');
  } finally {
    await server?.stop();
    mock.restoreAll();
    await fs.rm(directory, { force: true, recursive: true });
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
