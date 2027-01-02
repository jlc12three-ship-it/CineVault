const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
// Keep the compatibility ID from published Windows builds on any checkout.
const windowsScript = name => fs.readFileSync(path.join(root, 'scripts', name), 'utf8').replace(/\r?\n/g, '\r\n');
const compatibility = crypto.createHash('sha256')
  .update(pkg.devDependencies.electron)
  .update(windowsScript('fetch-runtime.ps1'))
  .update(windowsScript('install-update.ps1'))
  // Existing installs need the uninstaller that removes the background startup entry.
  .update('\0cinevault-startup-uninstall-v1')
  .digest('hex');
if (process.argv.includes('--prepare')) {
  fs.writeFileSync(path.join(root, 'update-runtime.json'), JSON.stringify({ compatibility }));
} else {
  const dist = path.join(root, 'dist');
  const name = 'CineVault-App-' + pkg.version + '.asar';
  const data = fs.readFileSync(path.join(dist, 'win-unpacked', 'resources', 'app.asar'));
  // v0.24.79 can install this bridge before downloading the bundled FFmpeg runtime.
  const patchCompatibility = pkg.version === '0.24.82'
    ? 'a2ef8bbb6e2ab0a495dfa3f8367615a3a2b456e037505ad5c3808e6406d1fd18'
    : compatibility;
  fs.writeFileSync(path.join(dist, name), data);
  fs.writeFileSync(path.join(dist, 'cinevault-app-update.json'), JSON.stringify({
    version: pkg.version, compatibility: patchCompatibility, runtimeCompatibility: compatibility, name, size: data.length,
    sha256: crypto.createHash('sha256').update(data).digest('hex')
  }));
}
