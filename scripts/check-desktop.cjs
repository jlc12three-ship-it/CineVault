const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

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
    library: async () => ({ version: '0.24.2', tmdbCredential: 'test-key', folder: assignedFolder }),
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
    $: element, films, token: '', dbGet: async () => undefined, dbPut: async () => calls.push('save'),
    scanMeta: () => calls.push('metadata'), scanDesktopLibrary: startup => calls.push(['startup scan', startup]), go: page => calls.push(page), notify: assert.fail, render() {}
  });
  await vm.runInContext(fs.readFileSync('desktop-ui.js', 'utf8') + '\nstartDesktop()', context);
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
