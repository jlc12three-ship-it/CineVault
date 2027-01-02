const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_CHANGES = 512;
const kinds = ['progress', 'list', 'watched'];
const mediaIdPattern = /^[a-f0-9]{64}$/;
const showKeyPattern = /^show:[^\u0000-\u001f\u007f]{1,250}$/u;
const actionPattern = /^[a-z0-9_-]{4,80}$/i;

class LibraryStateError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function validKey(kind, key) {
  return typeof key === 'string' && (mediaIdPattern.test(key) || (kind === 'list' && showKeyPattern.test(key)));
}

function validSeconds(seconds) {
  return Number.isFinite(seconds) && seconds >= 0 && seconds <= 8640000;
}

function readValue(kind, value) {
  if ((kind === 'list' || kind === 'watched') && typeof value === 'boolean') return value;
  if (kind === 'progress') {
    if (value === null) return null;
    if (value && validSeconds(value.position) && validSeconds(value.duration)) {
      return { position: value.position, duration: value.duration };
    }
  }
  throw new LibraryStateError('Invalid library state value.');
}

function readChange(change) {
  if (!change || !kinds.includes(change.kind) || !validKey(change.kind, change.key)) {
    throw new LibraryStateError('Invalid library state entry.');
  }
  const seed = change.seed === true;
  const baseRevision = change.baseRevision;
  if (!seed && (!Number.isSafeInteger(baseRevision) || baseRevision < 0)) {
    throw new LibraryStateError('Invalid library state revision.');
  }
  if (change.action !== undefined && (typeof change.action !== 'string' || !actionPattern.test(change.action))) {
    throw new LibraryStateError('Invalid library state action.');
  }
  return {
    kind: change.kind,
    key: change.key,
    value: readValue(change.kind, change.value),
    baseRevision,
    action: change.action,
    seed,
    updated: Number.isSafeInteger(change.updated) && change.updated >= 0
      ? Math.min(change.updated, Date.now()) : 0
  };
}

function decodeState(text) {
  const data = JSON.parse(text);
  if (!data || data.version !== 1 || !Number.isSafeInteger(data.revision) || data.revision < 0) {
    throw Error('Invalid CineVault library state.');
  }
  if (!Object.hasOwn(data, 'watched')) data.watched = {};
  for (const kind of kinds) {
    if (!data[kind] || typeof data[kind] !== 'object' || Array.isArray(data[kind])) {
      throw Error('Invalid CineVault library state.');
    }
    for (const [key, record] of Object.entries(data[kind])) {
      if (!validKey(kind, key) || !record || !Number.isSafeInteger(record.revision) ||
          record.revision < 1 || record.revision > data.revision ||
          !Number.isSafeInteger(record.updated) || record.updated < 0 ||
          (record.action !== undefined && (typeof record.action !== 'string' || !actionPattern.test(record.action)))) {
        throw Error('Invalid CineVault library state entry.');
      }
      readValue(kind, record.value);
    }
  }
  return data;
}

function createLibraryState(file) {
  let state;
  let pending = Promise.resolve();

  function serialize(action) {
    const result = pending.then(action);
    pending = result.catch(() => {});
    return result;
  }

  async function load() {
    if (state) return state;
    try {
      state = decodeState(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      state = { version: 1, revision: 0, progress: {}, list: {}, watched: {} };
    }
    return state;
  }

  function project(data, allowed) {
    const response = { revision: data.revision };
    for (const kind of kinds) {
      response[kind] = Object.fromEntries(Object.entries(data[kind]).filter(([key]) => !allowed || allowed(kind, key))
        .map(([key, { value, revision, updated, action }]) => [key, {
          value: value && typeof value === 'object' ? { ...value } : value, revision, updated,
          ...(action === undefined ? {} : { action })
        }]));
    }
    return response;
  }

  function snapshot(allowed, knownRevision) {
    return serialize(async () => {
      const data = await load();
      return data.revision === knownRevision ? null : project(data, allowed);
    });
  }

  function apply(changes, allowed) {
    return serialize(async () => {
      if (!Array.isArray(changes) || changes.length > MAX_CHANGES) {
        throw new LibraryStateError('Invalid library state changes.');
      }
      const batch = Array.from(changes, readChange);
      const data = await load();
      const next = { ...data, progress: { ...data.progress }, list: { ...data.list }, watched: { ...data.watched } };
      for (const change of batch) {
        // Obsolete queued writes must not block updates for titles still shared.
        if (allowed && !allowed(change.kind, change.key)) continue;
        const previous = next[change.kind][change.key];
        if (change.seed) {
          // A migration may fill an empty record, or supply newer legacy data.
          // A deliberate save or removal always takes precedence over migration.
          if (previous && (!previous.seed || previous.updated >= change.updated)) continue;
          if (change.value === null || change.value === false) continue;
        } else if (change.baseRevision !== (previous?.revision ?? 0)) {
          continue;
        }
        next[change.kind][change.key] = {
          value: change.value,
          revision: ++next.revision,
          updated: change.seed ? change.updated : Date.now(),
          action: change.action,
          seed: change.seed
        };
      }
      if (next.revision !== data.revision) {
        const temporary = file + '.next';
        await fs.mkdir(path.dirname(file), { recursive: true });
        try {
          await fs.writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
          await fs.rename(temporary, file);
        } catch (error) {
          await fs.rm(temporary, { force: true }).catch(() => {});
          throw error;
        }
        state = next;
      }
      return project(state, allowed);
    });
  }

  return { snapshot, apply };
}

module.exports = { createLibraryState, LibraryStateError };
