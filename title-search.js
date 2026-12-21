(function exposeTitleSearch(root) {
  function normalizeTitle(value) {
    if (typeof value !== 'string') return '';
    // Fold Latin accents while preserving spelling distinctions in other scripts.
    return value.normalize('NFKD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
      .normalize('NFC').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '')
      .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
  }

  function titleKeys(values) {
    return [...new Set(values.map(normalizeTitle).filter(Boolean))];
  }

  function splitTitleYear(query) {
    const match = /^(.+) ((?:18|19|20)\d{2})$/.exec(query);
    return match ? { title: match[1], year: match[2] } : null;
  }

  function editDistance(query, title, maximum) {
    const target = Array.from(title);
    if (Math.abs(query.length - target.length) > maximum) return maximum + 1;
    let older;
    let previous = target.map((_letter, index) => index + 1);
    previous.unshift(0);
    for (let i = 1; i <= query.length; i++) {
      const row = [i];
      let best = i;
      for (let j = 1; j <= target.length; j++) {
        const cost = query[i - 1] === target[j - 1] ? 0 : 1;
        row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + cost);
        if (i > 1 && j > 1 && query[i - 1] === target[j - 2] && query[i - 2] === target[j - 1]) {
          row[j] = Math.min(row[j], older[j - 2] + 1);
        }
        best = Math.min(best, row[j]);
      }
      if (best > maximum) return maximum + 1;
      older = previous;
      previous = row;
    }
    return previous[target.length];
  }

  function titleMatchScore(keys, query, allowTypo = false) {
    if (!query) return 0;
    if (keys.includes(query)) return 10000;
    const nonLatin = /[^\x00-\x7f]/.test(query);
    if (query.length >= (nonLatin ? 2 : 3)) {
      if (keys.some(key => key.startsWith(query + ' '))) return 8000;
      if (keys.some(key => key.startsWith(query))) return 7500;
      const wordStart = ' ' + query;
      if (keys.some(key => key.endsWith(wordStart) || key.includes(wordStart + ' '))) return 7250;
      if (keys.some(key => key.includes(wordStart))) return 7000;
    }
    if (!allowTypo || query.length < 4 || query.length > 72) return 0;
    const letters = Array.from(query);
    const maximum = letters.length < 9 ? 1 : 2;
    let best = maximum + 1;
    for (const key of keys) {
      if (Math.abs(query.length - key.length) > maximum * (nonLatin ? 2 : 1)) continue;
      best = Math.min(best, editDistance(letters, key, maximum));
      if (best === 1) break;
    }
    return best <= maximum ? 6100 - best * 100 : 0;
  }

  const api = { normalizeTitle, titleKeys, titleMatchScore, splitTitleYear };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CineVaultTitleSearch = api;
})(globalThis);
