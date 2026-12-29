const fs = require('node:fs/promises');
const path = require('node:path');
const { transform } = require('esbuild');

const root = path.resolve(__dirname, '..');
const scripts = [
  'preview/tv-browser-support.js',
  'viewing-sync.js',
  'title-search.js',
  'dialogue-search-ui.js',
  'profile-avatars.js',
  'preview/mobile-player-controls.js',
  'preview/cinema-player-ui.js',
  'preview/mobile-library.js'
];

async function build() {
  const sources = await Promise.all(scripts.map(async file => {
    const source = await fs.readFile(path.join(root, file), 'utf8');
    return `// ${file}\n${source}\n;\n`;
  }));
  const { code } = await transform(sources.join('\n'), { target: 'chrome68', legalComments: 'none' });
  await fs.writeFile(path.join(root, 'preview', 'cinevault-tv.js'), code);
}

build().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
