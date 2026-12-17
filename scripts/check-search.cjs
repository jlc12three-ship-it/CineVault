const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const vm = require('node:vm');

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
  { path: 'h', title: 'City Battles' }
];
const meta = {
  a: { title: 'The Gorilla', genres: ['Drama'], overview: 'A gorilla watches a city burn.' },
  b: { genres: ['Science Fiction'], credits: { cast: [{ name: 'Jean Legrand' }] } },
  c: { genres: ['Romance'], overview: 'Children befriend a tyrannosaurus.' },
  d: { keywords: { keywords: [{ name: 'prison escape' }] } },
  f: { release_date: '1991-01-01' },
  g: { overview: 'A gorilla crosses a city. Two soldiers fight aliens.' },
  h: { overview: 'Gorillas fight predators inside a city.' }
};
const context = vm.createContext({
  films, meta, saved: { d: { watched: true } },
  profileFor: f => f.path === 'b' ? { events: ['A pilot battles fighting alien invaders above a city.'] } : {},
  seedFor: () => [],
  genresOf: f => meta[f.path]?.genres || [],
  titleOf: f => meta[f.path]?.title || f.title,
  md: f => meta[f.path] || {},
  compareFilms: (a, b) => a.title.localeCompare(b.title),
  parseTitle: title => ({ query: title.replace(/\([^)]*\)/g, '').trim() })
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
  assert.equal(await request('rebuild', documents, 12), true);
  for (const query of [
    'the ape', 'the gor', 'the gorilla', 'ape', 'scary', 'été', 'a', 'after 1991',
    'alien fighting city', 'gorilla fight city', 'monkey city without horror',
    'without prison', 'unwatched after 1990', 'drama under 120 min', 'horror drama',
    'science fiction jean legrand', 'science fiction without aliens', 'prison escape'
  ]) {
    context.query = query;
    const hints = vm.runInContext('searchCandidateHints(query)', context);
    const rows = hints ? await request('candidates', hints, 12) : null;
    if (hints) assert.ok(Array.isArray(rows), query);
    const ranked = `rankFilms(films.map((f,i)=>({f,i})),query).map(({f})=>f.path).join(',')`;
    const expected = vm.runInContext('cachedSearchCandidates=undefined;'+ranked,context);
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
  console.log('FTS5 candidate tests passed with title, alias, short, filter and exclusion parity.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => worker.terminate());
