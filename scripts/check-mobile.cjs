const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { mock } = require('node:test');
const { setTimeout: pause } = require('node:timers/promises');
const { discoverPcs } = require('../tv-discovery');
const { createMobileStreaming } = require('../mobile-streaming');

function inputLog(ffmpeg, file) {
  const result = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' });
  return result.stderr;
}

async function check() {
  const ffmpeg = process.argv[2] ? path.resolve(process.argv[2]) : 'ffmpeg';
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cinevault-mobile-test-'));
  const mp4 = path.join(directory, 'Direct.mp4');
  const mkv = path.join(directory, 'Convert.mkv');
  const remux = path.join(directory, 'Remux.mkv');
  const audio = path.join(directory, 'Audio.mkv');
  const multi = path.join(directory, 'Multi.mkv');
  const webm = path.join(directory, 'Browser.webm');
  const hdr = path.join(directory, 'HDR.mp4');
  const embedded = path.join(directory, 'embedded.srt');
  const sidecar = path.join(directory, 'Multi.es.forced.srt');
  const key = 'ef'.repeat(24);
  const discoveryId = '1357d900-7df8-48cc-ba8c-9f409df63807';
  const queries = [];
  const server = createMobileStreaming(async file => file, undefined, ffmpeg, {
    loadKey: async () => key, loadDiscoveryId: async () => discoveryId,
    async search(query) {
      queries.push(query);
      return [multi, path.join(directory, 'Unlisted.mkv'), mp4];
    }
  });
  try {
    execFileSync(ffmpeg, [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '5',
      '-c:v', 'libx264', '-g', '24', '-c:a', 'aac', mp4,
      '-map', '0:v', '-map', '1:a', '-t', '5', '-c:v', 'mpeg4', '-c:a', 'ac3', mkv
    ]);
    execFileSync(ffmpeg, [
      '-v', 'error', '-i', mp4,
      '-map', '0:v', '-map', '0:a', '-c', 'copy', remux,
      '-map', '0:v', '-map', '0:a', '-c:v', 'copy', '-c:a', 'ac3', audio,
      '-map', '0:v', '-map', '0:a', '-c:v', 'libvpx', '-b:v', '200k', '-c:a', 'libopus', webm
    ]);
    execFileSync(ffmpeg, [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=48', '-i', mp4, '-t', '2',
      '-map', '0:v', '-map', '1:a', '-c:a', 'copy',
      '-c:v', 'libx265', '-x265-params',
      'pools=none:frame-threads=1:log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc',
      '-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1', '-color_primaries', 'bt2020',
      '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', hdr
    ]);
    await fs.writeFile(embedded, '1\n00:00:00,250 --> 00:00:02,250\nEmbedded caption\n');
    await fs.writeFile(sidecar, '1\n00:00:00,500 --> 00:00:02,500\nExternal caption\n');
    await fs.writeFile(path.join(directory, 'Multi Other.en.srt'), 'Unrelated captions');
    execFileSync(ffmpeg, [
      '-v', 'error', '-i', mp4, '-f', 'lavfi', '-i', 'sine=frequency=880',
      '-i', embedded, '-t', '5', '-map', '0:v', '-map', '0:a', '-map', '1:a', '-map', '2:s',
      '-c:v', 'copy', '-c:a:0', 'aac', '-c:a:1', 'ac3', '-c:s', 'srt',
      '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn',
      '-metadata:s:a:1', 'title=Commentary', '-metadata:s:s:0', 'language=eng', '-disposition:s:0', 'forced',
      '-disposition:a:0', '0', '-disposition:a:1', 'default',
      multi
    ]);
    mock.method(os, 'networkInterfaces', () => ({
      test: [{ family: 'IPv4', internal: false, address: '192.168.1.2' }]
    }));
    const entries = [
      { path: mp4, title: 'Direct', backdrop: '/still.jpg', logo: '/title.png', genres: ['Action'], rating: 7.2 },
      { path: mkv, title: 'Convert', kind: 'tv', showKey: 'converted-show', season: 2, episode: 3,
        backdrop: 'https://elsewhere.invalid/still.jpg' },
      { path: remux, title: 'Remux' },
      { path: audio, title: 'Audio' },
      { path: multi, title: 'Multi' },
      { path: webm, title: 'Browser' },
      { path: hdr, title: 'HDR' }
    ];
    const starting = server.start([]);
    const alsoStarting = server.start(entries.slice(0, 1));
    server.update(entries);
    const [{ urls, code, count, tvDiscovery, serverName }] = await Promise.all([starting, alsoStarting]);
    assert.equal(count, entries.length, 'Publish the latest catalogue received during startup');
    const link = new URL(urls[0]);
    const origin = 'http://127.0.0.1:' + link.port;
    const findPc = () => discoverPcs({ port: Number(link.port), targets: ['127.0.0.1'], timeout: 350 });
    const fingerprint = { id: discoveryId, name: serverName };
    assert.equal(tvDiscovery, true);
    assert.deepEqual(await findPc(), [{ address: '127.0.0.1', ...fingerprint }]);
    assert.deepEqual(await (await fetch(origin + '/discovery')).json(), fingerprint);
    assert.equal((await fetch(origin + '/catalogue')).status, 401, 'Discovery must not pair the TV');
    const page = await (await fetch(origin)).text();
    assert.match(page, /<script src="\/mobile-library\.js">/);
    assert.match(page, /<script src="\/mobile-player-controls\.js"><\/script><script src="\/cinema-player-ui\.js"><\/script><script src="\/mobile-library\.js">/);
    assert.doesNotMatch(page, /dialogue-search-ui|title-dialogue/);
    assert.doesNotMatch(page, /<script src="\/hls-player\.js">/);
    const tvPage = await (await fetch(origin + '/tv')).text();
    assert.match(tvPage, /<link rel="stylesheet" href="\/cinevault-theme\.css"><link rel="stylesheet" href="\/television\.css">/);
    const builtTvClient = await fs.readFile(path.join(__dirname, '..', 'preview', 'cinevault-tv.js'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (builtTvClient) {
      assert.match(tvPage, /<script src="\/cinevault-tv\.js">/);
      assert.doesNotMatch(tvPage, /<script src="\/mobile-library\.js">/);
      const response = await fetch(origin + '/cinevault-tv.js');
      assert.equal(response.status, 200);
      assert.equal(await response.text(), builtTvClient);
    }
    const controls = await fetch(origin + '/mobile-player-controls.js');
    assert.equal(controls.status, 200);
    assert.match(controls.headers.get('content-type'), /^text\/javascript/);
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
    assert.match((await fetch(origin + '/cinevault-mark.svg')).headers.get('content-type'), /^image\/svg\+xml/);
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
    const [direct, convert, remuxItem, audioItem, multiItem, webmItem, hdrItem] = catalogue;
    assert.equal(direct.direct, true);
    assert.equal(direct.backdrop, '/still.jpg');
    assert.equal(direct.logo, '/title.png');
    assert.deepEqual(direct.genres, ['Action']);
    assert.equal(convert.backdrop, '');
    assert.equal(convert.showKey, 'converted-show');
    assert.equal(convert.season, 2);
    assert.equal(convert.episode, 3);
    assert.equal(convert.direct, false);
    const searchUrl = origin + '/search?q=embedded%20caption';
    assert.equal((await fetch(searchUrl)).status, 401);
    assert.deepEqual(queries, []);
    const searched = await fetch(searchUrl, { headers });
    assert.equal(searched.status, 200);
    assert.deepEqual(await searched.json(), { ids: [multiItem.id, direct.id] });
    assert.deepEqual(queries, ['embedded caption']);
    const sceneUrl = origin + '/scene-search?q=embedded%20caption&ids=';
    const missingId = '00'.repeat(32);
    assert.equal((await fetch(sceneUrl + multiItem.id)).status, 401);
    assert.equal((await fetch(sceneUrl + missingId, { headers })).status, 404);
    assert.equal((await fetch(sceneUrl + encodeURIComponent(multi), { headers })).status, 400);
    const scenes = await fetch(sceneUrl + [multiItem.id, direct.id, missingId].join(','), { headers });
    assert.equal(scenes.status, 200);
    assert.equal(scenes.headers.get('cache-control'), 'no-store');
    const { matches, ...sceneCounts } = await scenes.json();
    assert.deepEqual(sceneCounts, { examined: 1, unavailable: 1, omitted: 0, limited: false });
    assert.equal(matches.length, 1);
    const [{ time, end, ...evidence }] = matches;
    assert.deepEqual(evidence, { id: multiItem.id, text: 'Embedded caption', language: 'en' });
    // The muxer can shift timestamps slightly to account for AAC priming.
    assert.ok(time >= 0.25 && time < 0.3);
    assert.ok(Math.abs(end - time - 2) < 0.002);
    const prepare = (item, preference = 'direct', selectedAudio, codecs, position) => fetch(origin + '/convert/' + item.id +
      (position === undefined ? '' : '?start=' + encodeURIComponent(position)), {
      method: 'POST', headers: { ...headers, 'X-CineVault-Playback': preference,
        ...(selectedAudio === undefined ? {} : { 'X-CineVault-Audio': String(selectedAudio) }),
        ...(codecs ? { 'X-CineVault-Codecs': codecs } : {}) }
    });
    assert.deepEqual(await (await prepare(direct)).json(), { mode: 'direct' });
    const cache = path.join(directory, 'cinevault-transcodes');
    const abandoned = path.join(cache, 'stream-abc123');
    const live = path.join(cache, 'stream-def456');
    await Promise.all([fs.mkdir(abandoned, { recursive: true }), fs.mkdir(live, { recursive: true })]);
    for (const [folder, pid] of [[abandoned, 2147483647], [live, process.pid]]) {
      const marker = path.join(folder, 'owner.json');
      await fs.writeFile(marker, JSON.stringify({ pid }));
      const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
      await fs.utimes(marker, old, old);
    }
    mock.method(os, 'tmpdir', () => directory);
    const storage = mock.method(fs, 'statfs', async () => ({ bsize: 4096, bavail: 8000 }));
    try {
      assert.equal((await prepare(convert)).status, 507, 'Low disk space must block conversion');
      assert.deepEqual(await (await prepare(direct)).json(), { mode: 'direct' });
      await assert.rejects(fs.access(abandoned), { code: 'ENOENT' });
      await fs.access(live);
    } finally {
      storage.mock.restore();
    }
    const clip = await fetch(origin + '/stream/' + direct.id, { headers: { ...headers, Range: 'bytes=0-1' } });
    assert.equal(clip.status, 206);
    assert.equal((await clip.arrayBuffer()).byteLength, 2);
    async function checkHls(item, expectedMode, preference, selectedAudio, codecs, position) {
      const response = await prepare(item, preference, selectedAudio, codecs, position);
      assert.equal(response.status, 200);
      const { token, mode, duration, offset, quality } = await response.json();
      assert.equal(mode, expectedMode);
      assert.ok(duration > 0);
      assert.equal(quality, preference === 'low-bandwidth' ? preference : undefined);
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
      if (position !== undefined) {
        assert.ok(offset > 2.9 && offset <= position, 'The stream starts near the requested source time');
        const firstDuration = Number(/^#EXTINF:([\d.]+)/m.exec(playlist)[1]);
        assert.ok(firstDuration > 0 && firstDuration < 2.5);
      }
      const part = playlist.match(/^part-\d+\.ts$/m)[0];
      assert.equal((await fetch(track + part)).status, 401);
      const segment = await fetch(track + part, { headers });
      assert.equal(segment.headers.get('content-type'), 'video/mp2t');
      const output = path.join(directory, 'test.ts');
      await fs.writeFile(output, Buffer.from(await segment.arrayBuffer()));
      execFileSync(ffmpeg, ['-v', 'error', '-xerror', '-i', output, '-f', 'null', '-']);
      assert.equal((await fetch(track + 'status', { method: 'DELETE', headers })).status, 204);
      assert.equal((await fetch(track + 'index.m3u8', { headers })).status, 404);
      return output;
    }
    await checkHls(remuxItem, 'remux');
    await checkHls(audioItem, 'audio');
    await checkHls(convert, 'transcode');
    await checkHls(convert, 'transcode', 'direct', undefined, undefined, 3.25);
    await checkHls(remuxItem, 'remux', 'direct', undefined, undefined, 3.25);
    assert.equal((await prepare(convert, 'direct', undefined, undefined, '-1')).status, 400);
    const compatibleOutput = await checkHls(remuxItem, 'transcode', 'compatibility');
    assert.match(inputLog(ffmpeg, compatibleOutput), /Audio: aac \(LC\).* stereo\b/);
    assert.deepEqual(await (await prepare(webmItem, 'direct', undefined, 'vp8-opus')).json(), { mode: 'direct' });
    assert.equal((await fetch(origin + '/stream/' + webmItem.id, { headers })).headers.get('content-type'), 'video/webm');
    await checkHls(webmItem, 'transcode');
    assert.deepEqual(await (await prepare(hdrItem, 'direct', undefined, 'hvc110,hdr')).json(), { mode: 'direct' });
    const sdrOutput = await checkHls(hdrItem, 'transcode', 'direct', undefined, 'hvc110');
    assert.match(inputLog(ffmpeg, sdrOutput), /Video: h264.* yuv420p\([^)]*bt709[^)]*\).*48 fps/);
    assert.match(inputLog(ffmpeg, sdrOutput), /Audio: aac \(LC\).* mono\b/);
    const lowerBandwidth = await checkHls(hdrItem, 'transcode', 'low-bandwidth');
    assert.match(inputLog(ffmpeg, lowerBandwidth), /Video: h264.* 160x90 .*30 fps/);
    assert.equal((await prepare(direct, 'direct', undefined, 'invalid;codec')).status, 400);
    const concurrent = await Promise.all([prepare(remuxItem), prepare(audioItem)]);
    assert.deepEqual(concurrent.map(response => response.status), [200, 200]);
    const running = await Promise.all(concurrent.map(response => response.json()));
    assert.notEqual(running[0].token, running[1].token);
    const streamStatus = stream => origin + '/hls/' + stream.token + '/status';
    assert.equal((await prepare(convert)).status, 503);
    assert.equal((await prepare(direct)).status, 200, 'Direct play remains available at the conversion limit');
    for (const stream of running) {
      let response;
      for (let i = 0; i < 100; i++) {
        response = await fetch(streamStatus(stream), { headers });
        if (response.status !== 202) break;
        await pause(100);
      }
      assert.equal(response.status, 204, 'Each converted stream remains available when another device plays');
      assert.equal((await fetch(streamStatus(stream), { method: 'DELETE', headers })).status, 204);
    }
    const tracksUrl = origin + '/tracks/' + multiItem.id;
    assert.equal((await fetch(tracksUrl)).status, 401);
    const tracks = await (await fetch(tracksUrl, { headers })).json();
    assert.ok(tracks.duration >= 4.9 && tracks.duration < 5.5);
    assert.deepEqual(tracks.audio.map(({ id, language }) => ({ id, language })), [
      { id: 1, language: 'en' }, { id: 2, language: 'ja' }
    ]);
    assert.match(tracks.audio[1].label, /Commentary/);
    assert.deepEqual(tracks.subtitles.map(({ language, forced }) => ({ language, forced })), [
      { language: 'en', forced: true }, { language: 'es', forced: true }
    ]);
    for (const [index, label] of ['Embedded caption', 'External caption'].entries()) {
      const url = origin + '/subtitles/' + multiItem.id + '/' + tracks.subtitles[index].id + '.vtt';
      assert.equal((await fetch(url)).status, 401);
      const captions = await fetch(url, { headers });
      assert.equal(captions.status, 200, label + ' should be served as WebVTT');
      assert.match(captions.headers.get('content-type'), /^text\/vtt/);
      assert.match(await captions.text(), new RegExp('^WEBVTT[\\s\\S]*' + label));
      if (index === 1) {
        const shifted = await (await fetch(url + '?start=1.500', { headers })).text();
        assert.match(shifted, /00:00:00\.000 --> 00:00:01\.000\s+External caption/);
        assert.doesNotMatch(await (await fetch(url + '?start=3', { headers })).text(), /External caption/);
        assert.equal((await fetch(url + '?start=NaN', { headers })).status, 400);
      }
    }
    assert.equal((await prepare(multiItem, 'direct', 99)).status, 400);
    assert.equal((await prepare(multiItem, 'direct', '2,1')).status, 400);
    assert.equal(tracks.audio[1].default, true);
    await checkHls(multiItem, 'remux', 'direct', tracks.audio[0].id);
    const selectedAudio = await checkHls(multiItem, 'audio');
    const pcm = execFileSync(ffmpeg, [
      '-v', 'error', '-ss', '0.5', '-i', selectedAudio, '-t', '0.25', '-vn', '-ac', '1', '-ar', '8000',
      '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1'
    ]);
    let crossings = 0;
    for (let offset = 2; offset < pcm.length; offset += 2) {
      if (pcm.readInt16LE(offset - 2) <= 0 && pcm.readInt16LE(offset) > 0) crossings++;
    }
    // The selected source is 880 Hz, not the 440 Hz default track.
    assert.ok(crossings >= 200 && crossings <= 240, 'Expected the second audio track');
    await server.stop();
    assert.deepEqual(await findPc(), [], 'Stopping streaming must remove the PC from discovery');
    const restarted = createMobileStreaming(async file => file, undefined, ffmpeg, {
      port: Number(link.port), loadKey: async () => key, loadDiscoveryId: async () => discoveryId
    });
    try {
      await restarted.start(entries);
      assert.deepEqual(await findPc(), [{ address: '127.0.0.1', ...fingerprint }]);
      assert.deepEqual(await (await fetch(origin + '/catalogue', { headers })).json(), catalogue);
    } finally { await restarted.stop(); }
  } finally {
    mock.restoreAll();
    await server.stop();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
