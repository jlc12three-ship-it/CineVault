const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
const { mock } = require('node:test');
const vm = require('node:vm');
const { createLibraryState } = require('../mobile-library-state');
const { createMobileStreaming, mobileMediaId, mobileCatalogueIds } = require('../mobile-streaming');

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

async function checkDesktopRelocation(directory, pairingKey) {
  const store = createLibraryState(path.join(directory, 'desktop-state.json'));
  const original = path.join(directory, 'Film.mp4');
  const moved = path.join(directory, 'Renamed.mp4');
  const id = mobileMediaId(pairingKey, original);
  const newId = mobileMediaId(pairingKey, 'replacement:fixture');
  const viewingScripts = await Promise.all(['viewing-sync.js', 'desktop-profiles.js', 'desktop-viewing-sync.js'].map(file =>
    fs.readFile(path.join(__dirname, '..', file), 'utf8')));
  const context = {
    window: {
      addEventListener() {},
      desktop: {
        viewingState: changes => changes ? store.apply(changes) : store.snapshot(),
        viewingKeys: entries => [...mobileCatalogueIds(pairingKey, entries)]
      }
    },
    localStorage: { getItem: () => null, setItem() {} },
    films: [{ path: original }],
    saved: { [original]: { progress: { position: 80, duration: 600, updatedAt: 1 } } },
    crypto: webcrypto,
    setInterval() {},
    $: () => null,
    tvEpisode: () => null,
    refreshContinueWatching() {}, refreshWatchlist() {}, updateStateUI() {}
  };
  context.householdFilmDetails = context.saved;
  const viewer = vm.runInNewContext(viewingScripts.join('\n') + '\ndesktopViewing', context);
  await viewer.updateCatalogue();
  viewer.begin(original);
  const before = await store.snapshot();
  await store.apply([{ kind: 'progress', key: id, value: null, baseRevision: before.progress[id].revision, action: 'start-over' }]);
  context.films = [{ path: moved, viewingIdentity: original }, { path: original, viewingIdentity: 'replacement:fixture' }];
  context.saved = { [moved]: context.saved[original] };
  await viewer.updateCatalogue();
  viewer.progress(moved, { position: 105, duration: 600 }, { identity: original, final: true });
  assert.equal((await store.snapshot()).progress[id].value, null, 'a moved file must retain its existing session revision');
  viewer.progress(moved, { position: 120, duration: 600 }, { identity: original, fresh: true, final: true });
  const after = await store.snapshot();
  assert.equal(after.progress[id].value?.position, 120);
  assert.equal(after.progress[newId], undefined);
  assert.equal(context.saved[original], undefined);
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
    await checkDesktopRelocation(directory, pairingKey);
    const initial = await store.snapshot();
    assert.deepEqual(initial, { revision: 0, progress: {}, list: {}, watched: {} });
    const legacyFile = path.join(directory, 'legacy-viewing.json');
    await fs.writeFile(legacyFile, JSON.stringify({ version: 1, revision: 0, progress: {}, list: {} }));
    assert.deepEqual(await createLibraryState(legacyFile).snapshot(), initial);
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
      loadKey: async () => pairingKey, libraryState: store,
      search: () => [path.join(directory, 'Other drive', 'Renamed movie.mp4')]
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
    const initialResponse = await fetch(endpoint, { headers });
    const conditionalHeaders = { ...headers, 'If-None-Match': initialResponse.headers.get('ETag') };
    const current = await initialResponse.json();
    assert.equal(current.list[filmId].value, true);
    assert.equal(current.list[oldId], undefined);
    const unchanged = await fetch(endpoint, { headers: conditionalHeaders });
    assert.equal(unchanged.status, 304);
    assert.equal(await unchanged.text(), '');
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
      changeList('show:show-title', true, 0),
      { kind: 'watched', key: filmId, value: true, baseRevision: 0, action: 'watched-title' },
      { kind: 'watched', key: oldId, value: true, baseRevision: 0, action: 'hidden-title' }
    ])).json();
    assert.equal(updated.list['show:show-title'].value, true);
    assert.equal(updated.watched[filmId].value, true);
    assert.equal(updated.watched[oldId], undefined);
    const refreshed = await fetch(endpoint, { headers: conditionalHeaders });
    assert.equal(refreshed.status, 200);
    assert.deepEqual(await refreshed.json(), updated);
    const persisted = await createLibraryState(file).snapshot();
    assert.ok(persisted.list['show:show-title']);
    assert.equal(persisted.watched[filmId].value, true);
    assert.equal(persisted.watched[oldId], undefined);
    assert.equal(persisted.list[oldId].value, true);

    const renamed = path.join(directory, 'Other drive', 'Renamed movie.mp4');
    const relocated = { path: renamed, title: 'Renamed movie', viewingIdentity: film };
    const replacement = { path: film, title: 'Another movie' };
    await fs.mkdir(path.dirname(renamed));
    await fs.writeFile(renamed, 'same video at the new path');
    await fs.writeFile(film, 'a different video');
    const followedResponse = await post([progress(420, reset.progress[filmId].revision, 'after-reset')]);
    const followedHeaders = { ...headers, 'If-None-Match': followedResponse.headers.get('ETag') };
    const followed = await followedResponse.json();
    const identities = mobileCatalogueIds(pairingKey, [replacement, relocated]);
    const replacementId = identities.get(film);
    assert.equal(identities.get(renamed), filmId);
    assert.notEqual(replacementId, filmId);
    server.update([replacement, relocated]);
    const movedState = await fetch(endpoint, { headers: followedHeaders });
    assert.equal(movedState.status, 200);
    assert.equal((await movedState.json()).list['show:show-title'], undefined);
    const catalogue = await (await fetch(origin + '/catalogue', { headers })).json();
    assert.equal(catalogue.find(item => item.title === relocated.title).id, filmId);
    assert.equal(catalogue.find(item => item.title === replacement.title).id, replacementId);
    assert.ok(catalogue.every(item => !Object.hasOwn(item, 'viewingIdentity')));
    assert.equal(await (await fetch(`${origin}/stream/${filmId}`, { headers })).text(), 'same video at the new path');
    assert.equal(await (await fetch(`${origin}/stream/${replacementId}`, { headers })).text(), 'a different video');
    assert.deepEqual(await (await fetch(origin + '/search?q=renamed', { headers })).json(), { ids: [filmId] });
    const afterMove = await (await fetch(endpoint, { headers })).json();
    assert.deepEqual(afterMove.progress[filmId], followed.progress[filmId]);
    assert.equal(afterMove.progress[filmId].value.position, 420);
    assert.equal(afterMove.list[filmId].value, true);
    assert.equal(afterMove.progress[replacementId], undefined);
    assert.equal(afterMove.list[replacementId], undefined);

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
