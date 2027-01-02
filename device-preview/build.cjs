const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const source = path.resolve(process.argv[2]);
const output = path.resolve(process.argv[3]);
const read = name => fs.readFileSync(path.join(source, name), 'utf8');
const version = JSON.parse(read('package.json')).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid CineVault version');
fs.mkdirSync(output, { recursive: true });
const clip = path.join(output, 'sample.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x151828:s=320x180:r=12',
  '-vf', "drawgrid=w=32:h=30:t=1:c=white@0.12,drawbox=x=32:y=43:w=256:h=94:c=0x1f2d43:t=fill,drawtext=text='CineVault playback preview':fontcolor=0xf5dbb4:fontsize=17:x=(w-tw)/2:y=61,drawtext=text='%{pts\\:hms}':fontcolor=white:fontsize=21:x=(w-tw)/2:y=91",
  '-t', '36', '-an', '-threads', '2', '-c:v', 'libx264', '-crf', '27', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', clip]);
const media = fs.readFileSync(clip).toString('base64');
fs.unlinkSync(clip);
const logo = fs.readFileSync(path.join(source, 'preview/app-icon.png')).toString('base64');
const mark = fs.readFileSync(path.join(source, 'build/logo.svg')).toString('base64');
const fixture = fs.readFileSync(path.join(__dirname, 'fixture.js'), 'utf8');
const styles = ['cinevault-theme.css', 'profile-avatars.css', 'preview/television.css'].map(read).join('\n');
let companion = read('preview/mobile-library.js');
for (const [from, to] of [
  ["'https://image.tmdb.org/t/p/' + size + path", "fixtureArt(path)"],
  ["'https://image.tmdb.org/t/p/w1280' + path", "fixtureArt(path)"],
  ["'Connected to your PC' + (version", "'Sample library' + (version"],
  ["layoutSwitch.onclick = () => location.assign('/tv');", "layoutSwitch.hidden = true;"],
  ["layoutSwitch.hidden = tv || !libraryHasLoaded;", "layoutSwitch.hidden = true;"]
]) {
  if (!companion.includes(from)) throw new Error('CineVault companion changed: ' + from);
  companion = companion.replace(from, to);
}
const script = text => '<script>\n' + text.replace(/<\/script/gi, '<\\/script') + '\n</script>';
const content = read('preview/CineVault-Mobile.html')
  .replaceAll('/app-icon.png', 'data:image/png;base64,' + logo)
  .replaceAll('/cinevault-mark.svg', 'data:image/svg+xml;base64,' + mark)
  .replace('</head>', () =>
    '<meta name="cinevault-version" content="' + version + '">\n<meta name="cinevault-viewing-sync" content="off">\n' +
    '<style>' + styles + '</style>\n</head>')
  .replace('</body>', () => [
    ...['title-search.js', 'profile-avatars.js', 'preview/mobile-player-controls.js', 'preview/cinema-player-ui.js'].map(file => script(read(file))),
    script('const fixtureVideo = "data:video/mp4;base64,' + media + '";\n' + fixture),
    script(companion),
    '</body>'
  ].join('\n'));
const bytes = Buffer.from(content);
fs.writeFileSync(path.join(output, 'index.html'), bytes);
fs.writeFileSync(path.join(output, 'preview.json'), JSON.stringify({
  version, bytes: bytes.length, hash: createHash('sha256').update(bytes).digest('hex')
}) + '\n');
