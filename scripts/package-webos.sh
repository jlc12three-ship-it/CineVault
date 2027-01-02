#!/usr/bin/env bash
set -euo pipefail

repo=$(cd -- "$(dirname -- "$0")/.." && pwd)
dest=${1:-"$repo/dist"}
mkdir -p -- "$dest"
dest=$(cd -- "$dest" && pwd)
staging=$(mktemp -d)
trap 'rm -rf -- "$staging"' EXIT

mkdir -p "$staging/app" "$staging/service" "$staging/output"
cp "$repo/companion/webos/"{appinfo.json,index.html,launcher.css,launcher.js,webOSTV.js,webOSTV.LICENSE.txt} "$staging/app/"
cp "$repo/companion/webos/service/"{package.json,services.json,service.js} "$repo/tv-discovery.js" "$repo/tv-reconnect.js" "$staging/service/"

node - "$repo/package.json" "$staging/app/appinfo.json" <<'JS'
const fs = require('node:fs');
const [packageFile, manifestFile] = process.argv.slice(2);
const { version } = require(packageFile);
const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
manifest.version = version;
fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
JS

if command -v magick >/dev/null; then
  resize=magick
else
  resize=convert
fi
"$resize" "$repo/preview/app-icon.png" -resize 80x80 "$staging/app/icon.png"
"$resize" "$repo/preview/app-icon.png" -resize 130x130 "$staging/app/largeicon.png"

npx --yes --package=@webos-tools/cli@3.2.6 ares-package --no-minify -o "$staging/output" "$staging/app" "$staging/service"
cp "$staging/output/"*.ipk "$dest/CineVault-LG-TV-Preview.ipk"
cp "$repo/companion/webos/TV-Setup.md" "$dest/CineVault-TV-Setup.md"
