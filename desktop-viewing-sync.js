const desktopViewing = (() => {
  const bridge = window.desktop;
  if (!bridge?.viewingState || !bridge.viewingKeys) return null;

  let keys = new Map();
  let identities = new Map();
  let identityByPath = new Map();
  let listKeys = new Map();
  let catalogueRevision = 0;
  const sessions = new Map();
  const client = createViewingSync({
    read: () => bridge.viewingState(),
    send: changes => bridge.viewingState(changes),
    onState: apply,
    storageKey: 'cv-desktop-viewing-pending'
  });

  function apply(snapshot, pending) {
    const staged = new Map(pending.map(entry => [entry.kind + ':' + entry.key, entry.value]));
    function valueFor(kind, key) {
      const local = kind + ':' + key;
      return staged.has(local) ? staged.get(local) : snapshot[kind][key]?.value;
    }
    const represented = new Set();
    const currentPaths = new Map(films.map(film => [film.path, film.viewingIdentity || film.path]));
    let changed = false;
    for (const [file, id] of keys) {
      if (currentPaths.get(file) !== identityByPath.get(file)) continue;
      const entry = saved[file] || {};
      const next = { ...entry };
      const progress = valueFor('progress', id);
      const updatedAt = snapshot.progress[id]?.updated || Date.now();
      if (progress === null && entry.progress) {
        next.progress = null;
      } else if (progress && (entry.progress?.position !== progress.position || entry.progress?.duration !== progress.duration)) {
        next.progress = { ...progress, updatedAt, synced: true };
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
      if (next.progress !== entry.progress || next.watchlistAt !== entry.watchlistAt) {
        saved[file] = next;
        changed = true;
      }
    }
    if (!changed) return;
    try { localStorage.setItem('cv35', JSON.stringify(saved)); } catch {}
    refreshContinueWatching();
    refreshWatchlist();
    refreshButton();
  }

  async function updateCatalogue() {
    const revision = ++catalogueRevision;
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
      const seeds = [];
      for (const film of films) {
        const id = keys.get(film.path);
        if (!id) continue;
        const episode = tvEpisode(film);
        const key = episode || film.libraryKind === 'tv' ? 'show:' + (episode?.key?.slice(0, 250) || id) : id;
        listKeys.set(film.path, key);
        const entry = saved[film.path];
        if (entry?.watchlistAt) seeds.push({ kind: 'list', key, value: true, updated: entry.watchlistAt });
        if (entry?.progress?.position >= 15) seeds.push({
          kind: 'progress', key: id,
          value: { position: entry.progress.position, duration: Number.isFinite(entry.progress.duration) ? entry.progress.duration : 0 },
          updated: entry.progress.updatedAt || 0
        });
      }
      await client.migrate(seeds);
      refreshButton();
    } catch {}
  }

  function refreshButton() {
    const button = $('watchlistAction');
    if (!button || selected === null || !films[selected]) return;
    const file = films[selected].path;
    const key = listKeys.get(file);
    if (!key) { button.hidden = true; return; }
    button.hidden = false;
    const listed = [...listKeys].some(([path, group]) => group === key && saved[path]?.watchlistAt);
    button.setAttribute('aria-pressed', String(listed));
    button.textContent = listed ? '✓ In My List' : '+ My List';
    button.onclick = () => {
      // A series has a single watchlist entry represented by one episode.
      for (const [path, group] of listKeys) {
        if (group === key && saved[path]?.watchlistAt) {
          saved[path] = { ...saved[path], watchlistAt: null, upNext: false };
        }
      }
      if (!listed) saved[file] = { ...saved[file], watchlistAt: Date.now() };
      try { localStorage.setItem('cv35', JSON.stringify(saved)); } catch {}
      refreshWatchlist();
      refreshButton();
      void client.publish('list', key, !listed, { action: viewingActionId(), replace: true });
    };
  }

  function begin(file, identity) {
    const id = identity ? identities.get(identity) : keys.get(file);
    if (!id) return;
    sessions.set(id, { action: viewingActionId(), baseRevision: client.revision('progress', id) });
  }

  function progress(file, value, { final = false, fresh = false, replace = false, identity } = {}) {
    const id = identity ? identities.get(identity) : keys.get(file);
    if (!id) return;
    if (fresh || !sessions.has(id)) begin(file, identity);
    const session = sessions.get(id);
    void client.publish('progress', id, value, { ...session, replace });
    if (final) sessions.delete(id);
  }

  function removeFromList(file, movieIdentity) {
    const key = movieIdentity ? identities.get(movieIdentity) : listKeys.get(file);
    if (key) void client.publish('list', key, false, { action: viewingActionId(), replace: true });
  }

  window.addEventListener('focus', () => void client.refresh());
  setInterval(() => { if (!document.hidden) void client.refresh(); }, 8000);
  return { updateCatalogue, refreshButton, begin, progress, removeFromList };
})();
