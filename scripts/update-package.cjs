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
  // v0.24.79 can install this bridge before downloading the bundled FFmpeg runtime.
  const patchCompatibility = pkg.version === '0.24.81'
    ? '143bc8db23b949eb8c1f3663a870941fd98e4f01f3d782fd12925cac8ac4beaa'
    : compatibility;
  fs.writeFileSync(path.join(dist, name), data);
  fs.writeFileSync(path.join(dist, 'cinevault-app-update.json'), JSON.stringify({
    version: pkg.version, compatibility: patchCompatibility, runtimeCompatibility: compatibility, name, size: data.length,
    sha256: crypto.createHash('sha256').update(data).digest('hex')
  }));
}
