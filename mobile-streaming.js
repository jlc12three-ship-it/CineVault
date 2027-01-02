const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomBytes, randomInt, randomUUID, createHmac, timingSafeEqual } = require('node:crypto');
const { listenForTvDiscovery, tvServerInfo } = require('./tv-discovery');
const { createTvPairings } = require('./tv-pairings');
const { createMobileTranscode, shiftSubtitle } = require('./mobile-transcode');
const { createSceneSearch } = require('./scene-search');
const { LibraryStateError } = require('./mobile-library-state');
const { defaultProfile, defaultProfileId } = require('./household-profiles');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const gzip = promisify(require('node:zlib').gzip);
const JAVASCRIPT = 'text/javascript; charset=utf-8';

const CONTENT_TYPES = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.mkv': 'video/x-matroska'
};

function privateAddress(ip = '') {
  return /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/.test(ip);
}

function byteRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || size === 0 || (!match[1] && !match[2])) return false;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (!Number.isSafeInteger(start) || start >= size || start > end) return false;
  return { start, end };
}

function playbackStart(params) {
  const time = params.get('start');
  return time === null ? 0 : /^\d{1,8}(?:\.\d{1,3})?$/.test(time) ? Number(time) : null;
}

function networkAddresses() {
  return [...new Set(Object.values(os.networkInterfaces()).flat().filter(entry =>
    entry?.family === 'IPv4' && !entry.internal && privateAddress(entry.address)
  ).map(entry => entry.address))];
}

function artworkPath(value) {
  return typeof value === 'string' && /^\/[\w-]+\.(?:jpg|jpeg|png)$/i.test(value) ? value : '';
}

function mobileMediaId(key, file) {
  return createHmac('sha256', key).update(file).digest('hex');
}

function viewingMediaIdentity(file, identity) {
  return typeof identity === 'string' && identity.length > 0 && identity.length <= 32767 &&
    !identity.includes('\0') ? identity : file;
}

function mobileCatalogueIds(key, entries) {
  const ids = new Map();
  const used = new Set();
  function assign(file, identity) {
    if (ids.has(file)) return;
    // A returning path cannot take the viewing history of the film that moved away.
    ids.set(file, mobileMediaId(key, used.has(identity) ? '\0path\0' + file : identity));
    used.add(identity);
  }
  for (const { path: file, viewingIdentity } of entries) {
    const identity = viewingMediaIdentity(file, viewingIdentity);
    if (identity !== file) assign(file, identity);
  }
  for (const { path: file } of entries) assign(file, file);
  return ids;
}

async function readJsonBody(req, byteLimit, label) {
  if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new LibraryStateError(`Expected JSON ${label}.`, 415);
  }
  if (Number(req.headers['content-length']) > byteLimit) {
    throw new LibraryStateError('Request is too large.', 413);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > byteLimit) throw new LibraryStateError('Request is too large.', 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new LibraryStateError(`Invalid ${label} JSON.`);
  }
}

function textAsset(value, contentType) {
  const body = Buffer.isBuffer(value) ? value : Buffer.from(value);
  let compressed;
  return async (req, res) => {
    res.setHeader('Content-Type', contentType);
    res.setHeader('Vary', 'Accept-Encoding');
    const acceptsGzip = (req.headers['accept-encoding'] || '').split(',').some(entry => {
      const [encoding, quality] = entry.trim().toLowerCase().split(/\s*;\s*/);
      return encoding === 'gzip' && (!quality || Number(quality.replace(/^q=/, '')) > 0);
    });
    const payload = acceptsGzip && body.length >= 1024 ? await (compressed ??= gzip(body)) : body;
    if (payload !== body) res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', payload.length);
    res.end(req.method === 'HEAD' ? undefined : payload);
  };
}

function createMobileStreaming(resolveFile, directory = __dirname, ffmpeg = 'ffmpeg', options = {}) {
  let active;
  let opening;
  let openingEntries;
  let addresses = [];
  let refreshAddressesAt = 0;

  function addressesForRequest() {
    if (Date.now() >= refreshAddressesAt) {
      addresses = networkAddresses();
      refreshAddressesAt = Date.now() + 5000;
    }
    return addresses;
  }

  function status() {
    if (!active) return { running: false, urls: [], count: 0 };
    addresses = networkAddresses();
    refreshAddressesAt = Date.now() + 5000;
    const urls = addresses.map(address => `http://${address}:${active.port}/#${active.key}`);
    return { running: true, urls, count: active.items.size, code: active.code,
      tvDiscovery: Boolean(active.discoverySocket), serverName: active.discovery?.name };
  }

  function update(entries) {
    if (!active) {
      if (opening) openingEntries = entries;
      return status();
    }
    const items = new Map();
    const library = entries.filter(entry => typeof entry?.path === 'string' && typeof entry.title === 'string');
    const ids = mobileCatalogueIds(active.key, library);
    for (const entry of library) {
      const id = ids.get(entry.path);
      const kind = entry.kind === 'tv' ? 'tv' : 'movie';
      const showKey = typeof entry.showKey === 'string' ? entry.showKey.slice(0, 250) : '';
      items.set(id, {
        file: entry.path,
        kidsAllowed: entry.kidsAllowed === true,
        metadata: {
          id, title: entry.title.slice(0, 250), subtitle: String(entry.subtitle || '').slice(0, 150),
          kind, showKey,
          aliases: Array.isArray(entry.aliases) ? entry.aliases.filter(value => typeof value === 'string')
            .slice(0, 12).map(value => value.slice(0, 180)) : [],
          season: Number.isInteger(entry.season) && entry.season >= 0 ? entry.season : null,
          episode: Number.isInteger(entry.episode) && entry.episode >= 0 ? entry.episode : null,
          episodeTitle: typeof entry.episodeTitle === 'string' ? entry.episodeTitle.slice(0, 180) : '',
          poster: artworkPath(entry.poster), backdrop: artworkPath(entry.backdrop), logo: artworkPath(entry.logo),
          overview: typeof entry.overview === 'string' ? entry.overview.slice(0, 1000) : '',
          rating: Number.isFinite(entry.rating) && entry.rating > 0 && entry.rating <= 10 ? entry.rating : null,
          genres: Array.isArray(entry.genres) ? entry.genres.filter(value => typeof value === 'string')
            .slice(0, 6).map(value => value.slice(0, 50)) : [],
          direct: /\.(mp4|m4v|mov)$/i.test(entry.path)
        }
      });
    }
    const showListKeys = new Set();
    for (const { metadata } of items.values()) {
      if (metadata.kind === 'tv') showListKeys.add('show:' + (metadata.showKey || metadata.id));
    }
    active.items = items;
    active.paths = ids;
    active.showListKeys = showListKeys;
    active.catalogues = new Map();
    active.catalogueRevision++;
    return status();
  }

  async function start(entries) {
    if (active) return update(entries);
    openingEntries = entries;
    if (opening) return opening;
    opening = open();
    try { return await opening; }
    finally {
      opening = undefined;
      openingEntries = undefined;
    }
  }

  async function open() {
    const hasViewingState = options.profiles || options.libraryState;
    const preview = path.join(__dirname, 'preview');
    const [html, client, controls, icon, mark, viewingSync, titleSearch, avatarScript, avatarStyle,
      creatureImage, movieSpoofImage, studioAvatars, cinemaUI, themeStyle, tvStyle, tvClient] = await Promise.all([
      fs.readFile(path.join(directory, 'preview', 'CineVault-Mobile.html'), 'utf8'),
      fs.readFile(path.join(directory, 'preview', 'mobile-library.js'), 'utf8'),
      fs.readFile(path.join(directory, 'preview', 'mobile-player-controls.js'), 'utf8'),
      fs.readFile(path.join(directory, 'preview', 'app-icon.png')),
      fs.readFile(path.join(__dirname, 'build', 'logo.svg')),
      hasViewingState ? fs.readFile(path.join(directory, 'viewing-sync.js'), 'utf8') : null,
      fs.readFile(path.join(__dirname, 'title-search.js'), 'utf8'),
      fs.readFile(path.join(__dirname, 'profile-avatars.js')),
      fs.readFile(path.join(__dirname, 'profile-avatars.css')),
      fs.readFile(path.join(__dirname, 'profile-creatures.webp')),
      fs.readFile(path.join(__dirname, 'profile-movie-spoofs.webp')),
      fs.readFile(path.join(__dirname, 'profile-avatars.studio.webp')),
      fs.readFile(path.join(preview, 'cinema-player-ui.js')),
      fs.readFile(path.join(__dirname, 'cinevault-theme.css')),
      fs.readFile(path.join(preview, 'television.css')),
      fs.readFile(path.join(preview, 'cinevault-tv.js')).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      })
    ]);
    const page = html.replace('</head>', '<meta name="cinevault-version" content="' + require('./package.json').version + '">' +
      '<meta name="cinevault-viewing-sync" content="' + (hasViewingState ? 'on' : 'off') + '">' +
      '<link rel="stylesheet" href="/profile-avatars.css"><link rel="stylesheet" href="/cinevault-theme.css">' +
      '<link rel="stylesheet" href="/television.css"></head>');
    const phoneScripts = (viewingSync ? '<script src="/viewing-sync.js"></script>' : '') +
      '<script src="/title-search.js"></script><script src="/profile-avatars.js"></script>' +
      '<script src="/mobile-player-controls.js"></script><script src="/cinema-player-ui.js"></script>' +
      '<script src="/mobile-library.js"></script>';
    const makePage = scripts => textAsset(page.replace('</body>', scripts + '</body>'), 'text/html; charset=utf-8');
    const servePage = makePage(phoneScripts);
    const serveTvPage = tvClient ? makePage('<script src="/cinevault-tv.js"></script>') : servePage;
    const serveClient = textAsset(client, JAVASCRIPT);
    const serveControls = textAsset(controls, JAVASCRIPT);
    const serveCinemaUI = textAsset(cinemaUI, JAVASCRIPT);
    const serveMark = textAsset(mark, 'image/svg+xml; charset=utf-8');
    const serveTvClient = tvClient && textAsset(tvClient, JAVASCRIPT);
    const serveThemeStyle = textAsset(themeStyle, 'text/css; charset=utf-8');
    const serveTvStyle = textAsset(tvStyle, 'text/css; charset=utf-8');
    const serveViewingSync = viewingSync ? textAsset(viewingSync, JAVASCRIPT) : null;
    const serveTitleSearch = textAsset(titleSearch, JAVASCRIPT);
    const serveAvatarScript = textAsset(avatarScript, JAVASCRIPT);
    const serveAvatarStyle = textAsset(avatarStyle, 'text/css; charset=utf-8');
    const avatarImages = new Map([
      ['/profile-creatures.webp', creatureImage],
      ['/profile-movie-spoofs.webp', movieSpoofImage],
      ['/profile-avatars.studio.webp', studioAvatars]
    ]);
    let hlsScript;
    const key = await options.loadKey?.() ?? randomBytes(24).toString('hex');
    const session = createHmac('sha256', key).update('cinevault-lan-session').digest('hex');
    const transcode = createMobileTranscode(ffmpeg, resolveFile);
    const searchScenes = createSceneSearch(transcode);
    const state = {
      key, code: String(randomInt(10000000, 100000000)), items: new Map(), transcode,
      catalogueRevision: 0, catalogueEpoch: randomUUID()
    };
    const discoveryId = await Promise.resolve().then(options.loadDiscoveryId).catch(() => null);
    if (typeof discoveryId === 'string' && /^[a-f0-9-]{36}$/.test(discoveryId)) state.discovery = tvServerInfo(discoveryId);
    const tvPairings = createTvPairings(options.pairingDirectory, state.discovery?.id, session);
    const sessionCookie = `cvMobile=${session}`;
    const hasSession = req => req.headers.cookie?.split(/;\s*/).includes(sessionCookie);
    let codeAttempts = 0;
    let resetAttemptsAt = 0;

    async function handle(req, res) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https://image.tmdb.org; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'");
      const host = /^([\d.]+):(\d+)$/.exec(req.headers.host || '');
      if (!privateAddress(req.socket.remoteAddress) || host?.[2] !== String(state.port) ||
          (host[1] !== '127.0.0.1' && !addressesForRequest().includes(host[1]))) {
        res.writeHead(403).end();
        return;
      }
      const question = req.url.indexOf('?');
      const route = question < 0 ? req.url : req.url.slice(0, question);
      const params = new URLSearchParams(question < 0 ? '' : req.url.slice(question + 1));
      if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) {
        return res.writeHead(403).end();
      }
      if (route === '/desktop-host') {
        const credential = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '');
        if (!options.control || req.method !== 'POST' || req.socket.remoteAddress !== '127.0.0.1' ||
            host[1] !== '127.0.0.1' || !credential ||
            !timingSafeEqual(Buffer.from(credential[1]), Buffer.from(options.controlToken))) {
          return res.writeHead(404).end();
        }
        try {
          const command = await readJsonBody(req, 256 * 1024, 'desktop operation');
          const result = await options.control(command);
          return textAsset(JSON.stringify(result), 'application/json; charset=utf-8')(req, res);
        } catch (error) {
          req.resume();
          const status = error instanceof LibraryStateError ? error.status : 500;
          return res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
            .end(status === 500 ? 'The Windows startup host could not complete that operation.' : error.message);
        }
      }
      if (req.method === 'POST' && route === '/tv/reconnect') {
        const result = await tvPairings.challenge(req.headers['x-cinevault-device'],
          req.headers['x-cinevault-nonce'], req.socket.remoteAddress);
        if (!result) return res.writeHead(401).end();
        return textAsset(JSON.stringify(result), 'application/json; charset=utf-8')(req, res);
      }
      if (req.method === 'POST' && route === '/tv/remember') {
        if (!hasSession(req)) return res.writeHead(401).end();
        if (!await tvPairings.remember(req.headers['x-cinevault-tv-pairing'])) return res.writeHead(400).end();
        return res.writeHead(204).end();
      }
      if (req.method === 'POST' && route === '/connect') {
        const ticket = req.headers['x-cinevault-ticket'];
        if (ticket !== undefined) {
          if (!tvPairings.claim(ticket, req.socket.remoteAddress)) return res.writeHead(401).end();
        } else if (req.headers['x-cinevault-key'] !== key) {
          if (Date.now() >= resetAttemptsAt) {
            codeAttempts = 0;
            resetAttemptsAt = Date.now() + 60000;
          }
          if (++codeAttempts > 12) return res.writeHead(429).end();
          if (req.headers['x-cinevault-code'] !== state.code) return res.writeHead(401).end();
        }
        res.setHeader('Set-Cookie', `${sessionCookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=15552000`);
        res.writeHead(204).end();
        return;
      }
      const read = req.method === 'GET' || req.method === 'HEAD';
      if (read && route === '/discovery' && state.discovery) {
        return textAsset(JSON.stringify(state.discovery), 'application/json; charset=utf-8')(req, res);
      }
      if (read && route === '/app-icon.png') {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': icon.length })
          .end(req.method === 'HEAD' ? undefined : icon);
        return;
      }
      if (read && route === '/cinevault-mark.svg') return serveMark(req, res);
      if (read && route === '/hls-player.js') {
        hlsScript ??= fs.readFile(path.join(preview, 'hls-player.js'))
          .catch(error => {
            if (error.code !== 'ENOENT') throw error;
            return fs.readFile(require.resolve('hls.js/dist/hls.min.js'));
          })
          .then(script => textAsset(script, JAVASCRIPT))
          .catch(error => { hlsScript = null; throw error; });
        return (await hlsScript)(req, res);
      }
      if (read && (route === '/' || route === '/tv')) {
        const television = route === '/tv' || /web0s|webos|netcast|smart-tv|smarttv|hbbtv|aft|android tv/i.test(req.headers['user-agent']);
        return (television ? serveTvPage : servePage)(req, res);
      }
      if (read && route === '/cinevault-tv.js' && serveTvClient) return serveTvClient(req, res);
      if (read && route === '/cinevault-theme.css') return serveThemeStyle(req, res);
      if (read && route === '/television.css') return serveTvStyle(req, res);
      if (read && route === '/cinema-player-ui.js') return serveCinemaUI(req, res);
      if (read && route === '/mobile-player-controls.js') return serveControls(req, res);
      if (read && route === '/mobile-library.js') return serveClient(req, res);
      if (read && route === '/title-search.js') return serveTitleSearch(req, res);
      if (read && route === '/profile-avatars.js') return serveAvatarScript(req, res);
      if (read && route === '/profile-avatars.css') return serveAvatarStyle(req, res);
      const avatarImage = avatarImages.get(route);
      if (read && avatarImage) {
        res.writeHead(200, { 'Content-Type': 'image/webp', 'Content-Length': avatarImage.length })
          .end(req.method === 'HEAD' ? undefined : avatarImage);
        return;
      }
      if (read && route === '/viewing-sync.js' && serveViewingSync) return serveViewingSync(req, res);
      if (!hasSession(req)) {
        res.writeHead(401).end();
        return;
      }
      if (route === '/profiles') {
        if (!read) return res.writeHead(405).end();
        try {
          const roster = options.profiles ? await options.profiles.list() : { defaultId: defaultProfileId, profiles: [defaultProfile] };
          return textAsset(JSON.stringify(roster), 'application/json; charset=utf-8')(req, res);
        } catch {
          return res.writeHead(500).end();
        }
      }
      if (route === '/profiles/avatar' && options.profiles) {
        if (req.method !== 'POST') return res.writeHead(405).end();
        try {
          const draft = await readJsonBody(req, 512, 'profile picture');
          const roster = await options.profiles.setAvatar(draft);
          return textAsset(JSON.stringify(roster), 'application/json; charset=utf-8')(req, res);
        } catch (error) {
          req.resume();
          const status = error instanceof LibraryStateError ? error.status : 500;
          return res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
            .end(status === 500 ? 'Could not save the profile picture.' : error.message);
        }
      }
      const header = req.headers['x-cinevault-profile'];
      const param = params.get('profile');
      if (param !== null && header !== undefined && param !== header) return res.writeHead(400).end();
      const profileId = header ?? param ?? defaultProfileId;
      let profile = defaultProfile;
      try {
        if (options.profiles) profile = await options.profiles.get(profileId);
        else if (profileId !== defaultProfileId) return res.writeHead(404).end();
      } catch (error) {
        return res.writeHead(error instanceof LibraryStateError ? error.status : 500).end();
      }
      const canView = entry => entry && (!profile.kids || entry.kidsAllowed);
      const itemById = id => {
        const entry = state.items.get(id);
        return canView(entry) ? entry : undefined;
      };
      if (route === '/library-state' && hasViewingState) {
        if (!read && req.method !== 'POST') return res.writeHead(405).end();
        const allowed = (kind, id) => Boolean(itemById(id)) || (!profile.kids && kind === 'list' && state.showListKeys.has(id));
        try {
          const store = options.profiles ? await options.profiles.state(profile.id) : options.libraryState;
          // A catalogue change or a different profile can alter the visible history at the same revision.
          const prefix = `"${state.catalogueEpoch}:${state.catalogueRevision}:${profile.id}:${Number(profile.kids)}:`;
          const previous = req.headers['if-none-match'];
          const revision = read && previous?.startsWith(prefix) ? /^(\d+)"$/.exec(previous.slice(prefix.length)) : null;
          const knownRevision = revision ? Number(revision[1]) : undefined;
          const snapshot = read ? await store.snapshot(allowed, knownRevision)
            : await store.apply((await readJsonBody(req, 256 * 1024, 'library state changes'))?.changes, allowed);
          if (snapshot === null) return res.writeHead(304, { ETag: previous }).end();
          res.setHeader('ETag', prefix + snapshot.revision + '"');
          return textAsset(JSON.stringify(snapshot), 'application/json; charset=utf-8')(req, res);
        } catch (error) {
          req.resume();
          const status = error instanceof LibraryStateError ? error.status : 500;
          return res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
            .end(status === 500 ? 'Shared viewing history is unavailable.' : error.message);
        }
      }
      const conversion = /^\/convert\/([a-f0-9]{64})$/.exec(route);
      if (req.method === 'POST' && conversion) {
        const entry = itemById(conversion[1]);
        if (!entry) return res.writeHead(404).end();
        const audio = req.headers['x-cinevault-audio'];
        if (audio !== undefined && !/^\d{1,6}$/.test(audio)) return res.writeHead(400).end();
        const codecs = req.headers['x-cinevault-codecs'];
        if (codecs !== undefined && !/^[a-z0-9,-]{1,160}$/.test(codecs)) return res.writeHead(400).end();
        const position = playbackStart(params);
        if (position === null) return res.writeHead(400).end();
        const abort = new AbortController();
        res.once('close', () => { if (!res.writableEnded) abort.abort(); });
        const playback = await transcode.start(entry.file, req.headers['x-cinevault-playback'],
          audio === undefined ? undefined : Number(audio), new Set(codecs?.split(',')), position, abort.signal);
        if (res.destroyed) {
          if (playback?.token) await transcode.stop(playback.token);
          return;
        }
        if (playback?.busy) return res.writeHead(503).end();
        if (playback?.storageFailure) return res.writeHead(507).end();
        if (!playback) return res.writeHead(400).end();
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(playback));
        return;
      }
      const hls = /^\/hls\/([a-f0-9-]{36})\/(index\.m3u8|part-\d+\.ts|status)$/.exec(route);
      if (req.method === 'DELETE' && hls?.[2] === 'status') {
        await transcode.stop(hls[1]);
        return res.writeHead(204).end();
      }
      if (!read) return res.writeHead(405).end();
      if (route === '/search') {
        const query = params.get('q')?.trim();
        if (!query || query.length > 240) return res.writeHead(400).end();
        const paths = req.method === 'HEAD' ? [] : await options.search?.(query, profile) ?? [];
        const ids = paths.map(file => state.paths.get(file)).filter(id => itemById(id));
        return textAsset(JSON.stringify({ ids }), 'application/json; charset=utf-8')(req, res);
      }
      if (route === '/scene-search' && req.method === 'GET') {
        const query = params.get('q')?.trim();
        const ids = params.get('ids')?.split(',') || [];
        if (!query || query.length > 160 || ids.length > 8 || ids.some(id => !/^[a-f0-9]{64}$/.test(id))) {
          return res.writeHead(400).end();
        }
        const items = ids.flatMap(id => {
          const entry = itemById(id);
          return entry ? [{ id, file: entry.file }] : [];
        });
        if (!items.length) return res.writeHead(404).end();
        const abort = new AbortController();
        res.once('close', () => { if (!res.writableEnded) abort.abort(); });
        try {
          const result = await searchScenes(items, query, { signal: abort.signal });
          if (!res.destroyed) return textAsset(JSON.stringify(result), 'application/json; charset=utf-8')(req, res);
        } catch (error) {
          if (!res.destroyed) res.writeHead(error.status === 429 ? 429 : 500).end();
        }
        return;
      }
      const tracks = /^\/tracks\/([a-f0-9]{64})$/.exec(route);
      if (tracks) {
        const item = itemById(tracks[1]);
        if (!item) return res.writeHead(404).end();
        const data = await transcode.tracks(item.file);
        return textAsset(JSON.stringify(data), 'application/json; charset=utf-8')(req, res);
      }
      const subtitle = /^\/subtitles\/([a-f0-9]{64})\/(s\d{1,6}|f[a-f0-9]{24})\.vtt$/.exec(route);
      if (subtitle) {
        const item = itemById(subtitle[1]);
        if (!item) return res.writeHead(404).end();
        const position = playbackStart(params);
        if (position === null) return res.writeHead(400).end();
        const data = await transcode.subtitle(item.file, subtitle[2]);
        if (!data) return res.writeHead(404).end();
        return textAsset(position ? shiftSubtitle(data, position) : data, 'text/vtt; charset=utf-8')(req, res);
      }
      if (hls) {
        const [, token, name] = hls;
        const asset = await transcode.asset(token, name === 'status' ? 'index.m3u8' : name, name === 'status');
        if (!asset) return res.writeHead(404).end();
        if (asset.error) return res.writeHead(asset.status || 422, { 'Content-Type': 'text/plain; charset=utf-8' }).end(asset.error);
        if (name === 'status') return res.writeHead(asset.pending ? 202 : 204).end();
        if (asset.pending) return res.writeHead(404).end();
        res.writeHead(200, {
          'Content-Type': name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
          'Content-Length': asset.data.length
        }).end(asset.data);
        return;
      }
      if (route === '/catalogue') {
        if (!state.catalogues.has(profile.kids)) {
          const items = [...state.items.values()].filter(canView).map(entry => entry.metadata);
          state.catalogues.set(profile.kids, textAsset(JSON.stringify(items), 'application/json; charset=utf-8'));
        }
        return state.catalogues.get(profile.kids)(req, res);
      }
      const item = itemById(/^\/stream\/([a-f0-9]{64})$/.exec(route)?.[1]);
      if (!item) {
        res.writeHead(404).end();
        return;
      }

      const file = await resolveFile(item.file);
      const handle = await fs.open(file, 'r');
      try {
        const info = await handle.stat();
        if (!info.isFile()) {
          res.writeHead(404).end();
          return;
        }
        const range = byteRange(req.headers.range, info.size);
        res.setHeader('Accept-Ranges', 'bytes');
        if (range === false) {
          res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }).end();
          return;
        }
        res.setHeader('Content-Type', CONTENT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream');
        res.setHeader('Content-Length', range ? range.end - range.start + 1 : info.size);
        if (range) res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${info.size}`);
        res.writeHead(range ? 206 : 200);
        if (req.method === 'HEAD' || info.size === 0) res.end();
        else await pipeline(handle.createReadStream({ ...range, autoClose: false }), res);
      } finally {
        await handle.close();
      }
    }

    const server = http.createServer((req, res) => {
      void handle(req, res).catch(() => {
        if (res.destroyed) return;
        if (res.headersSent) res.destroy();
        else res.writeHead(404).end();
      });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port ?? 0, '0.0.0.0', resolve);
    });
    state.port = server.address().port;
    state.server = server;
    if (state.discovery) {
      state.discoverySocket = await listenForTvDiscovery(state.port, state.discovery);
      state.discoverySocket?.once('close', () => { state.discoverySocket = null; });
    }
    active = state;
    return update(openingEntries);
  }

  async function stop() {
    if (opening) await opening.catch(() => {});
    const state = active;
    const server = state?.server;
    active = undefined;
    if (server) {
      const discoveryClosed = new Promise(resolve => {
        if (state.discoverySocket) state.discoverySocket.close(resolve);
        else resolve();
      });
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await Promise.all([closed, discoveryClosed]);
      await state.transcode.stop();
    }
    return status();
  }

  return { start, status, stop, update, isRunning: () => Boolean(active || opening) };
}

module.exports = { createMobileStreaming, mobileMediaId, mobileCatalogueIds, viewingMediaIdentity };
