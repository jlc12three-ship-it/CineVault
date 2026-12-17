(async function () {
  const $ = id => document.getElementById(id);
  const player = $('player');
  const playerSurface = $('player-surface');
  const details = $('title-details');
  const shelves = $('home-shelves');
  const wide = window.matchMedia('(min-width: 800px) and (orientation: landscape)');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const modalFocus = new WeakMap();
  const catalogueReturn = new WeakMap();
  for (const dialog of [details, player]) {
    if (typeof dialog.showModal !== 'function') {
      dialog.dataset.fallback = '';
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.showModal = () => { dialog.open = true; dialog.setAttribute('open', ''); };
      dialog.close = () => {
        dialog.open = false;
        dialog.removeAttribute('open');
        dialog.dispatchEvent(new Event('close'));
      };
    }
    dialog.addEventListener('close', () => {
      if (!details.open && !player.open) {
        $('library').removeAttribute('inert');
        const anchor = catalogueReturn.get(dialog);
        if (anchor && !grid.hidden && resultItems[anchor.position]?.id === anchor.id) {
          const top = grid.getBoundingClientRect().top + window.scrollY;
          window.scrollTo(0, top + Math.floor(anchor.position / resultColumns) * resultRowHeight - anchor.offset);
          updateCatalogueWindow(anchor.position)?.focus({ preventScroll: true });
        } else modalFocus.get(dialog)?.focus({ preventScroll: true });
      }
    });
  }

  function openDialog(dialog, focus, origin = document.activeElement) {
    modalFocus.set(dialog, origin);
    catalogueReturn.delete(dialog);
    if (grid.contains(origin) && origin.dataset.gridPosition !== undefined) {
      catalogueReturn.set(dialog, {
        id: origin.dataset.titleId,
        position: Number(origin.dataset.gridPosition),
        offset: origin.offsetTop + grid.getBoundingClientRect().top
      });
    }
    dialog.showModal();
    $('library').setAttribute('inert', '');
    focus.focus();
    scheduleFeature();
  }
  const video = player.querySelector('video');
  const playerControls = createMobilePlayerControls(video, player);
  const buttons = [...document.querySelectorAll('[data-view]')];
  const search = $('search');
  const { normalizeTitle, titleKeys, titleMatchScore } = CineVaultTitleSearch;
  const grid = $('catalogue-grid');
  let resultItems = [];
  let resultColumns = 1;
  let resultRowHeight = 0;
  let catalogueLayoutWidth;
  let catalogueRowGap = 0;
  let catalogueFrame;
  let lastCatalogueRows = '';
  const mountedCatalogue = new Map();
  const featured = $('featured');
  const heroStage = $('hero-stage');
  const heroControls = $('hero-controls');
  const pair = $('pair');
  let catalogue = [];
  let catalogueById = new Map();
  let movies = [];
  let collection = [];
  let searchIndex;
  let searchFrame;
  let searchTimer;
  let searchRequest;
  let companionResults;
  let dialogue;
  let view = 'home';
  let limit = 36;
  let featureIndex = 0;
  let features = [];
  let heroPaused = false;
  let lastFeatureChange = 0;
  let featureTimer;
  let featureInView = false;
  let carouselFrame;
  const carouselBySection = new WeakMap();
  let shows = new Map();
  let layoutPreference = '';
  let progressRecords = {};
  let savedTitles = {};
  let viewingSync;
  let refreshSaveButton;
  let refreshEpisodeProgress;
  let autoplayEpisodes = false;
  let episodeHistory = new Map();
  let genre = '';
  let allGenres = [];
  try {
    layoutPreference = localStorage.getItem('cv-stream-layout') || '';
    progressRecords = JSON.parse(localStorage.getItem('cv-stream-progress')) || {};
    savedTitles = JSON.parse(localStorage.getItem('cv-stream-list')) || {};
    autoplayEpisodes = localStorage.getItem('cv-stream-autoplay') === 'on';
    episodeHistory = new Map(Object.entries(JSON.parse(localStorage.getItem('cv-stream-episode-history')) || {}));
  } catch {}
  const layoutSwitch = $('layout-switch');
  const tvDevice = /web0s|webos|netcast|smart-tv|smarttv|hbbtv|aft|android tv/i.test(navigator.userAgent);
  function applyLayout() {
    const tv = layoutPreference ? layoutPreference === 'tv' : tvDevice || wide.matches;
    document.body.classList.toggle('tv-layout', tv);
    video.controls = !tv || nativeVideoFullscreen();
    layoutSwitch.textContent = tv ? 'Mobile layout' : 'TV mode';
    catalogueLayoutWidth = undefined;
    scheduleCarouselMeasurement();
    scheduleCatalogueWindow();
  }
  layoutSwitch.onclick = () => {
    layoutPreference = document.body.classList.contains('tv-layout') ? 'mobile' : 'tv';
    try { localStorage.setItem('cv-stream-layout', layoutPreference); } catch {}
    applyLayout();
  };
  if (wide.addEventListener) wide.addEventListener('change', applyLayout);
  else wide.addListener?.(applyLayout);
  applyLayout();

  function showPlayerStatus(text) {
    const status = $('player-status');
    status.textContent = text;
    status.hidden = !text;
  }

  let playback;
  const nextEpisodeButton = $('next-episode');
  const episodeAutoplayButton = $('episode-autoplay');
  const cancelEpisodeAutoplayButton = $('cancel-episode-autoplay');
  let episodeCountdown;

  function nextEpisode(item) {
    if (item.kind !== 'tv' || !Number.isInteger(item.season) || !Number.isInteger(item.episode)) return;
    return shows.get(item.showKey || item.id)?.episodes.find(episode =>
      Number.isInteger(episode.season) && Number.isInteger(episode.episode) &&
      (episode.season > item.season || (episode.season === item.season && episode.episode > item.episode))
    );
  }

  function episodeCode(item) {
    return Number.isInteger(item.season) && Number.isInteger(item.episode)
      ? 'S' + String(item.season).padStart(2, '0') + ' E' + String(item.episode).padStart(2, '0')
      : item.subtitle || item.title;
  }

  function latestEpisodeProgress(episodes) {
    let latest;
    for (const episode of episodes) {
      if (!progressRecords[episode.id]) continue;
      if (!latest || progressRecords[episode.id].updated > progressRecords[latest.id].updated) latest = episode;
    }
    return latest;
  }

  function recommendedEpisode(episodes) {
    const latest = latestEpisodeProgress(episodes);
    const first = episodes[0];
    const last = episodeHistory.get(first.showKey || first.id);
    if (latest && (!last || progressRecords[latest.id].updated >= last.updated)) return latest;
    const completed = last && episodes.find(episode => episode.id === last.id);
    return (completed && (nextEpisode(completed) || completed)) || latest || first;
  }

  function recordCompletedEpisode(item) {
    if (item.kind !== 'tv') return;
    const key = item.showKey || item.id;
    episodeHistory.delete(key);
    episodeHistory.set(key, { id: item.id, updated: Date.now() });
    if (episodeHistory.size > 100) episodeHistory.delete(episodeHistory.keys().next().value);
    try { localStorage.setItem('cv-stream-episode-history', JSON.stringify(Object.fromEntries(episodeHistory))); } catch {}
  }

  function cancelEpisodeCountdown() {
    clearTimeout(episodeCountdown);
    episodeCountdown = undefined;
    cancelEpisodeAutoplayButton.hidden = true;
    $('episode-countdown').hidden = true;
    $('episode-countdown-note').textContent = '';
  }

  function updateEpisodeControls(next) {
    cancelEpisodeCountdown();
    $('episode-actions').hidden = !next;
    nextEpisodeButton.setAttribute('aria-label', next ? 'Next Episode · ' + episodeCode(next) : 'Next Episode');
    episodeAutoplayButton.textContent = autoplayEpisodes ? 'Autoplay on' : 'Autoplay off';
    episodeAutoplayButton.setAttribute('aria-pressed', String(autoplayEpisodes));
  }

  function advanceEpisode() {
    if (!player.open || !playback?.nextEpisode) return;
    play(playback.nextEpisode, true, { advance: true });
  }

  function startEpisodeCountdown(session) {
    if (!autoplayEpisodes || !session.nextEpisode || document.hidden) return;
    const deadline = Date.now() + 8000;
    const label = $('episode-countdown');
    const time = $('episode-countdown-time');
    label.hidden = false;
    $('episode-countdown-note').textContent = 'Next up · ' + episodeCode(session.nextEpisode);
    cancelEpisodeAutoplayButton.hidden = false;
    function tick() {
      const left = deadline - Date.now();
      if (!player.open || playback !== session || !autoplayEpisodes || document.hidden || !video.ended) {
        cancelEpisodeCountdown();
      } else if (left <= 0) {
        advanceEpisode();
      } else {
        time.textContent = ' · ' + Math.ceil(left / 1000) + 's';
        episodeCountdown = setTimeout(tick, Math.min(1000, left));
      }
    }
    tick();
  }

  nextEpisodeButton.onclick = advanceEpisode;
  episodeAutoplayButton.onclick = () => {
    autoplayEpisodes = !autoplayEpisodes;
    try { localStorage.setItem('cv-stream-autoplay', autoplayEpisodes ? 'on' : 'off'); } catch {}
    updateEpisodeControls(playback?.nextEpisode);
    if (playback?.completed) startEpisodeCountdown(playback);
  };
  cancelEpisodeAutoplayButton.onclick = () => {
    cancelEpisodeCountdown();
    nextEpisodeButton.focus({ preventScroll: true });
  };

  let hlsLoader;
  function loadHls() {
    if (window.Hls) return Promise.resolve(window.Hls);
    hlsLoader ??= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/hls-player.js';
      script.onload = () => resolve(window.Hls);
      script.onerror = () => {
        script.remove();
        reject(Error('The streaming player could not be loaded. Reopen this title to try again.'));
      };
      document.head.append(script);
    }).catch(error => {
      hlsLoader = null;
      throw error;
    });
    return hlsLoader;
  }
  function setProgress(session, finished = false, replace = false) {
    const { id } = session.item;
    const position = Math.floor(video.currentTime);
    if (!finished && (session.resume || !Number.isFinite(position) || position < 15)) return;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const value = finished ? null : { position, duration };
    if (finished) delete progressRecords[id];
    else progressRecords[id] = { ...value, updated: Date.now() };
    progressRecords = Object.fromEntries(Object.entries(progressRecords).sort((a, b) => b[1].updated - a[1].updated).slice(0, 80));
    try { localStorage.setItem('cv-stream-progress', JSON.stringify(progressRecords)); } catch {}
    if (session.lastPosition !== (finished ? null : position)) {
      session.lastPosition = finished ? null : position;
      void viewingSync?.publish('progress', id, value, { ...session.sync, replace });
    }
    session.lastSaved = Date.now();
  }
  function restoreProgress() {
    const session = playback;
    if (!session?.resume) return;
    for (let index = 0; index < video.seekable.length; index++) {
      if (session.resume >= video.seekable.start(index) && session.resume < video.seekable.end(index)) {
        video.currentTime = session.resume;
        session.resume = 0;
        showPlayerStatus('');
        if (session.waitForSeek) {
          session.waitForSeek = false;
          if (session.wantsPlayback) void Promise.resolve(video.play()).catch(() => {});
        }
        return;
      }
    }
    showPlayerStatus(session.fromDialogue ? 'Preparing this scene…' : 'Preparing your saved position…');
  }
  for (const name of ['loadedmetadata', 'progress', 'durationchange', 'timeupdate']) {
    video.addEventListener(name, restoreProgress);
  }
  video.addEventListener('pause', () => { if (playback && !video.ended) setProgress(playback); });
  video.addEventListener('timeupdate', () => {
    if (playback && !video.paused && !video.ended && Date.now() - playback.lastSaved >= 10000) setProgress(playback);
  });
  video.addEventListener('ended', () => {
    if (!playback || playback.completed) return;
    playback.completed = true;
    setProgress(playback, true);
    recordCompletedEpisode(playback.item);
    startEpisodeCountdown(playback);
  });
  video.addEventListener('play', () => {
    cancelEpisodeCountdown();
    if (playback?.completed && !video.ended) playback.completed = false;
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelEpisodeCountdown(); });
  window.addEventListener('pagehide', () => {
    cancelEpisodeCountdown();
    if (!playback) return;
    if (!playback.completed && !video.ended) setProgress(playback);
    release(playback);
  });
  function release(session) {
    const { hls, token } = session;
    session.hls = null;
    session.token = null;
    hls?.destroy();
    stopStream(token);
  }
  function stopStream(token) {
    if (token) void fetch('/hls/' + token + '/status', { method: 'DELETE', keepalive: true }).catch(() => {});
  }
  function stopPlaybackSession() {
    if (!playback) return;
    const session = playback;
    if (!session.completed && !video.ended) setProgress(session);
    playback = undefined;
    session.abort.abort();
    video.pause();
    video.onerror = null;
    video.removeAttribute('src');
    video.load();
    release(session);
  }
  player.addEventListener('close', () => {
    cancelEpisodeCountdown();
    stopPlaybackSession();
    renderContinueShelf();
  });

  function play(item, resume = true, { advance = false, origin, startAt } = {}) {
    if (player.open && !advance) return;
    if (advance) stopPlaybackSession();
    const session = {
      item, abort: new AbortController(), attempt: 0,
      nextEpisode: nextEpisode(item),
      wantsPlayback: true,
      resume: startAt ?? (resume ? progressRecords[item.id]?.position || 0 : 0),
      fromDialogue: startAt !== undefined,
      waitForSeek: startAt > 0,
      lastSaved: Date.now(),
      sync: viewingSync ? { action: viewingActionId(), baseRevision: viewingSync.revision('progress', item.id) } : undefined
    };
    if (!resume) setProgress(session, true, true);
    playback = session;
    const { signal } = session.abort;
    function current() { return player.open && playback === session && !signal.aborted; }
    function playWhenReady() {
      if (session.wantsPlayback && !session.waitForSeek) void Promise.resolve(video.play()).catch(() => {});
    }

    async function prepare(preference) {
      if (!current()) return;
      const attempt = ++session.attempt;
      const isActive = () => current() && session.attempt === attempt;
      let fastStream = false;
      function streamError(message = 'The stream stopped. Close the player and open this title again.') {
        if (!isActive()) return;
        if (fastStream) {
          session.resume = session.resume || (video.currentTime >= 1 ? video.currentTime : 0);
          void prepare('compatibility');
        } else {
          showPlayerStatus(message);
        }
      }
      video.onerror = null;
      release(session);
      showPlayerStatus(preference === 'compatibility' ? 'Preparing a compatible stream…' : 'Preparing this video on your PC…');
      video.removeAttribute('src');
      video.load();
      try {
        const headers = { 'X-CineVault-Playback': preference };
        if (session.audioId !== undefined) headers['X-CineVault-Audio'] = String(session.audioId);
        const response = await fetch('/convert/' + item.id, {
          method: 'POST', headers
        });
        if (!response.ok) throw Error('The PC could not open this video. Check that its drive is connected.');
        const { token, mode } = await response.json();
        if (!isActive()) return stopStream(token);
        if (mode === 'direct') {
          video.onerror = () => {
            if (!isActive()) return;
            session.resume = session.resume || (video.currentTime >= 1 ? video.currentTime : 0);
            void prepare('hls');
          };
          showPlayerStatus('');
          video.src = '/stream/' + item.id;
          playWhenReady();
          return;
        }
        session.token = token;
        fastStream = mode === 'remux' || mode === 'audio';
        video.onerror = () => streamError();
        const url = '/hls/' + token + '/';
        const deadline = Date.now() + (fastStream ? 15_000 : 120_000);
        while (isActive() && Date.now() < deadline) {
          const status = await fetch(url + 'status', { signal });
          if (!isActive()) return;
          if (status.status === 204) {
            const manifest = url + 'index.m3u8';
            if (video.canPlayType('application/vnd.apple.mpegurl')) {
              video.src = manifest;
              playWhenReady();
            } else {
              const Hls = await loadHls();
              if (!isActive()) return;
              if (!Hls?.isSupported()) throw Error('This device could not play the converted stream.');
              const hls = session.hls = new Hls({ enableWorker: false, startPosition: 0 });
              hls.on(Hls.Events.MANIFEST_PARSED, () => {
                if (isActive()) playWhenReady();
              });
              hls.on(Hls.Events.ERROR, (_event, details) => {
                if (details.fatal) streamError();
              });
              hls.loadSource(manifest);
              hls.attachMedia(video);
            }
            if (!session.resume) showPlayerStatus('');
            return;
          }
          if (status.status === 422) return streamError(await status.text());
          if (!status.ok) throw Error('The PC ended this stream. Open the title again to retry.');
          await new Promise(resolve => setTimeout(resolve, 750));
        }
        streamError('The PC took too long to prepare this video. Open the title again to retry.');
      } catch (error) {
        if (isActive()) showPlayerStatus(error instanceof TypeError ? 'Connection to the CineVault PC was lost.' : error.message);
      }
    }

    $('player-title').textContent = [item.title, item.subtitle].filter(Boolean).join(' · ');
    showPlayerStatus('');
    updateEpisodeControls(session.nextEpisode);
    if (player.open) $('toggle-play').focus();
    else openDialog(player, $('toggle-play'), origin);
    void playerControls.begin(session, () => {
      if (!current()) return;
      session.wantsPlayback = !video.paused || !video.currentSrc;
      if (!session.resume && video.currentTime > 0) session.resume = video.currentTime;
      session.waitForSeek = session.resume > 0;
      void prepare('direct');
    }).then(() => prepare('direct'));
  }

  $('close-player').onclick = () => {
    exitPlayerFullscreen();
    player.close();
  };
  $('close-details').onclick = () => details.close();
  $('toggle-play').onclick = () => {
    if (playback) playback.wantsPlayback = video.paused;
    if (video.paused) void Promise.resolve(video.play()).catch(() => {});
    else video.pause();
  };
  $('seek-back').onclick = () => playerControls.seek(-10);
  $('seek-forward').onclick = () => playerControls.seek(10);
  const fullscreen = $('fullscreen');
  const requestPlayerFullscreen = playerSurface.requestFullscreen || playerSurface.webkitRequestFullscreen;
  const requestVideoFullscreen = video.webkitEnterFullscreen || video.requestFullscreen || video.webkitRequestFullscreen;
  const requestFullscreen = requestPlayerFullscreen || requestVideoFullscreen;
  function fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement;
  }
  function nativeVideoFullscreen() {
    return fullscreenElement() === video || video.webkitDisplayingFullscreen === true;
  }
  function exitPlayerFullscreen() {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (fullscreenElement() !== playerSurface || !exit) return false;
    void Promise.resolve(exit.call(document)).catch(() => {});
    return true;
  }
  function fullscreenChanged() {
    fullscreen.textContent = fullscreenElement() === playerSurface ? 'Exit full screen' : 'Full screen';
    applyLayout();
  }
  fullscreen.hidden = !requestFullscreen;
  fullscreen.onclick = () => {
    if (exitPlayerFullscreen()) return;
    if (!requestPlayerFullscreen) video.controls = true;
    function reportUnavailable() {
      applyLayout();
      showPlayerStatus('Full screen is unavailable on this device.');
    }
    try {
      void Promise.resolve(requestFullscreen.call(requestPlayerFullscreen ? playerSurface : video)).catch(reportUnavailable);
    } catch {
      reportUnavailable();
    }
  };
  document.addEventListener('fullscreenchange', fullscreenChanged);
  document.addEventListener('webkitfullscreenchange', fullscreenChanged);
  video.addEventListener('webkitendfullscreen', fullscreenChanged);
  for (const name of ['play', 'pause', 'ended']) {
    video.addEventListener(name, () => { $('toggle-play').textContent = video.paused ? 'Play' : 'Pause'; });
  }

  function artwork(path, className, size) {
    const image = document.createElement('img');
    image.alt = '';
    image.className = className;
    image.loading = className === 'poster' ? 'lazy' : 'eager';
    if (className === 'poster') image.decoding = 'async';
    image.src = 'https://image.tmdb.org/t/p/' + size + path;
    return image;
  }

  function describe(item) {
    return [item.subtitle, item.rating ? '★ ' + item.rating.toFixed(1) : '', ...(item.genres || [])].filter(Boolean).join(' · ');
  }

  function showTitle(item, episodes = [], origin) {
    const layer = $('detail-art');
    layer.replaceChildren();
    if (item.backdrop) {
      const image = artwork(item.backdrop, 'detail-art', 'w780');
      image.onerror = () => image.remove();
      layer.append(image);
    }
    $('detail-heading').textContent = item.title;
    $('detail-meta').textContent = episodes.length ? episodes.length + (episodes.length === 1 ? ' episode' : ' episodes') : describe(item);
    $('detail-overview').textContent = item.overview || '';
    const watch = $('watch-title');
    const save = $('save-title');
    const listKey = item.episodes ? 'show:' + (item.showKey || item.id) : item.id;
    function updateSaveButton() {
      save.textContent = savedTitles[listKey] ? '✓ In My List' : '+ My List';
      save.setAttribute('aria-pressed', String(Boolean(savedTitles[listKey])));
    }
    updateSaveButton();
    refreshSaveButton = updateSaveButton;
    save.onclick = () => {
      if (savedTitles[listKey]) delete savedTitles[listKey];
      else savedTitles[listKey] = Date.now();
      try { localStorage.setItem('cv-stream-list', JSON.stringify(savedTitles)); } catch {}
      if (viewingSync) void viewingSync.publish('list', listKey, Boolean(savedTitles[listKey]), { action: viewingActionId(), replace: true });
      updateSaveButton();
    };
    function launch(episode, resume, startAt) {
      const returnTo = modalFocus.get(details);
      details.close();
      play(episode, resume, { origin: returnTo, startAt });
    }
    dialogue?.cancel();
    dialogue = createDialogueSearch({
      mount: $('title-dialogue'),
      async search(entries, query, signal) {
        const params = new URLSearchParams({ ids: entries.map(entry => entry.id).join(','), q: query });
        const response = await fetch('/scene-search?' + params, { signal });
        if (response.status === 429) throw Error('Dialogue search is busy. Try again in a moment.');
        if (!response.ok) throw Error('Could not read subtitles from your PC.');
        return response.json();
      },
      play: (entry, time) => launch(entry.item, true, time)
    });
    const restart = $('restart-title');
    const seasons = $('episode-seasons');
    const list = $('episodes');
    watch.hidden = false;
    seasons.replaceChildren();
    list.replaceChildren();
    seasons.hidden = list.hidden = !episodes.length;
    refreshEpisodeProgress = undefined;
    if (episodes.length) {
      const groups = new Map();
      for (const episode of episodes) {
        const season = Number.isInteger(episode.season) ? episode.season : null;
        if (!groups.has(season)) groups.set(season, []);
        groups.get(season).push(episode);
      }
      const selectedSeason = episode => Number.isInteger(episode.season) ? episode.season : null;
      let season = selectedSeason(recommendedEpisode(episodes));
      const label = key => key === null ? 'Other episodes' : key === 0 ? 'Specials' : 'Season ' + key;
      const seasonButtons = new Map();
      const episodeButtons = new Map();
      let manuallySelectedSeason = false;
      function paintSeason() {
        for (const [key, button] of seasonButtons) button.setAttribute('aria-pressed', String(key === season));
        const heading = document.createElement('h3');
        heading.textContent = label(season);
        list.replaceChildren(heading);
        episodeButtons.clear();
        const group = groups.get(season);
        const entries = group.map(item => ({ id: item.id, item, label: item.subtitle || item.title }));
        const sameSeason = entries.length > 1 ? [{
          label: entries.length > 8 ? 'First 8 episodes in ' + label(season) : label(season), entries: entries.slice(0, 8)
        }] : [];
        dialogue.setScopes([...sameSeason, ...entries.map(entry => ({ label: entry.label, entries: [entry] }))]);
        for (const episode of group) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'episode-button';
          button.onclick = () => launch(episode, true);
          episodeButtons.set(episode, button);
          list.append(button);
        }
      }
      for (const key of groups.keys()) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary';
        button.textContent = label(key);
        button.onclick = () => {
          manuallySelectedSeason = true;
          season = key;
          paintSeason();
          refreshEpisodeProgress();
        };
        seasonButtons.set(key, button);
        seasons.append(button);
      }
      refreshEpisodeProgress = () => {
        const current = recommendedEpisode(episodes);
        if (!manuallySelectedSeason && document.activeElement === watch && season !== selectedSeason(current)) {
          season = selectedSeason(current);
          paintSeason();
        }
        const group = groups.get(season);
        const suggested = group.includes(current) ? current : latestEpisodeProgress(group) || group[0];
        const resume = Boolean(progressRecords[suggested.id]);
        const code = Number.isInteger(suggested.episode) && Number.isInteger(suggested.season) ? episodeCode(suggested) : 'episode';
        watch.textContent = (resume ? 'Resume ' : 'Play ') + code;
        watch.onclick = () => launch(suggested, true);
        restart.hidden = !resume;
        restart.onclick = () => launch(suggested, false);
        for (const [episode, button] of episodeButtons) {
          button.textContent = (episode.subtitle || episode.title) + (progressRecords[episode.id] ? ' · Resume' : '');
          if (episode === suggested) button.setAttribute('aria-current', 'true');
          else button.removeAttribute('aria-current');
        }
      };
      paintSeason();
      refreshEpisodeProgress();
    } else {
      dialogue.setScopes([{ label: item.title, entries: [{ id: item.id, item }] }]);
      restart.hidden = !progressRecords[item.id];
      watch.textContent = progressRecords[item.id] ? 'Resume' : 'Watch';
      watch.onclick = () => launch(item, true);
      restart.onclick = () => launch(item, false);
    }
    openDialog(details, watch, origin);
  }

  function card(item, landscape = false, resume = false) {
    const node = document.createElement('button');
    node.className = 'card';
    node.dataset.titleId = item.id;
    const title = document.createElement('strong');
    title.textContent = item.title;
    const placeholder = document.createElement('span');
    placeholder.className = 'poster';
    placeholder.textContent = 'CV';
    placeholder.setAttribute('aria-hidden', 'true');
    const path = landscape ? item.backdrop || item.poster : item.poster;
    if (path) {
      const image = artwork(path, 'poster', landscape ? 'w780' : 'w342');
      image.onerror = () => image.replaceWith(placeholder);
      node.append(image);
    } else node.append(placeholder);
    node.append(title);
    if (item.subtitle) {
      const subtitle = document.createElement('small');
      subtitle.textContent = item.subtitle;
      node.append(subtitle);
    }
    const progress = resume && progressRecords[item.id];
    if (progress && progress.duration > 0) {
      const bar = document.createElement('progress');
      bar.max = Math.max(progress.position + 1, progress.duration);
      bar.value = progress.position;
      bar.setAttribute('aria-label', 'Playback progress');
      node.append(bar);
    }
    node.onclick = () => resume ? play(item) : showTitle(item, item.episodes, node);
    return node;
  }

  function shelf(title, items, landscape = false, target = shelves, resume = false, browse) {
    if (!items.length) return;
    const section = document.createElement('section');
    section.className = landscape ? 'shelf wide' : 'shelf';
    const header = document.createElement('div');
    header.className = 'shelf-heading';
    const heading = document.createElement('h2');
    heading.textContent = title;
    const actions = document.createElement('div');
    header.append(heading, actions);
    if (browse) {
      const all = document.createElement('button');
      all.className = 'shelf-more';
      all.textContent = 'View all ›';
      all.setAttribute('aria-label', 'View all ' + title);
      all.onclick = browse;
      actions.append(all);
    }
    const row = document.createElement('div');
    row.className = 'grid';
    row.append(...items.slice(0, 16).map(item => card(item, landscape, resume)));
    const controls = document.createElement('div');
    controls.className = 'rail-controls';
    controls.hidden = true;
    const previous = document.createElement('button');
    const next = document.createElement('button');
    previous.textContent = '‹';
    next.textContent = '›';
    previous.setAttribute('aria-label', 'Previous titles in ' + title);
    next.setAttribute('aria-label', 'More titles in ' + title);
    controls.append(previous, next);
    actions.append(controls);
    const carousel = { row, controls, previous, next, end: 0, page: 0 };
    carouselBySection.set(section, carousel);
    const scroll = direction => {
      const distance = direction * carousel.page;
      if (row.scrollBy) row.scrollBy({ left: distance, behavior: reducedMotion.matches ? 'auto' : 'smooth' });
      else row.scrollLeft += distance;
    };
    previous.onclick = () => scroll(-1);
    next.onclick = () => scroll(1);
    row.addEventListener('scroll', () => updateCarouselEdges(carousel, row.scrollLeft), { passive: true });
    section.append(header, row);
    target.append(section);
    scheduleCarouselMeasurement();
  }
  function updateCarouselEdges(carousel, position) {
    const previous = String(position <= 3);
    const next = String(position >= carousel.end - 3);
    if (carousel.previous.getAttribute('aria-disabled') !== previous) carousel.previous.setAttribute('aria-disabled', previous);
    if (carousel.next.getAttribute('aria-disabled') !== next) carousel.next.setAttribute('aria-disabled', next);
  }
  function scheduleCarouselMeasurement() {
    if (carouselFrame !== undefined) return;
    carouselFrame = requestAnimationFrame(() => {
      carouselFrame = undefined;
      if (view !== 'home') return;
      const measurements = [];
      for (const section of document.querySelectorAll('.shelf')) {
        const carousel = carouselBySection.get(section);
        if (!carousel) continue;
        const { row } = carousel;
        const width = row.clientWidth;
        measurements.push({ carousel, width, end: row.scrollWidth - width, position: row.scrollLeft });
      }
      for (const { carousel, width, end, position } of measurements) {
        carousel.end = end;
        carousel.page = width * .8;
        carousel.controls.hidden = end <= 3;
        updateCarouselEdges(carousel, position);
      }
    });
  }
  window.addEventListener('resize', scheduleCarouselMeasurement);

  let renderedProgress;
  function renderContinueShelf() {
    if (view !== 'home' || renderedProgress === progressRecords) return;
    renderedProgress = progressRecords;
    const target = $('continue-shelf');
    const focus = target.contains(document.activeElement) ? document.activeElement.dataset.titleId : '';
    target.replaceChildren();
    const items = Object.keys(progressRecords).map(id => catalogueById.get(id)).filter(Boolean)
      .sort((a, b) => progressRecords[b.id].updated - progressRecords[a.id].updated || a.title.localeCompare(b.title));
    shelf('Continue watching', items, true, target, true);
    if (focus) {
      const next = [...target.querySelectorAll('button')].find(button => button.dataset.titleId === focus);
      (next || buttons[0]).focus({ preventScroll: true });
    }
  }

  function renderFeature(direction = 1) {
    const item = features[featureIndex];
    if (!item) return;
    const content = document.createElement('div');
    content.className = 'hero-copy';
    const title = document.createElement('h1');
    title.textContent = item.title;
    if (item.logo) {
      const image = artwork(item.logo, 'title-logo', 'w500');
      image.alt = item.title;
      image.onerror = () => { title.textContent = item.title; };
      title.replaceChildren(image);
    }
    const label = document.createElement('p');
    label.textContent = describe(item);
    const actions = document.createElement('div');
    actions.className = 'hero-actions';
    const watch = document.createElement('button');
    watch.className = 'primary';
    watch.textContent = '▶︎ Watch';
    watch.onclick = () => play(item);
    const info = document.createElement('button');
    info.className = 'secondary';
    info.textContent = 'Details';
    info.onclick = () => showTitle(item);
    actions.append(watch, info);
    content.append(title, label, actions);
    const frame = document.createElement('div');
    frame.className = 'hero-frame current';
    if (direction < 0) frame.dataset.direction = 'previous';
    if (item.backdrop || item.poster) {
      const image = artwork(item.backdrop || item.poster, 'hero-art', 'w1280');
      image.onerror = () => image.remove();
      frame.append(image);
    }
    frame.append(content);
    const outgoing = heroStage.querySelector('.current');
    heroStage.replaceChildren();
    if (outgoing && !reducedMotion.matches) {
      outgoing.className = 'hero-frame outgoing';
      outgoing.setAttribute('aria-hidden', 'true');
      outgoing.setAttribute('inert', '');
      outgoing.querySelectorAll('button').forEach(button => { button.tabIndex = -1; button.disabled = true; });
      heroStage.append(outgoing);
      setTimeout(() => outgoing.remove(), 800);
    }
    heroStage.append(frame);
    heroControls.hidden = features.length < 2;
    $('hero-position').textContent = (featureIndex + 1) + ' / ' + features.length;
    lastFeatureChange = Date.now();
    scheduleFeature();
    if (features.length > 1) {
      const next = features[(featureIndex + 1) % features.length];
      if (next.backdrop || next.poster) artwork(next.backdrop || next.poster, 'hero-art', 'w1280');
    }
  }

  function moveFeature(direction) {
    if (features.length < 2) return;
    const actionFocused = heroStage.contains(document.activeElement);
    featureIndex = (featureIndex + direction + features.length) % features.length;
    renderFeature(direction);
    if (actionFocused) $('hero-next').focus({ preventScroll: true });
  }
  $('hero-previous').onclick = () => moveFeature(-1);
  $('hero-next').onclick = () => moveFeature(1);
  $('hero-pause').onclick = () => {
    heroPaused = !heroPaused;
    featured.classList.toggle('is-paused', heroPaused);
    $('hero-pause').textContent = heroPaused ? '▶︎' : 'Ⅱ';
    $('hero-pause').setAttribute('aria-label', heroPaused ? 'Play featured films' : 'Pause featured films');
    lastFeatureChange = Date.now();
    scheduleFeature();
  };
  let swipeStart;
  heroStage.addEventListener('touchstart', event => {
    const touch = event.touches[0];
    swipeStart = event.touches.length === 1 ? [touch.clientX, touch.clientY] : null;
  }, { passive: true });
  heroStage.addEventListener('touchend', event => {
    if (!swipeStart) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - swipeStart[0];
    const dy = touch.clientY - swipeStart[1];
    swipeStart = null;
    if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.5) moveFeature(dx < 0 ? 1 : -1);
  }, { passive: true });
  heroStage.addEventListener('touchcancel', () => { swipeStart = null; });

  function updateCatalogueWindow(reveal) {
    if (grid.hidden) return;
    const bounds = grid.getBoundingClientRect();
    if (catalogueLayoutWidth !== bounds.width) {
      catalogueLayoutWidth = bounds.width;
      lastCatalogueRows = '';
      const styles = getComputedStyle(grid);
      const tracks = styles.gridTemplateColumns.match(/[\d.]+px/g) || [];
      resultColumns = Math.max(1, tracks.length);
      catalogueRowGap = parseFloat(styles.rowGap) || 0;
      const posterHeight = Math.ceil(Math.max(0, (parseFloat(tracks[0]) || bounds.width) - 2) * 1.5);
      const captionHeight = document.body.classList.contains('tv-layout') ? 94 : 74;
      resultRowHeight = posterHeight + captionHeight + catalogueRowGap;
      grid.style.setProperty('--catalogue-poster-height', posterHeight + 'px');
      grid.style.setProperty('--catalogue-card-height', (posterHeight + captionHeight) + 'px');
    }
    const count = Math.min(limit, resultItems.length);
    const totalRows = Math.ceil(count / resultColumns);
    const viewportRow = Math.max(0, Math.min(totalRows - 1, Math.floor(-bounds.top / resultRowHeight)));
    const overscan = Math.ceil(window.innerHeight / resultRowHeight);
    const rows = new Set();
    for (let row = Math.max(0, viewportRow - overscan); row < Math.min(totalRows, viewportRow + overscan * 2 + 2); row++) {
      rows.add(row);
    }
    const focused = grid.contains(document.activeElement) ? Number(document.activeElement.dataset.gridPosition) : undefined;
    const dialog = player.open ? player : details.open ? details : null;
    const opener = dialog ? catalogueReturn.get(dialog)?.position : undefined;
    for (const position of [focused, opener, reveal]) {
      if (Number.isInteger(position) && position >= 0 && position < count) rows.add(Math.floor(position / resultColumns));
    }
    const order = [...rows].sort((a, b) => a - b);
    const signature = [count, ...order].join(',');
    if (signature === lastCatalogueRows) return mountedCatalogue.get(reveal);
    lastCatalogueRows = signature;
    const wanted = new Map();
    let nextRow = 0;
    function addSpace(end) {
      if (end <= nextRow) return;
      const key = 'space-' + nextRow;
      const spacer = mountedCatalogue.get(key) || document.createElement('div');
      spacer.className = 'catalogue-spacer';
      spacer.setAttribute('aria-hidden', 'true');
      spacer.style.height = ((end - nextRow) * resultRowHeight - catalogueRowGap) + 'px';
      wanted.set(key, spacer);
    }
    for (const row of order) {
      addSpace(row);
      for (let position = row * resultColumns; position < Math.min((row + 1) * resultColumns, count); position++) {
        const node = mountedCatalogue.get(position) || card(resultItems[position]);
        node.dataset.gridPosition = position;
        wanted.set(position, node);
      }
      nextRow = row + 1;
    }
    addSpace(totalRows);
    for (const [key, node] of mountedCatalogue) if (!wanted.has(key)) node.remove();
    let cursor = grid.firstElementChild;
    for (const node of wanted.values()) {
      if (node === cursor) cursor = cursor.nextElementSibling;
      else grid.insertBefore(node, cursor);
    }
    mountedCatalogue.clear();
    for (const [key, node] of wanted) mountedCatalogue.set(key, node);
    return mountedCatalogue.get(reveal);
  }

  function scheduleCatalogueWindow() {
    if (grid.hidden || catalogueFrame !== undefined) return;
    catalogueFrame = requestAnimationFrame(() => {
      catalogueFrame = undefined;
      updateCatalogueWindow();
    });
  }
  window.addEventListener('scroll', scheduleCatalogueWindow, { passive: true });
  window.addEventListener('resize', scheduleCatalogueWindow);
  grid.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || event.target.dataset.gridPosition === undefined) return;
    const next = Number(event.target.dataset.gridPosition) + (event.shiftKey ? -1 : 1);
    if (next < 0 || next >= Math.min(limit, resultItems.length) || mountedCatalogue.has(next)) return;
    event.preventDefault();
    updateCatalogueWindow(next)?.focus();
  });

  function render(append = false) {
    const home = view === 'home';
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.view === view));
    search.hidden = view !== 'search';
    featured.hidden = !home || !features.length;
    $('catalogue-heading').hidden = home;
    $('catalogue-heading').textContent = { movie: 'Films', tv: 'TV shows', search: 'Search', list: 'My List' }[view] || '';
    shelves.hidden = !home;
    $('continue-shelf').hidden = !home;
    grid.hidden = home;
    $('more').hidden = home;
    const filters = $('genre-filters');
    filters.hidden = view !== 'movie' || !allGenres.length;
    if (home) {
      if (!heroStage.childElementCount) renderFeature();
      if (!shelves.childElementCount) {
        const ranked = movies.filter(item => item.rating).sort((a, b) => b.rating - a.rating);
        shelf('Top rated', ranked, true);
        shelf('Films', movies, false, shelves, false, () => changeView('movie', '', true));
        shelf('TV shows', [...shows.values()], true, shelves, false, () => changeView('tv', '', true));
        const genres = ['Action', 'Comedy', 'Science Fiction', 'Horror'];
        for (const label of genres) shelf(label, movies.filter(item => item.genres?.includes(label)),
          false, shelves, false, () => changeView('movie', label, true));
      }
      $('catalogue-message').textContent = catalogue.length ? '' : 'Your PC library is empty.';
      renderContinueShelf();
      scheduleCarouselMeasurement();
      scheduleFeature();
      return;
    }
    scheduleFeature();

    const rawQuery = view === 'search' ? search.value.trim() : '';
    const query = normalizeTitle(rawQuery);
    let items = collection;
    if (view === 'movie') items = genre ? movies.filter(item => item.genres?.includes(genre)) : movies;
    if (view === 'tv') items = [...shows.values()];
    if (view === 'list') {
      const keyFor = item => item.episodes ? 'show:' + (item.showKey || item.id) : item.id;
      items = collection.filter(item => savedTitles[keyFor(item)]).sort((a, b) => savedTitles[keyFor(b)] - savedTitles[keyFor(a)]);
    }
    if (rawQuery) items = query ? rankedCatalogue(rawQuery, query) : [];
    $('catalogue-message').textContent = items.length ? '' : view === 'list' ? 'Save a title to find it here.' :
      catalogue.length ? 'No titles found.' : 'Your PC library is empty.';
    resultItems = items;
    if (!append) {
      mountedCatalogue.clear();
      lastCatalogueRows = '';
      grid.replaceChildren();
    }
    updateCatalogueWindow();
    $('more').hidden = items.length <= limit;
  }

  function rankedCatalogue(rawQuery, query) {
    searchIndex ??= collection.map(item => ({
      item, titles: titleKeys([item.title, ...(item.aliases || [])]),
      text: normalizeTitle([item.title, item.subtitle, ...(item.aliases || []), ...(item.genres || []),
        ...(item.episodes || []).flatMap(episode => [episode.subtitle, 'season ' + episode.season, 'episode ' + episode.episode])].join(' '))
    }));
    const remote = companionResults?.query === rawQuery ? companionResults.ranks : new Map();
    const ranked = searchIndex.map(entry => ({ entry, score: titleMatchScore(entry.titles, query) }));
    const clearTitle = ranked.some(result => result.score > 0);
    const terms = query.split(' ');
    for (const result of ranked) {
      if (result.score) continue;
      const { entry } = result;
      const rank = remote.get(entry.item.id);
      if (!clearTitle) result.score = titleMatchScore(entry.titles, query, true);
      if (!result.score && rank !== undefined) result.score = 5000 - rank;
      if (!result.score && terms.every(term => entry.text.includes(term))) result.score = 1000;
    }
    return ranked.filter(result => result.score > 0)
      .sort((a, b) => b.score - a.score || a.entry.item.title.localeCompare(b.entry.item.title))
      .map(({ entry }) => entry.item);
  }

  function scheduleCompanionSearch(query) {
    clearTimeout(searchTimer);
    searchRequest?.abort();
    if (query.length < 2) return;
    searchTimer = setTimeout(async () => {
      const controller = new AbortController();
      searchRequest = controller;
      try {
        const response = await fetch('/search?' + new URLSearchParams({ q: query }), { signal: controller.signal });
        if (!response.ok) return;
        const { ids } = await response.json();
        if (controller.signal.aborted || view !== 'search' || search.value.trim() !== query || !ids.length) return;
        companionResults = { query, ranks: new Map(ids.map((id, rank) => [id, rank])) };
        if (details.open || player.open) return;
        const focused = grid.contains(document.activeElement) ? document.activeElement.dataset.titleId : undefined;
        const next = rankedCatalogue(query, normalizeTitle(query));
        if (next.length === resultItems.length && next.every((item, index) => item === resultItems[index])) return;
        render();
        if (focused) {
          const position = resultItems.findIndex(item => item.id === focused);
          if (position >= 0 && position < limit) updateCatalogueWindow(position)?.focus();
          else search.focus();
        }
      } catch {
        // The local catalogue remains searchable if the desktop is busy.
      }
    }, 210);
  }
  function changeView(next, filter = '', moveFocus = false) {
    cancelAnimationFrame(searchFrame);
    searchFrame = undefined;
    view = next;
    genre = filter;
    limit = 36;
    for (const button of $('genre-filters').children) button.setAttribute('aria-pressed', String(button.dataset.genre === genre));
    window.scrollTo(0, 0);
    render();
    scheduleCompanionSearch(view === 'search' ? search.value.trim() : '');
    if (moveFocus) (grid.querySelector('button') || buttons.find(button => button.dataset.view === view))?.focus();
    else if (view === 'search' && !document.body.classList.contains('tv-layout')) search.focus();
  }
  for (const button of buttons) button.onclick = () => changeView(button.dataset.view);
  details.addEventListener('close', () => {
    dialogue?.cancel();
    if (view !== 'list' || player.open) return;
    const focused = document.activeElement.dataset.titleId;
    if (!focused) return;
    const item = catalogueById.get(focused);
    if (!item || savedTitles[focused] || savedTitles['show:' + (item.showKey || item.id)]) return;
    render();
    (grid.querySelector('button') || buttons.find(button => button.dataset.view === view))?.focus();
  });
  search.oninput = () => {
    scheduleCompanionSearch(search.value.trim());
    if (searchFrame !== undefined) return;
    searchFrame = requestAnimationFrame(() => {
      searchFrame = undefined;
      limit = 36;
      render();
    });
  };
  $('more').onclick = () => {
    if (searchFrame !== undefined) return;
    const previous = limit;
    limit += 36;
    render(true);
    updateCatalogueWindow(previous)?.focus();
  };

  function canAdvanceFeature() {
    if (view !== 'home' || features.length < 2 || document.hidden || reducedMotion.matches || heroPaused ||
        featured.contains(document.activeElement) || details.open || player.open) return false;
    return window.IntersectionObserver ? featureInView : featured.getBoundingClientRect().bottom >= 150;
  }
  function scheduleFeature() {
    clearTimeout(featureTimer);
    if (!canAdvanceFeature()) return;
    featureTimer = setTimeout(() => {
      if (canAdvanceFeature()) moveFeature(1);
    }, Math.max(0, 8500 - (Date.now() - lastFeatureChange)));
  }
  if (window.IntersectionObserver) {
    const observer = new IntersectionObserver(([entry]) => {
      featureInView = entry.isIntersecting;
      scheduleFeature();
    }, { rootMargin: '-150px 0px 0px' });
    observer.observe(featured);
  } else {
    window.addEventListener('scroll', scheduleFeature, { passive: true });
    window.addEventListener('resize', scheduleFeature);
  }
  document.addEventListener('visibilitychange', scheduleFeature);
  featured.addEventListener('focusin', scheduleFeature);
  featured.addEventListener('focusout', event => {
    if (!featured.contains(event.relatedTarget)) requestAnimationFrame(scheduleFeature);
  });
  if (reducedMotion.addEventListener) reducedMotion.addEventListener('change', scheduleFeature);
  else reducedMotion.addListener?.(scheduleFeature);
  for (const dialog of [details, player]) dialog.addEventListener('close', scheduleFeature);

  const offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const remoteKeys = { 13: 'Enter', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight',
    40: 'ArrowDown', 461: 'BrowserBack', 415: 'MediaPlay', 19: 'MediaPause' };
  function remoteFocus(node, immediate = false) {
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: immediate || reducedMotion.matches ? 'auto' : 'smooth' });
  }

  document.addEventListener('mousemove', () => document.body.classList.remove('using-remote'));
  document.addEventListener('keydown', event => {
    const key = offsets[event.key] || ['Enter','Escape','BrowserBack','MediaPlay','MediaPause','MediaPlayPause'].includes(event.key)
      ? event.key : remoteKeys[event.keyCode];
    const modal = player.open ? player : details.open ? details : null;
    if ((key === 'BrowserBack' || key === 'Escape') && modal && !nativeVideoFullscreen()) {
      event.preventDefault();
      if (modal !== player || (!playerControls.closeTracks() && !exitPlayerFullscreen())) modal.close();
      return;
    }
    if (key === 'BrowserBack' && !modal && view !== 'home') {
      event.preventDefault();
      buttons[0].click();
      buttons[0].focus({ preventScroll: true });
      return;
    }
    if (player.open && ['MediaPlay','MediaPause','MediaPlayPause'].includes(key)) {
      event.preventDefault();
      if (key === 'MediaPause') video.pause();
      else if (key === 'MediaPlay') void Promise.resolve(video.play()).catch(() => {});
      else $('toggle-play').click();
      return;
    }
    if (!key || nativeVideoFullscreen() || event.target.closest('video')) return;
    const active = document.activeElement;
    if (player.open && playerControls.handleKey(key, active)) {
      event.preventDefault();
      document.body.classList.add('using-remote');
      return;
    }
    if (key === 'Enter' && active?.tagName === 'BUTTON') {
      event.preventDefault();
      active.click();
      return;
    }
    if (!offsets[key] || (active?.tagName === 'INPUT' && (key === 'ArrowLeft' || key === 'ArrowRight'))) return;
    event.preventDefault();
    document.body.classList.add('using-remote');
    const insideNav = buttons.includes(active);
    const tv = document.body.classList.contains('tv-layout');
    if (tv && !modal && active === buttons[0] && key === 'ArrowUp') {
      remoteFocus(layoutSwitch);
      return;
    }
    if (!modal && active === layoutSwitch && key === 'ArrowDown') {
      remoteFocus(buttons.find(button => button.dataset.view === view));
      return;
    }
    if (tv && !modal && insideNav && key === 'ArrowRight') {
      const target = view === 'home' && !featured.hidden ? heroStage.querySelector('.current button') :
        view === 'search' ? search : view === 'movie' && !$('genre-filters').hidden
          ? $('genre-filters').querySelector('[aria-pressed="true"]') : grid.querySelector('button');
      if (target) remoteFocus(target);
      return;
    }
    const [x, y] = offsets[key];
    if (!modal && grid.contains(active) && active.dataset.gridPosition !== undefined) {
      const position = Number(active.dataset.gridPosition);
      const row = Math.floor(position / resultColumns);
      const count = Math.min(limit, resultItems.length);
      const next = y ? position + y * resultColumns : position + x;
      if (next >= 0 && next < count && (y || Math.floor(next / resultColumns) === row)) {
        const target = updateCatalogueWindow(next);
        if (target) remoteFocus(target, event.repeat);
        return;
      }
    }
    const activeRail = active.closest('.shelf .grid');
    if (activeRail && x) {
      const adjacent = x < 0 ? active.previousElementSibling : active.nextElementSibling;
      if (adjacent) {
        remoteFocus(adjacent, event.repeat);
        return;
      }
      if (x > 0) return;
    }
    const scope = modal || document;
    const nodes = [...scope.querySelectorAll('button, input, select, summary')].filter(node => !node.disabled);
    if (!nodes.includes(active) || !active.getClientRects().length) {
      const visible = nodes.filter(node => node.getClientRects().length);
      const first = visible.find(node => node.getAttribute('aria-pressed') === 'true') || visible[0];
      if (first) remoteFocus(first);
      return;
    }
    const from = active.getBoundingClientRect();
    let nearest;
    let best = Infinity;
    for (const node of nodes) {
      if (tv && insideNav && y && !buttons.includes(node)) continue;
      if (tv && !insideNav && y && buttons.includes(node)) continue;
      if (activeRail && x && !activeRail.contains(node) && !buttons.includes(node)) continue;
      const to = node.getClientRects()[0];
      if (!to) continue;
      const dx = (to.left + to.right - from.left - from.right) / 2;
      const dy = (to.top + to.bottom - from.top - from.bottom) / 2;
      const ahead = dx * x + dy * y;
      if (ahead < 8) continue;
      const score = ahead + Math.abs(dx * y + dy * x) * 4;
      if (score < best) { nearest = node; best = score; }
    }
    if (nearest) remoteFocus(nearest, event.repeat);
  });

  async function connect(headers) {
    const response = await fetch('/connect', { method: 'POST', headers });
    if (response.status === 429) throw Error('Too many attempts. Try again in a minute.');
    if (!response.ok) throw Error('Check the pairing code on your PC and try again.');
  }

  function startViewingSync() {
    if (typeof createViewingSync !== 'function') return;
    async function stateRequest(changes) {
      const response = await fetch('/library-state', changes ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ changes }), keepalive: changes.length < 16
      } : undefined);
      if (!response.ok) throw Error('Viewing state is unavailable.');
      return response.json();
    }
    viewingSync ??= createViewingSync({
      read: () => stateRequest(),
      send: stateRequest,
      storageKey: 'cv-stream-viewing-pending',
      onState(snapshot, pending) {
        const progress = { ...progressRecords };
        const list = { ...savedTitles };
        function apply(kind, key, value, updated) {
          if (kind === 'progress') {
            if (value) progress[key] = { ...value, updated };
            else delete progress[key];
          } else if (value) list[key] = updated;
          else delete list[key];
        }
        for (const kind of ['progress', 'list']) {
          for (const [key, entry] of Object.entries(snapshot[kind])) apply(kind, key, entry.value, entry.updated);
        }
        for (const entry of pending) apply(entry.kind, entry.key, entry.value, Date.now());
        const listChanged = JSON.stringify(savedTitles) !== JSON.stringify(list);
        const progressChanged = JSON.stringify(progressRecords) !== JSON.stringify(progress);
        if (progressChanged) {
          progressRecords = progress;
          if (details.open) refreshEpisodeProgress?.();
          renderContinueShelf();
        }
        if (listChanged) {
          savedTitles = list;
          if (details.open) refreshSaveButton?.();
          else if (view === 'list' && !player.open) {
            const focused = document.activeElement.dataset.titleId;
            render();
            if (focused) {
              const next = [...grid.querySelectorAll('button')].find(button => button.dataset.titleId === focused);
              (next || buttons.find(button => button.dataset.view === view))?.focus({ preventScroll: true });
            }
          }
        }
        try {
          if (progressChanged) localStorage.setItem('cv-stream-progress', JSON.stringify(progressRecords));
          if (listChanged) localStorage.setItem('cv-stream-list', JSON.stringify(savedTitles));
        } catch {}
      }
    });
    const availableListKeys = new Set(collection.map(item => item.episodes ? 'show:' + (item.showKey || item.id) : item.id));
    const entries = [];
    for (const [key, value] of Object.entries(savedTitles)) {
      if (availableListKeys.has(key)) entries.push({ kind: 'list', key, value: true, updated: value });
    }
    for (const [key, value] of Object.entries(progressRecords)) {
      if (catalogueById.has(key) && Number.isFinite(value?.position) && value.position >= 15) {
        entries.push({ kind: 'progress', key, value: { position: value.position, duration: Number.isFinite(value.duration) ? value.duration : 0 },
          updated: value.updated || 0 });
      }
    }
    void viewingSync.migrate(entries);
  }
  window.addEventListener('focus', () => void viewingSync?.refresh());
  setInterval(() => { if (viewingSync && !document.hidden) void viewingSync.refresh(); }, 8000);

  async function loadLibrary() {
    const response = await fetch('/catalogue');
    if (response.status === 401) {
      $('connection').textContent = 'Pairing required';
      pair.hidden = false;
      return;
    }
    if (!response.ok) throw Error('Could not load the library from your PC.');
    catalogue = (await response.json()).sort((a, b) => a.title.localeCompare(b.title));
    catalogueById = new Map(catalogue.map(item => [item.id, item]));
    renderedProgress = undefined;
    movies = catalogue.filter(item => item.kind === 'movie');
    allGenres = [...new Set(movies.flatMap(item => item.genres || []))].sort();
    $('genre-filters').replaceChildren(...['', ...allGenres].map(label => {
      const button = document.createElement('button');
      button.dataset.genre = label;
      button.textContent = label || 'All genres';
      button.setAttribute('aria-pressed', String(!label));
      button.onclick = () => changeView('movie', label);
      return button;
    }));
    shows = new Map();
    for (const item of catalogue) {
      if (item.kind !== 'tv') continue;
      const key = item.showKey || item.id;
      if (!shows.has(key)) shows.set(key, { ...item, episodes: [] });
      shows.get(key).episodes.push(item);
    }
    for (const show of shows.values()) {
      show.episodes.sort((a, b) => (a.season ?? Infinity) - (b.season ?? Infinity) ||
        (a.episode ?? Infinity) - (b.episode ?? Infinity) || a.subtitle.localeCompare(b.subtitle));
      show.subtitle = show.episodes.length + (show.episodes.length === 1 ? ' episode' : ' episodes');
    }
    collection = [...movies, ...shows.values()];
    searchIndex = undefined;
    features = movies.filter(item => item.backdrop)
      .sort((a, b) => (b.rating || 0) - (a.rating || 0)).slice(0, 12);
    if (!features.length && catalogue.length) features = [catalogue[0]];
    const version = document.querySelector('meta[name="cinevault-version"]')?.content;
    $('connection').textContent = 'Connected to your PC' + (version ? ' · v' + version : '');
    if (version) $('connection').dataset.version = 'v' + version;
    pair.hidden = true;
    $('library').hidden = false;
    layoutSwitch.hidden = false;
    render();
    startViewingSync();
    if (document.body.classList.contains('tv-layout')) buttons[0].focus({ preventScroll: true });
  }

  $('pair-form').onsubmit = async event => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button');
    button.disabled = true;
    $('pair-message').textContent = '';
    try {
      await connect({ 'X-CineVault-Code': $('code').value });
      await loadLibrary();
    } catch (error) {
      $('pair-message').textContent = error instanceof TypeError ? 'Could not reach the CineVault PC.' : error.message;
    } finally { button.disabled = false; }
  };

  try {
    const key = location.hash.slice(1);
    if (key) {
      history.replaceState(null, '', '/');
      try {
        await connect({ 'X-CineVault-Key': key });
      } catch (error) { $('pair-message').textContent = error.message; }
    }
    await loadLibrary();
  } catch (error) {
    $('connection').textContent = 'Offline';
    $('failure').hidden = false;
    $('failure').textContent = error instanceof TypeError ? 'Could not reach CineVault. Check that the PC is on, then reload this page.' : error.message;
  }
})();
