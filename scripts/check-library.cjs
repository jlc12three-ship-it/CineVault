const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const [mode, html, profile] = process.argv.slice(-3);
app.setPath('userData', path.resolve(profile));
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

async function run() {
  const window = new BrowserWindow({
    width: 1280,
    height: 850,
    show: mode === "perf",
    webPreferences: { backgroundThrottling: false }
  });
  await window.loadFile(path.resolve(html));
  const result = await window.webContents.executeJavaScript(`(${exercise})(${JSON.stringify(mode)})`);
  if (mode === 'perf') {
    assert.ok(result.frames >= 20, 'Too few frames to establish a baseline');
    assert.ok(result.results >= 60, 'Search did not exercise a large result set');
    assert.ok(result.pages > 60, 'Scrolling did not load a second page');
    assert.ok(result.scanFinished, 'Simulated folder scan did not finish');
    console.log('Large-library baseline (milliseconds)', result);
  } else if (mode === 'verify') {
    assert.deepEqual(result, { fav: true, watched: true, poster: '/custom.jpg', profiles: 2, films: 1 });
  }
}

async function exercise(mode) {
  const sample = { path: 'D:/Films/Fixture.mp4', title: 'Fixture', format: 'MP4' };
  if (mode === 'seed') {
    localStorage.setItem('cv35', JSON.stringify({
      [sample.path]: { fav: true, watched: true, artwork: { movieId: 11, poster_path: '/custom.jpg' } }
    }));
    localStorage.setItem('cv35meta', JSON.stringify({ [sample.path]: { id: 11 } }));
    await dbPut('films', [sample]);
    await dbPut('intelligence', { 11: { mode: 'ai', version: 4 } });
    await dbPut('intelligence:12', { mode: 'ai', version: 4 });
    return true;
  }
  if (mode === 'verify') {
    const persisted = JSON.parse(localStorage.getItem('cv35'))[sample.path];
    return {
      fav: persisted.fav,
      watched: persisted.watched,
      poster: filmArtwork(sample, 'poster_path'),
      profiles: Object.keys(await loadIntelIndex()).length,
      films: (await dbGet('films')).length
    };
  }

  // The deferred scan keeps the production scan handler busy without real disk or network timing.
  await new Promise(resolve => setTimeout(resolve, 100));
  let finishScan;
  window.desktop = { scan: () => new Promise(resolve => { finishScan = resolve; }) };
  localStorage.setItem('cvNativeRoot', 'D:/Films');
  films.splice(0, films.length, ...Array.from({ length: 3000 }, (_, i) => ({
    path: `D:/Films/Fixture ${i}.mp4`, title: `Fixture ${i}`, format: 'MP4'
  })));
  go('Films');
  if (document.querySelector('.grid .tile')) throw new Error('Titles without artwork should be hidden by default');
  setArtworkPreference(true);
  go('Films');
  const scan = scanDesktopLibrary(true);
  const frameTimes = [];
  let last = await new Promise(requestAnimationFrame);
  for (let i = 0; i < 80; i++) {
    if (i < 45) {
      const sentinel = $('sentinel');
      window.scrollTo(0, i === 10 ? sentinel.offsetTop : window.scrollY + 32);
    } else if (i % 8 === 5) {
      const search = $('search');
      search.value = 'fixture'.slice(0, 3 + Math.floor((i - 45) / 8));
      search.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const now = await new Promise(requestAnimationFrame);
    frameTimes.push(now - last);
    last = now;
    if (i === 40) window.pageCountDuringTest = document.querySelectorAll('.grid .tile').length;
  }
  await new Promise(resolve => setTimeout(resolve, 200));
  finishScan(films.slice());
  await scan;
  frameTimes.sort((a, b) => a - b);
  return {
    frames: frameTimes.length,
    p95: Math.round(frameTimes[Math.floor(frameTimes.length * 0.95)]),
    slowFrames: frameTimes.filter(time => time > 34).length,
    results: document.querySelectorAll('.grid .tile').length,
    pages: window.pageCountDuringTest,
    scanFinished: !desktopScanActive
  };
}

const timeout = setTimeout(() => { console.error("Timed out running " + mode); app.exit(1); }, 45000);
app.whenReady().then(run).then(() => {
  clearTimeout(timeout);
  app.exit(0);
}, error => {
  console.error(error);
  app.exit(1);
});
