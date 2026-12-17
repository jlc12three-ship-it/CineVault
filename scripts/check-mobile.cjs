const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { mock } = require('node:test');
const { setTimeout: pause } = require('node:timers/promises');
const { createMobileStreaming } = require('../mobile-streaming');

async function check() {
  const ffmpeg = process.argv[2] ? path.resolve(process.argv[2]) : 'ffmpeg';
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cinevault-mobile-test-'));
  const mp4 = path.join(directory, 'Direct.mp4');
  const mkv = path.join(directory, 'Convert.mkv');
  const remux = path.join(directory, 'Remux.mkv');
  const audio = path.join(directory, 'Audio.mkv');
  const key = 'ef'.repeat(24);
  const server = createMobileStreaming(async file => file, undefined, ffmpeg, { loadKey: async () => key });
  try {
    execFileSync(ffmpeg, [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '5',
      '-c:v', 'libx264', '-c:a', 'aac', mp4,
      '-map', '0:v', '-map', '1:a', '-t', '5', '-c:v', 'mpeg4', '-c:a', 'ac3', mkv
    ]);
    execFileSync(ffmpeg, [
      '-v', 'error', '-i', mp4,
      '-map', '0:v', '-map', '0:a', '-c', 'copy', remux,
      '-map', '0:v', '-map', '0:a', '-c:v', 'copy', '-c:a', 'ac3', audio
    ]);
    mock.method(os, 'networkInterfaces', () => ({
      test: [{ family: 'IPv4', internal: false, address: '192.168.1.2' }]
    }));
    const entries = [
      { path: mp4, title: 'Direct', backdrop: '/still.jpg', logo: '/title.png', genres: ['Action'], rating: 7.2 },
      { path: mkv, title: 'Convert', kind: 'tv', showKey: 'converted-show', season: 2, episode: 3,
        backdrop: 'https://elsewhere.invalid/still.jpg' },
      { path: remux, title: 'Remux' },
      { path: audio, title: 'Audio' }
    ];
    const { urls, code } = await server.start(entries);
    const link = new URL(urls[0]);
    const origin = 'http://127.0.0.1:' + link.port;
    const page = await (await fetch(origin)).text();
    assert.match(page, /<script src="\/mobile-library\.js">/);
    assert.doesNotMatch(page, /<script src="\/hls-player\.js">/);
    const hlsClient = await fetch(origin + '/hls-player.js');
    assert.equal(hlsClient.status, 200);
    assert.match(hlsClient.headers.get('content-type'), /^text\/javascript/);
    assert.ok((await hlsClient.arrayBuffer()).byteLength > 0);
    const compressed = await fetch(origin + '/mobile-library.js', { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(compressed.headers.get('content-encoding'), 'gzip');
    const uncompressed = await fetch(origin + '/mobile-library.js', { headers: { 'Accept-Encoding': 'gzip;q=0' } });
    assert.equal(uncompressed.headers.get('content-encoding'), null);
    assert.equal(await compressed.text(), await uncompressed.text());
    assert.equal((await fetch(origin + '/catalogue')).status, 401);
    assert.equal((await fetch(origin + '/app-icon.png')).headers.get('content-type'), 'image/png');
    const wrongCode = await fetch(origin + '/connect', {
      method: 'POST', headers: { 'X-CineVault-Code': 'invalid' }
    });
    assert.equal(wrongCode.status, 401);
    const codeConnect = await fetch(origin + '/connect', {
      method: 'POST', headers: { 'X-CineVault-Code': code, Origin: origin }
    });
    assert.equal(codeConnect.status, 204);
    assert.match(codeConnect.headers.get('set-cookie'), /Max-Age=/);
    const connect = await fetch(origin + '/connect', {
      method: 'POST', headers: { 'X-CineVault-Key': link.hash.slice(1), Origin: origin }
    });
    assert.equal(connect.status, 204);
    const cookie = connect.headers.get('set-cookie').split(';')[0];
    const headers = { Cookie: cookie };
    const catalogue = await (await fetch(origin + '/catalogue', { headers })).json();
    const [direct, convert, remuxItem, audioItem] = catalogue;
    assert.equal(direct.direct, true);
    assert.equal(direct.backdrop, '/still.jpg');
    assert.equal(direct.logo, '/title.png');
    assert.deepEqual(direct.genres, ['Action']);
    assert.equal(convert.backdrop, '');
    assert.equal(convert.showKey, 'converted-show');
    assert.equal(convert.season, 2);
    assert.equal(convert.episode, 3);
    assert.equal(convert.direct, false);
    const prepare = (item, preference = 'direct') => fetch(origin + '/convert/' + item.id, {
      method: 'POST', headers: { ...headers, 'X-CineVault-Playback': preference }
    });
    assert.deepEqual(await (await prepare(direct)).json(), { mode: 'direct' });
    const clip = await fetch(origin + '/stream/' + direct.id, { headers: { ...headers, Range: 'bytes=0-1' } });
    assert.equal(clip.status, 206);
    assert.equal((await clip.arrayBuffer()).byteLength, 2);
    async function checkHls(item, expectedMode, preference) {
      const response = await prepare(item, preference);
      assert.equal(response.status, 200);
      const { token, mode } = await response.json();
      assert.equal(mode, expectedMode);
      const track = origin + '/hls/' + token + '/';
      let status;
      for (let i = 0; i < 100; i++) {
        status = await fetch(track + 'status', { headers });
        if (status.status !== 202) break;
        await pause(100);
      }
      assert.equal(status.status, 204, await status.text());
      const manifest = await fetch(track + 'index.m3u8', { headers });
      assert.equal(manifest.headers.get('content-type'), 'application/vnd.apple.mpegurl');
      const playlist = await manifest.text();
      assert.match(playlist, /^#EXTM3U/);
      const part = playlist.match(/^part-\d+\.ts$/m)[0];
      assert.equal((await fetch(track + part)).status, 401);
      const segment = await fetch(track + part, { headers });
      assert.equal(segment.headers.get('content-type'), 'video/mp2t');
      const output = path.join(directory, 'test.ts');
      await fs.writeFile(output, Buffer.from(await segment.arrayBuffer()));
      execFileSync(ffmpeg, ['-v', 'error', '-xerror', '-i', output, '-f', 'null', '-']);
      assert.equal((await fetch(track + 'status', { method: 'DELETE', headers })).status, 204);
      assert.equal((await fetch(track + 'index.m3u8', { headers })).status, 404);
    }
    await checkHls(remuxItem, 'remux');
    await checkHls(audioItem, 'audio');
    await checkHls(convert, 'transcode');
    await checkHls(remuxItem, 'transcode', 'compatibility');
    await server.stop();
    const restarted = createMobileStreaming(async file => file, undefined, ffmpeg, {
      port: Number(link.port), loadKey: async () => key
    });
    try {
      await restarted.start(entries);
      assert.deepEqual(await (await fetch(origin + '/catalogue', { headers })).json(), catalogue);
    } finally { await restarted.stop(); }
  } finally {
    mock.restoreAll();
    await server.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
