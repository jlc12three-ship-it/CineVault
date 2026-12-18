const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { createLibraryState } = require('../mobile-library-state');

const adult = { id: 'default', name: 'Original', kids: false };
const kids = { id: '66e7b64a-4bf2-4a82-bd90-78d94be65328', name: 'Kids', kids: true };
const file = 'D:/Films/Fixture.mp4';
const mediaId = 'a'.repeat(64);

async function check(directory) {
  const stores = new Map([adult, kids].map(({ id }) => [id, createLibraryState(path.join(directory, `${id}.json`))]));
  const scripts = await Promise.all(['viewing-sync.js', 'desktop-profiles.js', 'desktop-viewing-sync.js', 'index.html'].map(name => fs.readFile(name, 'utf8')));
  const markup = scripts.pop();
  const start = markup.indexOf('window.desktop?.onPlaybackProgress?.(progress=>{');
  const finish = markup.indexOf('\n});', start);
  assert.ok(start >= 0 && finish > start);
  scripts.push(markup.slice(start, finish + '\n});'.length));
  const initial = { [file]: { artwork: { poster_path: '/custom.jpg' }, fav: true, progress: { position: 35, duration: 300, updatedAt: 1 } } };
  const storage = new Map([['cv35', JSON.stringify(initial)], ['cvCollections', JSON.stringify({ Family: [file] })]]);
  const ui = [];
  let keyboard;
  let nativeProgress;
  const context = vm.createContext({
    window: { addEventListener() {}, scrollTo() {}, desktop: {
      profiles: async () => ({ defaultId: adult.id, profiles: [adult, kids] }),
      viewingState: (changes, id) => changes ? stores.get(id).apply(changes) : stores.get(id).snapshot(),
      viewingKeys: () => [[file, mediaId]],
      onPlaybackProgress: handler => { nativeProgress = handler; }
    } },
    document: { body: { classList: { toggle: (_name, enabled) => { keyboard = enabled; } } } },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    crypto: webcrypto,
    $: id => id === 'tvSearch' ? { value: 'Fixture' } : null,
    setInterval() {}, refreshWatchlist() {}, refreshContinueWatching() {}, updateStateUI() {}, tvEpisode: () => null,
    navigateLibrary: page => ui.push(page), collectionSectionsOpen: new Set(),
    films: [{ path: file }], saved: structuredClone(initial), householdFilmDetails: null, custom: { Family: [file] },
    kidsMode: false, page: 'Home', selected: null, cinemaLaunchPending: false
  });
  context.householdFilmDetails = context.saved;
  const viewer = vm.runInContext(scripts.join('\n') + '\ndesktopViewing', context);
  const builtInKids = vm.runInContext("displayViewer({ id: 'kids', name: 'Kids', kids: false, avatarId: 'moon-bunny' })", context);
  assert.equal(builtInKids.kids, true);
  assert.equal(builtInKids.avatarId, 'moon-bunny');
  assert.equal(vm.runInContext("viewerFilmKey('kids')", context), 'cv35:viewer:kids');
  await viewer.updateCatalogue();
  viewer.begin(file, undefined, adult.id);
  const onKids = vm.runInContext('switchDesktopViewer', context);
  onKids(kids, { close() {} });
  await viewer.updateCatalogue();
  assert.equal(keyboard, true);
  assert.equal(context.saved[file], undefined);
  assert.equal(context.custom.Family, undefined);
  assert.equal(context.householdFilmDetails[file].artwork.poster_path, '/custom.jpg');
  assert.deepEqual(ui, ['Home']);
  assert.deepEqual(JSON.parse(storage.get('cvDesktopViewer')), kids);

  nativeProgress({ path: file, profileId: adult.id, position: 65, duration: 300, final: true });
  assert.equal(context.saved[file], undefined, 'Late native playback must not alter the new profile');
  assert.equal(JSON.parse(storage.get('cv35'))[file].progress.position, 65);
  assert.equal((await stores.get(adult.id).snapshot()).progress[mediaId].value.position, 65);

  viewer.begin(file, undefined, kids.id);
  nativeProgress({ path: file, profileId: kids.id, position: 25, duration: 300, final: true });
  assert.equal(context.saved[file].progress.position, 25);
  assert.equal(JSON.parse(storage.get('cv35:viewer:' + kids.id))[file].progress.position, 25);
  assert.equal((await stores.get(kids.id).snapshot()).progress[mediaId].value.position, 25);

  onKids(adult, { close() {} });
  await viewer.updateCatalogue();
  assert.equal(keyboard, false);
  assert.equal(context.saved[file].progress.position, 65);
  assert.equal(context.saved[file].fav, true);
  assert.deepEqual(Array.from(context.custom.Family), [file]);

  const offline = vm.createContext({
    window: { desktop: { profiles: () => Promise.reject(Error('Not available')) } },
    localStorage: { getItem: key => key === 'cvDesktopViewer' ? JSON.stringify(kids) : null },
    document: { body: { classList: { toggle() {} } } },
    kidsMode: false
  });
  vm.runInContext(scripts[1] + '\napplyViewerKidsMode()', offline);
  assert.equal(offline.kidsMode, true, 'A remembered kids profile should keep the kids filter if its profiles cannot reload');
}

(async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cinevault-desktop-profiles-'));
  try {
    await check(directory);
    console.log('Desktop profiles preserve the legacy library and scope late native playback, progress, and collections.');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
