(async function () {
  const $ = id => document.getElementById(id);
  const player = $('player');
  const playerSurface = $('player-surface');
  const details = $('title-details');
  const detailScrim = $('detail-scrim');
  const profilePicker = $('profile-picker');
  const profileSwitch = $('profile-switch');
  const startupProfiles = $('startup-profiles');
  const profilePortraits = $('profile-portraits');
  const profilePicture = $('profile-picture');
  const shelves = $('home-shelves');
  const wide = window.matchMedia('(min-width: 800px) and (orientation: landscape)');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const modalReturn = new WeakMap();
  for (const dialog of [details, player, profilePicker]) {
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
    dialog.addEventListener('close', () => releaseDialog(dialog));
  }

  function releaseDialog(dialog) {
    if (currentModal() || !modalReturn.has(dialog)) return;
    $('library').removeAttribute('inert');
    const opener = modalReturn.get(dialog);
    modalReturn.delete(dialog);
    restoreOpener(opener);
  }

  function closeDialog(dialog) {
    dialog.close();
    releaseDialog(dialog);
  }

  function captureOpener(node) {
    const row = node.closest('.shelf .grid');
    return {
      node, view, id: node.dataset.titleId,
      gridPosition: grid.contains(node) ? Number(node.dataset.gridPosition) : undefined,
      top: node.getBoundingClientRect().top,
      scrollTop: window.scrollY,
      rail: row?.closest('.shelf')?.dataset.shelf,
      railLeft: row?.scrollLeft,
      heroAction: node.dataset.heroAction
    };
  }

  function restoreOpener(anchor) {
    if (!anchor || anchor.view !== view) return;
    let node = anchor.node;
    if (Number.isInteger(anchor.gridPosition) && !grid.hidden) {
      const listingRemoved = view === 'list' && !savedTitles[anchor.id] &&
        !savedTitles['show:' + (catalogueById.get(anchor.id)?.showKey || anchor.id)];
      if (listingRemoved) render();
      let position = resultItems.findIndex(item => item.id === anchor.id);
      if (position < 0 && resultItems.length) position = Math.min(anchor.gridPosition, resultItems.length - 1);
      if (position >= 0) {
        if (position >= limit) {
          limit = Math.ceil((position + 1) / 36) * 36;
          render(true);
        }
        const top = grid.getBoundingClientRect().top + window.scrollY;
        window.scrollTo(0, top + Math.floor(position / resultColumns) * resultRowHeight - anchor.top);
        node = updateCatalogueWindow(position);
      } else node = null;
    } else {
      window.scrollTo(0, anchor.scrollTop);
      if (anchor.rail) {
        const section = [...document.querySelectorAll('.shelf')].find(shelf => shelf.dataset.shelf === anchor.rail);
        const row = section?.querySelector('.grid');
        if (row) {
          row.scrollLeft = anchor.railLeft;
          node = [...row.children].find(card => card.dataset.titleId === anchor.id);
        }
      } else if (anchor.heroAction && !node.isConnected) {
        node = [...heroStage.querySelectorAll('.current button')].find(button => button.dataset.heroAction === anchor.heroAction);
      }
    }
    if (!node?.isConnected || !node.getClientRects().length) node = buttons.find(button => button.dataset.view === view);
    node?.focus({ preventScroll: true });
  }

  function openDialog(dialog, focus, origin = document.activeElement) {
    modalReturn.set(dialog, origin instanceof HTMLElement ? captureOpener(origin) : origin);
    dialog.showModal();
    if (dialog === details && 'fallback' in dialog.dataset) detailScrim.hidden = false;
    $('library').setAttribute('inert', '');
    dialog.scrollTop = 0;
    focus.focus({ preventScroll: true });
    scheduleFeature();
  }
  const video = player.querySelector('video');
  const requestPlayerFullscreen = playerSurface.requestFullscreen || playerSurface.webkitRequestFullscreen;
  const playerControls = createMobilePlayerControls(video, player);
  const buttons = [...document.querySelectorAll('[data-view]')];
  let playbackHistory = false;
  let returningFromPlayback = false;
  let closingPlayer = false;
  let fullscreenSession;
  const search = $('search');
  const { normalizeTitle, titleKeys, titleMatchScore, splitTitleYear } = CineVaultTitleSearch;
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
  const pair = $('pair');
  const launcherParams = new URLSearchParams(location.search);
  const launchedFromWebos = location.pathname === '/tv' && launcherParams.get('launcher') === 'webos';
  const webosPcId = launchedFromWebos && launcherParams.get('pc');
  const changeWebosPc = $('change-webos-pc');
  if (launchedFromWebos) {
    changeWebosPc.hidden = false;
    changeWebosPc.onclick = () => {
      if (history.length > 1) history.back();
      else window.close();
    };
  }
  let catalogue = [];
  let catalogueById = new Map();
  let movies = [];
  let collection = [];
  let searchIndex;
  let catalogueSearch;
  let searchFrame;
  let searchTimer;
  let searchRequest;
  let companionResults;
  let view = 'home';
  let limit = 36;
  let featureIndex = 0;
  let features = [];
  let lastFeatureChange = 0;
  let featureTimer;
  let featureInView = false;
  let nextFeatureArtwork;
  let shows = new Map();
  let progressRecords = {};
  let savedTitles = {};
  let watchedTitles = {};
  let viewingSync;
  let refreshSaveButton;
  let refreshWatchedButton;
  let refreshEpisodeProgress;
  let autoplayEpisodes = false;
  let episodeHistory = new Map();
  let genre = '';
  let allGenres = [];
  const defaultProfile = { id: 'default', name: 'Default', kids: false };
  const profilePreference = 'cv-stream-active-profile';
  const profileHandoffKey = 'cv-stream-profile-handoff';
  let activeProfile = defaultProfile;
  let householdProfiles = [defaultProfile];
  let profileRequest;
  let avatarRequest;
  let selectingProfile = false;
  let libraryHasLoaded = false;
  let canEditAvatar = false;

  function profileKey(key) {
    return profileStorageKey(key, activeProfile.id);
  }

  function readProfileRecords(key) {
    try {
      const value = JSON.parse(localStorage.getItem(profileKey(key)));
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch {}
    return {};
  }

  function saveProfileValue(key, value) {
    try { localStorage.setItem(profileKey(key), value); } catch {}
  }

  function loadProfileState() {
    progressRecords = readProfileRecords('cv-stream-progress');
    savedTitles = readProfileRecords('cv-stream-list');
    watchedTitles = readProfileRecords('cv-stream-watched');
    episodeHistory = new Map(Object.entries(readProfileRecords('cv-stream-episode-history')));
    try { autoplayEpisodes = localStorage.getItem(profileKey('cv-stream-autoplay')) === 'on'; } catch {}
  }

  const layoutSwitch = $('layout-switch');
  const tvDevice = /web0s|webos|netcast|smart-tv|smarttv|hbbtv|aft|android tv/i.test(navigator.userAgent);
  const tvRoute = location.pathname === '/tv' || tvDevice;
  const touchFirst = window.matchMedia('(pointer: coarse)');
  const handheldDevice = /android|iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isTelevision = () => document.body.classList.contains('tv-layout');
  function showLayoutControls() {
    const tv = isTelevision();
    layoutSwitch.hidden = tv || !libraryHasLoaded;
    $('connection').classList.toggle('tv-connected', tv && libraryHasLoaded);
    $('connection').classList.toggle('library-connected', libraryHasLoaded);
    document.body.classList.toggle('companion-browsing', libraryHasLoaded);
  }
  function applyLayout() {
    let mobilePreferred = false;
    try { mobilePreferred = localStorage.getItem('cv-stream-layout') === 'mobile'; } catch {}
    const wasTv = isTelevision();
    const tv = tvRoute || (wide.matches && !mobilePreferred && !touchFirst.matches && !handheldDevice);
    document.body.classList.toggle('tv-layout', tv);
    $('cinema-info').querySelector('.cinema-label').textContent = tv ? 'Playback info' : 'Playback options';
    showLayoutControls();
    catalogueLayoutWidth = undefined;
    if (wasTv !== tv && libraryHasLoaded && view === 'home') renderFeature();
    scheduleCatalogueWindow();
  }
  layoutSwitch.onclick = () => location.assign('/tv');
  if (wide.addEventListener) wide.addEventListener('change', applyLayout);
  else wide.addListener?.(applyLayout);
  if (touchFirst.addEventListener) touchFirst.addEventListener('change', applyLayout);
  else touchFirst.addListener?.(applyLayout);
  applyLayout();

  function showPlayerStatus(text) {
    const status = $('player-status');
    if (status.textContent !== text) status.textContent = text;
    status.hidden = !text;
  }

  const retryPlayback = $('retry-playback');
  const compatiblePlayback = $('compatible-playback');
  const bandwidthPlayback = $('playback-bandwidth');
  const playbackMode = $('player-stream-mode');
  let playbackModeLabel = '';

  function showPlaybackResolution() {
    const resolution = isTelevision() && video.videoWidth && video.videoHeight
      ? ' · ' + video.videoWidth + ' × ' + video.videoHeight : '';
    playbackMode.textContent = playbackModeLabel ? playbackModeLabel + resolution : '';
    playbackMode.hidden = !playbackModeLabel;
  }

  video.addEventListener('resize', showPlaybackResolution);
  video.addEventListener('emptied', showPlaybackResolution);

  function showPlaybackMode(mode, quality) {
    const lowBandwidth = quality === 'low-bandwidth';
    const bandwidthLabel = isTelevision() ? 'Lower bandwidth · Up to 1080p' : 'Lower bandwidth · Up to 720p';
    playbackModeLabel = (lowBandwidth ? bandwidthLabel : {
      direct: 'Original video', remux: 'Original video · Wi-Fi stream',
      audio: 'Original video · Compatible audio', transcode: 'Compatibility mode'
    }[mode]) || '';
    showPlaybackResolution();
    compatiblePlayback.hidden = !mode || mode === 'transcode';
    bandwidthPlayback.hidden = !mode;
    bandwidthPlayback.textContent = lowBandwidth ? 'Use automatic quality' : 'Use lower bandwidth';
    bandwidthPlayback.setAttribute('aria-pressed', String(lowBandwidth));
    if (compatiblePlayback.hidden && document.activeElement === compatiblePlayback) $('toggle-play').focus({ preventScroll: true });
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
    saveProfileValue('cv-stream-episode-history', JSON.stringify(Object.fromEntries(episodeHistory)));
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
    saveProfileValue('cv-stream-autoplay', autoplayEpisodes ? 'on' : 'off');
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
  function setWatched(items, watched) {
    const updated = Date.now();
    const changed = [];
    for (const { id } of items) {
      if (Boolean(watchedTitles[id]) === watched) continue;
      if (watched) watchedTitles[id] = updated;
      else delete watchedTitles[id];
      changed.push(id);
    }
    if (!changed.length) return;
    saveProfileValue('cv-stream-watched', JSON.stringify(watchedTitles));
    refreshWatchedButton?.();
    void viewingSync?.publishBatch('watched', changed, watched, { action: viewingActionId(), replace: true });
  }

  function setProgress(session, finished = false, replace = false) {
    const { id } = session.item;
    const position = Math.floor(session.waitForSeek ? session.lastPlaybackPosition : session.source?.position() ?? 0);
    const previous = progressRecords[id];
    const deliberateRewind = previous && (session.userSought || previous.position < 15);
    if (!finished && (!Number.isFinite(position) || position < 15 && !deliberateRewind)) return;
    const duration = Math.max(position, session.source?.duration() || 0, session.playbackDuration || 0);
    const value = finished ? null : { position, duration };
    if (finished) delete progressRecords[id];
    else progressRecords[id] = { ...value, updated: Date.now() };
    progressRecords = Object.fromEntries(Object.entries(progressRecords).sort((a, b) => b[1].updated - a[1].updated).slice(0, 80));
    saveProfileValue('cv-stream-progress', JSON.stringify(progressRecords));
    if (session.lastPosition !== (finished ? null : position)) {
      session.lastPosition = finished ? null : position;
      void viewingSync?.publish('progress', id, value, { ...session.sync, replace });
    }
    session.lastSaved = Date.now();
  }
  function restoreProgress() {
    const session = playback;
    if (!session?.waitForSeek) return;
    const point = session.source?.restorePoint();
    if (point !== null && point !== undefined && session.source.setPosition(point)) {
      showPlayerStatus('');
      playerControls.clockChanged();
      session.source.playWhenReady();
    }
  }
  for (const name of ['loadedmetadata', 'loadeddata', 'canplay', 'progress', 'durationchange', 'timeupdate']) {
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
    setWatched([playback.item], true);
    recordCompletedEpisode(playback.item);
    startEpisodeCountdown(playback);
  });
  video.addEventListener('play', () => {
    cancelEpisodeCountdown();
    if (playback?.completed && !video.ended) playback.completed = false;
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelEpisodeCountdown(); });
  window.addEventListener('pagehide', event => {
    cancelEpisodeCountdown();
    if (!playback) return;
    if (!playback.completed && !video.ended) setProgress(playback);
    if (event.persisted) playback.source?.suspend();
    else playback.source?.stop();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted && playback && !playback.completed) void playback.source?.retry();
  });
  function stopStream(token) {
    if (token) return fetchPlayback('/hls/' + token + '/status', { method: 'DELETE', keepalive: true }, 5000).catch(() => {});
  }
  function stopPlaybackSession() {
    if (!playback) return;
    const session = playback;
    if (!session.completed && !video.ended) setProgress(session);
    playback = undefined;
    session.abort.abort();
    session.source?.stop();
  }
  function finishPlayer() {
    if (!playback) return;
    exitPlayerFullscreen();
    releasePlaybackHistory();
    cancelEpisodeCountdown();
    stopPlaybackSession();
    renderContinueShelf();
    renderRecommendedShelf();
  }
  player.addEventListener('close', () => {
    if (!player.open) finishPlayer();
  });

  function play(item, resume = true, { advance = false, origin } = {}) {
    if (player.open && !advance) return;
    stopPlaybackSession();
    const position = resume ? progressRecords[item.id]?.position || 0 : 0;
    const session = {
      item, profileId: activeProfile.id, abort: new AbortController(),
      nextEpisode: nextEpisode(item),
      wantsPlayback: true,
      resume: position,
      lastPlaybackPosition: position,
      sourceDuration: 0,
      waitForSeek: position > 0,
      lastSaved: Date.now(),
      sync: viewingSync ? { action: viewingActionId(), baseRevision: viewingSync.revision('progress', item.id) } : undefined
    };
    if (!resume) setProgress(session, true, true);
    playback = session;
    const current = () => player.open && playback === session && !session.abort.signal.aborted;
    const source = session.source = createMobilePlaybackSource(video, session, {
      current, loadHls, stopStream, television: isTelevision(),
      mode: showPlaybackMode,
      clockChanged: playerControls.clockChanged,
      status(message, canRetry = false) {
        showPlayerStatus(message);
        const focused = retryPlayback === document.activeElement;
        retryPlayback.hidden = !canRetry;
        if (canRetry && document.body.classList.contains('using-remote') &&
            [document.body, $('toggle-play')].includes(document.activeElement)) retryPlayback.focus();
        else if (!canRetry && focused) $('toggle-play').focus({ preventScroll: true });
      }
    });

    const heading = $('player-title');
    const title = [item.title, item.subtitle].filter(Boolean).join(' · ');
    displayTitleArtwork(heading, item, title, 'cinema-title-logo', false);
    retryPlayback.hidden = true;
    showPlaybackMode();
    showPlayerStatus('Opening video…');
    updateEpisodeControls(session.nextEpisode);
    if (player.open) $('toggle-play').focus();
    else {
      openDialog(player, $('toggle-play'), origin);
      holdPlaybackHistory();
      if (!isTelevision()) enterFullscreen();
    }
    void playerControls.begin(session, () => {
      if (!current()) return;
      if (video.currentSrc && !session.waitForSeek) session.wantsPlayback = !video.paused;
      void source.start();
    }).then(() => source.start());
  }

  retryPlayback.onclick = () => { if (playback) void playback.source.retry(); };
  compatiblePlayback.onclick = () => { if (playback) void playback.source.retry('compatibility'); };
  bandwidthPlayback.onclick = () => {
    if (playback) void playback.source.retry(bandwidthPlayback.getAttribute('aria-pressed') === 'true' ? 'direct' : 'low-bandwidth');
  };

  async function dismissPlayer() {
    if (!player.open || closingPlayer) return;
    closingPlayer = true;
    try {
      const leavingFullscreen = exitPlayerFullscreen();
      if (leavingFullscreen) await leavingFullscreen;
      if (player.open) {
        finishPlayer();
        closeDialog(player);
      }
    } finally {
      closingPlayer = false;
    }
  }
  function holdPlaybackHistory() {
    if (!player.open || returningFromPlayback || isTelevision() && !launchedFromWebos) return;
    history.pushState({ ...history.state, cineVaultPlayback: true }, '', location.href);
    playbackHistory = true;
  }
  function releasePlaybackHistory() {
    if (!playbackHistory) return;
    playbackHistory = false;
    if (history.state?.cineVaultPlayback) {
      returningFromPlayback = true;
      history.back();
    }
  }
  window.addEventListener('popstate', event => {
    if (returningFromPlayback) {
      returningFromPlayback = false;
      holdPlaybackHistory();
      return;
    }
    if (!playbackHistory || event.state?.cineVaultPlayback) return;
    playbackHistory = false;
    dismissPlayer();
  });
  detailScrim.onclick = () => closeDialog(details);
  const outsideDetails = event => {
    const bounds = details.getBoundingClientRect();
    return event.target === details && (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom);
  };
  let startedOnBackdrop = false;
  details.addEventListener('pointerdown', event => { startedOnBackdrop = outsideDetails(event); });
  details.addEventListener('click', event => {
    if (startedOnBackdrop && outsideDetails(event)) closeDialog(details);
    startedOnBackdrop = false;
  });
  details.addEventListener('close', () => {
    if (!details.open) {
      detailScrim.hidden = true;
      startedOnBackdrop = false;
      refreshWatchedButton = undefined;
    }
  });
  function requestPlayback(wantsPlayback) {
    if (!playback) return;
    playback.wantsPlayback = wantsPlayback;
    if (wantsPlayback) playback.source.playWhenReady();
    else video.pause();
  }
  $('toggle-play').onclick = () => requestPlayback(video.paused);
  $('seek-back').onclick = () => playerControls.seek(-10);
  $('seek-forward').onclick = () => playerControls.seek(10);
  bindPhonePlaybackGestures(video, {
    enabled: () => player.open && !isTelevision(),
    dismiss: dismissPlayer,
    seek: playerControls.seek,
    feedback: $('touch-seek-feedback')
  });
  function fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement;
  }
  function exitPlayerFullscreen() {
    fullscreenSession = undefined;
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (fullscreenElement() !== playerSurface || !exit) return;
    try { return Promise.resolve(exit.call(document)).catch(() => {}); }
    catch {}
  }
  function fullscreenChanged() {
    if (fullscreenElement() === playerSurface) {
      if (player.open) fullscreenSession = playback;
      else exitPlayerFullscreen();
    } else {
      const leavingCurrentPlayer = fullscreenSession && fullscreenSession === playback;
      fullscreenSession = undefined;
      if (leavingCurrentPlayer) dismissPlayer();
    }
  }
  function enterFullscreen() {
    if (!requestPlayerFullscreen || fullscreenElement()) return;
    // Safari and embedded previews may use the existing viewport-sized player.
    try {
      void Promise.resolve(requestPlayerFullscreen.call(playerSurface)).catch(() => {});
    } catch {}
  }
  document.addEventListener('fullscreenchange', fullscreenChanged);
  document.addEventListener('webkitfullscreenchange', fullscreenChanged);

  function artwork(path, className, size) {
    const image = document.createElement('img');
    image.alt = '';
    image.className = className;
    image.loading = className === 'poster' ? 'lazy' : 'eager';
    image.decoding = 'async';
    image.src = 'https://image.tmdb.org/t/p/' + size + path;
    return image;
  }

  function highResolutionTelevision() {
    return isTelevision() && window.innerWidth * (window.devicePixelRatio || 1) >= 2560;
  }

  function displayTitleArtwork(heading, item, label, className, allowPoster = true) {
    const sources = [
      [highResolutionTelevision() && item.logo, 'original', false],
      [item.logo, 'w500', false],
      [allowPoster && (item.poster || item.backdrop), 'w185', true]
    ].filter(([path]) => path);
    function showNext() {
      const source = sources.shift();
      if (!source) {
        heading.textContent = label;
        return;
      }
      const image = artwork(source[0], className, source[1]);
      image.alt = label;
      image.className = className;
      if (source[2]) image.classList.add('tv-title-icon');
      image.onerror = () => { if (heading.contains(image)) showNext(); };
      heading.replaceChildren(image);
    }
    showNext();
  }

  function describe(item) {
    return [item.subtitle, item.rating ? '★ ' + item.rating.toFixed(1) : '', ...(item.genres || [])].filter(Boolean).join(' · ');
  }

  function listKeyFor(item) {
    return item.episodes ? 'show:' + (item.showKey || item.id) : item.id;
  }

  function showTitle(item, episodes = [], origin) {
    const layer = $('detail-art');
    const poster = $('detail-poster');
    layer.replaceChildren();
    poster.replaceChildren();
    const backdrop = item.backdrop || item.poster;
    details.classList.toggle('has-detail-art', Boolean(backdrop));
    if (backdrop) {
      const image = artwork(backdrop, 'detail-art', 'w1280');
      image.onerror = () => {
        if (image.isConnected) details.classList.remove('has-detail-art');
        image.remove();
      };
      layer.append(image);
    }
    if (item.poster) {
      const image = artwork(item.poster, 'detail-poster', 'w342');
      image.onerror = () => { if (image.isConnected) poster.hidden = true; };
      poster.append(image);
    }
    poster.hidden = !item.poster;
    const heading = $('detail-heading');
    if (isTelevision()) displayTitleArtwork(heading, item, item.title, 'detail-title-logo');
    else heading.textContent = item.title;
    $('detail-meta').textContent = episodes.length ? [
      episodes.length + (episodes.length === 1 ? ' episode' : ' episodes'),
      item.rating ? '★ ' + item.rating.toFixed(1) : ''
    ].filter(Boolean).join(' · ') : describe(item);
    $('detail-overview').textContent = item.overview || '';
    const watch = $('watch-title');
    const save = $('save-title');
    const watched = $('watched-title');
    const watchItems = episodes.length ? episodes : [item];
    function updateWatchedButton() {
      const marked = watchItems.every(({ id }) => watchedTitles[id]);
      watched.textContent = marked ? '✓ Watched' : 'Mark watched';
      watched.setAttribute('aria-pressed', String(marked));
    }
    updateWatchedButton();
    refreshWatchedButton = updateWatchedButton;
    watched.onclick = () => setWatched(watchItems, watched.getAttribute('aria-pressed') === 'false');
    poster.setAttribute('aria-label', 'Play ' + item.title);
    poster.onclick = () => watch.click();
    const listKey = listKeyFor(item);
    function updateSaveButton() {
      save.textContent = savedTitles[listKey] ? '✓ In My List' : '+ My List';
      save.setAttribute('aria-pressed', String(Boolean(savedTitles[listKey])));
    }
    updateSaveButton();
    refreshSaveButton = updateSaveButton;
    save.onclick = () => {
      if (savedTitles[listKey]) delete savedTitles[listKey];
      else savedTitles[listKey] = Date.now();
      saveProfileValue('cv-stream-list', JSON.stringify(savedTitles));
      if (viewingSync) void viewingSync.publish('list', listKey, Boolean(savedTitles[listKey]), { action: viewingActionId(), replace: true });
      updateSaveButton();
      renderSavedShelf();
      renderRecommendedShelf();
    };
    function launch(episode, resume) {
      const returnTo = modalReturn.get(details);
      closeDialog(details);
      play(episode, resume, { origin: returnTo });
    }
    const restart = $('restart-title');
    const seasons = $('episode-seasons');
    const list = $('episodes');
    const episodePanel = $('detail-episodes');
    watch.hidden = false;
    seasons.replaceChildren();
    list.replaceChildren();
    episodePanel.hidden = episodePanel.parentElement.hidden = !episodes.length;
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
        const heading = document.createElement('h4');
        heading.textContent = label(season);
        list.replaceChildren(heading);
        episodeButtons.clear();
        const group = groups.get(season);
        for (const episode of group) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'episode-button';
          button.onclick = () => launch(episode, true);
          const name = document.createElement('span');
          const action = document.createElement('small');
          name.textContent = episode.subtitle || episode.title;
          button.append(name, action);
          episodeButtons.set(episode, { button, action });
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
        for (const [episode, { button, action }] of episodeButtons) {
          action.textContent = progressRecords[episode.id] ? 'Resume' : 'Play';
          if (episode === suggested) button.setAttribute('aria-current', 'true');
          else button.removeAttribute('aria-current');
        }
      };
      paintSeason();
      refreshEpisodeProgress();
    } else {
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
    const cover = document.createElement('span');
    cover.className = 'card-art';
    if (path) {
      const image = artwork(path, 'poster', landscape ? 'w780' : 'w342');
      image.onerror = () => image.replaceWith(placeholder);
      cover.append(image);
    } else cover.append(placeholder);
    if (item.logo) {
      const logo = artwork(item.logo, 'card-title-logo', 'w300');
      logo.loading = 'lazy';
      const showLogo = () => cover.classList.add('has-logo');
      logo.onload = showLogo;
      logo.onerror = () => logo.remove();
      cover.append(logo);
      if (logo.complete && logo.naturalWidth) showLogo();
    }
    node.append(cover, title);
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
    node.onclick = () => resume ? play(item, true, { origin: node }) : showTitle(item, item.episodes, node);
    return node;
  }

  function shelf(title, items, landscape = false, target = shelves, resume = false, browse) {
    if (!items.length) return;
    const section = document.createElement('section');
    section.className = landscape ? 'shelf wide' : 'shelf';
    section.dataset.shelf = title;
    const header = document.createElement('div');
    header.className = 'shelf-heading';
    const heading = document.createElement('h2');
    heading.textContent = title;
    const actions = document.createElement('div');
    header.append(heading, actions);
    if (browse) {
      const all = document.createElement('button');
      all.className = 'shelf-more';
      all.textContent = 'View all';
      all.setAttribute('aria-label', 'View all ' + title);
      all.onclick = browse;
      actions.append(all);
    }
    const row = document.createElement('div');
    row.className = 'grid';
    row.append(...items.slice(0, 16).map(item => card(item, landscape, resume)));
    section.append(header, row);
    target.append(section);
  }

  let renderedProgress;
  let renderedSaved;
  function replacePersonalShelf(target, title, items, resume, browse) {
    const focused = target.contains(document.activeElement) ? document.activeElement : null;
    const row = target.querySelector('.grid');
    const offset = row?.scrollLeft || 0;
    target.replaceChildren();
    shelf(title, items, resume, target, resume, browse);
    const replacement = target.querySelector('.grid');
    if (replacement) replacement.scrollLeft = offset;
    if (focused) {
      const match = [...(replacement?.children || [])].find(card => card.dataset.titleId === focused.dataset.titleId);
      (match || target.querySelector('.shelf-more') || buttons[0]).focus({ preventScroll: true });
    }
  }

  function renderContinueShelf() {
    if (view !== 'home' || renderedProgress === progressRecords) return;
    renderedProgress = progressRecords;
    const items = Object.keys(progressRecords).map(id => catalogueById.get(id)).filter(Boolean)
      .sort((a, b) => progressRecords[b.id].updated - progressRecords[a.id].updated || a.title.localeCompare(b.title));
    replacePersonalShelf($('continue-shelf'), 'Continue watching', items, true);
  }

  function renderSavedShelf() {
    if (view !== 'home') return;
    const items = collection.filter(item => savedTitles[listKeyFor(item)])
      .sort((a, b) => savedTitles[listKeyFor(b)] - savedTitles[listKeyFor(a)]);
    const keys = items.map(listKeyFor).join('\n');
    if (keys === renderedSaved) return;
    renderedSaved = keys;
    replacePersonalShelf($('saved-shelf'), 'My List', items, false, () => changeView('list', '', true));
  }

  let renderedRecommended = '';
  function renderRecommendedShelf() {
    if (view !== 'home') return;
    const genres = new Map();
    const seen = new Set();
    for (const id of new Set([...Object.keys(savedTitles), ...Object.keys(progressRecords)])) {
      const item = catalogueById.get(id);
      if (!item || item.kind !== 'movie') continue;
      seen.add(id);
      for (const genre of item.genres || []) genres.set(genre, (genres.get(genre) || 0) + 1);
    }
    const items = genres.size ? movies.filter(item => !seen.has(item.id)).map(item => ({
      item, score: (item.genres || []).reduce((score, genre) => score + (genres.get(genre) || 0), 0)
    })).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || (b.item.rating || 0) - (a.item.rating || 0) ||
      a.item.title.localeCompare(b.item.title)).slice(0, 12).map(({ item }) => item) : [];
    const keys = items.map(item => item.id).join('\n');
    if (keys === renderedRecommended) return;
    renderedRecommended = keys;
    replacePersonalShelf($('recommended-shelf'), 'For ' + activeProfile.name, items, false);
  }

  function featureArtwork(path, size) {
    const image = artwork(path, 'hero-art', size);
    image.onerror = () => {
      if (size === 'original' && !image.src.includes('/w1280/')) {
        image.src = 'https://image.tmdb.org/t/p/w1280' + path;
      } else image.remove();
    };
    return image;
  }

  function renderFeature(direction = 1) {
    const item = features[featureIndex];
    if (!item) return;
    const content = document.createElement('div');
    content.className = 'hero-copy';
    const television = isTelevision();
    const title = document.createElement('h1');
    const info = document.createElement('button');
    info.dataset.heroAction = 'details';
    info.onclick = () => showTitle(item, item.episodes, info);
    if (television) {
      displayTitleArtwork(title, item, item.title, 'title-logo');
      info.className = 'secondary';
      info.textContent = 'Details';
    } else {
      info.className = 'hero-title-link';
      info.setAttribute('aria-label', 'Details for ' + item.title);
      if (item.logo) {
        const image = artwork(item.logo, 'title-logo', 'w500');
        image.alt = item.title;
        image.onerror = () => { info.textContent = item.title; };
        info.append(image);
      } else info.textContent = item.title;
      title.append(info);
    }
    const label = document.createElement('p');
    label.className = 'hero-facts';
    label.textContent = describe(item);
    const overview = document.createElement('p');
    overview.className = 'hero-overview';
    overview.textContent = item.overview || '';
    overview.hidden = !item.overview;
    const actions = document.createElement('div');
    actions.className = 'hero-actions';
    const watch = document.createElement('button');
    watch.className = 'primary';
    watch.dataset.heroAction = 'watch';
    const playable = item.episodes?.length ? recommendedEpisode(item.episodes) : item;
    const playMark = document.createElement('span');
    playMark.className = 'play-mark';
    playMark.setAttribute('aria-hidden', 'true');
    watch.append(playMark, progressRecords[playable.id] ? 'Resume' : 'Watch film');
    watch.onclick = () => play(playable, true, { origin: watch });
    actions.append(watch);
    if (television) actions.append(info);
    content.append(title, label, overview, actions);
    const frame = document.createElement('div');
    const imageSize = highResolutionTelevision() ? 'original' : 'w1280';
    frame.className = 'hero-frame current';
    if (direction < 0) frame.dataset.direction = 'previous';
    if (item.backdrop || item.poster) {
      if (!item.backdrop) frame.classList.add('hero-with-poster');
      const path = item.backdrop || item.poster;
      const cached = nextFeatureArtwork;
      const image = cached?.path === path && cached.size === imageSize &&
        (!cached.image.complete || cached.image.naturalWidth) ? cached.image : featureArtwork(path, imageSize);
      frame.append(image);
    }
    frame.append(content);
    const outgoing = heroStage.querySelector('.current');
    heroStage.replaceChildren();
    if (outgoing && !reducedMotion.matches) {
      outgoing.className = 'hero-frame outgoing';
      outgoing.dataset.direction = direction < 0 ? 'previous' : 'next';
      outgoing.setAttribute('aria-hidden', 'true');
      outgoing.setAttribute('inert', '');
      outgoing.querySelectorAll('button').forEach(button => { button.tabIndex = -1; button.disabled = true; });
      heroStage.append(outgoing);
      if (television) frame.classList.add('is-entering');
      setTimeout(() => outgoing.remove(), television ? 650 : 1050);
    }
    heroStage.append(frame);
    lastFeatureChange = Date.now();
    scheduleFeature();
    nextFeatureArtwork = undefined;
    if (features.length > 1) {
      const next = features[(featureIndex + 1) % features.length];
      const path = next.backdrop || next.poster;
      if (path) {
        const image = featureArtwork(path, imageSize);
        nextFeatureArtwork = { path, size: imageSize, image };
      }
    }
  }

  function moveFeature(direction) {
    if (features.length < 2) return;
    const { heroAction } = document.activeElement.dataset;
    featureIndex = (featureIndex + direction + features.length) % features.length;
    renderFeature(direction);
    if (heroAction) heroStage.querySelector('.current [data-hero-action="' + heroAction + '"]')?.focus({ preventScroll: true });
  }
  heroStage.addEventListener('keydown', event => {
    if (isTelevision() || features.length < 2 || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    moveFeature(event.key === 'ArrowLeft' ? -1 : 1);
  });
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
      const captionHeight = isTelevision() ? Math.ceil(94 * parseFloat(getComputedStyle(document.body).fontSize) / 16) : 74;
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
    const opener = dialog ? modalReturn.get(dialog)?.gridPosition : undefined;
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
    $('saved-shelf').hidden = !home;
    $('recommended-shelf').hidden = !home;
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
      renderSavedShelf();
      renderRecommendedShelf();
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
      items = collection.filter(item => savedTitles[listKeyFor(item)]).sort((a, b) => savedTitles[listKeyFor(b)] - savedTitles[listKeyFor(a)]);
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
      text: ' ' + normalizeTitle([item.title, item.subtitle, ...(item.aliases || []), ...(item.genres || []),
        ...(item.episodes || []).flatMap(episode => [episode.subtitle, 'season ' + episode.season, 'episode ' + episode.episode])].join(' ')) + ' '
    }));
    const remote = companionResults?.query === rawQuery ? companionResults.ranks : undefined;
    if (catalogueSearch?.index === searchIndex && catalogueSearch.query === query && catalogueSearch.remote === remote) {
      return catalogueSearch.items;
    }
    const remember = items => {
      catalogueSearch = { index: searchIndex, query, remote, items };
      return items;
    };
    const sortedItems = results => results.sort((a, b) => b.score - a.score || a.entry.item.title.localeCompare(b.entry.item.title))
      .map(({ entry }) => entry.item);
    const ranked = searchIndex.map(entry => ({ entry, score: titleMatchScore(entry.titles, query) }));
    const exact = ranked.filter(result => result.score === 10000);
    if (exact.length) return remember(sortedItems(exact));
    const dated = splitTitleYear(query);
    if (dated && !/\b(?:before|after|from) \d{4}$|\bwithout\b/.test(query)) {
      const named = searchIndex.filter(entry => entry.item.kind === 'movie')
        .map(entry => ({ entry, score: titleMatchScore(entry.titles, dated.title) }));
      const matchingYear = named.filter(({ entry, score }) => score > 0 && entry.item.subtitle === dated.year);
      if (matchingYear.length || named.some(result => result.score === 10000)) {
        return remember(sortedItems(matchingYear));
      }
    }
    const terms = query.split(' ').map(term => ' ' + term);
    for (const result of ranked) {
      const { entry } = result;
      const rank = remote?.get(entry.item.id);
      if (remote?.size && entry.item.kind === 'movie') result.score = rank === undefined ? 0 : 5000 - rank;
      else if (!result.score && terms.every(term => entry.text.includes(term))) result.score = 1000;
    }
    let matches = ranked.filter(result => result.score > 0);
    if (!matches.length) {
      for (const result of ranked) result.score = titleMatchScore(result.entry.titles, query, true);
      matches = ranked.filter(result => result.score > 0);
    }
    return remember(sortedItems(matches));
  }

  function scheduleCompanionSearch(query) {
    clearTimeout(searchTimer);
    searchRequest?.abort();
    if (query.length < 2) return;
    searchTimer = setTimeout(async () => {
      const controller = new AbortController();
      searchRequest = controller;
      try {
        const response = await fetch('/search?' + new URLSearchParams({ q: query }), {
          signal: controller.signal, headers: profileHeaders(activeProfile.id)
        });
        if (!response.ok) return;
        const { ids } = await response.json();
        if (controller.signal.aborted || view !== 'search' || search.value.trim() !== query || !Array.isArray(ids)) return;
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
      } finally {
        if (searchRequest === controller) searchRequest = undefined;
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
  search.oninput = event => {
    if (event.isComposing) return;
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
    if (view !== 'home' || features.length < 2 || document.hidden || reducedMotion.matches ||
        featured.contains(document.activeElement) || details.open || player.open || profilePicker.open) return false;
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
  for (const dialog of [details, player, profilePicker]) dialog.addEventListener('close', scheduleFeature);

  const offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const remoteKeys = {
    8: 'Backspace', 13: 'Enter', 19: 'MediaPause', 27: 'Escape', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown',
    166: 'BrowserBack', 169: 'MediaStop', 179: 'MediaPlayPause', 227: 'MediaRewind', 228: 'MediaFastForward',
    412: 'MediaRewind', 413: 'MediaStop', 415: 'MediaPlay', 417: 'MediaFastForward', 461: 'BrowserBack', 10009: 'BrowserBack'
  };
  const keyAliases = {
    Left: 'ArrowLeft', Up: 'ArrowUp', Right: 'ArrowRight', Down: 'ArrowDown', OK: 'Enter', Select: 'Enter', Accept: 'Enter',
    GoBack: 'BrowserBack', Back: 'BrowserBack', Esc: 'Escape'
  };

  function isRemoteTarget(node) {
    return node && !node.disabled && !node.closest('[hidden], [inert], [aria-hidden="true"]') && node.getClientRects().length;
  }

  function remoteFocus(node, immediate = false) {
    if (!isRemoteTarget(node)) return;
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: immediate || reducedMotion.matches ? 'auto' : 'smooth' });
  }

  function focusTelevisionCard(row, card, immediate) {
    card.focus({ preventScroll: true });
    const left = card.offsetLeft;
    const right = left + card.offsetWidth;
    const width = row.clientWidth;
    const gutter = 8;
    const start = row.scrollLeft;
    if (left < start + gutter || right > start + width - gutter) {
      const next = left < start + gutter ? left - gutter : right - width + gutter;
      if (row.scrollTo) row.scrollTo({ left: Math.max(0, next), behavior: immediate || reducedMotion.matches ? 'auto' : 'smooth' });
      else row.scrollLeft = Math.max(0, next);
    }
  }

  const lastTelevisionFocus = new Map();
  $('library-view').addEventListener('focusin', event => {
    if (event.target !== $('install-help')) lastTelevisionFocus.set(view, event.target);
  });

  function visibleShelfRows() {
    return [...document.querySelectorAll('.shelf .grid')].filter(row => row.getClientRects().length);
  }

  function entryToTelevisionView() {
    const last = lastTelevisionFocus.get(view);
    if (last?.isConnected && isRemoteTarget(last)) return last;
    if (view === 'home') return heroStage.querySelector('.current .primary') || visibleShelfRows()[0]?.firstElementChild;
    if (view === 'search') return search;
    if (!$('genre-filters').hidden) return $('genre-filters').querySelector('[aria-pressed="true"]');
    return grid.querySelector('.card') || $('install-help');
  }

  function nearColumnInShelf(row, active) {
    if (!row) return;
    const from = active.getBoundingClientRect();
    const x = (from.left + from.right) / 2;
    const rail = row.getBoundingClientRect();
    let nearest;
    let distance = Infinity;
    for (const card of row.children) {
      const bounds = card.getBoundingClientRect();
      const center = (bounds.left + bounds.right) / 2;
      if (center < rail.left || center > rail.right) continue;
      if (Math.abs(center - x) < distance) {
        distance = Math.abs(center - x);
        nearest = card;
      }
    }
    return nearest || row.firstElementChild;
  }

  function navigateTelevision(active, key, immediate) {
    const [x, y] = offsets[key];
    const navigation = buttons.find(button => button.dataset.view === view);
    const inNav = buttons.indexOf(active);
    const topAction = profileSwitch.hidden ? undefined : profileSwitch;
    let target;
    if (inNav >= 0) {
      if (x > 0) {
        if (active.dataset.view !== view) changeView(active.dataset.view);
        target = entryToTelevisionView();
      } else if (y) target = buttons[inNav + y] || (y < 0 ? topAction : undefined);
    } else if (active === profileSwitch) {
      if (y > 0) target = entryToTelevisionView() || navigation;
      else if (x < 0) target = navigation;
    } else if (featured.contains(active)) {
      if (y < 0) target = topAction;
      else if (y > 0) target = visibleShelfRows()[0]?.firstElementChild || $('install-help');
      else if (x < 0) target = navigation;
    } else if (active.closest('.shelf')) {
      const shelf = active.closest('.shelf');
      const row = shelf.querySelector('.grid');
      const rows = visibleShelfRows();
      const position = rows.indexOf(row);
      const actions = [...shelf.querySelectorAll('.shelf-heading button')].filter(isRemoteTarget);
      const previousRow = () => nearColumnInShelf(rows[position - 1], active) || heroStage.querySelector('.current .primary') || navigation;
      if (row.contains(active)) {
        if (x && (x < 0 ? active.previousElementSibling : active.nextElementSibling)) {
          focusTelevisionCard(row, x < 0 ? active.previousElementSibling : active.nextElementSibling, immediate);
          return true;
        }
        if (x < 0) target = navigation;
        else if (x > 0) target = actions[0];
        else if (y < 0) target = actions[0] || previousRow();
        else target = nearColumnInShelf(rows[position + 1], active) || $('install-help');
      } else if (y > 0) target = nearColumnInShelf(row, active);
      else if (y < 0) target = previousRow();
      else target = actions[actions.indexOf(active) + x] || (x < 0 ? navigation : undefined);
    } else if (grid.contains(active) && active.dataset.gridPosition !== undefined) {
      const position = Number(active.dataset.gridPosition);
      const row = Math.floor(position / resultColumns);
      const next = y ? position + y * resultColumns : position + x;
      const count = Math.min(limit, resultItems.length);
      if (next >= 0 && next < count && (y || Math.floor(next / resultColumns) === row)) {
        target = updateCatalogueWindow(next);
      } else if (x < 0) target = navigation;
      else if (y < 0) target = view === 'search' ? search : $('genre-filters').hidden ? topAction :
        $('genre-filters').querySelector('[aria-pressed="true"]');
      else if (y > 0) target = $('more').hidden ? $('install-help') : $('more');
    } else if (active === search || $('genre-filters').contains(active)) {
      if (y > 0) target = grid.querySelector('.card') || $('install-help');
      else if (y < 0) target = topAction;
      else if (x < 0) target = active.previousElementSibling || navigation;
      else target = active.nextElementSibling;
    } else if (active === $('more') || active === $('install-help')) {
      if (y < 0) {
        const rows = visibleShelfRows();
        if (active === $('install-help') && !$('more').hidden) target = $('more');
        else if (view === 'home') target = nearColumnInShelf(rows[rows.length - 1], active) || entryToTelevisionView();
        else if (resultItems.length) target = updateCatalogueWindow(Math.min(limit, resultItems.length) - 1);
        else target = entryToTelevisionView();
      } else if (y > 0 && active === $('more')) target = $('install-help');
      else if (x < 0) target = navigation;
    } else return false;
    remoteFocus(target, immediate);
    return true;
  }

  function currentModal() {
    return player.open ? player : details.open ? details : profilePicker.open ? profilePicker : null;
  }

  function goBack(modal, browserBack) {
    if (modal === player) {
      if (!playerControls.closeTracks() && !window.CineVaultCinemaUI?.closeInfo?.()) dismissPlayer();
    } else if (modal === profilePicker) $('profile-close').click();
    else if (modal) closeDialog(modal);
    else if (browserBack && view !== 'home') {
      changeView('home');
      remoteFocus(buttons[0], true);
    } else if (browserBack && launchedFromWebos) changeWebosPc.click();
    else return false;
    return true;
  }

  function scopeForRemote(modal) {
    if (modal === player && !$('player-tracks').hidden) return $('player-tracks');
    if (modal) return modal;
    if (!startupProfiles.hidden) return startupProfiles;
    return pair.hidden ? document : pair;
  }

  function directionTarget(active, candidates, key) {
    if (!candidates.includes(active)) return candidates.find(node => node.getAttribute('aria-pressed') === 'true') || candidates[0];
    const [x, y] = offsets[key];
    const from = active.getBoundingClientRect();
    let nearest;
    let best = Infinity;
    for (const node of candidates) {
      if (node === active) continue;
      const to = node.getBoundingClientRect();
      const dx = (to.left + to.right - from.left - from.right) / 2;
      const dy = (to.top + to.bottom - from.top - from.bottom) / 2;
      const ahead = dx * x + dy * y;
      if (ahead < 8) continue;
      const score = ahead + Math.abs(dx * y + dy * x) * 4;
      if (score < best) {
        nearest = node;
        best = score;
      }
    }
    return nearest;
  }

  let systemKeyboardVisible = false;
  document.addEventListener('keyboardStateChange', event => { systemKeyboardVisible = event.detail?.visibility === true; });
  document.addEventListener('mousedown', () => document.body.classList.remove('using-remote'));
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const code = event.keyCode || event.which;
    const key = keyAliases[event.key] || remoteKeys[code] || event.key;
    const modal = currentModal();
    const tv = document.body.classList.contains('tv-layout');
    const active = document.activeElement;
    const editable = active?.matches('input:not([type="range"]), textarea, [contenteditable="true"]');
    if (editable && systemKeyboardVisible) return;
    const browserBack = key === 'BrowserBack' || (tv && key === 'Backspace' && !editable);
    if (browserBack || key === 'Escape') {
      if (event.repeat) return;
      if (goBack(modal, browserBack)) event.preventDefault();
      return;
    }
    if (!active) return;
    if (modal === player) {
      const playKeys = {
        MediaPause: () => requestPlayback(false), MediaPlay: () => requestPlayback(true),
        MediaPlayPause: () => requestPlayback(video.paused), MediaStop: dismissPlayer,
        MediaRewind: () => playerControls.seek(-10), MediaFastForward: () => playerControls.seek(10)
      };
      if (playKeys[key]) {
        event.preventDefault();
        document.body.classList.add('using-remote');
        if (!event.repeat || key === 'MediaRewind' || key === 'MediaFastForward') playKeys[key]();
        return;
      }
      if (tv && window.CineVaultCinemaUI?.wasHidden(event) && (offsets[key] || key === 'Enter')) {
        event.preventDefault();
        document.body.classList.add('using-remote');
        remoteFocus($('toggle-play'), true);
        if (key === 'ArrowLeft' || key === 'ArrowRight') playerControls.seek(key === 'ArrowLeft' ? -10 : 10);
        if (key === 'Enter' && !event.repeat) requestPlayback(video.paused);
        return;
      }
      if (playerControls.handleKey(key, active)) {
        event.preventDefault();
        document.body.classList.add('using-remote');
        return;
      }
      if (tv && offsets[key] && (active === video || !player.contains(active))) {
        event.preventDefault();
        document.body.classList.add('using-remote');
        if (key === 'ArrowLeft' || key === 'ArrowRight') playerControls.seek(key === 'ArrowLeft' ? -10 : 10);
        remoteFocus($('toggle-play'), true);
        return;
      }
    }
    const scope = scopeForRemote(modal);
    if (key === 'Enter') {
      if (isRemoteTarget(active) && scope.contains(active) && active.matches('button, summary, a[href]')) {
        event.preventDefault();
        document.body.classList.add('using-remote');
        if (!event.repeat && active.getAttribute('aria-disabled') !== 'true') active.click();
      }
      return;
    }
    if (!offsets[key]) return;
    if (tv && key === 'ArrowLeft' && active === search && !search.value) {
      event.preventDefault();
      document.body.classList.add('using-remote');
      remoteFocus(buttons.find(button => button.dataset.view === view), true);
      return;
    }
    if (tv && scope === pair) {
      const submit = pair.querySelector('button');
      const code = $('code');
      const completed = /^[0-9]{8}$/.test(code.value) && code.selectionEnd === code.value.length;
      const target = active === code && (key === 'ArrowDown' || (key === 'ArrowRight' && completed)) ? submit :
        active === submit && (key === 'ArrowLeft' || key === 'ArrowUp') ? code : null;
      if (target) {
        event.preventDefault();
        document.body.classList.add('using-remote');
        remoteFocus(target, true);
        return;
      }
    }
    if (editable && !['ArrowUp', 'ArrowDown'].includes(key)) return;
    if (active.matches('select') && ['ArrowUp', 'ArrowDown'].includes(key)) return;
    document.body.classList.add('using-remote');
    event.preventDefault();
    if (tv && !modal && !$('library').hidden && navigateTelevision(active, key, event.repeat)) return;
    const [x, y] = offsets[key];
    if (!modal && grid.contains(active) && active.dataset.gridPosition !== undefined) {
      const position = Number(active.dataset.gridPosition);
      const row = Math.floor(position / resultColumns);
      const count = Math.min(limit, resultItems.length);
      const next = y ? position + y * resultColumns : position + x;
      if (next >= 0 && next < count && (y || Math.floor(next / resultColumns) === row)) {
        remoteFocus(updateCatalogueWindow(next), event.repeat);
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
    }
    const nodes = [...scope.querySelectorAll('button, input, select, summary, a[href]')].filter(isRemoteTarget);
    if (!modal && scope !== document && isRemoteTarget(changeWebosPc)) nodes.push(changeWebosPc);
    remoteFocus(directionTarget(active, nodes, key), event.repeat);
  });

  // Some TV browsers turn the physical Back key directly into a History API action.
  if (!launchedFromWebos && (location.pathname === '/tv' || tvDevice)) {
    const guardBack = () => {
      if (!history.state?.cineVaultTvBack) history.pushState({ cineVaultTvBack: true }, '', location.href);
    };
    guardBack();
    window.addEventListener('popstate', () => {
      if (history.state?.cineVaultTvBack) return;
      if (goBack(currentModal(), true)) guardBack();
      else if (history.length > 2) history.back();
    });
  }

  async function connect(headers) {
    const response = await fetch('/connect', { method: 'POST', headers });
    if (response.status === 429) throw Error('Too many attempts. Try again in a minute.');
    if (!response.ok) throw Error('Check the pairing code on your PC and try again.');
  }

  let televisionPairing;
  try { televisionPairing = sessionStorage.getItem('cv-pending-tv-pair'); } catch {}

  async function rememberTelevision() {
    if (!/^[a-f0-9]{64}$/.test(televisionPairing || '')) return;
    const request = new AbortController();
    const deadline = setTimeout(() => request.abort(), 2500);
    try {
      const response = await fetch('/tv/remember', {
        method: 'POST', headers: { 'X-CineVault-TV-Pairing': televisionPairing }, signal: request.signal
      });
      if (response.ok) {
        televisionPairing = null;
        sessionStorage.removeItem('cv-pending-tv-pair');
      }
    } catch {}
    finally { clearTimeout(deadline); }
  }

  if (/^[a-f0-9-]{36}$/.test(webosPcId || '')) {
    let missed = 0;
    let checking = false;
    let returning = false;
    const checkTelevisionConnection = async () => {
      if (checking || returning || document.hidden) return;
      checking = true;
      const request = new AbortController();
      const deadline = setTimeout(() => request.abort(), 2000);
      try {
        const response = await fetch('/discovery', { cache: 'no-store', signal: request.signal });
        if (!response.ok || (await response.json()).id !== webosPcId) throw Error('PC unavailable');
        missed = 0;
      } catch {
        if (++missed >= 3) {
          returning = true;
          history.go(-2);
        }
      } finally {
        clearTimeout(deadline);
        checking = false;
      }
    };
    setInterval(checkTelevisionConnection, 8000);
    document.addEventListener('visibilitychange', checkTelevisionConnection);
  }

  async function fetchProfiles(signal) {
    const response = await fetch('/profiles', { signal });
    if (response.status === 401) return null;
    if (response.status === 404) return { profiles: [defaultProfile], defaultId: defaultProfile.id, available: false };
    if (!response.ok) throw Error('Could not load profiles from your PC.');
    const { defaultId, profiles } = await response.json();
    const availableProfiles = Array.isArray(profiles) ? profiles.filter(profile =>
      typeof profile?.id === 'string' && /^[a-z\d_-]{1,80}$/i.test(profile.id) && typeof profile.name === 'string') : [];
    if (!availableProfiles.length) throw Error('No CineVault profiles are available.');
    return { profiles: availableProfiles, defaultId, available: true };
  }

  function rememberedProfile() {
    let recent;
    try { recent = sessionStorage.getItem(profilePreference); } catch {}
    try { return recent || localStorage.getItem(profilePreference); } catch { return recent; }
  }

  function consumeProfileHandoff() {
    try {
      const next = sessionStorage.getItem(profileHandoffKey);
      sessionStorage.removeItem(profileHandoffKey);
      return next;
    } catch { return null; }
  }

  function rememberProfile(profile) {
    try { localStorage.setItem(profilePreference, profile.id); } catch {}
    try { sessionStorage.setItem(profilePreference, profile.id); } catch {}
  }

  function chooseProfile(profile, message = $('profile-message')) {
    if (startupProfiles.hidden && profile.id === activeProfile.id && profile.kids === activeProfile.kids) {
      closeDialog(profilePicker);
      return;
    }
    try { sessionStorage.setItem(profileHandoffKey, profile.id); }
    catch {
      message.textContent = 'This browser could not switch profiles. Reload the page to choose again.';
      return;
    }
    location.reload();
  }

  function portrait(profile) {
    const rendered = window.CineVaultAvatars?.render(document, profile.avatarId, profile.name);
    if (rendered) {
      rendered.setAttribute('aria-hidden', 'true');
      return rendered;
    }
    const initial = document.createElement('span');
    initial.className = 'profile-initial';
    initial.setAttribute('aria-hidden', 'true');
    initial.textContent = Array.from(profile.name.trim())[0]?.toLocaleUpperCase() || 'C';
    return initial;
  }

  function renderProfileChoices(container, profileToFocus, onChoose, currentId) {
    const options = householdProfiles.map((profile, index) => {
      const button = document.createElement('button');
      button.className = 'secondary profile-choice';
      button.type = 'button';
      button.dataset.profileId = profile.id;
      button.dataset.kids = String(Boolean(profile.kids));
      button.style.setProperty('--profile-delay', (0.12 + index * 0.045) + 's');
      if (currentId) button.setAttribute('aria-pressed', String(profile.id === currentId));
      const name = document.createElement('span');
      name.className = 'profile-name';
      name.textContent = profile.name;
      if (profile.kids) {
        const label = document.createElement('small');
        label.textContent = 'Kids Mode';
        name.append(label);
      }
      button.append(portrait(profile), name);
      button.onclick = () => onChoose(profile);
      return button;
    });
    container.replaceChildren(...options);
    return options.find(button => button.dataset.profileId === profileToFocus) || options[0];
  }

  function updateProfileButton() {
    const name = document.createElement('span');
    name.className = 'profile-switch-name';
    name.textContent = activeProfile.name;
    profileSwitch.replaceChildren(portrait(activeProfile), name);
    profileSwitch.dataset.kids = String(Boolean(activeProfile.kids));
    profileSwitch.setAttribute('aria-label', 'Switch profile · ' + activeProfile.name);
  }

  function showProfilePickerView(profileToFocus = activeProfile.id) {
    $('profile-title').textContent = 'Who’s watching?';
    $('profile-picker-view').hidden = false;
    profilePortraits.hidden = true;
    profilePicture.hidden = !canEditAvatar || !window.CineVaultAvatars?.mountChoices;
    $('profile-message').textContent = '';
    return renderProfileChoices($('profile-list'), profileToFocus, chooseProfile, activeProfile.id) || $('profile-close');
  }

  function showStartupChooser(message = '') {
    $('library').hidden = true;
    if (profilePicker.open) closeDialog(profilePicker);
    $('connection').textContent = 'Choose a profile';
    delete $('connection').dataset.version;
    pair.hidden = true;
    profileSwitch.hidden = true;
    layoutSwitch.hidden = true;
    startupProfiles.hidden = false;
    document.body.classList.add('choosing-profile');
    $('startup-profile-message').textContent = message;
    const choice = renderProfileChoices($('startup-profile-list'), rememberedProfile(), selectStartupProfile);
    if (document.body.classList.contains('tv-layout')) {
      document.body.classList.add('using-remote');
      choice?.focus({ preventScroll: true });
    }
  }

  profileSwitch.onclick = async () => {
    if (details.open || player.open || profilePicker.open) return;
    openDialog(profilePicker, showProfilePickerView(), profileSwitch);
    const request = profileRequest = new AbortController();
    try {
      const current = await fetchProfiles(request.signal);
      if (!current || request.signal.aborted || profileRequest !== request) return;
      if (JSON.stringify(householdProfiles) === JSON.stringify(current.profiles)) return;
      householdProfiles = current.profiles;
      const currentProfile = householdProfiles.find(profile => profile.id === activeProfile.id);
      if (!currentProfile || currentProfile.kids !== activeProfile.kids) {
        showStartupChooser('Choose an available profile to open the library.');
        return;
      }
      activeProfile = currentProfile;
      updateProfileButton();
      if (!profilePortraits.hidden) return;
      const selected = document.activeElement.dataset.profileId;
      const focused = showProfilePickerView(selected);
      if (selected) focused.focus({ preventScroll: true });
    } catch (error) {
      if (!request.signal.aborted) $('profile-message').textContent = 'Could not refresh profiles. Check the connection to your PC.';
    }
  };
  $('profile-close').onclick = () => {
    if (profilePortraits.hidden) closeDialog(profilePicker);
    else {
      avatarRequest?.abort();
      showProfilePickerView();
      profilePicture.focus({ preventScroll: true });
    }
  };
  profilePicker.addEventListener('close', () => {
    if (profilePicker.open) return;
    profileRequest?.abort();
    profileRequest = undefined;
    avatarRequest?.abort();
    avatarRequest = undefined;
  });

  function drawPortraitChoices(focusId = activeProfile.avatarId) {
    const container = $('profile-portrait-list');
    const grid = window.CineVaultAvatars.mountChoices(document, container, activeProfile.avatarId, changePortrait);
    const portraits = Array.from(grid.querySelectorAll('button'));
    return portraits.find(button => button.dataset.avatarId === focusId) || portraits[0];
  }

  async function changePortrait(avatarId) {
    if (avatarRequest || avatarId === activeProfile.avatarId) return;
    const request = avatarRequest = new AbortController();
    $('portrait-message').textContent = 'Saving your picture…';
    const choices = $('profile-portrait-list');
    choices.setAttribute('aria-busy', 'true');
    for (const choice of choices.querySelectorAll('button')) choice.disabled = choice.dataset.avatarId !== avatarId;
    try {
      const response = await fetch('/profiles/avatar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: activeProfile.id, avatarId }),
        signal: request.signal
      });
      if (!response.ok) throw Error('Could not save your picture. Try again.');
      const updated = await response.json();
      if (request.signal.aborted) return;
      const profile = updated.profiles?.find(item => item.id === activeProfile.id);
      if (!profile) throw Error('Your profile could not be found.');
      householdProfiles = updated.profiles;
      activeProfile = { ...activeProfile, avatarId: profile.avatarId };
      updateProfileButton();
      remoteFocus(drawPortraitChoices(), true);
      $('portrait-message').textContent = 'Profile picture saved.';
    } catch (error) {
      if (!request.signal.aborted) {
        remoteFocus(drawPortraitChoices(avatarId), true);
        $('portrait-message').textContent = error.message;
      }
    } finally {
      if (avatarRequest === request) avatarRequest = undefined;
      choices.removeAttribute('aria-busy');
      for (const choice of choices.querySelectorAll('button')) choice.disabled = false;
    }
  }

  profilePicture.onclick = () => {
    profileRequest?.abort();
    $('profile-title').textContent = 'Choose a profile picture';
    $('profile-picker-view').hidden = true;
    profilePortraits.hidden = false;
    $('portrait-message').textContent = '';
    delete $('profile-portrait-list').dataset.avatarCollection;
    remoteFocus(drawPortraitChoices(), true);
  };

  function startViewingSync() {
    if (typeof createViewingSync !== 'function' || document.querySelector('meta[name="cinevault-viewing-sync"]')?.content === 'off') return;
    const profileId = activeProfile.id;
    let lastTag;
    let lastSnapshot;
    async function stateRequest(changes) {
      const response = await fetch('/library-state', changes ? {
        method: 'POST', headers: profileHeaders(profileId, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ changes }), keepalive: changes.length < 16
      } : { headers: profileHeaders(profileId, lastTag ? { 'If-None-Match': lastTag } : undefined) });
      if (response.status === 304 && lastSnapshot) return lastSnapshot;
      if (!response.ok) throw Error('Viewing state is unavailable.');
      lastSnapshot = await response.json();
      lastTag = response.headers.get('ETag');
      return lastSnapshot;
    }
    viewingSync ??= createViewingSync({
      read: () => stateRequest(),
      send: stateRequest,
      storageKey: profileStorageKey('cv-stream-viewing-pending', profileId),
      onState(snapshot, pending) {
        const progress = { ...progressRecords };
        const list = { ...savedTitles };
        const watched = { ...watchedTitles };
        function apply(kind, key, value, updated) {
          if (kind === 'progress') {
            if (value) progress[key] = { ...value, updated };
            else delete progress[key];
          } else {
            const records = kind === 'list' ? list : watched;
            if (value) records[key] = updated;
            else delete records[key];
          }
        }
        for (const kind of ['progress', 'list', 'watched']) {
          for (const [key, entry] of Object.entries(snapshot[kind] || {})) apply(kind, key, entry.value, entry.updated);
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
          renderSavedShelf();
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
        if (JSON.stringify(watchedTitles) !== JSON.stringify(watched)) {
          watchedTitles = watched;
          saveProfileValue('cv-stream-watched', JSON.stringify(watchedTitles));
          refreshWatchedButton?.();
        }
        if (progressChanged || listChanged) renderRecommendedShelf();
        if (progressChanged) saveProfileValue('cv-stream-progress', JSON.stringify(progressRecords));
        if (listChanged) saveProfileValue('cv-stream-list', JSON.stringify(savedTitles));
      }
    });
    const availableListKeys = new Set(collection.map(listKeyFor));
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
    for (const [key, updated] of Object.entries(watchedTitles)) {
      if (catalogueById.has(key)) entries.push({ kind: 'watched', key, value: true, updated });
    }
    void viewingSync.migrate(entries);
  }
  window.addEventListener('focus', () => { if (!$('library').hidden) void viewingSync?.refresh(); });
  setInterval(() => { if (viewingSync && !document.hidden && !$('library').hidden) void viewingSync.refresh(); }, 8000);

  function requirePairing() {
    startupProfiles.hidden = true;
    document.body.classList.remove('choosing-profile');
    $('connection').textContent = 'Pairing required';
    pair.hidden = false;
    if (document.body.classList.contains('tv-layout')) {
      document.body.classList.add('using-remote');
      remoteFocus($('code'), true);
    }
  }

  async function loadLibrary(handoff) {
    const household = await fetchProfiles();
    if (!household) return requirePairing();
    await rememberTelevision();
    householdProfiles = household.profiles;
    canEditAvatar = household.available;
    const next = householdProfiles.find(profile => profile.id === handoff);
    if (next) await selectStartupProfile(next);
    else showStartupChooser(handoff ? 'Choose an available profile to open the library.' : '');
  }

  async function selectStartupProfile(profile) {
    if (selectingProfile) return;
    const message = $('startup-profile-message');
    if (libraryHasLoaded) {
      chooseProfile(profile, message);
      return;
    }
    selectingProfile = true;
    $('startup-profile-list').setAttribute('aria-busy', 'true');
    message.textContent = 'Opening ' + profile.name + '…';
    try {
      await loadSelectedProfile(profile);
    } catch (error) {
      showStartupChooser(error instanceof TypeError ? 'Could not reach the CineVault PC. Try again.' : error.message);
    } finally {
      $('startup-profile-list').removeAttribute('aria-busy');
      selectingProfile = false;
    }
  }

  async function loadSelectedProfile(profile) {
    const response = await fetch('/catalogue', { headers: profileHeaders(profile.id) });
    if (response.status === 401) {
      requirePairing();
      return;
    }
    if (response.status === 404) {
      const roster = await fetchProfiles();
      if (!roster) return requirePairing();
      householdProfiles = roster.profiles;
      canEditAvatar = roster.available;
      showStartupChooser('Choose an available profile to open the library.');
      return;
    }
    if (!response.ok) throw Error('Could not load the library from your PC.');
    catalogue = (await response.json()).sort((a, b) => a.title.localeCompare(b.title));
    activeProfile = profile;
    document.body.classList.toggle('kids-vault', Boolean(profile.kids));
    rememberProfile(profile);
    loadProfileState();
    catalogueById = new Map(catalogue.map(item => [item.id, item]));
    renderedProgress = undefined;
    renderedSaved = undefined;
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
    catalogueSearch = undefined;
    companionResults = undefined;
    clearTimeout(searchTimer);
    searchRequest?.abort();
    features = movies.filter(item => item.backdrop)
      .sort((a, b) => (b.rating || 0) - (a.rating || 0)).slice(0, 12);
    if (!features.length && collection.length) features = [collection[0]];
    const version = document.querySelector('meta[name="cinevault-version"]')?.content;
    $('connection').textContent = 'Connected to your PC' + (version ? ' · v' + version : '');
    if (version) $('connection').dataset.version = 'v' + version;
    pair.hidden = true;
    startupProfiles.hidden = true;
    document.body.classList.remove('choosing-profile');
    $('library').hidden = false;
    libraryHasLoaded = true;
    showLayoutControls();
    updateProfileButton();
    profileSwitch.hidden = !canEditAvatar;
    render();
    if (view === 'search') scheduleCompanionSearch(search.value.trim());
    startViewingSync();
    buttons[0].focus({ preventScroll: true });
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
    const handoff = consumeProfileHandoff();
    const key = location.hash.slice(1);
    if (key) {
      history.replaceState(null, '', location.pathname + location.search);
      const launch = location.pathname === '/tv' ? new URLSearchParams(key) : null;
      const enrollment = launch?.get('tvPair');
      const ticket = launch?.get('tvTicket');
      if (/^[a-f0-9]{64}$/.test(enrollment || '')) {
        televisionPairing = enrollment;
        try { sessionStorage.setItem('cv-pending-tv-pair', enrollment); } catch {}
      }
      const headers = ticket ? { 'X-CineVault-Ticket': ticket } :
        /^[a-f0-9]{48}$/.test(key) ? { 'X-CineVault-Key': key } : null;
      if (headers) {
        try { await connect(headers); }
        catch (error) { $('pair-message').textContent = error.message; }
      }
    }
    await loadLibrary(handoff);
  } catch (error) {
    $('connection').textContent = 'Offline';
    $('failure').hidden = false;
    $('failure').textContent = error instanceof TypeError ? 'Could not reach CineVault. Check that the PC is on, then reload this page.' : error.message;
    if (isTelevision() && error instanceof TypeError) {
      $('failure').textContent = 'Waiting for your CineVault PC to return…';
      const reconnectLibrary = async () => {
        try {
          await loadLibrary(rememberedProfile());
          $('failure').hidden = true;
        } catch {
          setTimeout(reconnectLibrary, 15000);
        }
      };
      setTimeout(reconnectLibrary, 5000);
    }
  }
})();
