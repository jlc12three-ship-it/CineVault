const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createMobileTranscode } = require('../mobile-transcode');
const { createSceneSearch } = require('../scene-search');

const dialogue = `\uFEFFWEBVTT

NOTE this is a secret passage

00:00.125 --> 00:01.875 align:start
Passage is the secret.

cue-2
00:04.050 --> 00:05.250
Use the <i>sécret</i> passage &amp; take the stairs.

00:08.000 --> 00:09.000
The secret

00:09.150 --> 00:10.000
passage is below us.

00:12.000 --> 00:13.000
The secret

00:17.000 --> 00:18.000
passage runs beneath the bridge.

00:20.000 --> 00:22.000
秘密の通路だ。
`.replace(/\n/g, '\r\n');

async function checkMatching() {
  let reads = 0;
  const search = createSceneSearch({
    async tracks(file) {
      if (file === '/missing') throw Error('Moved file');
      return { subtitles: [
        { id: 'es', language: 'es', default: true },
        { id: 'forced', language: 'en', default: true, forced: true },
        { id: 'en', language: 'en-gb' }
      ] };
    },
    async subtitle(_, id) {
      reads++;
      if (id === 'es') return 'WEBVTT\n\n00:04.000 --> 00:05.000\nPasaje secreto.\n';
      assert.equal(id, 'en');
      return dialogue;
    }
  });
  const entries = [{ id: 'gone', file: '/missing' }, { id: 'a', file: '/media' }, { id: 'alias', file: '/media' }];
  const result = await search(entries, 'SECRET, passage');
  assert.deepEqual(result, {
    matches: [
      { id: 'a', time: 4.05, end: 5.25, text: 'Use the sécret passage & take the stairs.', language: 'en-gb' },
      { id: 'a', time: 8, end: 10, text: 'The secret passage is below us.', language: 'en-gb' },
      { id: 'a', time: 0.125, end: 1.875, text: 'Passage is the secret.', language: 'en-gb' }
    ],
    examined: 1, unavailable: 1, omitted: 0, limited: false
  });
  assert.equal(reads, 1);
  assert.equal((await search(entries, 'is a secret passage')).matches.length, 0);
  assert.equal((await search(entries, 'the secret passage runs beneath the bridge')).matches.length, 0);
  assert.equal((await search(entries, 'pass')).matches.length, 0);
  assert.equal((await search(entries, '秘密の通路')).matches[0].time, 20);
  const translated = await search(entries, 'pasaje secreto', { language: 'es-MX' });
  assert.equal(translated.matches[0].language, 'es');
}

async function checkBounds() {
  const files = [];
  const repeated = 'WEBVTT\n\n' + Array.from({ length: 8 }, (_, index) =>
    `00:0${index}.000 --> 00:0${index + 1}.000\nHandle with care.`).join('\n\n');
  let resume;
  const pending = new Promise(resolve => { resume = resolve; });
  const search = createSceneSearch({
    async tracks(file) {
      files.push(file);
      await pending;
      return { subtitles: [{ id: 'sub' }] };
    },
    async subtitle() { return repeated; }
  });
  const entries = Array.from({ length: 10 }, (_, index) => ({ file: `/c${index}`, id: String(index) }));
  const abort = new AbortController();
  const first = search(entries, 'Handle with care');
  const second = search(entries, 'Handle with care', { signal: abort.signal });
  try {
    await assert.rejects(search(entries, 'Handle with care'), { status: 429 });
    abort.abort();
  } finally {
    resume();
  }
  await assert.rejects(second, { name: 'AbortError' });
  const result = await first;
  assert.equal(result.examined, 8);
  assert.equal(result.omitted, 2);
  assert.equal(result.limited, true);
  assert.equal(result.matches.length, 40);
  assert.deepEqual([...new Set(files)], entries.slice(0, 8).map(entry => entry.file));
  const another = await search(entries.slice(0, 1), 'Handle with care');
  assert.equal(another.matches.length, 5);
  assert.equal(another.limited, true);
}

async function checkTranscode() {
  const executable = process.argv[2] ? path.resolve(process.argv[2]) : 'ffmpeg';
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cinevault-scenes-'));
  const file = path.join(directory, 'Permitted.mkv');
  const blocked = path.join(directory, 'Blocked.mkv');
  const embedded = path.join(directory, 'input.srt');
  const sidecar = path.join(directory, 'Permitted.es.srt');
  const reader = createMobileTranscode(executable, async requested => {
    if (requested !== file) throw Error('Outside the approved library');
    return requested;
  });
  try {
    await fs.writeFile(embedded, '1\n00:00:00,125 --> 00:00:00,875\nEmbedded routes are visible.\n');
    await fs.writeFile(sidecar, '1\n00:00:00,125 --> 00:00:00,875\nToma el pasaje secreto.\n');
    execFileSync(executable, [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=size=32x32:d=1', '-i', embedded,
      '-c:v', 'mpeg4', '-c:s', 'srt', '-metadata:s:s:0', 'language=eng', file
    ]);
    await fs.copyFile(file, blocked);
    const search = createSceneSearch(reader);
    const entries = [{ id: 'a', file }, { id: 'denied', file: blocked }];
    const english = await search(entries, 'Embedded routes');
    assert.deepEqual(english.matches.map(({ id, time, end, text }) => ({ id, time, end, text })), [
      { id: 'a', time: 0.125, end: 0.875, text: 'Embedded routes are visible.' }
    ]);
    assert.equal(english.unavailable, 1);
    const spanish = await search(entries, 'pasaje secreto', { language: 'es' });
    assert.equal(spanish.matches[0].text, 'Toma el pasaje secreto.');
    await fs.writeFile(sidecar, '1\n00:00:00,250 --> 00:00:00,875\nEl pasaje secreto está aquí.\n');
    const updated = await search(entries, 'pasaje secreto', { language: 'es' });
    assert.equal(updated.matches[0].time, 0.25);
    const french = path.join(directory, 'Permitted.fr.srt');
    await fs.writeFile(french, '1\n00:00:00,125 --> 00:00:00,875\nOn prend ce passage.\n');
    assert.equal((await reader.tracks(file)).subtitles.some(track => track.language === 'fr'), true);
    await fs.unlink(french);
    assert.equal((await reader.tracks(file)).subtitles.some(track => track.language === 'fr'), false);
    assert.equal(updated.matches[0].text, 'El pasaje secreto está aquí.');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function check() {
  await checkMatching();
  await checkBounds();
  await checkTranscode();
  console.log('Dialogue search checks passed.');
}

check().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
