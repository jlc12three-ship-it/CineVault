const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { hasReachedMovieCredits } = require('../playback-progress');

(async () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const artworkSource = html.match(/function filmArtwork\(f,kind\)\{[\s\S]*?\n\}/)?.[0];
  assert.ok(artworkSource, 'Film artwork lookup was not found');
  const saved = { custom: { artwork: { movieId: 12, backdrop_path: '/selected.jpg' } } };
  const artwork = vm.runInNewContext(artworkSource + '\nfilmArtwork', {
    householdFilmDetails: saved, md: film => film.metadata || {}
  });
  assert.equal(artwork({ path: 'unmatched' }, 'backdrop_path'), '');
  assert.equal(artwork({ path: 'matched', metadata: { id: 12, backdrop_path: '/default.jpg' } }, 'backdrop_path'), '/default.jpg');
  assert.equal(artwork({ path: 'custom', metadata: { id: 12 } }, 'backdrop_path'), '/selected.jpg');
  assert.equal(artwork({ path: 'custom', metadata: { id: 13, backdrop_path: '/new.jpg' } }, 'backdrop_path'), '/new.jpg');

  const hero = html.match(/^function heroHTML\(x\)\{[\s\S]*?^\}/m)?.[0];
  const renderHome = html.match(/^function render\(\)\{[\s\S]*?^\}/m)?.[0];
  assert.ok(hero, 'Home hero renderer was not found');
  assert.ok(renderHome, 'Home renderer was not found');
  const content = {};
  vm.runInNewContext((hero || '') + '\n' + renderHome + '\nrender()', {
    activeViewer:{kids:false}, kidsMode:false, kidsControl: () => '', visibleInKidsMode: () => true, visibleFilmArtwork: () => true, page: 'Home', films: [{ title: 'Test Film', path: 'test.mp4' }], heroPath: '', heroTimer: null,
    observer: null, searchRenderTimer: null, reconcileCompletedMovies() {}, clearTimeout() {}, clearInterval() {}, setInterval() {}, rotateHero() {}, renderNavigation() {}, refreshContinueWatching() {}, refreshWatchlist() {}, renderHomeTV() {}, tvEpisode: () => null,
    document: { body: { classList: { toggle() {} } } },
    $: id => id === 'content' ? content : { value: '' },
    hasWideFilmArtwork: () => true, movieBackdrop: () => '/backdrop.jpg', art: () => '', shuffle: items => items, image: path => path,
    logo: film => film.title, arrangeHomeShelves: () => [], shelf: () => ''
  });
  assert.match(content.innerHTML, /Test Film/);
  assert.match(content.innerHTML, /Watch film/);

  assert.equal(hasReachedMovieCredits(5699, 6000), false);
  assert.equal(hasReachedMovieCredits(5700, 6000), true);
  assert.equal(hasReachedMovieCredits(6000, 6000), true);
  assert.equal(hasReachedMovieCredits(14, 200), false);
  assert.equal(hasReachedMovieCredits(5700, null), false);
  assert.equal(hasReachedMovieCredits(Infinity, 6000), false);

  const reconcile = html.match(/^function reconcileCompletedMovies\(\)\s*\{[\s\S]*?^\}/m)?.[0];
  assert.ok(reconcile, 'Saved playback reconciliation was not found');
  const films = [{path:'credits'}, {path:'before'}, {path:'episode', libraryKind:'tv'}, {path:'unknown'}];
  const savedProgress = Object.fromEntries(films.map(film => [film.path, {
    progress: {position:film.path==='before'?5699:5700,duration:film.path==='unknown'?null:6000}
  }]));
  let writes = 0;
  vm.runInNewContext(reconcile + '\nreconcileCompletedMovies(); reconcileCompletedMovies();', {
    films, saved:savedProgress, hasReachedMovieCredits, tvEpisode:film => film.libraryKind==='tv',
    saveViewerFilmState: () => { writes++; }
  });
  assert.equal(savedProgress.credits.watched, true);
  assert.equal(savedProgress.credits.progress, null);
  for (const name of ['before','episode','unknown']) assert.ok(savedProgress[name].progress);
  assert.equal(writes, 1);

  const main = fs.readFileSync('main.js', 'utf8');
  const presentationSource = main.match(/^function playerPresentationOptions\(scriptPath, quality\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(presentationSource, 'Player presentation options were not found');
  const presentationOptions = vm.runInNewContext(presentationSource + '\nplayerPresentationOptions');
  const presentation = presentationOptions();
  const highQuality = presentationOptions(undefined, 'high');
  const softwareDecoding = presentationOptions(undefined, 'software');
  assert.ok(presentation.includes('--fullscreen'));
  assert.ok(presentation.includes('--hwdec=auto'));
  assert.ok(presentation.includes('--video-sync=display-resample'));
  assert.equal(highQuality[0], '--profile=high-quality');
  assert.ok(softwareDecoding.includes('--hwdec=no'));
  assert.ok(softwareDecoding.includes('--video-sync=audio'));
  assert.deepEqual(presentationOptions(undefined, '--invalid'), presentation);
  assert.match(presentation.find(option => option.startsWith('--script-opts=')), /custom_button_1_mbtn_left_command=script-binding stats\/display-stats-toggle/);
  if (process.argv[2]) {
    const path = require('node:path');
    const os = require('node:os');
    const { spawnSync } = require('node:child_process');
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cinevault-player-'));
    try {
      const fixture = path.join(temporary, 'fixture.y4m');
      fs.writeFileSync(fixture, Buffer.concat([
        Buffer.from('YUV4MPEG2 W32 H24 F24:1 Ip A1:1 C420jpeg\nFRAME\n'),
        Buffer.alloc(32 * 24 * 3 / 2, 128)
      ]));
      for (const options of [presentation, highQuality, softwareDecoding]) {
        const result = spawnSync(process.argv[2], [
          '--no-config', ...options, '--osc=no', '--script=' + path.resolve('cinema-player.lua'), '--ao=null', '--vo=null', '--frames=1', '--', fixture
        ], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
        if (result.error) throw result.error;
        const log = result.stdout + result.stderr;
        assert.equal(result.status, 0, log);
        assert.doesNotMatch(log, /ignoring unknown key|unknown option|Unknown profile|Lua error|Error loading script/i);
      }
      // Verify CineVault's actual metadata and frame readers with the shipped Windows decoder.
      const ffmpeg = path.resolve(path.dirname(process.argv[2]), '..', 'ffmpeg', 'ffmpeg.exe');
      if (fs.existsSync(ffmpeg)) {
        const tagged = path.join(temporary, 'tagged.mkv');
        const encode = spawnSync(ffmpeg, [
          '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=duration=2:size=96x64:rate=1',
          '-metadata', 'title=CineVault: Film evidence', '-metadata', 'DATE_RELEASED=2014-01-01',
          '-c:v', 'ffv1', '-an', tagged
        ], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
        assert.equal(encode.status, 0, encode.error || encode.stderr);
        const evidenceSource = main.slice(main.indexOf('let filmEvidenceScript;'), main.indexOf("ipcMain.handle('probe-title-frame'"));
        const handlers = {};
        const { execFile } = require('node:child_process');
        const { promisify } = require('node:util');
        const { readFilmFrame } = vm.runInNewContext(evidenceSource + '\n({ readFilmFrame })', {
          fs: fs.promises, path, __dirname: path.resolve('.'), runtime: path.resolve(path.dirname(process.argv[2]), '..'),
          execFileAsync: promisify(execFile), app: { getPath: () => temporary },
          ipcMain: { handle: (name, handler) => { handlers[name] = handler; } },
          libraryFilmPath: async file => file
        });
        const evidence = await handlers['probe-film']({}, tagged);
        assert.equal(evidence.title, 'CineVault: Film evidence');
        assert.equal(evidence.tagYear, '2014');
        assert.equal(evidence.tagProbe, true);
        assert.equal(evidence.runtime, 2 / 60);
        const frame = await readFilmFrame(tagged, 1, 192);
        assert.ok(frame?.[0] === 0xff && frame?.[1] === 0xd8, 'The decoder should return a JPEG frame at the requested position');
      }
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  }
  const trailerHook = main.match(/window\.webContents\.session\.webRequest\.onBeforeSendHeaders\([\s\S]*?\n    \}\);/)?.[0];
  assert.ok(trailerHook, 'Trailer request handler was not found');
  let decorateTrailer;
  vm.runInNewContext(trailerHook, {
    require: () => ({ name: 'cinevault' }),
    window: { webContents: { id: 7, session: { webRequest: { onBeforeSendHeaders: (_, handler) => { decorateTrailer = handler; } } } } }
  });
  const trailer = { webContentsId: 7, resourceType: 'subFrame', url: 'https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1', requestHeaders: {} };
  decorateTrailer(trailer, result => assert.equal(result.requestHeaders.Referer, 'https://local.cinevault.desktop/'));
  decorateTrailer({ ...trailer, webContentsId: 8, requestHeaders: {} }, result => assert.equal(result.requestHeaders.Referer, undefined));

  const source = html.match(/^async function startDesktopPlayback\([\s\S]+?^async function watchFilm\(i,fromStart=false\).*$/m)?.[0];
  assert.ok(source, 'Watch film action was not found');
  const file = 'C:\\Films\\Test Film.mkv';
  const played = [];
  const offsets = [];
  const scenes = [];
  const errors = [];
  const recovery = [];
  let retry;
  const context = {
    window: { desktop: { play: async (path, offset, scene) => { played.push(path); offsets.push(offset); scenes.push(scene); } } },
    activeViewer: { id: 'main' }, films: [{ path: file }],
    launchCinema: (film, offset, scene) => context.window.desktop.play(film.path, offset, scene),
    resumePosition: () => 120, visibleInKidsMode: () => true, removePlaybackProgress() {}, notify: message => errors.push(message),
    showPlaybackRecovery: (film, status, action) => { recovery.push([film.path, status]); retry = action; }
  };
  const recordPlayback = context.window.desktop.play;
  await vm.runInNewContext(source + '\nwatchFilm(0)', context);
  assert.deepEqual(played, [file]);
  await vm.runInNewContext(source + '\nwatchFilm(0, true)', context);
  assert.deepEqual(offsets, [120, 0]);
  assert.deepEqual(errors, []);
  for (const status of ['offline', 'missing', 'folder', 'player']) {
    context.window.desktop.play = async () => ({ status });
    await vm.runInNewContext(source + '\nwatchFilm(0)', context);
  }
  assert.deepEqual(recovery, ['offline', 'missing', 'folder', 'player'].map(status => [file, status]));
  await vm.runInNewContext(source + '\nwatchFilm(0, true)', context);
  context.window.desktop.play = recordPlayback;
  await retry();
  assert.equal(offsets.at(-1), 0, 'Retry should preserve play-from-start');
  context.window.desktop.play = async () => ({ status: 'player' });
  await vm.runInNewContext(source + '\nstartDesktopPlayback(films[0], 27.75, {scene:true})', context);
  context.window.desktop.play = recordPlayback;
  await retry();
  assert.equal(offsets.at(-1), 27.75, 'Retry should preserve a dialogue timestamp');
  assert.equal(scenes.at(-1), true);
  context.activeViewer.id = 'kids';
  const playbackCount = played.length;
  await retry();
  assert.equal(played.length, playbackCount, 'Retry belongs to the originating profile');

  context.window.desktop.play = async () => { throw new Error('Film is outside the selected library.'); };
  await vm.runInNewContext(source + '\nwatchFilm(0)', context);
  assert.deepEqual(errors, ['Film is outside the selected library.']);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

