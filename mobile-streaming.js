const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomBytes, randomInt, createHmac } = require('node:crypto');
const { createMobileTranscode } = require('./mobile-transcode');
const { pipeline } = require('node:stream/promises');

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

function networkAddresses() {
  return [...new Set(Object.values(os.networkInterfaces()).flat().filter(entry =>
    entry?.family === 'IPv4' && !entry.internal && privateAddress(entry.address)
  ).map(entry => entry.address))];
}

function createMobileStreaming(resolveFile, directory = __dirname, ffmpeg = 'ffmpeg', options = {}) {
  let active;
  let opening;

  function status() {
    if (!active) return { running: false, urls: [], count: 0 };
    const urls = networkAddresses().map(address => `http://${address}:${active.port}/#${active.key}`);
    return { running: true, urls, count: active.items.size, code: active.code };
  }

  function update(entries) {
    if (!active) return status();
    const items = new Map();
    for (const entry of entries) {
      if (typeof entry?.path !== 'string' || typeof entry.title !== 'string') continue;
      const id = createHmac('sha256', active.key).update(entry.path).digest('hex');
      const artwork = value => typeof value === 'string' && /^\/[\w-]+\.(?:jpg|jpeg|png)$/i.test(value) ? value : '';
      items.set(id, {
        file: entry.path,
        metadata: {
          id, title: entry.title.slice(0, 250), subtitle: String(entry.subtitle || '').slice(0, 150),
          kind: entry.kind === 'tv' ? 'tv' : 'movie',
          showKey: typeof entry.showKey === 'string' ? entry.showKey.slice(0, 250) : '',
          season: Number.isInteger(entry.season) && entry.season >= 0 ? entry.season : null,
          episode: Number.isInteger(entry.episode) && entry.episode >= 0 ? entry.episode : null,
          episodeTitle: typeof entry.episodeTitle === 'string' ? entry.episodeTitle.slice(0, 180) : '',
          poster: artwork(entry.poster), backdrop: artwork(entry.backdrop), logo: artwork(entry.logo),
          overview: typeof entry.overview === 'string' ? entry.overview.slice(0, 1000) : '',
          rating: Number.isFinite(entry.rating) && entry.rating > 0 && entry.rating <= 10 ? entry.rating : null,
          genres: Array.isArray(entry.genres) ? entry.genres.filter(value => typeof value === 'string')
            .slice(0, 6).map(value => value.slice(0, 50)) : [],
          direct: /\.(mp4|m4v|mov)$/i.test(entry.path)
        }
      });
    }
    active.items = items;
    return status();
  }

  async function start(entries) {
    if (active) return update(entries);
    if (opening) return opening;
    opening = open(entries);
    try { return await opening; }
    finally { opening = undefined; }
  }

  async function open(entries) {
    const [html, client] = await Promise.all([
      fs.readFile(path.join(directory, 'preview', 'CineVault-Mobile.html'), 'utf8'),
      fs.readFile(path.join(directory, 'preview', 'mobile-library.js'), 'utf8')
    ]);
    const page = html.replace('</head>', '<meta name="cinevault-version" content="' +
      require('./package.json').version + '"></head>')
      .replace('</body>', '<script src="/hls-player.js"></script><script src="/mobile-library.js"></script></body>');
    const key = await options.loadKey?.() ?? randomBytes(24).toString('hex');
    const session = createHmac('sha256', key).update('cinevault-lan-session').digest('hex');
    const transcode = createMobileTranscode(ffmpeg, resolveFile);
    const state = { key, code: String(randomInt(10000000, 100000000)), items: new Map(), transcode };
    let codeAttempts = 0;
    let resetAttemptsAt = 0;

    async function handle(req, res) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' https://image.tmdb.org; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'");
      const host = /^([\d.]+):(\d+)$/.exec(req.headers.host || '');
      if (!privateAddress(req.socket.remoteAddress) || host?.[2] !== String(state.port) ||
          (host[1] !== '127.0.0.1' && !networkAddresses().includes(host[1]))) {
        res.writeHead(403).end();
        return;
      }
      const route = req.url;
      if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) {
        return res.writeHead(403).end();
      }
      if (req.method === 'POST' && route === '/connect') {
        if (req.headers['x-cinevault-key'] !== key) {
          if (Date.now() >= resetAttemptsAt) {
            codeAttempts = 0;
            resetAttemptsAt = Date.now() + 60000;
          }
          if (++codeAttempts > 12) return res.writeHead(429).end();
          if (req.headers['x-cinevault-code'] !== state.code) return res.writeHead(401).end();
        }
        res.setHeader('Set-Cookie', `cvMobile=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=15552000`);
        res.writeHead(204).end();
        return;
      }
      const read = req.method === 'GET' || req.method === 'HEAD';
      if (read && route === '/app-icon.png') {
        const icon = await fs.readFile(path.join(directory, 'preview', 'app-icon.png'));
        res.writeHead(200, { 'Content-Type': 'image/png' }).end(icon);
        return;
      }
      if (read && route === '/hls-player.js') {
        const script = await fs.readFile(require.resolve('hls.js/dist/hls.min.js'));
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(script);
        return;
      }
      if (read && (route === '/' || route === '/mobile-library.js')) {
        res.setHeader('Content-Type', route === '/' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8');
        res.end(route === '/' ? page : client);
        return;
      }
      if (!req.headers.cookie?.split(/;\s*/).includes(`cvMobile=${session}`)) {
        res.writeHead(401).end();
        return;
      }
      const conversion = /^\/convert\/([a-f0-9]{64})$/.exec(route);
      if (req.method === 'POST' && conversion) {
        const entry = state.items.get(conversion[1]);
        if (!entry) return res.writeHead(404).end();
        const token = await transcode.start(entry.file);
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ token }));
        return;
      }
      const hls = /^\/hls\/([a-f0-9-]{36})\/(index\.m3u8|part-\d+\.ts|status)$/.exec(route);
      if (req.method === 'DELETE' && hls?.[2] === 'status') {
        await transcode.stop(hls[1]);
        return res.writeHead(204).end();
      }
      if (!read) return res.writeHead(405).end();
      if (hls) {
        const [, token, name] = hls;
        const asset = await transcode.asset(token, name === 'status' ? 'index.m3u8' : name);
        if (!asset) return res.writeHead(404).end();
        if (asset.error) return res.writeHead(422, { 'Content-Type': 'text/plain; charset=utf-8' }).end(asset.error);
        if (name === 'status') return res.writeHead(asset.pending ? 202 : 204).end();
        if (asset.pending) return res.writeHead(404).end();
        res.writeHead(200, {
          'Content-Type': name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
          'Content-Length': asset.data.length
        }).end(asset.data);
        return;
      }
      if (route === '/catalogue') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify([...state.items.values()].map(entry => entry.metadata)));
        return;
      }
      const item = state.items.get(/^\/stream\/([a-f0-9]{64})$/.exec(route)?.[1]);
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
    active = state;
    return update(entries);
  }

  async function stop() {
    if (opening) await opening.catch(() => {});
    const state = active;
    const server = state?.server;
    active = undefined;
    if (server) {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
      await state.transcode.stop();
    }
    return status();
  }

  return { start, status, stop, update, isRunning: () => Boolean(active || opening) };
}

module.exports = { createMobileStreaming };
