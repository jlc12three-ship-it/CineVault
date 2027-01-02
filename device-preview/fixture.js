const sampleNames = [
  'Signal at Meridian', 'Under Copper Skies', 'The Cartographer of the Last Uncharted Coast',
  'Second Sunrise', 'Snowline', 'Sunday at the Observatory', 'A Small Revolution', 'Orbits',
  'The Quiet Coast', 'Blue Hour', 'Night Bus', 'A Different Tomorrow'
];
const sampleGenres = ['Science Fiction', 'Adventure', 'Drama', 'Comedy'];
const sampleTitles = sampleNames.map((title, index) => ({
  id: 'sample-' + index, kind: 'movie', title, subtitle: String(2026 - index), year: 2026 - index,
  genres: [sampleGenres[index % sampleGenres.length]], rating: 9 - index / 8,
  overview: 'A fictional title in the CineVault sample library. Use the poster to play the built-in test clip.',
  poster: '/poster/' + index, backdrop: '/backdrop/' + index, logo: index % 3 === 2 ? '' : '/logo/' + index
}));
const episodes = [1, 2, 3].map(episode => ({
  id: 'episode-' + episode, kind: 'tv', title: 'Lessons in Light', subtitle: 'Episode ' + episode,
  showKey: 'lessons-in-light', season: 1, episode, poster: '/poster/0', backdrop: '/backdrop/0', logo: ''
}));
const sampleProfiles = [{ id: 'default', name: 'Preview', kids: false }, { id: 'family', name: 'Family', kids: true }];
const previewAssets = new Map();
function fixtureArt(path) {
  if (previewAssets.has(path)) return previewAssets.get(path);
  const [, kind, number] = path.split('/');
  const index = Number(number) || 0;
  const title = sampleNames[index] || sampleNames[0];
  const canvas = document.createElement('canvas');
  canvas.width = kind === 'poster' ? 280 : 720;
  canvas.height = kind === 'poster' ? 420 : kind === 'logo' ? 132 : 405;
  const g = canvas.getContext('2d');
  const { width, height } = canvas;
  const hue = (index * 47 + 200) % 360;
  if (kind !== 'logo') {
    const shade = g.createLinearGradient(0, 0, width, height);
    shade.addColorStop(0, 'hsl(' + hue + ' 39% 11%)');
    shade.addColorStop(.63, 'hsl(' + (hue + 25) + ' 45% 29%)');
    shade.addColorStop(1, 'hsl(' + (hue + 46) + ' 50% 47%)');
    g.fillStyle = shade;
    g.fillRect(0, 0, width, height);
    g.strokeStyle = 'rgba(255,255,255,.18)';
    g.lineWidth = 3;
    for (let ring = 1; ring <= 7; ring++) {
      g.beginPath();
      g.ellipse(width * .78, height * .28, ring * 32, ring * 23, -0.35, 0, Math.PI * 2);
      g.stroke();
    }
  }
  if (kind !== 'backdrop') {
    g.fillStyle = '#fff3d9';
    g.font = 'bold ' + (kind === 'logo' ? 57 : 34) + 'px Georgia';
    g.textAlign = kind === 'logo' ? 'left' : 'center';
    g.fillText(title, kind === 'logo' ? 12 : width / 2, kind === 'logo' ? 86 : height * .82, width - 26);
  }
  const image = canvas.toDataURL(kind === 'logo' ? 'image/png' : 'image/jpeg', .82);
  previewAssets.set(path, image);
  return image;
}

const sampleMedia = profileMediaUrl;
profileMediaUrl = function (url, profile) {
  return url.startsWith('/stream/') ? fixtureVideo : sampleMedia(url, profile);
};

window.fetch = async function (url, options = {}) {
  if (options.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  const route = new URL(url, location.href);
  const data = body => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  if (route.pathname === '/profiles') return data({ defaultId: 'default', profiles: sampleProfiles });
  if (route.pathname === '/catalogue') {
    const family = new Headers(options.headers || {}).get('X-CineVault-Profile') === 'family';
    return data(family ? sampleTitles.slice(0, 4) : [...sampleTitles, ...episodes]);
  }
  if (route.pathname.startsWith('/convert/')) return data({ mode: 'direct', duration: 36 });
  if (route.pathname.startsWith('/tracks/')) return data({ audio: [], subtitles: [], duration: 36 });
  if (route.pathname === '/search') return data({ ids: [] });
  return new Response(null, { status: 404 });
};
sessionStorage.setItem('cv-stream-profile-handoff', 'default');
