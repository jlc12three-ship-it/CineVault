const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { fingerprintPattern, fingerprintStamp } = require('../media-fingerprint');

(async () => {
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
  let assignedFolder;
  const desktop = {
    library: async () => ({ version: '0.24.2', folder: assignedFolder }),
    choose: async () => 'C:\\Films',
    scan: async () => [{ title: 'Test film' }],
    onUpdate: callback => { onUpdate = callback; },
    checkUpdate: () => calls.push('check'),
    downloadUpdate: () => calls.push('download'),
    installUpdate: () => calls.push('install')
  };
  const context = vm.createContext({
    window: { desktop }, document: { documentElement: { classList: { add() {} } }, querySelectorAll: () => [], body: { dataset: {}, classList: { toggle() {} } } },
    localStorage: { getItem: key => settings.get(key), setItem: (key, value) => settings.set(key, value) },
    $: element, films, token: 'test-key', dbGet: async () => undefined, dbPut: async () => calls.push('save'),
    scanMeta: () => calls.push('metadata'), scanDesktopLibrary: startup => calls.push(['startup scan', startup]), go: page => calls.push(page), notify: assert.fail, render() {}
  });
  vm.runInContext(fs.readFileSync('desktop-profiles.js', 'utf8') + '\n' + fs.readFileSync('desktop-ui.js', 'utf8'), context);
  let chooseViewer;
  context.initializeDesktopProfiles = () => new Promise(resolve => { chooseViewer = resolve; });
  desktop.startMobileStreaming = () => {};
  let streamingStarted = false;
  context.changeMobileStreaming = () => { streamingStarted = true; };
  const boot = vm.runInContext('startDesktop()', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(streamingStarted, true, 'The shared TV catalogue must start while the desktop picker is open');
  assert.ok(!element('firstRun').open, 'Library setup must wait for profile selection');
  onUpdate({ phase: 'available', current: '0.24.2', version: '0.24.3' });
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

  assignedFolder = 'C:\\Films';
  await vm.runInContext('startDesktop()', context);
  assert.deepEqual(calls.at(-1), ['startup scan', true]);

  onUpdate({ phase: 'open' });
  onUpdate({ phase: 'available', current: '0.24.2', version: '0.24.3' });
  assert.equal(element('updateClose').textContent, 'Later');
  assert.match(element('updateMessage').textContent, /0\.24\.3/);
  element('updateAction').onclick();
  onUpdate({ phase: 'downloading', version: '0.24.3', percent: 55 });
  assert.equal(element('updateProgress').value, 55);
  assert.equal(element('updateAction').hidden, true);
  onUpdate({ phase: 'ready', version: '0.24.3' });
  assert.equal(element('updateProgress').hidden, true);
  element('updateAction').onclick();
  assert.deepEqual(calls.slice(-3), ['check', 'download', 'install']);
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
  let handler, current = original, failureMode = '';
  vm.runInNewContext(source.slice(start, end), {
    path,
    ipcMain: { handle: (_channel, fn) => { handler = fn; } },
    verifiedLibraryScans: new Map(),
    fingerprintPattern, fingerprintStamp,
    mediaFingerprint: async () => undefined,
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
        return { size: 9, mtimeMs: 10 };
      }
    },
    libraryFilmPath: async value => value,
    probeFilmEvidence: () => assert.fail('An unchanged film should reuse its cached evidence')
  });
  const cached = [{ path: file, fileSignature: '9:10', localEvidence: { runtime: 80 } }];
  assert.equal((await handler(null, root, cached))[0].localEvidence.runtime, 80);
  for (const mode of ['disconnect', 'replacement']) {
    current = original;
    failureMode = mode;
    await assert.rejects(handler(null, root, cached), /changed or disconnected/);
  }
}
checkScanRoot().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
