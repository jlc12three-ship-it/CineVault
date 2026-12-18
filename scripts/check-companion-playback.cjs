const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setImmediate: flush } = require('node:timers/promises');
const vm = require('node:vm');

const client = fs.readFileSync(path.join(__dirname, '../preview/mobile-player-controls.js'), 'utf8');
const direct = () => Response.json({ mode: 'direct' });
const hls = (token, mode = 'remux') => Response.json({ token, mode });

class Video extends EventTarget {
  currentTime = 0;
  paused = true;
  played = 0;
  play() { this.paused = false; this.played++; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() { this.currentTime = 0; this.error = null; }
  removeAttribute() { this.src = ''; }
  canPlayType() { return 'maybe'; }
  fail(code) { this.error = { code }; this.onerror(); }
}

function fixture(respond, startAt = 0) {
  const window = new EventTarget();
  const video = new Video();
  const session = { item: { id: 'film' }, wantsPlayback: true, resume: startAt, waitForSeek: startAt > 0 };
  const requests = [];
  const stopped = [];
  const states = [];
  const modes = [];
  const timers = new Map();
  let timer = 0;
  let closed = false;
  const create = vm.runInNewContext(client + '\ncreateMobilePlaybackSource', {
    AbortController, window, navigator: { onLine: true },
    fetch(url, options) {
      requests.push([url, options.headers]);
      return respond(url, options);
    },
    setTimeout(callback, delay) {
      timers.set(++timer, { callback, delay });
      return timer;
    },
    clearTimeout(id) { timers.delete(id); }
  });
  const source = create(video, session, {
    current: () => !closed,
    status: (message, retry = false) => states.push({ message, retry }),
    mode: mode => modes.push(mode),
    loadHls: () => { throw Error('Native HLS should be used'); },
    stopStream: token => { if (token) stopped.push(token); }
  });
  return {
    source, video, session, requests, states, modes, stopped,
    async retryAfter(delay) {
      const task = [...timers].find(([, entry]) => entry.delay === delay);
      assert.ok(task, 'Expected reconnect after ' + delay + ' ms');
      timers.delete(task[0]);
      task[1].callback();
      await flush();
    },
    close() {
      closed = true;
      source.stop();
      window.dispatchEvent(new Event('online'));
      assert.equal(timers.size, 0);
    }
  };
}

(async () => {
  let online = true;
  const directTest = fixture(() => {
    if (!online) throw new TypeError('Disconnected');
    return direct();
  }, 25.5);
  await directTest.source.start();
  assert.equal(directTest.source.canRestore(), true);
  assert.equal(directTest.video.src, '/stream/film');
  assert.equal(directTest.video.played, 0, 'Resume waits for the target timestamp');
  directTest.session.resume = 0;
  directTest.session.waitForSeek = false;
  directTest.video.currentTime = 51.25;
  directTest.video.dispatchEvent(new Event('timeupdate'));
  // A browser may lose currentTime as it signals a failed media request.
  directTest.video.currentTime = 0;
  online = false;
  directTest.video.fail(2);
  assert.equal(directTest.source.canRestore(), false, 'Unloading the failed source cannot trigger a resume seek');
  for (const delay of [700, 1600, 3200]) await directTest.retryAfter(delay);
  assert.equal(directTest.states.at(-1).retry, true);
  assert.equal(directTest.session.resume, 51.25);
  online = true;
  await directTest.source.retry();
  assert.equal(directTest.source.canRestore(), true);
  assert.equal(directTest.video.src, '/stream/film');
  assert.equal(directTest.video.played, 0, 'Retry keeps the seek pending instead of playing from the start');
  assert.equal(directTest.session.resume, 51.25);
  assert.ok(directTest.requests.every(([, headers]) => headers['X-CineVault-Playback'] === 'direct'));
  directTest.close();

  let expired = false;
  const streamTest = fixture((url, options) => {
    if (url.startsWith('/convert/')) {
      if (options.headers['X-CineVault-Playback'] === 'compatibility') return hls('convert', 'transcode');
      return hls(expired ? 'replacement' : 'original');
    }
    return new Response(null, { status: expired && url.includes('/original/') ? 404 : 204 });
  });
  streamTest.session.audioId = 3;
  await streamTest.source.start();
  assert.equal(streamTest.video.src, '/hls/original/index.m3u8');
  streamTest.video.currentTime = 33;
  streamTest.video.fail(2);
  await streamTest.retryAfter(700);
  assert.equal(streamTest.session.resume, 33);
  assert.equal(streamTest.video.src, '/hls/original/index.m3u8');
  assert.equal(streamTest.requests.filter(([url]) => url.startsWith('/convert/')).length, 1);
  assert.deepEqual(streamTest.stopped, [], 'Reconnect reuses the prepared stream');
  expired = true;
  streamTest.video.fail(2);
  await streamTest.retryAfter(1600);
  assert.equal(streamTest.video.src, '/hls/replacement/index.m3u8');
  assert.deepEqual(streamTest.stopped, ['original']);
  await streamTest.source.retry(true);
  assert.equal(streamTest.video.src, '/hls/convert/index.m3u8');
  assert.equal(streamTest.session.resume, 33);
  assert.deepEqual(streamTest.modes, ['remux', 'remux', 'remux', 'remux', 'transcode']);
  assert.ok(streamTest.requests.filter(([url]) => url.startsWith('/convert/'))
    .every(([, headers]) => headers['X-CineVault-Audio'] === '3'));
  streamTest.close();
  assert.deepEqual(streamTest.stopped, ['original', 'replacement', 'convert']);

  const busy = fixture(() => new Response(null, { status: 503 }));
  await busy.source.start();
  assert.match(busy.states.at(-1).message, /two devices/);
  assert.equal(busy.states.at(-1).retry, true);
  busy.close();
  console.log('Companion playback recovery checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
