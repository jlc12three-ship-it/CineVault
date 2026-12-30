const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { fingerprintPattern, fingerprintStamp, mediaFingerprint } = require('../media-fingerprint');
const otherViewerId = '7e068f02-e9bc-4fe9-8cb6-085854a98be4';

async function checkFiles() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cinevault-moves-'));
  try {
    const rootA = path.join(directory, 'original');
    const rootB = path.join(directory, 'new');
    await Promise.all([fs.mkdir(rootA), fs.mkdir(rootB)]);
    const from = path.join(rootA, 'Film.mp4');
    const to = path.join(rootB, 'Renamed.mp4');
    const media = Buffer.alloc(800 * 1024, 7);
    await fs.writeFile(from, media);
    const original = await fs.stat(from);
    const fingerprint = await mediaFingerprint(from, original);
    assert.match(fingerprint, fingerprintPattern);
    await fs.copyFile(from, to);
    await fs.utimes(to, new Date(), new Date('2026-03-08T06:00:00Z'));
    const copy = await fs.stat(to);
    assert.equal(await mediaFingerprint(to, copy), fingerprint);
    assert.notEqual(fingerprintStamp(copy), fingerprintStamp(original));

    const main = await fs.readFile('main.js', 'utf8');
    const source = main.slice(main.indexOf('async function stillScanned'), main.indexOf('const { createMobileStreaming'));
    const roots = [rootA, rootB].map(path => ({ path, kind: 'movie' }));
    const scans = new Map(await Promise.all(roots.map(async root => [root.path, {
      rootSnapshot: roots, original: await fs.stat(root.path)
    }])));
    let verify;
    vm.runInNewContext(source, {
      libraryRoots: roots, verifiedLibraryScans: scans, fs, fingerprintStamp,
      rootForFile: file => roots.find(root => file.startsWith(root.path + path.sep)),
      filmExtension: /\.mp4$/,
      ipcMain: { handle: (_channel, handler) => { verify = handler; } },
      libraryFilmPath: file => fs.realpath(file),
      verifyMobileSender: event => { assert.equal(event.sender, 'desktop'); }
    });
    async function verifyMove(options, expected) {
      const result = await verify({ sender: 'desktop' }, [{ from, to, stamp: fingerprintStamp(copy), ...options }]);
      assert.equal(result[0], expected);
    }
    await verifyMove({}, false); // A live original and a copy remain separate.
    await fs.unlink(from);
    await verifyMove({}, true);
    media.write('different edition', 3);
    await fs.writeFile(from, media);
    const replacement = await fs.stat(from);
    const replacementStamp = fingerprintStamp(replacement);
    assert.notEqual(await mediaFingerprint(from, replacement), fingerprint);
    await verifyMove({ replacementStamp }, true);
    await fs.appendFile(from, 'still copying');
    await verifyMove({ replacementStamp }, false);
    assert.equal(await mediaFingerprint(from, replacement), undefined);
    await fs.unlink(from);
    await fs.rename(rootA, rootA + '-offline');
    await verifyMove({}, false);
    await fs.rename(rootA + '-offline', rootA);
    await fs.appendFile(to, 'changed after scan');
    await verifyMove({}, false);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

function driveRenderer(source, found, { rootsOffline = false, interrupt = false } = {}) {
  const roots = [{ path: 'D:/Films', kind: 'movie' }, { path: 'E:/Library', kind: 'movie' }];
  const store = new Map();
  const originalPath = source.path;
  const moves = [];
  const saved = { [originalPath]: { fav: true, watched: true, artwork: { poster_path: '/custom.jpg' }, progress: { position: 233 } } };
  const local = new Map([
    ['cv35:viewer:' + otherViewerId, JSON.stringify({ [originalPath]: { progress: { position: 456 } } })],
    ['cvCollections:viewer:' + otherViewerId, JSON.stringify({ 'This weekend': [originalPath] })]
  ]);
  let preventSave = interrupt;
  return vm.createContext({
    films: [source], restoringLibrary: false, desktopScanActive: false, driveAvailable: null, driveChanges: null,
    offlineLibraryRoots: new Set(), running: false, hasMetadataConnection: () => false, crypto: { randomUUID: () => 'fixture-id' },
    assignedLibraryRoots: () => roots,
    desktopScanStatus() {}, refreshDriveStatus() {}, showDriveChanges() {}, render() {},
    scheduleTVArtwork() {}, scheduleIntel() {}, tvSeries() {}, tvEpisode: () => null,
    scheduleMobileLibraryRefresh() {}, invalidateSearchIndex() {}, desktopViewing: { updateCatalogue() {} },
    saved, householdFilmDetails: saved,
    meta: { [originalPath]: { id: 91 } }, queue: { [originalPath]: [{ id: 83 }] }, custom: { Favorites: [originalPath] },
    window: { desktop: {
      scan: async root => {
        if (rootsOffline && root === roots[0].path) throw Error('Offline');
        return found.filter(film => film.libraryRoot === root);
      },
      validateDriveMoves: async checks => {
        moves.push(...checks);
        return checks.map(() => true);
      }
    } },
    moves,
    dbGet: async key => store.get(key),
    dbPut: async (key, value) => store.set(key, value),
    db: async () => ({
      close() {}, transaction() {
        const pending = new Map();
        const transaction = { objectStore: () => ({ put: (value, key) => pending.set(key, value) }) };
        queueMicrotask(() => {
          for (const [key, value] of pending) store.set(key, value);
          transaction.oncomplete();
        });
        return transaction;
      }
    }),
    localStorage: { get length() { return local.size; }, key: i => [...local.keys()][i], getItem: key => local.get(key) ?? null, setItem(key, value) {
      if (key === 'cv35meta' && preventSave) {
        preventSave = false;
        throw Error('Interrupted while moving the match');
      }
      local.set(key, value);
    } }
  });
}

async function checkCatalogue() {
  const html = await fs.readFile('index.html', 'utf8');
  const profileSource = await fs.readFile('desktop-profiles.js', 'utf8');
  const source = html.slice(html.indexOf('async function scanDesktopLibrary'), html.indexOf('function showDriveChanges'));
  const original = {
    path: 'D:/Films/Title.mp4', libraryRoot: 'D:/Films', libraryKind: 'movie',
    fileSignature: '85202:10', contentFingerprint: `media-v1:${'a'.repeat(64)}`, fingerprintStamp: 'original'
  };
  const moved = { ...original, path: 'E:/Library/Renamed.mp4', libraryRoot: 'E:/Library', fileSignature: '85202:20', fingerprintStamp: 'moved' };
  const replacement = { ...original, fileSignature: '85202:30', contentFingerprint: `media-v1:${'b'.repeat(64)}`, fingerprintStamp: 'replacement' };
  async function scan(films, settings, prior = original) {
    const context = driveRenderer(prior, films, settings);
    await vm.runInContext(profileSource + '\n' + source + '\nscanDesktopLibrary()', context);
    return context;
  }
  const context = await scan([moved, replacement]);
  assert.equal(context.moves[0].replacementStamp, 'replacement');
  assert.equal(context.films.length, 2);
  assert.equal(context.films[0].viewingIdentity, original.path);
  assert.equal(context.films[1].viewingIdentity, 'replacement:fixture-id');
  assert.equal(context.meta[moved.path].id, 91);
  assert.equal(context.queue[moved.path][0].id, 83);
  assert.equal(context.saved[moved.path].artwork.poster_path, '/custom.jpg');
  assert.equal(context.saved[moved.path].progress.position, 233);
  assert.equal(context.saved[moved.path].fav, true);
  assert.equal(context.saved[moved.path].watched, true);
  assert.equal(context.saved[original.path], undefined);
  assert.equal(context.custom.Favorites[0], moved.path);
  assert.equal(JSON.parse(context.localStorage.getItem('cv35:viewer:' + otherViewerId))[moved.path].progress.position, 456);
  assert.deepEqual(JSON.parse(context.localStorage.getItem('cvCollections:viewer:' + otherViewerId)), { 'This weekend': [moved.path] });
  assert.equal(context.driveChanges, null);
  assert.equal(await context.dbGet('pendingDriveMoves'), null);
  assert.equal((await vm.runInContext('protectRelocatedViewingIdentities([films[1]])', context))[0].viewingIdentity,
    'replacement:fixture-id');
  const readded = await vm.runInContext(`protectRelocatedViewingIdentities([{path:${JSON.stringify(original.path)}}])`, context);
  assert.equal(readded[0].viewingIdentity, 'replacement:fixture-id');

  const duplicate = { ...moved, path: 'E:/Library/Identical.mp4' };
  for (const result of [await scan([moved, duplicate]), await scan([moved], { rootsOffline: true }),
    await scan([{ ...moved, contentFingerprint: replacement.contentFingerprint, fileSignature: original.fileSignature }])]) {
    assert.equal(result.moves.length, 0);
    assert.equal(result.films[0].path, original.path);
    assert.equal(result.meta[original.path].id, 91);
  }
  const legacy = { ...original, contentFingerprint: undefined };
  const review = await scan([{ ...moved, fileSignature: original.fileSignature }], {}, legacy);
  assert.equal(review.moves.length, 0);
  assert.equal(vm.runInContext('driveMoveCandidates(driveChanges.added,driveChanges.missing).length', review), 1);

  const partialRead = await scan([{ ...original, evidenceRetryAfter: 1000 }]);
  assert.equal(partialRead.moves.length, 0);
  assert.equal((await partialRead.dbGet('films'))[0].evidenceRetryAfter, 1000);

  const interrupted = await scan([moved], { interrupt: true });
  assert.equal(interrupted.saved[moved.path].fav, true);
  assert.equal(interrupted.meta[original.path].id, 91);
  assert.equal((await interrupted.dbGet('pendingDriveMoves')).length, 1);
  assert.equal(await vm.runInContext('recoverDriveMoveState()', interrupted), true);
  assert.equal(interrupted.meta[moved.path].id, 91);
  assert.equal(interrupted.custom.Favorites[0], moved.path);
  assert.equal(await interrupted.dbGet('pendingDriveMoves'), null);
}

Promise.all([checkFiles(), checkCatalogue()]).then(() => {
  console.log('Drive relocation preserves matches, artwork, progress and collections while separating different and duplicate files.');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
