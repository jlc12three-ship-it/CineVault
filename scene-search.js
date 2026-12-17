const { createHash } = require('node:crypto');

const maximumTitles = 8;
const maximumTrackSize = 4 * 1024 * 1024;
const maximumCueLength = 240;
const maximumCues = 20_000;
const maximumPerTitle = 5;
const namedEntities = { amp: '&', lt: '<', gt: '>', nbsp: ' ', lrm: '', rlm: '' };

function normalizeWords(value) {
  return value.normalize('NFKC').toLowerCase().normalize('NFD')
    .replace(/(\p{Script=Latin})\p{Mark}+/gu, '$1')
    .normalize('NFC')
    .replace(/[^\p{Letter}\p{Number}\p{Mark}]+/gu, ' ').trim();
}

function timestamp(value) {
  const parts = value.split(':').map(Number);
  return parts.reduce((seconds, part) => seconds * 60 + part, 0);
}

function plainCueText(text) {
  return text.replace(/<\/?(?:b|i|u|c|v|lang|ruby|rt)(?=[.\s>])[^>]*>|<\d{2}:\d{2}(?::\d{2})?\.\d{3}>/gi, '')
    .replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, name) => namedEntities[name])
    .replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .replace(/\s+/gu, ' ').trim().slice(0, maximumCueLength);
}

function parseVtt(data) {
  if (typeof data !== 'string' || data.length > maximumTrackSize) return [];
  const blocks = data.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/);
  if (!/^WEBVTT(?:[\s]|$)/.test(blocks.shift() || '')) return [];
  const timing = /^((?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{3})\s+-->\s+((?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{3})(?:\s|$)/;
  const cues = [];
  for (const block of blocks) {
    if (/^(?:NOTE(?:[\s]|$)|STYLE[ \t]*\n|REGION[ \t]*\n)/.test(block)) continue;
    const lines = block.split('\n');
    const timingLine = lines[0]?.includes('-->') ? 0 : 1;
    const range = timing.exec(lines[timingLine] || '');
    if (!range) continue;
    const time = timestamp(range[1]), end = timestamp(range[2]);
    if (!Number.isFinite(time) || !Number.isFinite(end) || end <= time) continue;
    const text = plainCueText(lines.slice(timingLine + 1).join(' '));
    const normalized = normalizeWords(text);
    if (!normalized) continue;
    cues.push({ time, end, text, normalized });
    if (cues.length === maximumCues) break;
  }
  return cues.sort((a, b) => a.time - b.time || a.end - b.end);
}

function chooseTrack(tracks, preferred) {
  const compatible = tracks.filter(track => track && typeof track.id === 'string');
  const language = typeof preferred === 'string' && preferred ? preferred.toLowerCase().split('-')[0] : 'en';
  const preferredLanguage = track => typeof track.language === 'string' && track.language.split('-')[0] === language;
  return compatible.find(track => !track.forced && preferredLanguage(track) && track.default)
    || compatible.find(track => !track.forced && preferredLanguage(track))
    || compatible.find(track => !track.forced && track.default)
    || compatible.find(track => !track.forced)
    || compatible.find(preferredLanguage)
    || compatible[0];
}

function phraseMatcher(phrase) {
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(phrase)) return text => text.includes(phrase);
  const spaced = ' ' + phrase + ' ';
  return text => (' ' + text + ' ').includes(spaced);
}

function sceneHits(cues, matchesPhrase, matchesTerms) {
  const phrases = [];
  const wordMatches = [];
  let count = 0;
  for (let index = 0; index < cues.length; index++) {
    const cue = cues[index];
    let phraseCue;
    if (matchesPhrase(cue.normalized)) {
      phraseCue = cue;
    } else {
      const next = cues[index + 1];
      // Some subtitle tracks wrap a sentence into consecutive cues.
      if (next && next.time > cue.time && next.time >= cue.end - 0.05 && next.time - cue.end <= 0.75 &&
          next.end - cue.time <= 12 && !matchesPhrase(next.normalized)) {
        const text = cue.text + ' ' + next.text;
        if (text.length <= maximumCueLength && matchesPhrase(cue.normalized + ' ' + next.normalized)) {
          phraseCue = { time: cue.time, end: Math.max(cue.end, next.end), text };
        }
      }
    }
    if (phraseCue) {
      if (phrases.length < maximumPerTitle) phrases.push({ cue: phraseCue, score: 2 });
      count++;
    } else if (matchesTerms.length > 1 && matchesTerms.every(matchesTerm => matchesTerm(cue.normalized))) {
      if (wordMatches.length < maximumPerTitle) wordMatches.push({ cue, score: 1 });
      count++;
    }
    if (phrases.length === maximumPerTitle && count > maximumPerTitle) break;
  }
  return { found: [...phrases, ...wordMatches].slice(0, maximumPerTitle), limited: count > maximumPerTitle };
}

function createSceneSearch(reader) {
  const cache = new Map();
  let cacheSize = 0;
  let active = 0;

  function readCues(data) {
    if (typeof data !== 'string' || data.length > maximumTrackSize) return [];
    const key = createHash('sha256').update(data).digest('hex');
    let entry = cache.get(key);
    if (entry) cache.delete(key);
    else {
      const cues = parseVtt(data);
      const size = cues.reduce((total, cue) => total + (cue.text.length + cue.normalized.length) * 2 + 100, 0);
      entry = { cues, size };
      cacheSize += size;
    }
    cache.set(key, entry);
    while (cache.size > 12 || cacheSize > 6 * 1024 * 1024) {
      const oldest = cache.keys().next().value;
      cacheSize -= cache.get(oldest).size;
      cache.delete(oldest);
    }
    return entry.cues;
  }

  return async function searchScenes(entries, rawQuery, { signal, language } = {}) {
    const query = normalizeWords(typeof rawQuery === 'string' ? rawQuery.slice(0, 160) : '');
    const results = { matches: [], examined: 0, unavailable: 0, omitted: 0, limited: false };
    if (query.replace(/ /g, '').length < 2 || !Array.isArray(entries) || !entries.length) return results;
    const matchesPhrase = phraseMatcher(query);
    const matchesTerms = [...new Set(query.split(' '))].map(phraseMatcher);
    if (active >= 2) {
      const error = Error('Dialogue search is already running. Try again when it finishes.');
      error.status = 429;
      throw error;
    }

    const selected = new Map();
    for (const entry of entries) {
      if (typeof entry?.id === 'string' && typeof entry.file === 'string' && !selected.has(entry.file)) {
        selected.set(entry.file, entry.id);
      }
    }
    results.omitted = Math.max(0, selected.size - maximumTitles);
    results.limited = results.omitted > 0;
    active++;
    try {
      const matches = [];
      for (const [file, id] of [...selected].slice(0, maximumTitles)) {
        signal?.throwIfAborted();
        let cues;
        let track;
        try {
          const info = await reader.tracks(file);
          signal?.throwIfAborted();
          track = chooseTrack(Array.isArray(info?.subtitles) ? info.subtitles : [], language);
          if (track) cues = readCues(await reader.subtitle(file, track.id));
        } catch {
          // A moved file or unreadable subtitle should leave other titles searchable.
        }
        signal?.throwIfAborted();
        if (!cues?.length) {
          results.unavailable++;
          continue;
        }

        results.examined++;
        const { found, limited } = sceneHits(cues, matchesPhrase, matchesTerms);
        results.limited ||= limited;
        for (const { cue, score } of found) {
          matches.push({ id, time: cue.time, end: cue.end, text: cue.text, language: track.language || '', score });
        }
      }
      matches.sort((a, b) => b.score - a.score);
      results.matches = matches.map(({ score, ...match }) => match);
      return results;
    } finally {
      active--;
    }
  };
}

module.exports = { createSceneSearch };
