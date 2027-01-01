const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  parseTitle, rankMatches, confident, bindingIssues, framePositions, frameSignature, matchingFrames, runtimeTolerance, isMatchingExtra, parseReference, manualLookup, findMatches, tvEpisodeIdentity
} = require('../film-matching.js');

const alien = { id: 348, title: 'Alien', release_date: '1979-05-25', runtime: 117 };
const aliens = { id: 679, title: 'Aliens', release_date: '1986-07-18', runtime: 137 };
const otherAlien = { id: 9000, title: 'Alien', release_date: '2015-07-18', runtime: 111 };
const potterFirst = { id: 671, title: "Harry Potter and the Philosopher's Stone", release_date: '2001-11-16', runtime: 152 };
const potterSecond = { id: 672, title: 'Harry Potter and the Chamber of Secrets', release_date: '2002-11-13', runtime: 161 };
const jurassic = { id: 329, title: 'Jurassic Park', release_date: '1993-06-11', runtime: 127 };
const hercules = { id: 1, title: 'Hercules', release_date: '2014-07-23', runtime: 98 };
const animatedHercules = { id: 2, title: 'Hercules', release_date: '1997-06-13', runtime: 93 };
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
  const referenced = parseTitle('Alien (1979) {tmdb-348} [imdb-tt0078748].mkv');
  assert.deepEqual(referenced.aliases, ['Alien']);
  assert.deepEqual(referenced.references, [{ provider: 'tmdb', id: 348 }, { provider: 'imdb', id: 'tt0078748' }]);
  assert.equal(parseTitle('tt0078748.mkv').query, '');
  assert.deepEqual(parseTitle('1917.mkv').references, []);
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
  assert.equal(match(file('Amelie (2001)'), [{ id: 1, title: 'Amélie', release_date: '2001-04-25' }]).id, 1);
  assert.equal(match(file('ゴジラ (1954)'), [{ id: 1, title: 'コシラ', release_date: '1954-11-03' }]), null);
  assert.equal(match(file('エイリアン (1979)'), [
    { ...alien, alternative_titles: { results: [{ title: 'エイリアン' }] } }
  ]).id, alien.id);
  assert.equal(match(file('Alien {tmdb-348}'), [otherAlien, alien]).id, alien.id);
  assert.equal(match(file('Alien {tmdb-348} {tmdb-9000}'), [otherAlien, alien]), null);
  assert.equal(match(file('Alien 2015 {tmdb-348}'), [alien]), null);
  assert.equal(match(file('Aliens {tmdb-348}'), [alien]), null);
  assert.equal(match(file('Alien {tmdb-9000}'), [alien]), null);
  assert.deepEqual(bindingIssues(file('Alien (1979)'), alien), []);
  assert.ok(bindingIssues(file('Alien (1979)', { runtime: 117 }), aliens).includes('Release year disagrees'));
  assert.ok(bindingIssues(file('Alien (1979)', { runtime: 117 }), aliens).includes('Runtime differs by more than 18 min'));
  assert.ok(bindingIssues(file('Alien {tmdb-9000}'), alien).includes('Movie ID disagrees with the filename'));
  assert.equal(match(file('Harry.Potter.1.1080p.mkv'), [potterSecond, potterFirst]).id, potterFirst.id);
  assert.equal(match(file('Harry Potter Part II (2002)', { runtime: 161 }), [potterFirst, potterSecond]).id, potterSecond.id);
  assert.equal(match(file('Harry Potter 1 2001', { title: 'Harry Potter 01', runtime: 151 }), [
    { ...potterFirst, title: "Harry Potter and the Sorcerer's Stone" }
  ]).id, potterFirst.id);
  assert.equal(match(file('Harry Potter 1 (2002)'), [potterFirst, potterSecond]), null);
  assert.equal(match(file('Harry Potter 1'), [potterSecond]), null);
  assert.deepEqual(bindingIssues(file('Harry Potter 1', { runtime: 152 }), potterFirst), []);

  const typo = file('Jurrasic Park (1993)', { runtime: 126.7 });
  assert.equal(match(typo, [jurassic]).id, jurassic.id);
  assert.equal(match(file('Jurrasic.Park.1993.1080p.mkv', { title: 'Jurassic Park', runtime: 127 }), [jurassic]).id, jurassic.id);
  assert.deepEqual(bindingIssues(typo, jurassic), []);
  assert.equal(match(file('Jurrasic Park', { runtime: 127 }), [jurassic]), null);
  assert.equal(match(file('Jurrasic Park (1994)', { runtime: 127 }), [jurassic]), null);
  assert.equal(match(file('Jurrasic Park (1993)', { runtime: 132 }), [jurassic]), null);
  assert.equal(match(file('Jurrasic Park (1993)', { runtime: 127, title: 'The Lost World' }), [jurassic]), null);
  assert.equal(match(file('Jurrasic Park 2 (1993)', { runtime: 127 }), [jurassic]), null);
  assert.equal(match(typo, [jurassic, { ...jurassic, id: 11111, title: 'Jurrasik Park' }]), null);
  assert.equal(match(typo, [jurassic, { ...jurassic, id: 11111, runtime: undefined }]), null);
  assert.equal(match(typo, [jurassic, { ...jurassic, id: 11111, runtime: 145 }]).id, jurassic.id);
  const runtimeFilm = file('Hercules', { runtime: 97 });
  assert.equal(match(runtimeFilm, [animatedHercules, hercules]).id, hercules.id);
  assert.equal(match(file('Hercules', { runtime: 96 }), [hercules, animatedHercules]).id, hercules.id);
  assert.equal(match(file('Hercules', { runtime: 100 }), [hercules, animatedHercules]).id, hercules.id);
  assert.equal(match(file('Hercules', { runtime: 100.05 }), [hercules, animatedHercules]), null);
  const sameLengthHercules = { ...animatedHercules, runtime: 96 };
  assert.equal(match(runtimeFilm, [hercules, sameLengthHercules]), null);
  assert.equal(match(runtimeFilm, [hercules, { ...animatedHercules, runtime: undefined }]), null);
  assert.equal(match(file('Hercules', { runtime: 102, title: 'Hercules', tagYear: '2014' }), [hercules, animatedHercules]).id, hercules.id);
  assert.equal(match(file('Hercules', { runtime: 102 }), [hercules]), null);
  assert.equal(match(file('Hercuels', { runtime: 97, ocr: ['Hercules'] }), [hercules]).id, hercules.id);
  assert.equal(match(file('Hercuels', { runtime: 100.05, ocr: ['Hercules'] }), [hercules]), null);
  assert.equal(match(file('Park Jurassic (1993)', { runtime: 126 }), [jurassic]).id, jurassic.id);
  assert.equal(match(file('Park Jurassic', { runtime: 126 }), [jurassic]), null);
  assert.equal(match(file('Park Jurassic 2 (1993)', { runtime: 126 }), [jurassic]), null);
  assert.equal(match(file('Jurassic.Park.1993.WEB-DL.DDP5.1-release.mkv', { runtime: 128 }), [jurassic]).id, jurassic.id);
  assert.equal(rankMatches(file('Park Jurassic (1993)', { runtime: 126 }), [jurassic])[0].titleTier, 'reordered');
  assert.equal(rankMatches(file('Jurassic.Park.1080p.mkv', { runtime: 126 }), [jurassic])[0].titleTier, 'cleaned');
  assert.equal(rankMatches(typo, [jurassic])[0].titleTier, 'spelling');

  // Three distinct scenes, the same scenes with small decode differences, and a clip of repeated shots.
  const signature = (kind, drift = 0) => {
    const bitmap = Buffer.alloc(24 * 24 * 4, 255);
    for (let index = 0; index < 24 * 24; index++) {
      const x = index % 24, y = Math.floor(index / 24);
      const stripes = [x, y, x + y][kind];
      const value = (Math.floor(stripes / 3) % 2 ? 160 : 70) + drift + index % 7;
      bitmap.fill(value, index * 4, index * 4 + 3);
    }
    return frameSignature(bitmap);
  };
  const scenes = framePositions.map((_, index) => signature(index));
  const reencoded = framePositions.map((_, index) => signature(index, 9));
  assert.equal(matchingFrames(scenes, reencoded), true);
  assert.equal(matchingFrames(scenes, [reencoded[0], reencoded[2], reencoded[1]]), false);
  assert.equal(matchingFrames([scenes[0], scenes[0], scenes[0]], [scenes[0], scenes[0], scenes[0]]), false);
  assert.equal(frameSignature(Buffer.alloc(24 * 24 * 4)), null);
  assert.equal(matchingFrames(scenes, [null, reencoded[1], reencoded[2]]), false);

  let visualChecks = 0;
  const movieApi = async route => route === 'search/movie' ? { results: [hercules, sameLengthHercules] }
    : route === 'movie/1' ? hercules : sameLengthHercules;
  const visualFallback = file('Hercules', { runtime: 97 });
  const visualResults = await findMatches(visualFallback, {
    api: movieApi, readEvidence: async film => film.localEvidence,
    readTitleCard: async () => ['Hercules'],
    readReferenceFrames: async (_, candidates) => {
      visualChecks++;
      assert.equal(candidates.length, 2);
      return [hercules.id];
    }
  });
  assert.equal(visualChecks, 1);
  assert.equal(match(visualFallback, visualResults).id, hercules.id);
  visualFallback.referenceMatchIds.push(sameLengthHercules.id);
  assert.equal(match(visualFallback, visualResults), null);
  const explicitConflict = { ...file('Hercules (2014)', { runtime: 97 }), referenceMatchIds: [sameLengthHercules.id] };
  assert.equal(match(explicitConflict, [sameLengthHercules]), null);

  const knownCopy = { ...file('Hercules (2014)', { runtime: 98 }), fileSignature: 'known' };
  const readFrames = [], frameCache = new Map();
  const createMatcher = vm.runInNewContext(
    page.slice(page.indexOf('function createReferenceMatcher()'), page.indexOf('async function desktopTitleEvidence(')) +
      '\ncreateReferenceMatcher',
    { films: [knownCopy], md: () => hercules, rankMatches, runtimeTolerance, framePositions, matchingFrames,
      stop: false, status() {}, dbGet: async key => frameCache.get(key), dbPut: async (key, value) => frameCache.set(key, value),
      window: { desktop: { probeReferenceFrame: async (path, position) => {
        readFrames.push(path);
        return (path === knownCopy.path ? scenes : reencoded)[framePositions.indexOf(position)];
      } } } }
  );
  const matchWithLocal = createMatcher();
  assert.equal((await matchWithLocal(runtimeFilm, [animatedHercules])).length, 0);
  assert.equal(readFrames.length, 0);
  assert.deepEqual([...(await matchWithLocal(runtimeFilm, [hercules, animatedHercules]))], [hercules.id]);
  assert.equal(readFrames.length, 6);
  assert.deepEqual([...(await matchWithLocal(runtimeFilm, [hercules]))], [hercules.id]);
  assert.equal(readFrames.length, 9, 'The known copy should use cached frames on the second comparison');
  assert.equal(isMatchingExtra(file('Jurassic Park - Trailer [1080p].mkv')), true);
  assert.equal(isMatchingExtra(file('Jurassic Park [Sample].mkv')), true);
  assert.equal(isMatchingExtra({ ...file('Cast interview'), path: '/films/Jurassic Park/Extras/Cast interview.mkv', libraryRoot: '/films' }), true);
  assert.equal(isMatchingExtra(file('Trailer (2021).mkv')), false);
  assert.equal(isMatchingExtra(file('Sample [tmdb-329].mkv')), false);
  assert.equal(isMatchingExtra(file('Short Film (1993)', { runtime: 5 })), false);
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

  const metadataRequests = [];
  const find = film => findMatches(film, {
    readEvidence: async () => ({}),
    readTitleCard: () => assert.fail('Strong file evidence does not need OCR'),
    api: async (route, params) => {
      metadataRequests.push(route);
      if (route === 'movie/348') return { ...alien, imdb_id: 'tt0078748' };
      if (route === 'find/tt0078748') return { movie_results: [alien] };
      if (route === 'search/movie' && params.year === '1979') return { results: [alien, aliens, { id: 2, title: 'Alien Attack' }] };
      assert.fail('Unexpected metadata request ' + route);
    }
  });
  const exact = file('Alien (1979) {tmdb-348}');
  assert.equal(match(exact, await find(exact)).id, alien.id);
  assert.deepEqual(metadataRequests.splice(0), ['movie/348']);
  const imdbFilename = file('tt0078748.mkv');
  assert.equal(match(imdbFilename, await find(imdbFilename)).id, alien.id);
  assert.deepEqual(metadataRequests.splice(0), ['find/tt0078748', 'movie/348']);
  assert.equal(match(resolved, await find(resolved)).id, alien.id);
  assert.deepEqual(metadataRequests, ['search/movie', 'movie/348']);
  const aliasCalls = [];
  const aliasFilm = file('Harry Potter 1', { runtime: 152 });
  const aliasResults = await findMatches(aliasFilm, {
    api: async (route, params) => {
      aliasCalls.push([route, params]);
      return route === 'search/movie' ? { results: [{ ...potterFirst, runtime: undefined }, potterSecond] } : potterFirst;
    },
    readEvidence: async film => film.localEvidence,
    readTitleCard: () => assert.fail('Verified series alias should not launch frame recognition')
  });
  assert.equal(match(aliasFilm, aliasResults).id, potterFirst.id);
  assert.equal(aliasCalls[0][1].query, potterFirst.title);
  assert.equal(aliasCalls[0][1].year, '2001');
  assert.equal(aliasCalls.length, 2);
  const fallbackCalls = [];
  const fallbackResults = await findMatches(typo, {
    api: async (route, params) => {
      fallbackCalls.push([route, params]);
      if (route === 'movie/329') return jurassic;
      return { results: params.query === 'Park' && params.year === '1993' ? [{ ...jurassic, runtime: undefined }] : [] };
    },
    readEvidence: async film => film.localEvidence,
    readTitleCard: () => assert.fail('Verified spelling correction should not launch frame recognition')
  });
  assert.equal(match(typo, fallbackResults).id, jurassic.id);
  assert.ok(fallbackCalls.some(([route, params]) => route === 'search/movie' && params.query === 'Park'));

  const alreadyMatched = file('Already matched');
  const skipped = file('Skipped by viewer');
  const trailer = file('Jurassic Park - Trailer');
  const unavailable = file('Unavailable lookup');
  const queue = Object.fromEntries([typo, trailer, skipped, unavailable].map(item => [item.path, []]));
  const lookedUp = [];
  const matchedPaths = [];
  const statusMessages = [];
  const sandbox = {
    films: [alreadyMatched, skipped, trailer, unavailable, typo],
    running: false, stop: false, matchProgress: {}, queue, md: item => ({ id: item === alreadyMatched ? 1 : undefined }),
    householdFilmDetails: { [skipped.path]: { reviewSkipped: true } },
    window: {}, render() {}, refreshMatchProgress() {}, saveQueue() {},
    tvEpisode: tvEpisodeIdentity, isMatchingExtra, rankMatches, confident,
    lookup(item, retry) {
      assert.equal(retry, true);
      lookedUp.push(item.path);
      if (item === unavailable) throw Error('TMDB returned HTTP 502');
      return [jurassic];
    },
    api: async () => jurassic,
    storeFilmMatch(item, movie) {
      matchedPaths.push([item.path, movie.id]);
      delete queue[item.path];
    },
    status: value => statusMessages.push(value)
  };
  const start = page.indexOf('function fullMovieMatch(');
  const end = page.indexOf('async function approve(', start);
  assert.ok(start >= 0 && end > start);
  await vm.runInNewContext(page.slice(start, end) + '\nretryQueue()', sandbox);
  assert.deepEqual(lookedUp, [unavailable.path, typo.path]);
  assert.deepEqual(matchedPaths, [[typo.path, jurassic.id]]);
  assert.deepEqual(Object.keys(queue).sort(), [skipped.path, unavailable.path].sort());
  assert.match(statusMessages.at(-1), /1 new matches.*1 lookup failures/);

  assert.deepEqual(parseReference('tmdb:348'), { provider: 'tmdb', id: 348 });
  assert.deepEqual(parseReference('imdb:TT0078748'), { provider: 'imdb', id: 'tt0078748' });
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
  const nestedEpisode = (title, folder) => tvEpisodeIdentity({ title, path: `/TV/Bluey (2018)/${folder}/${title}.mkv`, libraryKind: 'tv', libraryRoot: '/TV' });
  assert.equal(nestedEpisode('E03 Episode three', 'S01/1080p').key, 'bluey (2018)');
  assert.equal(nestedEpisode('E03 Episode three', 'Series 2').label, 'S02E03');
  assert.equal(nestedEpisode('E03 Episode three', 'Specials').label, 'S00E03');
  console.log('Film matching and TV identity checks passed.');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
