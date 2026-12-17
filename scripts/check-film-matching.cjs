const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  parseTitle, rankMatches, confident, bindingIssues, parseReference, manualLookup, findMatches, tvEpisodeIdentity
} = require('../film-matching.js');

const alien = { id: 348, title: 'Alien', release_date: '1979-05-25', runtime: 117 };
const aliens = { id: 679, title: 'Aliens', release_date: '1986-07-18', runtime: 137 };
const otherAlien = { id: 9000, title: 'Alien', release_date: '2015-07-18', runtime: 111 };
const file = (title, localEvidence = {}) => ({ title, path: '/films/' + title, localEvidence });
const match = (film, candidates) => confident(film, rankMatches(film, candidates));
const page = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

async function run() {
  assert.deepEqual(parseTitle('Alien (1979) [1080p].mp4').aliases, ['Alien']);
  assert.equal(parseTitle('Alien (1979) [1080p].mp4').year, '1979');
  const bladeRunner = parseTitle('Blade Runner (1982) (Final Cut).mkv');
  assert.equal(bladeRunner.year, '1982');
  assert.equal(bladeRunner.edition, 'Final Cut');
  assert.deepEqual(bladeRunner.aliases, ['Blade Runner']);
  assert.deepEqual(parseTitle('Blade Runner - Final Cut (1982).mkv').aliases, ['Blade Runner']);
  assert.equal(parseTitle('[REC] (2007) [1080p].mkv').year, '2007');
  assert.equal(parseTitle('[REC] (2007).mkv').query, '[REC]');
  assert.equal(parseTitle('1917 (2019).mkv').query, '1917');
  const deathRace = parseTitle('Death.Race.2000.1080p.mkv');
  assert.equal(deathRace.query, 'Death Race 2000');
  assert.equal(deathRace.possibleYear, '2000');
  assert.equal(deathRace.year, '');
  assert.equal(match(file('Death Race 2000'), [
    { id: 1, title: 'Death Race', release_date: '2008-01-01', runtime: 100 },
    { id: 2, title: 'Death Race 2000', release_date: '1975-01-01', runtime: 80 }
  ]).id, 2);

  assert.equal(match(file('Alien (1979) [1080p]'), [otherAlien, alien]).id, alien.id);
  assert.equal(match(file('Alien'), [otherAlien, alien]), null);
  assert.equal(match(file('Alien.1979.1080p'), [alien]), null);
  assert.equal(match(file('Alien.1979.1080p', { runtime: 116 }), [alien]).id, alien.id);
  assert.equal(match(file('Alien (1979)', { title: 'Aliens', tagYear: '1986', runtime: 137 }), [aliens, alien]), null);
  assert.ok(rankMatches(file('Alien (1979)', { title: 'Aliens', tagYear: '1986' }), [alien])[0].conflicts.length);
  assert.equal(match(file('Alien (1979)', { title: 'Aliens', runtime: 117 }), [alien]), null);
  assert.equal(match(file('Alien (1979)', { runtime: 145 }), [alien]), null);
  assert.equal(match(file('Alien (1979)', { title: 'Alien: The Eighth Passenger', runtime: 117 }), [
    { ...alien, alternative_titles: { titles: [{ title: 'Alien: The Eighth Passenger' }] } }
  ]).id, alien.id);
  assert.deepEqual(bindingIssues(file('Alien (1979)'), alien), []);
  assert.ok(bindingIssues(file('Alien (1979)', { runtime: 117 }), aliens).includes('Release year disagrees'));
  assert.ok(bindingIssues(file('Alien (1979)', { runtime: 117 }), aliens).includes('Runtime differs by more than 18 min'));
  assert.match(page, /if\(md\(f\)\.id\)|md\(film\)\.id/);
  assert.match(page, /Check saved matches/);
  assert.match(page, /Use match/);

  const requests = [];
  const ocrApi = async (route, params) => {
    requests.push([route, params]);
    if (route === 'search/movie') return { results: params.query === 'Alien' ? [{ ...alien, runtime: undefined }] : [] };
    if (route === 'movie/348') return alien;
    assert.fail('Unexpected OCR request ' + route);
  };
  const ocrOnly = file('Video 142', { runtime: 117 });
  const ocrResults = await findMatches(ocrOnly, {
    api: ocrApi, readEvidence: async film => film.localEvidence, readTitleCard: async () => ['Alien']
  });
  assert.deepEqual(requests.map(([route, params]) => [route, params?.query]), [['search/movie', 'Alien'], ['movie/348', undefined]]);
  assert.equal(match(ocrOnly, ocrResults).id, alien.id);
  assert.equal(match(file('Video 142', { ocr: ['Alien'] }), ocrResults), null);
  assert.equal(match(file('Whatever Else', { runtime: 117, ocr: ['Alien'] }), ocrResults), null);
  const resolved = file('Alien (1979)');
  const fromFilename = await findMatches(resolved, {
    api: ocrApi, readEvidence: async () => ({ runtime: 117 }),
    readTitleCard: () => assert.fail('Resolved filename does not need OCR')
  });
  assert.equal(match(resolved, fromFilename).id, alien.id);

  assert.deepEqual(parseReference('tmdb:348'), { provider: 'tmdb', id: 348 });
  assert.deepEqual(parseReference('https://www.themoviedb.org/movie/348-alien?language=en'), { provider: 'tmdb', id: 348 });
  assert.deepEqual(parseReference('https://www.imdb.com/title/tt0078748/?ref_=test'), { provider: 'imdb', id: 'tt0078748' });
  assert.deepEqual(parseReference('tmdb.org/en-AU/tv/2316-the-office', 'tv'), { provider: 'tmdb', id: 2316 });
  assert.throws(() => parseReference('https://www.themoviedb.org/tv/2316-the-office'));
  assert.throws(() => parseReference('https://www.themoviedb.org@other.example/movie/348'));
  const lookupCalls = [];
  const api = async (route, params) => {
    lookupCalls.push([route, params]);
    if (route === 'movie/348') return alien;
    if (route === 'find/tt0078748') return { movie_results: [alien], tv_results: [{ id: 5, name: 'Different type' }] };
    if (route === 'movie/1917') return { id: 1917, title: 'Numeric ID' };
    if (route === 'search/movie') return { results: [{ id: 530915, title: '1917' }] };
    assert.fail('Unexpected reference request ' + route);
  };
  assert.equal((await manualLookup('tmdb:348', api))[0].id, 348);
  assert.equal((await manualLookup('tt0078748', api))[0].id, 348);
  assert.deepEqual(lookupCalls[1], ['find/tt0078748', { external_source: 'imdb_id' }]);
  assert.deepEqual((await manualLookup('1917', api)).map(result => result.id), [1917, 530915]);
  assert.deepEqual((await manualLookup('1917', api, 'movie', true)).map(result => result.id), [530915]);

  const tv = (title, folder) => tvEpisodeIdentity({ title, path: 'D:\\TV\\' + folder + '\\Season 1\\episode.mkv', libraryKind: 'tv', libraryRoot: 'D:\\TV' });
  const us = tv('The.Office.S01E01E02.Pilot', 'The Office (2005)');
  const uk = tv('The.Office.S01E01-E02.Pilot', 'The Office (2001)');
  assert.equal(us.year, '2005');
  assert.equal(uk.year, '2001');
  assert.notEqual(us.key, uk.key);
  assert.equal(us.oldKey, 'the office');
  assert.equal(us.label, 'S01E01–E02');
  assert.equal(us.title, 'Pilot');
  assert.equal(uk.label, 'S01E01–E02');
  assert.equal(tv('The.Office.S01E01.Pilot', 'The Office 2005').year, '2005');
  assert.equal(tv('The.Office (2001).S01E01.Pilot', 'The Office (2005)').year, '2001');
  assert.equal(tv('Doctor Who 1x04 - 1963', 'Doctor Who').title, '1963');
  assert.equal(tv('E03 Episode three', 'Bluey').season, 1);
  console.log('Film matching and TV identity checks passed.');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
