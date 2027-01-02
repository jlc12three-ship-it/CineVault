/* Shared by the desktop renderer and the LAN companion. */
function createViewingSync({ read, send, onState, storageKey }) {
  let state;
  let running;
  let refreshRequested = false;
  let projectRequested = false;
  let seeds = [];
  const pending = new Map();
  const inFlight = new Map();
  const migrated = new Set();
  const operationKey = ({ kind, key }) => kind + ':' + key;
  try {
    for (const operation of JSON.parse(localStorage.getItem(storageKey) || '[]')) {
      pending.set(operationKey(operation), operation);
    }
  } catch {}

  function savePending() {
    try { localStorage.setItem(storageKey, JSON.stringify([...pending.values()])); } catch {}
  }

  function record(kind, key) {
    return state?.[kind]?.[key];
  }

  function accept(snapshot, force = false) {
    const changed = !state || snapshot.revision !== state.revision;
    state = snapshot;
    if (changed || force) onState(snapshot, [...pending.values()]);
  }

  function refresh() {
    refreshRequested = true;
    return flush();
  }

  function flush() {
    if (running) return running;
    running = (async () => {
      while (!state || refreshRequested || seeds.length || pending.size) {
        if (!state || refreshRequested) {
          const reproject = projectRequested;
          refreshRequested = projectRequested = false;
          const snapshot = await read();
          if (seeds.length) state = snapshot;
          else accept(snapshot, reproject);
        } else if (seeds.length) {
          const batch = seeds.slice(0, 256);
          const snapshot = await send(batch);
          seeds.splice(0, batch.length);
          for (const entry of batch) migrated.add(operationKey(entry));
          accept(snapshot, true);
        } else {
          const batch = [...pending.values()].slice(0, 128);
          for (const entry of batch) inFlight.set(operationKey(entry), entry);
          const snapshot = await send(batch.map(({ predecessor, ...operation }) => {
            const previous = record(operation.kind, operation.key);
            // Rebase only on an action this client issued. An action from a
            // different device invalidates a stale playback session.
            if (previous?.action && (previous.action === operation.action || previous.action === predecessor)) {
              operation.baseRevision = previous.revision;
            }
            return operation;
          }));
          for (const operation of batch) {
            const key = operationKey(operation);
            if (pending.get(key) === operation) pending.delete(key);
          }
          inFlight.clear();
          savePending();
          accept(snapshot, true);
        }
      }
    })().catch(() => {
      // The local UI and pending operations remain usable while disconnected.
    }).finally(() => {
      inFlight.clear();
      running = null;
    });
    return running;
  }

  function publish(kind, key, value, options) {
    return key ? publishBatch(kind, [key], value, options) : Promise.resolve();
  }

  function publishBatch(kind, keys, value, { action, baseRevision, replace = false } = {}) {
    if (!keys.length) return Promise.resolve();
    for (const key of keys) {
      const revision = baseRevision ?? record(kind, key)?.revision ?? 0;
      const operation = { kind, key, value, baseRevision: revision, action };
      const identity = operationKey(operation);
      const previous = pending.get(identity);
      if (previous?.action === action) operation.predecessor = previous?.predecessor;
      else if (replace) operation.predecessor = inFlight.get(identity)?.action || previous?.action;
      pending.set(identity, operation);
    }
    savePending();
    return flush();
  }

  function migrate(entries) {
    const queued = new Map(seeds.map(entry => [operationKey(entry), entry]));
    for (const entry of entries) {
      const key = operationKey(entry);
      if (migrated.has(key) || queued.get(key)?.updated >= entry.updated) continue;
      queued.set(key, { ...entry, seed: true });
    }
    // A batch already being sent must keep its place at the front.
    const alreadyQueued = new Set(seeds.map(operationKey));
    seeds.push(...[...queued].filter(([key]) => !alreadyQueued.has(key)).map(([, entry]) => entry));
    projectRequested = true;
    return refresh();
  }

  return { refresh, migrate, publish, publishBatch, revision: (kind, key) => record(kind, key)?.revision || 0 };
}

function viewingActionId() {
  // randomUUID is unavailable on some TV browsers over LAN HTTP.
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('');
}
