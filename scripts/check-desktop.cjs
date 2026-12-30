const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { fingerprintPattern, fingerprintStamp } = require('../media-fingerprint');
const { requestMetadata } = require('../metadata-gateway');

(async () => {
  const metadataRequests = [];
  const fakeFetch = async (url, options) => {
    metadataRequests.push({ url: new URL(url), options });
    return Response.json({ results: [{ id: 210, title: 'Metadata fixture' }] });
  };
  assert.deepEqual(await requestMetadata(fakeFetch, 'search/movie', { query: 'A Film & A Name', year: 2020 }),
    { status: 200, data: { results: [{ id: 210, title: 'Metadata fixture' }] } });
  assert.equal(metadataRequests[0].url.pathname, '/v1/tmdb/search/movie');
  assert.equal(metadataRequests[0].url.searchParams.get('query'), 'A Film & A Name');
  assert.equal(metadataRequests[0].options.headers.Authorization, undefined);
  assert.equal(metadataRequests[0].options.redirect, 'error');
  await assert.rejects(requestMetadata(fakeFetch, 'https://example.com/', {}), /Invalid metadata request/);
  await assert.rejects(requestMetadata(fakeFetch, 'configuration', { api_key: 'fake' }), /Invalid metadata parameters/);
  assert.equal(metadataRequests.length, 1);

  const markup = fs.readFileSync('index.html', 'utf8');
  const startMetadata = markup.indexOf('function hasMetadataConnection()');
  const endMetadata = markup.indexOf('function saveQueue()', startMetadata);
  assert.ok(startMetadata >= 0 && endMetadata > startMetadata);
  const renderer = vm.createContext({
    window: { desktop: { metadata: (endpoint, params) => requestMetadata(fakeFetch, endpoint, params) } },
    token: '', URL, AbortSignal, fetch: fakeFetch
  });
  vm.runInContext(markup.slice(startMetadata, endMetadata), renderer);
  assert.equal(vm.runInContext('hasMetadataConnection()', renderer), true, 'A new install has an automatic connection');
  await vm.runInContext("api('configuration')", renderer);
  assert.equal(metadataRequests.at(-1).url.pathname, '/v1/tmdb/configuration');
  renderer.token = 'personal-test-credential';
  await vm.runInContext("api('configuration')", renderer);
  assert.equal(metadataRequests.at(-1).url.origin, 'https://api.themoviedb.org');
  assert.equal(metadataRequests.at(-1).options.headers.Authorization, 'Bearer personal-test-credential');

  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      showModal() { this.open = true; },
      close() { this.open = false; },
      addEventListener() {}
    });
    return elements.get(id);
  };
  const settings = new Map();
  const films = [];
  const calls = [];
  let onUpdate;
  let readCatalogue = false;
  let finishLibraryLookup;
  const desktop = {
    library: () => new Promise(resolve => { finishLibraryLookup = resolve; }),
    choose: async () => 'C:\\Films',
    scan: async () => [{ title: 'Test film' }],
    metadata: (endpoint, params) => requestMetadata(fakeFetch, endpoint, params),
    onUpdate: callback => { onUpdate = callback; },
    checkUpdate: () => calls.push('check'),
    installUpdate: () => calls.push('install')
  };
  const context = vm.createContext({
    window: { desktop }, document: { documentElement: { classList: { add() {} } }, querySelectorAll: () => [], body: { dataset: {}, classList: { toggle() {} } } },
    localStorage: { getItem: key => settings.get(key), setItem: (key, value) => settings.set(key, value) },
    $: element, films, hasMetadataConnection: () => Boolean(desktop.metadata), dbGet: async () => { readCatalogue = true; }, dbPut: async () => calls.push('save'),
    scanMeta: () => calls.push('metadata'), scanDesktopLibrary: startup => calls.push(['startup scan', startup]), go: page => calls.push(page), notify: assert.fail, render() {}
  });
  vm.runInContext(fs.readFileSync('desktop-profiles.js', 'utf8') + '\n' + fs.readFileSync('desktop-ui.js', 'utf8'), context);
  let chooseViewer;
  context.initializeDesktopProfiles = () => new Promise(resolve => { chooseViewer = resolve; });
  desktop.startMobileStreaming = () => {};
  let streamingStarted = false;
  context.changeMobileStreaming = () => { streamingStarted = true; };
  const boot = vm.runInContext('startDesktop()', context);
  assert.equal(readCatalogue, true, 'The cached catalogue should load alongside the library settings');
  finishLibraryLookup({ version: '0.24.2' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(streamingStarted, true, 'The shared TV catalogue must start while the desktop picker is open');
  assert.ok(!element('firstRun').open, 'Library setup must wait for profile selection');
  onUpdate({ phase: 'ready', current: '0.24.2', version: '0.24.3' });
  assert.ok(!element('updateDialog').open, 'A background update must not cover the startup picker');
  chooseViewer();
  await boot;
  assert.equal(element('updateDialog').open, true);
  element('updateDialog').close();
  delete desktop.startMobileStreaming;
  context.initializeDesktopProfiles = async () => {};
  assert.equal(element('firstRun').open, true);
  assert.equal(element('appVersion').textContent, 'Desktop 0.24.2');
  assert.equal(element('setupScan').disabled, true);
  element('setupTheme').value = 'light';
  element('setupTheme').onchange();
  assert.equal(settings.get('cvTheme'), 'light');
  for (const theme of ['midnight-blue', 'forest', 'burgundy']) {
    element('setupTheme').value = theme;
    element('setupTheme').onchange();
    assert.equal(settings.get('cvTheme'), theme);
    assert.equal(context.document.body.dataset.theme, theme);
  }
  element('setupTheme').value = 'dark';
  element('setupTheme').onchange();
  assert.equal(context.document.body.dataset.theme, undefined);
  await element('setupChoose').onclick();
  await element('setupForm').onsubmit({ preventDefault() {} });
  assert.equal(element('firstRun').open, false);
  assert.equal(films.length, 1);
  assert.deepEqual(calls, ['save', 'Home', 'metadata']);

  desktop.library = async () => ({ version: '0.24.2', folder: 'C:\\Films' });
  await vm.runInContext('startDesktop()', context);
  assert.deepEqual(calls.at(-1), ['startup scan', true]);

  onUpdate({ phase: 'open' });
  onUpdate({ phase: 'downloading', version: '0.24.3', percent: 55 });
  assert.equal(element('updateProgress').value, 55);
  assert.equal(element('updateAction').hidden, true);
  onUpdate({ phase: 'ready', version: '0.24.3' });
  assert.equal(element('updateClose').textContent, 'Later');
  assert.match(element('updateMessage').textContent, /0\.24\.3/);
  assert.equal(element('updateProgress').hidden, true);
  element('updateAction').onclick();
  assert.deepEqual(calls.slice(-2), ['check', 'install']);
  onUpdate({ phase: 'current', current: '0.24.3' });
  assert.match(element('updateMessage').textContent, /up to date/);
  onUpdate({ phase: 'error', detail: 'Update failed' });
  assert.equal(element('updateAction').textContent, 'Try again');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});


async function checkScanRoot() {
  const path = require('node:path').win32;
  const source = fs.readFileSync('main.js', 'utf8');
  const start = source.indexOf("ipcMain.handle('scan',");
  const end = source.indexOf('async function libraryFilmPath', start);
  assert.ok(start >= 0 && end > start, 'Scan handler was not found');
  const root = 'D:\\Films';
  const file = path.join(root, 'Fixture.mp4');
  const original = { dev: 1, ino: 7, isDirectory: () => true };
  const fingerprint = 'media-v1:' + 'a'.repeat(64);
  let handler, current = original, failureMode = '';
  let fileStat = { dev: 1, ino: 8, size: 9, mtimeMs: 10, ctimeMs: 11, isFile: () => true };
  let now = 1000;
  let pathReads = 0, fingerprintReads = 0, evidenceReads = 0;
  let evidence = { runtime: 105 };
  let changeDuringProbe = false;
  vm.runInNewContext(source.slice(start, end), {
    path,
    Date: { now: () => now },
    ipcMain: { handle: (_channel, fn) => { handler = fn; } },
    verifiedLibraryScans: new Map(),
    fingerprintPattern, fingerprintStamp,
    mediaFingerprint: async () => { fingerprintReads++; return fingerprint; },
    libraryRoots: [{ path: root, kind: 'movie' }],
    configuredRoot: value => value === root ? { path: root, kind: 'movie' } : undefined,
    filmExtension: /\.mp4$/,
    fs: {
      realpath: async value => value,
      readdir: async () => [{ name: 'Fixture.mp4', isDirectory: () => false, isFile: () => true }],
      stat: async value => {
        if (value === root) {
          if (!current) throw Error('Drive offline');
          return current;
        }
        if (failureMode === 'disconnect') current = null;
        if (failureMode === 'replacement') current = { ...original, dev: 2 };
        return fileStat;
      }
    },
    libraryFilmPath: async value => { pathReads++; return value; },
    probeFilmEvidence: async () => {
      evidenceReads++;
      if (evidence instanceof Error) throw evidence;
      if (changeDuringProbe) fileStat = { ...fileStat, ctimeMs: fileStat.ctimeMs + 1 };
      return evidence;
    }
  });
  const scan = cached => handler(null, root, cached);
  const cached = [{ path: file, fileSignature: '9:10', fingerprintStamp: fingerprintStamp(fileStat),
    contentFingerprint: fingerprint, localEvidence: { runtime: 80, tagYear: '1980' } }];
  assert.equal((await scan(cached))[0].localEvidence.runtime, 80);
  assert.deepEqual([pathReads, fingerprintReads, evidenceReads], [0, 0, 0]);
  fileStat = { ...fileStat, ino: 9 };
  let found = await scan(cached);
  assert.equal(found[0].fileSignature, '9:10');
  assert.equal(found[0].localEvidence.runtime, 105);
  assert.equal(found[0].localEvidence.tagYear, undefined);
  assert.deepEqual([pathReads, fingerprintReads, evidenceReads], [1, 1, 1]);
  fileStat = { ...fileStat, ctimeMs: 12 };
  evidence = { title: 'Partial tags' };
  found = await scan(found);
  const retryAfter = found[0].evidenceRetryAfter;
  assert.equal(retryAfter, now + 15 * 60 * 1000);
  assert.equal((await scan(found))[0].evidenceRetryAfter, retryAfter);
  assert.deepEqual([pathReads, fingerprintReads, evidenceReads], [2, 2, 2]);
  now = retryAfter;
  evidence = new Error('Probe unavailable');
  found = await scan(found);
  assert.equal(found[0].localEvidence.title, 'Partial tags');
  assert.ok(found[0].evidenceRetryAfter > retryAfter);
  assert.deepEqual([pathReads, fingerprintReads, evidenceReads], [3, 2, 3]);
  fileStat = { ...fileStat, ctimeMs: 13 };
  evidence = { runtime: 115 };
  found = await scan(found);
  assert.equal(found[0].evidenceRetryAfter, undefined);
  assert.equal(found[0].localEvidence.runtime, 115);
  assert.deepEqual([pathReads, fingerprintReads, evidenceReads], [4, 3, 4]);
  changeDuringProbe = true;
  const [unstable] = await scan([]);
  assert.equal(unstable.localEvidence, undefined);
  assert.equal(unstable.contentFingerprint, undefined);
  assert.equal(unstable.evidenceRetryAfter, undefined);
  changeDuringProbe = false;
  for (const mode of ['disconnect', 'replacement']) {
    current = original;
    failureMode = mode;
    await assert.rejects(scan(found), /changed or disconnected/);
  }
}
checkScanRoot().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
