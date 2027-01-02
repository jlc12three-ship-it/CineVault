const desktopViewing = (() => {
  const bridge = window.desktop;
  if (!bridge?.viewingState || !bridge.viewingKeys) return null;

  let keys = new Map();
  let identities = new Map();
  let identityByPath = new Map();
  let listKeys = new Map();
  let catalogueRevision = 0;
  const clients = new Map();

  function syncFor(profileId = activeViewer.id) {
    const existing = clients.get(profileId);
    if (existing) return existing;
    const client = createViewingSync({
      read: () => bridge.viewingState(undefined, profileId),
      send: changes => bridge.viewingState(changes, profileId),
      onState: (snapshot, pending) => apply(profileId, snapshot, pending),
      storageKey: profileId === defaultViewer.id ? 'cv-desktop-viewing-pending' : 'cv-desktop-viewing-pending:' + profileId
    });
    const sync = { client, sessions: new Map() };
    clients.set(profileId, sync);
    return sync;
  }

  function apply(profileId, snapshot, pending) {
    const records = viewerFilmState(profileId);
    const staged = new Map(pending.map(entry => [entry.kind + ':' + entry.key, entry.value]));
    function valueFor(kind, key) {
      const local = kind + ':' + key;
      return staged.has(local) ? staged.get(local) : snapshot[kind]?.[key]?.value;
    }
    const represented = new Set();
    const currentPaths = new Map(films.map(film => [film.path, film.viewingIdentity || film.path]));
    let changed = false;
    const watchedChanges = new Set();
    for (const [file, id] of keys) {
      if (currentPaths.get(file) !== identityByPath.get(file)) continue;
      const entry = records[file] || {};
      const next = { ...entry };
      const progress = valueFor('progress', id);
      const updatedAt = snapshot.progress[id]?.updated || Date.now();
      if (progress === null && entry.progress) {
        next.progress = null;
      } else if (progress && (entry.progress?.position !== progress.position || entry.progress?.duration !== progress.duration)) {
        next.progress = { ...progress, updatedAt, synced: true };
      }
      const watched = valueFor('watched', id);
      if (watched !== undefined) {
        next.watched = watched;
        if (watched) next.watchedAt = entry.watchedAt || snapshot.watched?.[id]?.updated || Date.now();
        else delete next.watchedAt;
      }
      const key = listKeys.get(file);
      const listed = valueFor('list', key);
      if (listed !== undefined) {
        if (listed && !represented.has(key)) {
          next.watchlistAt = entry.watchlistAt || snapshot.list[key]?.updated || Date.now();
          represented.add(key);
        } else if (entry.watchlistAt) {
          next.watchlistAt = null;
          next.upNext = false;
        }
      }
      if (next.watched !== entry.watched) watchedChanges.add(file);
      if (next.progress !== entry.progress || next.watchlistAt !== entry.watchlistAt || watchedChanges.has(file)) {
        records[file] = next;
        changed = true;
      }
    }
    if (!changed) return;
    try { saveViewerFilmState(profileId, records); } catch {}
    if (profileId !== activeViewer.id) return;
    refreshContinueWatching();
    refreshWatchlist();
    if (watchedChanges.size) films.forEach((film, index) => {
      if (watchedChanges.has(film.path)) updateStateUI(index);
    });
    refreshButton();
  }

  async function updateCatalogue() {
    const revision = ++catalogueRevision;
    const profileId = activeViewer.id;
    const entries = films.map(({ path, viewingIdentity }) => ({ path, viewingIdentity }));
    try {
      const next = new Map(await bridge.viewingKeys(entries));
      if (revision !== catalogueRevision) return;
      keys = next;
      identityByPath = new Map(entries.map(entry => [entry.path, entry.viewingIdentity || entry.path]));
      identities = new Map(next);
      for (const { path, viewingIdentity } of entries) {
        if (viewingIdentity && next.has(path)) identities.set(viewingIdentity, next.get(path));
      }
      listKeys = new Map();
      const records = viewerFilmState(profileId);
      const seeds = [];
      for (const film of films) {
        const id = keys.get(film.path);
        if (!id) continue;
        const episode = tvEpisode(film);
        const key = episode || film.libraryKind === 'tv' ? 'show:' + (episode?.key?.slice(0, 250) || id) : id;
        listKeys.set(film.path, key);
        const entry = records[film.path];
        if (entry?.watched) seeds.push({ kind: 'watched', key: id, value: true, updated: entry.watchedAt || 0 });
        if (entry?.watchlistAt) seeds.push({ kind: 'list', key, value: true, updated: entry.watchlistAt });
        if (entry?.progress?.position >= 15) seeds.push({
          kind: 'progress', key: id,
          value: { position: entry.progress.position, duration: Number.isFinite(entry.progress.duration) ? entry.progress.duration : 0 },
          updated: entry.progress.updatedAt || 0
        });
      }
      await syncFor(profileId).client.migrate(seeds);
      if (profileId === activeViewer.id) refreshButton();
    } catch {}
  }

  function refreshButton() {
    const button = $('watchlistAction');
    if (!button || selected === null || !films[selected]) return;
    const file = films[selected].path;
    const key = listKeys.get(file);
    if (!key) { button.hidden = true; return; }
    const profileId = activeViewer.id;
    button.hidden = false;
    const listed = [...listKeys].some(([path, group]) => group === key && saved[path]?.watchlistAt);
    button.setAttribute('aria-pressed', String(listed));
    button.textContent = listed ? '✓ In My List' : '+ My List';
    button.onclick = () => {
      if (profileId !== activeViewer.id) return;
      // A series has a single watchlist entry represented by one episode.
      for (const [path, group] of listKeys) {
        if (group === key && saved[path]?.watchlistAt) {
          saved[path] = { ...saved[path], watchlistAt: null, upNext: false };
        }
      }
      if (!listed) saved[file] = { ...saved[file], watchlistAt: Date.now() };
      try { saveViewerFilmState(); } catch {}
      refreshWatchlist();
      refreshButton();
      void syncFor(profileId).client.publish('list', key, !listed, { action: viewingActionId(), replace: true });
    };
  }

  function begin(file, identity, profileId = activeViewer.id) {
    const id = identity ? identities.get(identity) : keys.get(file);
    if (!id) return;
    const { client, sessions } = syncFor(profileId);
    sessions.set(id, { action: viewingActionId(), baseRevision: client.revision('progress', id) });
  }

  function progress(file, value, { final = false, fresh = false, replace = false, identity, profileId = activeViewer.id } = {}) {
    const id = identity ? identities.get(identity) : keys.get(file);
    if (!id) return;
    const { client, sessions } = syncFor(profileId);
    if (fresh || !sessions.has(id)) begin(file, identity, profileId);
    const session = sessions.get(id);
    void client.publish('progress', id, value, { ...session, replace });
    if (final) sessions.delete(id);
  }

  function setWatched(file, value, identity, profileId = activeViewer.id) {
    const id = identity ? identities.get(identity) : keys.get(file);
    if (id) void syncFor(profileId).client.publish('watched', id, value, { action: viewingActionId(), replace: true });
  }

  function removeFromList(file, movieIdentity, profileId = activeViewer.id) {
    const key = movieIdentity ? identities.get(movieIdentity) : listKeys.get(file);
    if (key) void syncFor(profileId).client.publish('list', key, false, { action: viewingActionId(), replace: true });
  }

  window.addEventListener('focus', () => void syncFor().client.refresh());
  setInterval(() => { if (!document.hidden) void syncFor().client.refresh(); }, 8000);
  return { updateCatalogue, refreshButton, begin, progress, setWatched, removeFromList };
})();
