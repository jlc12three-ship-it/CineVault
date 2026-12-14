const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomBytes, createHmac } = require('node:crypto');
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

function createMobileStreaming(resolveFile, directory = __dirname) {
  let active;
  let opening;

  function status() {
    return active ? { urls: active.urls, count: active.items.size } : { urls: [], count: 0 };
  }

  function update(entries) {
    if (!active) return status();
    const items = new Map();
    for (const entry of entries) {
      if (typeof entry?.path !== 'string' || typeof entry.title !== 'string') continue;
      const id = createHmac('sha256', active.key).update(entry.path).digest('hex');
      const poster = /^\/[\w-]+\.(?:jpg|jpeg|png)$/i.test(entry.poster) ? entry.poster : '';
      items.set(id, {
        file: entry.path,
        metadata: {
          id, title: entry.title.slice(0, 250), subtitle: String(entry.subtitle || '').slice(0, 150),
          kind: entry.kind === 'tv' ? 'tv' : 'movie', poster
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
    const interfaces = Object.values(os.networkInterfaces()).flat().filter(entry =>
      entry?.family === 'IPv4' && !entry.internal && privateAddress(entry.address));
    const addresses = [...new Set(interfaces.map(entry => entry.address))];
    if (!addresses.length) throw Error('Connect this PC to your home network first.');
    const [html, client] = await Promise.all([
      fs.readFile(path.join(directory, 'preview', 'CineVault-iPhone.html'), 'utf8'),
      fs.readFile(path.join(directory, 'preview', 'mobile-library.js'), 'utf8')
    ]);
    const page = html.replace('</body>', '<script src="/mobile-library.js"></script></body>');
    const key = randomBytes(24).toString('hex');
    const session = randomBytes(24).toString('hex');
    const state = { key, urls: [], items: new Map() };
    const hosts = new Set();

    async function handle(req, res) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: https://image.tmdb.org; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'");
      if (!privateAddress(req.socket.remoteAddress) || !hosts.has(req.headers.host)) {
        res.writeHead(403).end();
        return;
      }
      const route = req.url;
      if (req.method === 'POST' && route === '/connect' && req.headers['x-cinevault-key'] === key) {
        res.setHeader('Set-Cookie', `cvMobile=${session}; HttpOnly; SameSite=Strict; Path=/`);
        res.writeHead(204).end();
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405).end();
        return;
      }
      if (route === '/' || route === '/mobile-library.js') {
        res.setHeader('Content-Type', route === '/' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8');
        res.end(route === '/' ? page : client);
        return;
      }
      if (!req.headers.cookie?.split(/;\s*/).includes(`cvMobile=${session}`)) {
        res.writeHead(401).end();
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
      server.listen(0, '0.0.0.0', resolve);
    });
    const { port } = server.address();
    for (const address of ['127.0.0.1', ...addresses]) hosts.add(`${address}:${port}`);
    state.urls = addresses.map(address => `http://${address}:${port}/#${key}`);
    state.server = server;
    active = state;
    return update(entries);
  }

  async function stop() {
    if (opening) await opening.catch(() => {});
    const server = active?.server;
    active = undefined;
    if (server) {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
    }
    return status();
  }

  return { start, status, stop };
}

module.exports = { createMobileStreaming };
