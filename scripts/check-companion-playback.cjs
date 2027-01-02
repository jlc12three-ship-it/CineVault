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
  seekable = { length: 1, start: () => 0, end: () => 100 };
  duration = 100;
  readyState = 4;
  play() { this.paused = false; this.played++; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() { this.currentTime = 0; this.error = null; }
  removeAttribute() { this.src = ''; }
  canPlayType(mime) { return mime.includes('vp8') ? 'probably' : 'maybe'; }
  fail(code) { this.error = { code }; this.onerror(); }
}

function fixture(respond, startAt = 0, television = false) {
  const window = new EventTarget();
  const navigator = { onLine: true };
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
    AbortController, window, navigator,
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
    television,
    status: (message, retry = false) => states.push({ message, retry }),
    mode: mode => modes.push(mode),
    loadHls: () => { throw Error('Native HLS should be used'); },
    stopStream: token => { if (token) stopped.push(token); }
  });
  return {
    source, video, session, requests, states, modes, stopped,
    async network(connected) {
      navigator.onLine = connected;
      window.dispatchEvent(new Event(connected ? 'online' : 'offline'));
      await flush();
    },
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

function checkWebosDiscovery() {
  const source = fs.readFileSync(path.join(__dirname, '../companion/webos/launcher.js'), 'utf8');
  const pc = { address: '192.168.10.73', id: '1357d900-7df8-48cc-ba8c-9f409df63807', name: 'Lounge PC' };
  const matchingUrl = 'http://' + pc.address + ':47831/tv?launcher=webos&pc=' + pc.id;
  const secret = '04'.repeat(32);
  const ticket = 'a1'.repeat(32);
  const elements = {};
  const stored = new Map();
  const session = new Map();
  const document = new EventTarget();
  const storage = records => ({
    getItem: key => records.get(key), setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key)
  });
  class Control extends EventTarget {
    children = [];
    value = '';
    hidden = false;
    set textContent(value) { this.label = value; this.children = []; }
    get textContent() { return this.label; }
    get firstElementChild() { return this.children[0]; }
    appendChild(button) { this.children.push(button); }
    focus() { document.activeElement = this; }
    click() { this.dispatchEvent(new Event('click')); }
  }
  document.getElementById = id => elements[id] ??= new Control();
  document.createElement = () => new Control();
  const launch = (results, prefs = new Map(), sessionRecords = new Map(), page = '', issuedTicket = ticket) => {
    const window = new EventTarget();
    window.location = { hash: page };
    window.entries = [];
    window.crypto = { getRandomValues: buffer => buffer.fill(4) };
    window.webOS = { service: { request(uri, request) {
      assert.equal(uri, 'luna://local.cinevault.tv.discovery');
      if (request.method === 'find') request.onSuccess({ servers: results });
      else {
        assert.equal(request.method, 'reconnect');
        assert.equal(request.parameters.id, pc.id);
        assert.equal(request.parameters.secret, secret);
        request.onSuccess({ ticket: issuedTicket });
      }
    } } };
    document.getElementById('connect').hidden = true;
    vm.runInNewContext(source, {
      window, document, location: window.location, URL, setTimeout: () => 1, clearTimeout() {},
      history: {
        replaceState: (_state, _title, hash) => window.entries.push(hash),
        pushState: (_state, _title, hash) => window.entries.push(hash)
      },
      localStorage: storage(prefs), sessionStorage: storage(sessionRecords)
    });
    return window;
  };

  const first = launch([pc, { ...pc, address: 'https://example.com' }], stored, session);
  assert.equal(first.location.href, undefined, 'Ask the user to choose before the first connection');
  assert.equal(elements.pcs.children.length, 1);
  assert.equal(document.activeElement, elements.pcs.firstElementChild);
  assert.equal(elements.pcs.firstElementChild.textContent, pc.name);
  elements.pcs.firstElementChild.click();
  assert.equal(first.location.href, matchingUrl + '#tvPair=' + secret);
  assert.deepEqual(first.entries, ['#cv-reconnect', '#cv-pcs']);
  assert.equal(stored.get('cinevault-pc-id'), pc.id);
  assert.equal(launch([pc], stored).location.href, matchingUrl + '#tvTicket=' + ticket);
  const nextPc = { ...pc, address: '192.168.10.55' };
  const moved = launch([nextPc], stored, session, '#cv-reconnect');
  assert.equal(moved.location.href, 'http://192.168.10.55:47831/tv?launcher=webos&pc=' + pc.id + '#tvTicket=' + ticket);
  assert.equal(stored.get('cinevault-pc-address'), nextPc.address);
  assert.equal(launch([nextPc], stored, session, '#cv-reconnect', null).location.href, undefined,
    'An answer from a PC that fails the pairing proof must never trigger navigation');
  assert.equal(launch([pc], stored, session, '#cv-pcs').location.href, undefined, 'Going back must allow PC selection');
  const legacy = new Map([['cinevault-pc-id', pc.id], ['cinevault-pc-address', pc.address]]);
  assert.equal(launch([pc], legacy).location.href, matchingUrl + '#tvPair=' + secret, 'Retain the existing pair at its original address');
  assert.equal(launch([]).location.href, undefined);
  assert.match(elements.status.textContent, /No PCs found/);
}

(async () => {
  let online = true;
  const directTest = fixture(() => {
    if (!online) throw new TypeError('Disconnected');
    return direct();
  }, 25.5);
  await directTest.source.start();
  assert.equal(directTest.source.restorePoint(), 25.5);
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
  assert.equal(directTest.source.restorePoint(), null, 'Unloading the failed source cannot trigger a resume seek');
  for (const delay of [700, 1600, 3200]) await directTest.retryAfter(delay);
  assert.equal(directTest.states.at(-1).retry, true);
  assert.equal(directTest.session.resume, 51.25);
  online = true;
  await directTest.source.retry();
  assert.equal(directTest.source.restorePoint(), 51.25);
  assert.equal(directTest.video.src, '/stream/film');
  assert.equal(directTest.video.played, 0, 'Retry keeps the seek pending instead of playing from the start');
  assert.equal(directTest.session.resume, 51.25);
  assert.ok(directTest.requests.every(([, headers]) => headers['X-CineVault-Playback'] === 'direct'));
  assert.ok(directTest.requests.every(([, headers]) => headers['X-CineVault-Codecs'].includes('vp8-opus')));
  directTest.source.seekTo(65, true);
  assert.equal(directTest.video.currentTime, 65, 'Direct playback seeks on its existing byte-range source');
  directTest.close();

  let restarted = false;
  const reboot = fixture(() => {
    if (!restarted) throw new TypeError('The PC is restarting');
    return direct();
  }, 42, true);
  await reboot.source.start();
  for (const delay of [700, 1600, 3200]) await reboot.retryAfter(delay);
  assert.match(reboot.states.at(-1).message, /waiting.*return/i);
  restarted = true;
  await reboot.retryAfter(15000);
  assert.equal(reboot.source.restorePoint(), 42, 'A TV reconnects after the quick retries expire');
  reboot.close();

  let expired = false;
  const streamTest = fixture((url, options) => {
    if (url.startsWith('/convert/')) {
      if (options.headers['X-CineVault-Playback'] === 'compatibility') return hls('convert', 'transcode');
      if (options.headers['X-CineVault-Playback'] === 'low-bandwidth') return hls('lower', 'transcode');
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
  await streamTest.source.retry('compatibility');
  assert.equal(streamTest.video.src, '/hls/convert/index.m3u8');
  assert.equal(streamTest.session.resume, 33);
  assert.deepEqual(streamTest.modes, ['remux', 'remux', 'remux', 'remux', 'transcode']);
  assert.ok(streamTest.requests.filter(([url]) => url.startsWith('/convert/'))
    .every(([, headers]) => headers['X-CineVault-Audio'] === '3'));
  await streamTest.source.retry('low-bandwidth');
  assert.equal(streamTest.video.src, '/hls/lower/index.m3u8');
  assert.equal(streamTest.session.resume, 33);
  streamTest.session.sourceDuration = 200;
  streamTest.session.resume = 185;
  assert.equal(streamTest.source.restorePoint(), null, 'A growing playlist waits for the rest of the video');
  streamTest.video.seekable.end = () => 200;
  assert.equal(streamTest.source.restorePoint(), 185);
  streamTest.session.resume = 240;
  assert.equal(streamTest.source.restorePoint(), 195, 'An outdated resume position lands within the available video');
  streamTest.close();
  assert.deepEqual(streamTest.stopped, ['original', 'replacement', 'convert', 'lower']);

  const scrubbing = fixture(url => {
    if (url === '/convert/film?start=80.000') return Response.json({ token: 'jumped', mode: 'remux', duration: 120, offset: 78 });
    if (url === '/convert/film') return Response.json({ token: 'start', mode: 'remux', duration: 120, offset: 0 });
    return new Response(null, { status: 204 });
  });
  await scrubbing.source.start();
  scrubbing.video.seekable.end = () => 20;
  scrubbing.source.seekTo(70);
  scrubbing.source.seekTo(scrubbing.source.seekPosition() + 10);
  assert.equal(scrubbing.source.seekPosition(), 80, 'A repeated skip accumulates against the pending target');
  await scrubbing.retryAfter(140);
  assert.equal(scrubbing.video.src, '/hls/jumped/index.m3u8');
  assert.deepEqual(scrubbing.stopped, ['start']);
  assert.deepEqual(scrubbing.requests.map(([url]) => url).filter(url => url.startsWith('/convert/')),
    ['/convert/film', '/convert/film?start=80.000']);
  scrubbing.video.seekable.length = 0;
  scrubbing.video.buffered = { length: 2, start: index => index ? 25 : 0, end: index => index ? 30 : 6 };
  scrubbing.session.resume = 90;
  assert.equal(scrubbing.source.restorePoint(), null, 'Native HLS cannot restore into a gap between buffered segments');
  scrubbing.session.resume = 80;
  const restored = scrubbing.source.restorePoint();
  assert.equal(restored, 80);
  assert.equal(scrubbing.source.setPosition(restored), true);
  assert.equal(scrubbing.video.currentTime, 2, 'Resume offsets the transport clock to the source timeline');
  assert.equal(scrubbing.source.position(), 80);
  scrubbing.video.seekable.length = 1;
  scrubbing.source.seekTo(89);
  await scrubbing.retryAfter(140);
  assert.equal(scrubbing.video.currentTime, 11, 'Seeking within the new window reuses the current stream');
  scrubbing.source.seekTo(0);
  await scrubbing.retryAfter(140);
  assert.equal(scrubbing.video.src, '/hls/start/index.m3u8');
  assert.equal(scrubbing.source.restorePoint(), 0, 'A backward seek before the new window can restart at the beginning');
  scrubbing.close();

  const stalling = fixture(() => direct(), 28);
  stalling.video.readyState = 0;
  await stalling.source.start();
  await stalling.retryAfter(15_000);
  assert.match(stalling.states.at(-1).message, /Reconnecting/);
  await stalling.retryAfter(700);
  assert.equal(stalling.source.seekPosition(), 28, 'A stalled startup preserves the saved position');
  stalling.video.readyState = 4;
  stalling.source.setPosition(28);
  stalling.source.playWhenReady();
  stalling.video.dispatchEvent(new Event('playing'));
  stalling.video.fail(2);
  await stalling.retryAfter(1600);
  assert.equal(stalling.source.seekPosition(), 28, 'A brief recovery does not reset the retry budget');
  stalling.close();

  for (const television of [false, true]) {
    const reconnecting = fixture(() => direct(), 42, television);
    await reconnecting.source.start();
    reconnecting.source.setPosition(42);
    reconnecting.source.playWhenReady();
    reconnecting.video.currentTime = 53.5;
    reconnecting.video.dispatchEvent(new Event('timeupdate'));
    reconnecting.video.readyState = 0;
    reconnecting.video.currentTime = 0;
    await reconnecting.network(false);
    assert.match(reconnecting.states.at(-1).message, /Waiting for Wi-Fi/);
    assert.equal(reconnecting.requests.length, 1, 'Keep the retry budget while Wi-Fi is down');
    assert.equal(reconnecting.session.resume, 53.5, 'Preserve the last real frame when the media clock resets');
    reconnecting.source.seekTo(31, true);
    await reconnecting.retryAfter(70);
    assert.equal(reconnecting.requests.length, 1, 'A seek while offline must not open a connection');
    await reconnecting.network(true);
    assert.match(reconnecting.requests.at(-1)[0], /start=31\.000$/);
    assert.equal(reconnecting.video.played, 1, 'Wait for the target before restarting playback');
    reconnecting.video.readyState = 4;
    assert.equal(reconnecting.source.restorePoint(), 31);
    reconnecting.source.setPosition(31);
    reconnecting.source.playWhenReady();
    assert.equal(reconnecting.video.played, 2);
    reconnecting.close();
  }

  const busy = fixture(() => new Response(null, { status: 503 }));
  await busy.source.start();
  assert.match(busy.states.at(-1).message, /two devices/);
  assert.equal(busy.states.at(-1).retry, true);
  busy.close();
  checkWebosDiscovery();
  console.log('Companion playback recovery and webOS discovery checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
