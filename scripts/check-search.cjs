const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const vm = require('node:vm');
const CineVaultTitleSearch = require('../title-search');
const { parseTitle } = require('../film-matching');

const project = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(project, 'index.html'), 'utf8');
const search = html.slice(html.indexOf('const conceptSets='), html.indexOf('function judgementPanel'));
const stems = html.split('\n').find(line => line.startsWith('function intelStem('));
const tokenize = html.split('\n').find(line => line.startsWith('function searchWords('));
const stopWords = html.split('\n').find(line => line.startsWith('const intelStopWords='));
assert.ok(search.startsWith('const conceptSets=') && stems && tokenize && stopWords);

const films = [
  { path: 'a', title: 'The Ape (Le Singe)', localEvidence: { runtime: 92 } },
  { path: 'b', title: 'Space Race', localEvidence: { runtime: 175 } },
  { path: 'c', title: 'Horror Drama' },
  { path: 'd', title: 'Été' },
  { path: 'e', title: 'A' },
  { path: 'f', title: 'After 1991' },
  { path: 'g', title: 'Defenders' },
  { path: 'h', title: 'City Battles' },
  { path: 'i', title: 'Spirited Away' },
  { path: 'j', title: 'Without a Paddle' },
  { path: 'k', title: 'A haunted cabin' },
  { path: 'l', title: 'The Thing' },
  { path: 'm', title: 'The Thing (2011)' },
  { path: 'n', title: 'Blade Runner 2049' }
];
const meta = {
  a: { title: 'The Gorilla', genres: ['Drama'], overview: 'A gorilla watches a city burn.', search_aliases: ['Le Singe'] },
  b: { genres: ['Science Fiction'], credits: { cast: [{ name: 'Jean Legrand' }] } },
  c: { genres: ['Romance'], overview: 'Children befriend a tyrannosaurus.', release_date: '1970-01-01' },
  d: { keywords: { keywords: [{ name: 'prison escape' }] } },
  f: { release_date: '1991-01-01' },
  g: { overview: 'A gorilla crosses a city. Two soldiers fight aliens.' },
  h: { overview: 'Gorillas fight predators inside a city.' },
  i: { original_title: '千と千尋の神隠し', search_aliases: ['Le Voyage de Chihiro'] },
  j: { overview: 'Three friends search for a paddle during a river trip.' },
  k: { genres: ['Horror','Drama'] },
  l: { release_date: '1982-06-25' },
  n: { release_date: '2017-10-06' }
};
const context = vm.createContext({
  films, meta, CineVaultTitleSearch, saved: { d: { watched: true } },
  profileFor: f => f.path === 'b' ? { events: ['A pilot battles fighting alien invaders above a city.'] } : {},
  seedFor: () => [],
  genresOf: f => meta[f.path]?.genres || [],
  titleOf: f => meta[f.path]?.title || f.title,
  md: f => meta[f.path] || {},
  compareFilms: (a, b) => a.title.localeCompare(b.title),
  parseTitle
});
vm.runInContext(stems+'\n'+tokenize+'\n'+stopWords+'\n'+search,context);
const documents = vm.runInContext(String.raw`films.map(f=>{
  const {titles,entries}=indexedFilm(f);
  return [titles.join('\n'),entries.map(entry=>entry.norm).join('\n')];
})`,context);
const worker = new Worker(path.join(project, 'search-index-worker.js'));
let id = 0;
function request(action, data, targetRevision) {
  return new Promise((resolve, reject) => {
    const messageId = ++id;
    worker.once('message', ({ id, result }) => id === messageId ? resolve(result) : reject(Error('Unexpected response')));
    worker.postMessage({ id: messageId, action, data, targetRevision });
  });
}

(async () => {
  const {normalizeTitle,titleKeys,titleMatchScore,splitTitleYear}=CineVaultTitleSearch;
  assert.equal(normalizeTitle('Été, Ｓｔａｒ & Moon'), 'ete star and moon');
  assert.notEqual(normalizeTitle('हिंदी'), normalizeTitle('हंदी'));
  assert.equal(titleMatchScore(titleKeys(['Harry Potter']), 'hary poter', true), 5900);
  assert.equal(titleMatchScore(titleKeys(['Jaws']), 'jwas', true), 6000);
  assert.equal(titleMatchScore(titleKeys(['Up']), 'ut', true), 0);
  assert.equal(titleMatchScore(titleKeys(['Harry Potter']), 'potter'), 7250);
  assert.equal(titleMatchScore(titleKeys(['Harry Potter']), 'pott'), 7000);
  assert.equal(titleMatchScore(titleKeys(['Harry Potter']), 'otte'), 0);
  assert.deepEqual(splitTitleYear(normalizeTitle('The Thing (1982)')), { title: 'the thing', year: '1982' });
  assert.equal(splitTitleYear('2001'), null);
  assert.equal(await request('rebuild', documents, 12), true);
  const known = new Map([
    ['the gor', 'a'], ['le sing', 'a'], ['hte gorilla','a'], ['le singe','a'],
    ['horror drama','c'], ['without a paddle','j'], ['千と千','i'], ['千と千尋の神隠し','i'],
    ['le voyage de chihiro','i'], ['de chihi','i'], ['horror under 90 min',''], ['monkey without city',''],
    ['the thing 1982','l'], ['thing (2011)','m'], ['the th 1982','l'], ['from 2011','m'],
    ['the thing 2000',''], ['horror drama 1970','c'], ['blade runner 2049','n']
  ]);
  for (const query of [
    'the ape', 'the gorilla', 'ape', 'scary', 'été', 'a', 'after 1991',
    'alien fighting city', 'gorilla fight city', 'monkey city without horror',
    'without prison', 'unwatched after 1990', 'drama under 120 min',
    'science fiction jean legrand', 'science fiction without aliens', 'prison escape', ...known.keys()
  ]) {
    context.query = query;
    const hints = vm.runInContext('searchCandidateHints(query)', context);
    const rows = hints ? await request('candidates', hints, 12) : null;
    if (hints) assert.ok(Array.isArray(rows), query);
    const ranked = `rankFilms(films.map((f,i)=>({f,i})),query).map(({f})=>f.path).join(',')`;
    const expected = vm.runInContext('cachedSearchCandidates=undefined;'+ranked,context);
    if (known.has(query)) assert.equal(expected,known.get(query),query);
    if (rows) {
      context.rowIds = rows;
      vm.runInContext('cachedSearchCandidates={query,films:new Set(rowIds.map(index=>films[index]))}',context);
      assert.equal(vm.runInContext(ranked,context),expected,query);
    }
  }
  assert.equal(await request('candidates', { titles: ['space'], concepts: [] }, 11), null);
  assert.deepEqual(await request('candidates', { titles: ['space'], concepts: [] }, 12), [1]);
  assert.equal(await request('rebuild', [documents[0]], 13), true);
  assert.equal(await request('candidates', { titles: ['space'], concepts: [] }, 12), null);
  assert.deepEqual(await request('candidates', { titles: ['space'], concepts: [] }, 13), []);
  const large = Array.from({ length: 300 }, (_, index) => ['shared title ' + index, index < 15 ? 'cave' : 'mountain']);
  assert.equal(await request('rebuild', large, 14), true);
  assert.equal(await request('candidates', { titles: ['shared'], concepts: [] }, 14), null);
  assert.equal((await request('candidates', { titles: [], concepts: [['cave']] }, 14)).length, 15);

  const browser = fs.readFileSync(path.join(project, 'preview', 'mobile-library.js'), 'utf8');
  const ranking = browser.slice(browser.indexOf('  function rankedCatalogue'), browser.indexOf('  function scheduleCompanionSearch'));
  const paired = vm.createContext({ CineVaultTitleSearch, collection: [
    { id: 'giant', kind: 'movie', title: 'The Giant', subtitle: '1956' },
    { id: 'thing1982', kind: 'movie', title: 'The Thing', subtitle: '1982' },
    { id: 'thing2011', kind: 'movie', title: 'The Thing', subtitle: '2011' },
    { id: 'runner2049', kind: 'movie', title: 'Blade Runner 2049', subtitle: '2017' },
    { id: 'jaws', kind: 'movie', title: 'Jaws', subtitle: '1975' },
    { id: 'chihiro', kind: 'movie', title: 'Spirited Away', aliases: ['千と千尋の神隠し', 'Le Voyage de Chihiro'], subtitle: '2001' },
    { id: 'tv', kind: 'tv', title: 'The Giant', episodes: [{ season: 1, episode: 2, subtitle: 'S01E02 · The bridge' }] }
  ] });
  vm.runInContext(`const { normalizeTitle, titleKeys, titleMatchScore, splitTitleYear } = CineVaultTitleSearch;
    let searchIndex, catalogueSearch, companionResults;\n${ranking}`, paired);
  function pairedResults(query) {
    paired.query = query;
    return vm.runInContext('rankedCatalogue(query, normalizeTitle(query)).map(item => item.id).join(",")', paired);
  }
  for (const [query, expected] of new Map([
    ['the thing 1982', 'thing1982'], ['thing 2011', 'thing2011'], ['the thing 2000', ''],
    ['blade runner 2049', 'runner2049'], ['ant', ''], ['jwas', 'jaws'], ['de chihi', 'chihiro'], ['千と千', 'chihiro'], ['ep 2', 'tv']
  ])) assert.equal(pairedResults(query), expected, query);
  vm.runInContext(`companionResults = { query: 'desert mystery', ranks: new Map([['thing2011', 0], ['thing1982', 1]]) }`, paired);
  assert.equal(pairedResults('desert mystery'), 'thing2011,thing1982');
  vm.runInContext(`companionResults = { query: 'desert mystery', ranks: new Map() }`, paired);
  assert.equal(pairedResults('desert mystery'), '');

  const tvSearch = html.slice(html.indexOf('function tvSeries('), html.indexOf('function openTV('));
  const tvEpisode = { key: 'giant', show: 'The Giant', title: 'The bridge', season: 1, episode: 2, label: 'S01E02' };
  const tv = vm.createContext({ CineVaultTitleSearch, films: [{ title: 'The Giant S01E02', episode: tvEpisode }],
    tvEpisode: film => film.episode, visibleInKidsMode: () => true, storedTVArtwork: () => ({}),
    seriesTitleAliases: episode => [episode.show || episode.title] });
  vm.runInContext(tvSearch, tv);
  assert.equal(vm.runInContext('tvSeries("ant").length', tv), 0);
  assert.equal(vm.runInContext('tvSeries("ep 2")[0].episodes[0].title', tv), 'The bridge');
  console.log('Desktop, FTS5 and paired search checks passed for remakes, title words, aliases, Unicode, typos, filters and exclusions.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => worker.terminate());
