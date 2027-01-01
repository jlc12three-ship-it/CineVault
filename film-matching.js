'use strict';

(function loadFilmMatching() {
  const runtimeTolerance = 2;
  const framePositions = Object.freeze([300, 900, 1500]);
  const yearPattern = /^(?:18|19|20)\d{2}$/;
  const extension = /\.(?:mp4|mkv|avi|mov|wmv|m4v|webm|mpg|mpeg|ts|m2ts|vob|flv|asf|ogv|3gp)$/i;
  const technical = /(?:^|\s)(?:\d{3,4}[pi]|[248]k|uhd|blu[ -]?ray|blu[ -]?rip|brrip|bdrip|web[ -]?(?:rip|dl)|hdtv|(?:x|h[ .-]?)26[45]|hevc|av1|remux|dvdrip|ddp[257]|aac[257]|truehd|hdr10\+?|dolby vision)\b/i;
  const edition = /(?:collector'?s edition|director'?s cut|extended(?: edition| cut)?|final cut|theatrical (?:cut|edition|version)|special edition|ultimate cut|unrated(?: (?:cut|edition))?|remastered)/i;
  const bracketEdition = new RegExp('^' + edition.source + '$', 'i');
  const trailingEdition = new RegExp('(?:\\s|^)' + edition.source + '$', 'i');

  const clean = text => String(text ?? '').replace(/\.(?=[\p{L}\p{N}])/gu, ' ').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  const unique = values => [...new Set(values.filter(Boolean))];
  const trim = text => text.replace(/^[\s–—-]+|[\s–—-]+$/g, '');
  const romans = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
  const numberedSeries = {
    harrypotter: [
      [2001, 'Harry Potter and the Philosopher\'s Stone', 'Harry Potter and the Sorcerer\'s Stone'],
      [2002, 'Harry Potter and the Chamber of Secrets'],
      [2004, 'Harry Potter and the Prisoner of Azkaban'],
      [2005, 'Harry Potter and the Goblet of Fire'],
      [2007, 'Harry Potter and the Order of the Phoenix'],
      [2009, 'Harry Potter and the Half-Blood Prince'],
      [2010, 'Harry Potter and the Deathly Hallows: Part 1'],
      [2011, 'Harry Potter and the Deathly Hallows: Part 2']
    ],
    lordoftherings: [
      [2001, 'The Lord of the Rings: The Fellowship of the Ring'],
      [2002, 'The Lord of the Rings: The Two Towers'],
      [2003, 'The Lord of the Rings: The Return of the King']
    ],
    hobbit: [
      [2012, 'The Hobbit: An Unexpected Journey'],
      [2013, 'The Hobbit: The Desolation of Smaug'],
      [2014, 'The Hobbit: The Battle of the Five Armies']
    ]
  };
  const referenceKey = ({ provider, id }) => `${provider}:${id}`;

  function explicitReference(input) {
    const imdb = /^(?:imdb[\s:#-]+)?(tt\d{7,12})$/i.exec(input);
    if (imdb) return { provider: 'imdb', id: imdb[1].toLowerCase() };
    const tmdb = /^tmdb[\s:#-]+([1-9]\d{0,9})$/i.exec(input);
    if (tmdb) return { provider: 'tmdb', id: Number(tmdb[1]) };
    return null;
  }

  function normalizedTitle(value) {
    return String(value || '').normalize('NFKD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/\b(?:part|chapter)\s+(?=(?:[ivx]+|[0-9]+)\b)/g, '')
      .replace(/\b(ii|iii|iv|v|vi|vii|viii|ix|x)\b/g, word => romans[word]);
  }

  function titleKey(value) {
    return normalizedTitle(value).replace(/[^\p{L}\p{N}\p{M}]/gu, '');
  }

  function reorderedTitle(first, second) {
    const words = value => normalizedTitle(value).replace(/['’]/g, '')
      .match(/[\p{L}\p{N}\p{M}]+/gu)?.sort() || [];
    const left = words(first), right = words(second);
    return left.length >= 2 && left.length === right.length &&
      left.filter(word => !/^(?:the|a|an|and|of|in|to|for)$/.test(word)).length >= 2 &&
      left.every((word, index) => word === right[index]);
  }

  function compatibleTitle(first, second) {
    const key = titleKey(first);
    if (!key) return false;
    if (key === titleKey(second)) return true;
    const withoutArticle = value => titleKey(String(value || '').replace(/^(?:the|a|an)\s+/i, ''));
    const shortKey = withoutArticle(first);
    return shortKey.length >= 5 && shortKey === withoutArticle(second);
  }

  function installmentFor(title) {
    const match = /^(.+?)\s+(?:(?:part|chapter)\s+)?(0?[1-9]|i|ii|iii|iv|v|vi|vii|viii)$/i.exec(title);
    if (!match) return null;
    const [, name, number] = match;
    const key = titleKey(name.replace(/^the\s+/i, ''));
    const index = Number(number) || (number.toLowerCase() === 'i' ? 1 : romans[number.toLowerCase()]);
    const entry = Object.hasOwn(numberedSeries, key) && numberedSeries[key][index - 1];
    return entry ? { year: String(entry[0]), titles: entry.slice(1) } : null;
  }

  function nearTitle(first, second) {
    const left = titleKey(first), right = titleKey(second);
    const length = Math.max(left.length, right.length);
    const limit = Math.min(left.length, right.length) >= 11 ? 2 : 1;
    if (Math.min(left.length, right.length) < 6 || length > 150 || left === right ||
        Math.abs(left.length - right.length) > limit || !/^[a-z0-9]+$/.test(left) ||
        !/^[a-z0-9]+$/.test(right) || left.replace(/[^0-9]/g, '') !== right.replace(/[^0-9]/g, '')) return false;
    let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
    let beforePrevious;
    for (let row = 1; row <= left.length; row++) {
      const current = [row];
      for (let col = 1; col <= right.length; col++) {
        let distance = Math.min(previous[col] + 1, current[col - 1] + 1,
          previous[col - 1] + Number(left[row - 1] !== right[col - 1]));
        if (row > 1 && col > 1 && left[row - 1] === right[col - 2] && left[row - 2] === right[col - 1]) {
          distance = Math.min(distance, beforePrevious[col - 2] + 1);
        }
        current.push(distance);
      }
      beforePrevious = previous;
      previous = current;
    }
    return previous.at(-1) <= limit;
  }

  function parseTitle(value) {
    const original = String(value ?? '').replace(extension, '');
    const raw = clean(original);
    const editions = [];
    const references = new Map();
    const standaloneReference = explicitReference(raw);
    if (standaloneReference) references.set(referenceKey(standaloneReference), standaloneReference);
    let title = standaloneReference ? '' : raw.replace(/\(([^()]*)\)|\[([^\[\]]*)\]|\{([^{}]*)\}/g, (group, parens, brackets, braces, offset) => {
      const content = (parens ?? brackets ?? braces).trim();
      const reference = explicitReference(content);
      if (reference) {
        references.set(referenceKey(reference), reference);
        return ' ';
      }
      if (technical.test(content) || /^(?:(?:aac|dts|ac3|ddp|atmos|proper|repack|multi|dual audio)\b.*)$/i.test(content)
          || /^(?:eng|english|subs?|en|fr|fra|de|deu|es|spa|ita|rus|jpn|chi|chs|cht)$/i.test(content)) return ' ';
      if (bracketEdition.test(content)) {
        editions.push(content);
        return ' ';
      }
      if (offset === 0 && !yearPattern.test(content) && parens === undefined) {
        const after = raw.slice(group.length).replace(/[([{][^)\]}]+[)\]}]/g, '');
        if (/\p{L}/u.test(after.split(technical)[0])) return ' ';
      }
      return group;
    });

    const technicalTail = title.search(technical);
    if (technicalTail > 0) title = title.slice(0, technicalTail);
    function trimEdition(text) {
      const suffix = trailingEdition.exec(text);
      if (!suffix || suffix.index === 0) return text;
      editions.push(suffix[0].trim());
      return trim(text.slice(0, suffix.index));
    }
    title = trimEdition(trim(clean(title)));

    const markedYear = /\s*(?:\(((?:18|19|20)\d{2})\)|\[((?:18|19|20)\d{2})\]|\{((?:18|19|20)\d{2})\})$/.exec(title);
    const year = markedYear?.index > 0 ? markedYear[1] || markedYear[2] || markedYear[3] : '';
    if (year) title = trimEdition(trim(title.slice(0, markedYear.index)));
    const possibleYear = !year && /\s+((?:18|19|20)\d{2})$/.exec(title);
    const yearGuess = possibleYear ? possibleYear[1] : '';
    const strippedYear = possibleYear ? trim(title.slice(0, possibleYear.index)) : '';
    const parts = [];
    const base = trim(clean(title.replace(/\s*\(([^()]+)\)|\s*\[([^\[\]]+)\]/g, (_, a, b) => {
      const alternative = a ?? b;
      if (titleKey(alternative).length > 2 && /\p{L}/u.test(alternative)) parts.push(alternative);
      return ' ';
    })));
    const query = base || title || (references.size ? '' : raw);
    const installment = installmentFor(query) || installmentFor(strippedYear);
    const knownAlias = year === '1971' && compatibleTitle(query, 'Charlie and the Chocolate Factory')
      ? 'Willy Wonka & the Chocolate Factory' : '';
    const primary = unique([...(installment?.titles || []), query, title, ...parts, knownAlias]);
    const numbered = query.match(/^(.+?)\s+(?:part\s+)?(?:\d{1,2}|[ivx]{1,4})\s*[:–—-]\s*(\S.+)$/i);
    const first = query.match(/^(.{5,}?)\s+(?:part\s+)?1$/i);
    const numberedAliases = unique([numbered && numbered[1] + ': ' + numbered[2], first && first[1]]);
    const weak = unique([strippedYear, ...numberedAliases]).filter(alias => !primary.includes(alias));
    return { query, year, possibleYear: yearGuess, datedTitle: strippedYear, installment,
      cleaned: Boolean(technicalTail > 0 || editions.length || /[._]/.test(original) && original !== raw || /^[[{]/.test(raw) && title !== raw),
      edition: unique(editions).join(', '), aliases: [...primary, ...weak], primary, weak, numberedAliases, references: [...references.values()] };
  }

  function isMatchingExtra(film) {
    const parsed = parseTitle(film.title);
    if (parsed.references.length) return false;
    const directory = String(film.path || '').replace(/\\/g, '/').split('/').slice(0, -1);
    const root = String(film.libraryRoot || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const folders = root ? directory.slice(root.split('/').length) : directory.slice(-1);
    const marker = /^(?:samples?|trailers?|teasers?|featurettes?|extras?|bonus(?: features)?|deleted scenes|behind the scenes)$/i;
    if (folders.some(folder => marker.test(clean(folder)))) return true;
    if (!parsed.year && /^(?:sample|preview|trailer|teaser)(?:\s*\d+)?$/i.test(parsed.query)) return true;
    const raw = clean(String(film.title || '').replace(extension, ''));
    return /\[(?:sample|trailer|teaser|featurette)\]/i.test(raw) ||
      /\s+[–—-]\s+(?:sample|trailer|teaser|featurette|deleted scenes|behind the scenes)$/i.test(parsed.query);
  }

  function usefulTitle(value) {
    const title = clean(value);
    return Boolean(titleKey(title)) && !/^(?:\d{7,}|[a-f\d]{12,}|(?=[A-Za-z\d-]*\d)[A-Za-z\d-]{24,})$/i.test(title)
      && !/^(?:movie|video|film|untitled|recording|title|sample|img|mov|dsc|clip|vts|unknown|file|vid|capture)(?:[ -]*\d+)*$/i.test(title);
  }

  function namesFor(movie) {
    const alternatives = movie.alternative_titles?.titles || movie.alternative_titles?.results;
    return unique([
      movie.title, movie.original_title,
      ...(Array.isArray(alternatives) ? alternatives.map(item => item?.title) : []),
      ...(Array.isArray(movie.search_aliases) ? movie.search_aliases : [])
    ]);
  }

  function evidenceFor(film) {
    const parsed = parseTitle(film.title);
    const evidence = film.localEvidence || {};
    const embeddedYear = String(evidence.tagYear ?? '');
    const tag = parseTitle(evidence.title);
    return {
      parsed, evidence, tag,
      hasFilename: usefulTitle(parsed.query), hasTag: usefulTitle(tag.query),
      tagYear: yearPattern.test(embeddedYear) ? embeddedYear : tag.year,
      titlesAgree: parsed.aliases.some(first => tag.aliases.some(second => compatibleTitle(first, second))),
      visualTitles: ocrQueries(evidence.ocr),
      conflictingReferences: new Set(parsed.references.map(reference => reference.provider)).size !== parsed.references.length
    };
  }

  function matchingSignals(movie, local, referenceFrames) {
    const { parsed, evidence, hasFilename, hasTag, tag, tagYear, titlesAgree, visualTitles, conflictingReferences } = local;
    const names = namesFor(movie);
    const matches = titles => titles.some(title => names.some(name => compatibleTitle(title, name)));
    const filename = hasFilename && matches(parsed.primary);
    const weak = hasFilename && !filename && matches(parsed.weak);
    const tagged = hasTag && matches(tag.primary);
    const visual = matches(visualTitles);
    const frames = referenceFrames === true;
    const movieIds = { tmdb: movie.id, imdb: String(movie.imdb_id || '').toLowerCase() };
    const identified = parsed.references.length > 0 && parsed.references.every(({ provider, id }) => movieIds[provider] === id);
    const actualYear = /^\d{4}/.exec(movie.release_date || '')?.[0] || '';
    const aliasYear = parsed.installment?.year || tag.installment?.year;
    const year = parsed.year || tagYear || aliasYear;
    const yearOK = !year || year === actualYear;
    const delta = Number.isFinite(evidence.runtime) && evidence.runtime > 0 && Number.isFinite(movie.runtime) && movie.runtime > 0
      ? Math.abs(evidence.runtime - movie.runtime) : null;
    const closeRuntime = delta !== null && delta <= runtimeTolerance;
    const possibleName = parsed.datedTitle || parsed.query;
    const reordered = hasFilename && !filename && !weak && names.some(name => reorderedTitle(possibleName, name));
    const near = hasFilename && !filename && !weak && !reordered && names.some(name => nearTitle(possibleName, name));
    const nearTag = hasTag && !tagged && names.some(name => nearTitle(tag.datedTitle || tag.query, name));
    const typoYear = year || parsed.possibleYear;
    const matchingYear = Boolean(typoYear && typoYear === actualYear);
    const possibleYearConflict = !filename && parsed.possibleYear && actualYear && parsed.possibleYear !== actualYear;
    const typoVerified = (near || reordered) && !possibleYearConflict &&
      (frames || closeRuntime && (matchingYear || tagged || visual));
    const supportedFilename = filename || weak && !possibleYearConflict || typoVerified;
    const supportedTag = tagged || nearTag && closeRuntime && (matchingYear || frames || visual);
    const titleTier = filename ? (parsed.installment ? 'series' : parsed.cleaned ? 'cleaned' : 'exact')
      : reordered ? 'reordered' : near ? 'spelling' : weak ? 'possible' : '';
    const conflicts = [];
    if (conflictingReferences) conflicts.push('Filename contains conflicting movie IDs');
    else if (parsed.references.some(({ provider, id }) => movieIds[provider] && movieIds[provider] !== id)) conflicts.push('Movie ID disagrees with the filename');
    if (parsed.year && tagYear && parsed.year !== tagYear) conflicts.push('Filename and embedded release years disagree');
    if (aliasYear && (parsed.year || tagYear || parsed.possibleYear) && aliasYear !== (parsed.year || tagYear || parsed.possibleYear)) {
      conflicts.push('Series number and release year disagree');
    }
    if (year && actualYear && year !== actualYear) conflicts.push('Release year disagrees');
    if (possibleYearConflict && (weak || reordered || near)) conflicts.push('Possible filename year disagrees');
    if (hasFilename && hasTag && !titlesAgree && !(supportedTag && supportedFilename)) {
      conflicts.push('Filename and embedded titles disagree');
    }
    if (hasFilename && !supportedFilename && (tagged || visual || frames || identified)) conflicts.push('Filename title disagrees with this candidate');
    if (hasTag && !supportedTag && (filename || weak || visual || frames || identified) && !conflicts.includes('Filename and embedded titles disagree')) {
      conflicts.push('Embedded title disagrees with this candidate');
    }
    if (delta !== null && delta > 18) conflicts.push('Runtime differs by more than 18 min');
    return { filename, weak, tagged, visual, frames, identified, near, reordered, titleTier, supportedFilename, supportedTag,
      typoYear, typoVerified, year, actualYear, yearOK, matchingYear, delta, closeRuntime, conflicts };
  }

  function rankMatches(film, results, local = evidenceFor(film)) {
    const anime = /[\\/](?:anime|animation)[\\/]/i.test(film.path || '');
    return results.map(r => {
      const signals = matchingSignals(r, local, film.referenceMatchIds?.includes(r.id));
      const { filename, weak, tagged, visual, frames, identified, reordered, near, matchingYear, delta, closeRuntime, conflicts } = signals;
      const animation = (r.genre_ids || []).includes(16) || (r.genres || []).some(genre => genre.id === 16);
      const score = (identified ? 140 : 0) + (filename ? 100 : reordered ? 55 : near ? 45 : weak ? 40 : 0)
        + (tagged ? 85 : 0) + (visual ? 65 : 0) + (frames ? 180 : 0)
        + (matchingYear ? 35 : 0) + (closeRuntime ? 35 : delta !== null && delta <= 8 ? 15 : 0)
        + (anime && animation ? 10 : 0)
        + Math.min(15, Math.log10(1 + (r.vote_count || 0)) * 4) - conflicts.length * 55;
      return { r, ...signals, exact: filename || tagged, animation, score };
    }).sort((a, b) => b.score - a.score);
  }

  const titleCandidate = candidate => candidate.filename || candidate.weak || candidate.tagged || candidate.visual ||
    candidate.reordered || candidate.near;

  function confident(film, ranked, local = evidenceFor(film)) {
    const { parsed, hasFilename, hasTag } = local;
    if (parsed.references.length) {
      const identified = ranked.filter(candidate => candidate.identified);
      const exact = identified[0];
      return identified.length === 1 && !exact.conflicts.length && exact.yearOK ? exact.r : null;
    }
    const corroborated = ({ filename, weak, tagged, visual, frames, typoVerified, matchingYear, delta, closeRuntime }) => {
      if (frames) return closeRuntime;
      if (filename) return delta === null || closeRuntime || delta <= 8 && (matchingYear || tagged || visual);
      if (weak) return closeRuntime && (visual || tagged || matchingYear || !parsed.possibleYear);
      if (typoVerified) return true;
      if (tagged) return !hasFilename && (closeRuntime || matchingYear && (delta === null || delta <= 8) || visual && delta === null);
      return visual && !hasFilename && !hasTag && (closeRuntime || matchingYear && (delta === null || delta <= 8));
    };
    const contenders = ranked.filter(candidate => (titleCandidate(candidate) || candidate.frames) &&
      (candidate.yearOK || !candidate.actualYear) &&
      !candidate.conflicts.includes('Possible filename year disagrees'));
    // A plausible candidate without a year or runtime cannot be ruled out by that missing field.
    const reliable = contenders.filter(candidate => !candidate.conflicts.length && candidate.yearOK && corroborated(candidate));
    const verified = reliable.filter(candidate => candidate.frames);
    if (verified.length === 1 && contenders.filter(candidate => candidate.frames).length === 1) return verified[0].r;
    if (verified.length > 1) return null;
    if (reliable.length === 1 && contenders.length === 1) return reliable[0].r;
    const close = reliable.filter(candidate => candidate.closeRuntime);
    if (close.length === 1 && contenders.every(other => other === close[0] || other.delta !== null && !other.closeRuntime)) return close[0].r;
    const dated = reliable.filter(candidate => candidate.matchingYear);
    if (dated.length === 1 && contenders.every(other => other === dated[0] ||
        other.actualYear && other.actualYear !== dated[0].actualYear)) return dated[0].r;
    const exact = reliable.filter(candidate => candidate.filename);
    if (exact.length === 1 && contenders.every(other => other === exact[0] ||
        !other.filename && !other.tagged && !other.visual && !other.frames && !other.closeRuntime)) return exact[0].r;
    return null;
  }

  function bindingIssues(film, movie) {
    if (!movie?.id) return [];
    const local = evidenceFor(film);
    const frames = Boolean(film.fileSignature && film.fileSignature === movie.reference_match_signature);
    const { supportedFilename, supportedTag, conflicts } = matchingSignals(movie, local, frames);
    const issues = [...conflicts];
    if (local.hasFilename && !supportedFilename && !issues.some(issue => issue.includes('Filename'))) issues.push('Saved title differs from the filename');
    if (local.hasTag && !supportedTag && !issues.some(issue => /embedded title/i.test(issue))) issues.push('Saved title differs from the embedded title');
    return issues;
  }

  function frameSignature(bitmap) {
    const size = 24 * 24;
    if (bitmap?.length !== size * 4) return null;
    const luma = Array.from({ length: size }, (_, index) => {
      const offset = index * 4;
      const [blue, green, red] = [bitmap[offset], bitmap[offset + 1], bitmap[offset + 2]];
      return Math.round(.0722 * blue + .7152 * green + .2126 * red);
    });
    const mean = luma.reduce((sum, value) => sum + value, 0) / size;
    const spread = Math.sqrt(luma.reduce((sum, value) => sum + (value - mean) ** 2, 0) / size);
    const detail = luma.reduce((sum, value, index) => sum
      + (index % 24 ? Math.abs(value - luma[index - 1]) : 0)
      + (index >= 24 ? Math.abs(value - luma[index - 24]) : 0), 0) / size;
    return mean >= 16 && mean <= 239 && spread >= 16 && detail >= 7 ? luma : null;
  }

  function frameSimilarity(first, second) {
    if (!Array.isArray(first) || !Array.isArray(second) || first.length !== 576 || second.length !== 576) return 0;
    const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
    const leftMean = mean(first), rightMean = mean(second);
    if (Math.abs(leftMean - rightMean) > 26) return 0;
    let leftSquare = 0, rightSquare = 0, covariance = 0;
    for (let index = 0; index < first.length; index++) {
      const left = first[index] - leftMean, right = second[index] - rightMean;
      leftSquare += left * left;
      rightSquare += right * right;
      covariance += left * right;
    }
    return covariance / Math.sqrt(leftSquare * rightSquare) || 0;
  }

  function matchingFrames(first, second) {
    return first?.length === framePositions.length && second?.length === framePositions.length &&
      first.every((frame, i) => frameSimilarity(frame, second[i]) >= .96) &&
      first.every((frame, i) => first.slice(i + 1).every(other => frameSimilarity(frame, other) < .8));
  }

  function ocrQueries(blocks) {
    const queries = [];
    for (const block of Array.isArray(blocks) ? blocks : []) {
      const lines = String(block).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const valid = text => text.length >= 4 && text.length <= 90
        && /^[\p{L}\p{N}\p{M}\s&'’:.!,?–—-]+$/u.test(text)
        && /\p{L}/u.test(text) && text.split(/\s+/).length <= 9
        && !/\b(?:presents|productions?|pictures|in association with|directed by|written by|copyright)\b/i.test(text);
      if (lines.length > 1 && lines.length <= 3 && lines.every(valid) && valid(lines.join(' '))) queries.push(lines.join(' '));
      queries.push(...lines.filter(valid));
    }
    const byKey = new Map();
    for (const query of queries) if (!byKey.has(titleKey(query))) byKey.set(titleKey(query), query);
    return [...byKey.values()].slice(0, 6);
  }

  function parseReference(value, kind = 'movie') {
    const input = value.trim();
    const explicit = explicitReference(input);
    if (explicit) return explicit;
    const tmdb = input.match(/^([1-9]\d{0,9})$/);
    if (tmdb) return { provider: 'tmdb', id: Number(tmdb[1]) };
    if (!/^(?:https?:\/\/|(?:www\.|m\.)?(?:imdb\.com|themoviedb\.org|tmdb\.org)\/)/i.test(input)) return null;
    const invalidLink = () => Error('Enter an IMDb title link or a TMDB ' + (kind === 'tv' ? 'TV show' : 'movie') + ' link.');
    let url;
    try { url = new URL(/^[a-z]+:\/\//i.test(input) ? input : 'https://' + input); }
    catch { throw invalidLink(); }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) throw invalidLink();
    const host = url.hostname.replace(/^(?:www|m)\./i, '').toLowerCase();
    const external = host === 'imdb.com' && /^\/title\/(tt\d{7,12})(?:\/|$)/i.exec(url.pathname);
    if (external) return { provider: 'imdb', id: external[1].toLowerCase() };
    const id = ['themoviedb.org', 'tmdb.org'].includes(host) && new RegExp('^/(?:[a-z]{2}(?:-[a-z]{2})?/)?' + kind + '/([1-9]\\d{0,9})(?:[-/]|$)', 'i').exec(url.pathname);
    if (id) return { provider: 'tmdb', id: Number(id[1]) };
    throw invalidLink();
  }

  async function manualLookup(query, api, kind = 'movie', titleOnly = false) {
    const search = async () => {
      const results = await api('search/' + kind, { query, ...(kind === 'tv' ? { include_adult: 'false' } : {}) });
      return results.results || [];
    };
    const reference = titleOnly ? null : parseReference(query, kind);
    if (!reference) return search();
    if (reference.provider === 'tmdb') {
      const direct = async () => {
        const result = await api(kind + '/' + reference.id);
        return result.id === reference.id ? [{ ...result, referenceMatch: true }] : [];
      };
      if (!/^\d+$/.test(query.trim())) return direct();
      // Numeric movie and series titles can also be valid TMDB IDs.
      const [byId, byTitle] = await Promise.allSettled([direct(), search()]);
      if (byId.status === 'rejected' && byTitle.status === 'rejected') throw byId.reason;
      const exact = byId.value || [];
      return [...exact, ...(byTitle.value || []).filter(item => item.id !== exact[0]?.id)];
    }
    const result = await api('find/' + reference.id, { external_source: 'imdb_id' });
    return (result[kind === 'tv' ? 'tv_results' : 'movie_results'] || [])
      .filter(item => Number.isInteger(item.id) && item.id > 0)
      .map(item => ({ ...item, referenceMatch: true }));
  }

  function tvEpisodeIdentity(film) {
    if (film.libraryKind === 'misc') return null;
    const filename = String(film.title || '').replace(extension, '');
    const path = String(film.path || '');
    const folders = path.split(/[\\/]/).slice(0, -1);
    let folderIndex = folders.length - 1;
    while (folderIndex > 0 && /^(?:\d{3,4}[pi]|[248]k|uhd|blu[ -]?ray|web[ -]?(?:rip|dl))$/i.test(folders[folderIndex])) folderIndex--;
    const folder = folders[folderIndex] || '';
    const seasonFolder = /^(?:season|series|s)[ ._-]*(\d{1,2})$/i.exec(folder);
    const hasSeasonFolder = seasonFolder || /^specials$/i.test(folder);
    const seriesFolder = (hasSeasonFolder ? folders[folderIndex - 1] : folder) || '';
    const code = /(?:^|[ ._-]|\[|\()(?:S(\d{1,2})[ ._-]*E(\d{1,3})|(?:([0-9]{1,2})x([0-9]{1,3})))(?=$|[ ._\-\])]|E\d)/i.exec(filename);
    const seriesTitle = value => clean(value).replace(/^[\s–—-]+|[\s–—-]+$/g, '');
    const titleText = value => clean(value).replace(/^[\s–—\-\])]+/, '');
    let show, season, episode, lastEpisode, title;
    if (code) {
      season = Number(code[1] ?? code[3]);
      episode = Number(code[2] ?? code[4]);
      show = seriesTitle(filename.slice(0, code.index)) || seriesTitle(seriesFolder);
      title = filename.slice(code.index + code[0].length);
      const following = /^(?:[ ._-]*E(\d{1,3})|[ ._]*-[ ._]*(\d{1,3}))(?=$|[ ._\-\])]|E\d)/i;
      for (let next = following.exec(title); next; next = following.exec(title)) {
        const number = Number(next[1] ?? next[2]);
        if (number <= (lastEpisode || episode)) break;
        lastEpisode = number;
        title = title.slice(next[0].length);
      }
      title = titleText(title);
    }
    if (!show || !episode) {
      if (film.libraryKind !== 'tv') return null;
      const root = String(film.libraryRoot || '').replace(/\\/g, '/').replace(/\/+$/, '');
      const normalizedPath = path.replace(/\\/g, '/');
      const insideRoot = root && normalizedPath.toLowerCase().startsWith(root.toLowerCase() + '/')
        ? normalizedPath.slice(root.length + 1).split('/').slice(0, -1) : folders;
      const folderOffset = folders.length - folderIndex - 1;
      const folderTitle = hasSeasonFolder ? insideRoot.at(-2 - folderOffset) || insideRoot.at(-1 - folderOffset) : insideRoot.at(-1 - folderOffset);
      show = seriesTitle(folderTitle || '') || 'Unsorted TV';
      season = Number(seasonFolder?.[1] || 0);
      episode = Number(/^(?:E(?:p(?:isode)?)?[ ._-]*)?(\d{1,3})(?=$|[ ._-])/i.exec(filename)?.[1] || 0);
      lastEpisode = undefined;
      title = titleText(filename);
    }
    const oldKey = show.toLowerCase();
    const fromFile = parseTitle(show);
    const fromFolder = parseTitle(seriesFolder);
    const folderTitle = fromFolder.possibleYear ? fromFolder.weak[0] : fromFolder.query;
    const sameSeries = compatibleTitle(fromFile.query, folderTitle)
      || fromFile.possibleYear && fromFile.weak.some(alias => compatibleTitle(alias, folderTitle));
    const folderDate = fromFolder.year || fromFolder.possibleYear;
    const folderYear = sameSeries && (!fromFile.possibleYear || fromFile.possibleYear === folderDate) ? folderDate : '';
    if (!fromFile.year && folderYear) show = seriesTitle(seriesFolder);
    const year = fromFile.year || folderYear;
    const label = episode
      ? 'S' + String(season).padStart(2, '0') + 'E' + String(episode).padStart(2, '0') + (lastEpisode ? '–E' + String(lastEpisode).padStart(2, '0') : '')
      : '';
    return { show, key: show.toLowerCase(), oldKey, year, season, episode, lastEpisode, title, label };
  }

  async function findMatches(film, { api, readEvidence, readTitleCard, readReferenceFrames, isStopped = () => false, onVisualError = () => {} }) {
    if (isStopped()) return [];
    delete film.referenceMatchIds;
    const evidence = await readEvidence(film);
    film.localEvidence = { ...film.localEvidence, ...evidence };
    let local = evidenceFor(film);
    const { parsed, tag, tagYear, hasFilename, hasTag } = local;
    const collected = new Map(), searched = new Set(), enriched = new Set();
    const candidates = () => [...collected.values()];
    const ranked = () => rankMatches(film, candidates(), local);
    const lookupYear = parsed.year || tagYear || parsed.installment?.year;

    async function details(r) {
      if (isStopped() || enriched.has(r.id)) return;
      enriched.add(r.id);
      try {
        const data = await api('movie/' + r.id, { append_to_response: 'alternative_titles,credits' });
        if (data.id !== r.id) return;
        collected.set(r.id, { ...r, ...data, imdb_id: data.imdb_id || r.imdb_id });
      } catch { /* Keep search data if the additional evidence is unavailable. */ }
    }

    async function search(query, year = '') {
      if (!query || isStopped()) return;
      const key = titleKey(query) + '|' + year;
      if (searched.has(key)) return;
      searched.add(key);
      const data = await api('search/movie', { query, ...(year ? { year } : {}) });
      for (const item of data.results || []) {
        if (Number.isInteger(item.id) && item.id > 0 && !collected.has(item.id)) collected.set(item.id, item);
      }
    }
    async function enrich() {
      const ranking = ranked();
      const likely = ranking.filter(candidate => candidate.identified || titleCandidate(candidate) && (candidate.yearOK || !candidate.actualYear));
      // Search already provides the primary title and year. Fetch details for plausible matches,
      // or sample close results when alternate titles may provide the first useful signal.
      const shortlist = likely.length ? likely.slice(0, 6) : ranking.slice(0, 3);
      await Promise.all(shortlist.map(({ r }) => details(r)));
      if (likely.length) {
        const updated = ranked();
        const best = confident(film, updated, local);
        const winner = updated.find(candidate => candidate.r === best);
        if (winner && (winner.identified || winner.year && winner.yearOK || winner.closeRuntime)) return;
        const alternate = ranking.filter(candidate => !enriched.has(candidate.r.id) && candidate.yearOK);
        await Promise.all(alternate.slice(0, Math.min(2, Math.max(0, 6 - shortlist.length))).map(({ r }) => details(r)));
      }
    }

    if (!local.conflictingReferences) for (const reference of parsed.references) {
      if (isStopped()) break;
      if (reference.provider === 'tmdb') {
        await details({ id: reference.id });
      } else {
        let results;
        try { results = await manualLookup(reference.id, api); }
        catch { continue; }
        for (const item of results) {
          const current = collected.get(item.id);
          collected.set(item.id, { ...item, ...current, imdb_id: current?.imdb_id || reference.id });
        }
      }
    }
    const referenceCandidates = candidates();
    if (referenceCandidates.length) {
      await Promise.all(referenceCandidates.map(details));
      if (confident(film, ranked(), local)) return candidates();
    }

    if (hasFilename) for (const query of parsed.primary.slice(0, 3)) {
      await search(query, lookupYear);
      if (parsed.installment && candidates().some(movie => {
        const signals = matchingSignals(movie, local);
        return signals.filename && signals.yearOK && !signals.conflicts.length;
      })) break;
    }
    if (hasTag && !candidates().some(movie => {
      const signals = matchingSignals(movie, local);
      return signals.filename && signals.tagged && signals.yearOK && !signals.conflicts.length;
    })) await search(tag.installment?.titles[0] || tag.query, tagYear || tag.installment?.year);
    if (hasFilename && parsed.year && !candidates().some(movie => {
      const { filename, yearOK } = matchingSignals(movie, local);
      return filename && yearOK;
    })) {
      await search(parsed.query);
    }
    if (hasFilename && parsed.weak.length && !candidates().some(movie => matchingSignals(movie, local).filename)) {
      for (const query of parsed.weak.slice(0, 2)) await search(query, parsed.possibleYear);
    }
    await enrich();
    if (!isStopped() && hasFilename && !parsed.references.length && !parsed.installment &&
        local.evidence.runtime > 0 && !confident(film, ranked(), local) &&
        !ranked().some(candidate => candidate.filename || candidate.near || candidate.reordered)) {
      // A metadata search can return nothing when a word is misspelled. These
      // searches only discover candidates. They never relax the match rules.
      const words = (parsed.datedTitle || parsed.query).split(/\s+/);
      if (words.length >= 2 && words.length <= 8) {
        const fragments = unique(words.map((_, index) => words.filter((_, part) => part !== index).join(' ')))
          .filter(fragment => fragment.split(/\s+/).some(word => titleKey(word).length >= 4))
          .slice(0, 3);
        for (const fragment of fragments) await search(fragment, lookupYear || parsed.possibleYear);
        if (fragments.length) await enrich();
      }
    }
    if (!isStopped() && !confident(film, ranked(), local)) {
      let texts = film.localEvidence.ocr;
      if (!Array.isArray(texts)) {
        try { texts = await readTitleCard(film); }
        catch (error) { onVisualError(error); }
      }
      if (Array.isArray(texts) && !isStopped()) {
        film.localEvidence.ocr = texts;
        local = evidenceFor(film);
        for (const query of local.visualTitles.slice(0, 4)) await search(query);
        await enrich();
      }
    }
    if (readReferenceFrames && !isStopped() && !confident(film, ranked(), local)) {
      const shortlist = ranked().filter(candidate => candidate.closeRuntime && candidate.yearOK && (
        candidate.filename || candidate.weak || candidate.reordered || candidate.near ||
        !local.hasFilename && (candidate.tagged || !local.hasTag)
      ) && !matchingSignals(candidate.r, local, true).conflicts.length);
      try {
        const compared = await readReferenceFrames(film, shortlist.map(candidate => candidate.r));
        if (Array.isArray(compared) && !isStopped()) {
          film.referenceMatchIds = shortlist.map(({ r }) => r.id).filter(id => compared.includes(id));
        }
      } catch (error) { onVisualError(error); }
    }
    return candidates();
  }

  const matching = { runtimeTolerance, framePositions, frameSignature, matchingFrames, parseTitle, titleKey, compatibleTitle, rankMatches, confident, bindingIssues, isMatchingExtra,
    parseReference, manualLookup, tvEpisodeIdentity, findMatches };
  if (typeof module === 'object' && module.exports) module.exports = matching;
  if (typeof window === 'object') window.CineVaultFilmMatching = matching;
})();
