const fs = require('node:fs');
const path = require('node:path');

if (process.env.CI && !process.env.CINEVAULT_TMDB_KEY?.trim()) throw new Error('Missing CINEVAULT_TMDB_KEY build secret');

fs.writeFileSync(path.join(__dirname, '..', 'tmdb-config.json'), JSON.stringify({
  credential: process.env.CINEVAULT_TMDB_KEY?.trim() || ''
}));
