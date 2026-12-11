const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

(async () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const source = html.match(/^async function watchFilm\(i\).*$/m)?.[0];
  assert.ok(source, 'Watch film action was not found');
  const file = 'C:\\Films\\Test Film.mkv';
  const played = [];
  const errors = [];
  const context = {
    window: { desktop: { play: async path => played.push(path) } },
    films: [{ path: file }], notify: message => errors.push(message)
  };
  await vm.runInNewContext(source + '\nwatchFilm(0)', context);
  assert.deepEqual(played, [file]);
  assert.deepEqual(errors, []);

  context.window.desktop.play = async () => { throw new Error('Film is outside the selected library.'); };
  await vm.runInNewContext(source + '\nwatchFilm(0)', context);
  assert.deepEqual(errors, ['Film is outside the selected library.']);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
