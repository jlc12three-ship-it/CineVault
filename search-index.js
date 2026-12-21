const path = require('node:path');
const fs = require('node:fs/promises');
const { Worker } = require('node:worker_threads');
const { ipcMain } = require('electron');

function registerLibrarySearch(getWindow) {
  let workerReady;
  let unavailable = false;
  let nextId = 0;
  const pending = new Map();

  function dispose() {
    unavailable = true;
    for (const resolve of pending.values()) resolve(null);
    pending.clear();
  }

  async function makeWorker() {
    if (unavailable) return null;
    try {
      // Load the packaged worker source through Electron's ASAR-aware file system.
      const source = await fs.readFile(path.join(__dirname, 'search-index-worker.js'), 'utf8');
      const worker = new Worker(source, { eval: true, execArgv: [] });
      worker.on('message', ({ id, result }) => {
        pending.get(id)?.(result);
        pending.delete(id);
      });
      worker.once('error', dispose);
      worker.once('exit', dispose);
      worker.unref();
      return worker;
    } catch {
      dispose();
      return null;
    }
  }

  async function request(event, action, data, targetRevision) {
    const owner = getWindow()?.webContents;
    if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame ||
        !Number.isSafeInteger(targetRevision)) return null;
    const indexWorker = unavailable ? null : await (workerReady ??= makeWorker());
    if (!indexWorker || (action === 'candidates' && pending.size >= 16)) return null;
    return new Promise(resolve => {
      const id = ++nextId;
      pending.set(id, resolve);
      try {
        indexWorker.postMessage({ id, action, data, targetRevision });
      } catch {
        pending.delete(id);
        resolve(null);
      }
    });
  }

  ipcMain.handle('search-index-rebuild', (event, documents, revision) => {
    if (!Array.isArray(documents) || documents.length > 100_000) return null;
    return request(event, 'rebuild', documents, revision);
  });
  ipcMain.handle('search-index-candidates', (event, hints, revision) => {
    const term = value => typeof value === 'string' && value.length <= 240 && /^[a-z0-9 ]+$/.test(value);
    if (!Array.isArray(hints?.titles) || hints.titles.length > 3 || !hints.titles.every(term) ||
        !Array.isArray(hints.concepts) || hints.concepts.length > 48 ||
        !hints.concepts.every(group => Array.isArray(group) && group.length > 0 && group.length <= 16 && group.every(term))) return null;
    return request(event, 'candidates', hints, revision);
  });
}

module.exports = { registerLibrarySearch };
