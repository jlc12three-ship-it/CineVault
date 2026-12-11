const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const compatibility = crypto.createHash('sha256')
  .update(pkg.devDependencies.electron)
  .update(fs.readFileSync(path.join(root, 'scripts/fetch-runtime.ps1')))
  .update(fs.readFileSync(path.join(root, 'scripts/install-update.ps1')))
  .digest('hex');
if (process.argv.includes('--prepare')) {
  fs.writeFileSync(path.join(root, 'update-runtime.json'), JSON.stringify({ compatibility }));
} else {
  const dist = path.join(root, 'dist');
  const name = 'CineVault-App-' + pkg.version + '.asar';
  const data = fs.readFileSync(path.join(dist, 'win-unpacked', 'resources', 'app.asar'));
  fs.writeFileSync(path.join(dist, name), data);
  fs.writeFileSync(path.join(dist, 'cinevault-app-update.json'), JSON.stringify({
    version: pkg.version, compatibility, name, size: data.length,
    sha256: crypto.createHash('sha256').update(data).digest('hex')
  }));
}
