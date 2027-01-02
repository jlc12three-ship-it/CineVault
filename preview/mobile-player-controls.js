function profileStorageKey(key, profileId) {
  return profileId && profileId !== 'default' ? key + ':' + profileId : key;
}

function profileHeaders(profileId, headers = {}) {
  return profileId && profileId !== 'default' ? { ...headers, 'X-CineVault-Profile': profileId } : headers;
}

function profileMediaUrl(url, profileId) {
  return profileId && profileId !== 'default' ? url + (url.includes('?') ? '&' : '?') + 'profile=' + encodeURIComponent(profileId) : url;
}

async function fetchPlayback(url, options, timeout = 10_000) {
  const abort = new AbortController();
  const signal = options.signal;
  const cancel = () => abort.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, timeout);
  try {
    return await fetch(url, { ...options, signal: abort.signal });
  } catch (error) {
    if (!signal?.aborted) throw new TypeError('The CineVault PC did not respond.');
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    clearTimeout(timer);
  }
}

function originalCodecCapabilities(video) {
  const candidates = [
    ['avc4k', 'video/mp4; codecs="avc1.640033, mp4a.40.2"'],
    ['avc4k60', 'video/mp4; codecs="avc1.640034, mp4a.40.2"'],
    ['hvc1', 'video/mp4; codecs="hvc1.1.6.L120.B0, mp4a.40.2"'],
    ['hev1', 'video/mp4; codecs="hev1.1.6.L120.B0, mp4a.40.2"'],
    ['hvc110', 'video/mp4; codecs="hvc1.2.4.L153.B0, mp4a.40.2"'],
    ['hev110', 'video/mp4; codecs="hev1.2.4.L153.B0, mp4a.40.2"'],
    ['av1', 'video/mp4; codecs="av01.0.08M.08, mp4a.40.2"']
  ];
  for (const codec of ['vp8', 'vp9']) {
    for (const audio of ['', 'opus', 'vorbis']) {
      candidates.push([audio ? `${codec}-${audio}` : codec, `video/webm; codecs="${[codec, audio].filter(Boolean).join(', ')}"`]);
    }
  }
  const supported = candidates.filter(([, mime]) => video.canPlayType(mime) === 'probably').map(([codec]) => codec);
  if (window.matchMedia?.('(video-dynamic-range: high)').matches) supported.push('hdr');
  return supported.join(',');
}

function mobileRestorePoint(video, position, duration, direct) {
  const useBuffered = !direct && !video.seekable.length;
  const ranges = useBuffered ? video.buffered ?? video.seekable : video.seekable;
  if (!ranges.length) return null;
  const end = ranges.end(ranges.length - 1);
  const fullDuration = direct && Number.isFinite(video.duration) ? video.duration : duration;
  // Event playlists advertise only the portion already processed. Wait for the saved timestamp.
  if (position >= end) {
    if (!(fullDuration > 0 && end + 1 >= fullDuration)) return null;
    position = Math.max(ranges.start(ranges.length - 1), end - 5);
  }
  for (let index = 0; index < ranges.length; index++) {
    const start = ranges.start(index);
    if (position >= start - 0.05 && position < ranges.end(index)) return Math.max(position, start);
  }
  return null;
}

function createMobilePlaybackSource(video, session, { current, status, mode, loadHls, stopStream, television = false, clockChanged = () => {} }) {
  const delays = [700, 1600, 3200];
  let attempt;
  let backend;
  let player;
  let reconnects = 0;
  let reconnectTimer;
  let waitingTimer;
  let startupTimer;
  let recoveredAt;
  let seekTimer;
  let queuedSeek = null;
  let connectionLost = false;
  let preference = 'direct';
  video.preload = 'auto';
  const codecs = [originalCodecCapabilities(video), television ? 'tv' : ''].filter(Boolean).join(',');
  const offset = () => backend?.offset || 0;
  const absoluteTime = () => offset() + (video.currentTime || 0);
  function position() {
    if (session.waitForSeek) return session.resume;
    return attempt?.attached && video.readyState >= 1 && !video.error ? absoluteTime() : session.lastPlaybackPosition || 0;
  }
  const duration = () => session.sourceDuration || (Number.isFinite(video.duration) ? offset() + video.duration : 0);

  function recordPosition() {
    if (current() && attempt?.attached && !session.waitForSeek && video.readyState >= 1 &&
        !video.error && Number.isFinite(video.currentTime)) {
      session.lastPlaybackPosition = absoluteTime();
      if (Number.isFinite(video.duration)) session.playbackDuration = offset() + video.duration;
      if (recoveredAt !== undefined && Math.abs(session.lastPlaybackPosition - recoveredAt) >= 2 && !video.seeking) {
        reconnects = 0;
        recoveredAt = undefined;
      }
    }
  }

  function rememberPosition() {
    if (!session.waitForSeek && !session.resume && attempt?.attached) {
      session.resume = Number.isFinite(video.currentTime) && (video.currentTime > 0 || video.readyState >= 1 && !video.error)
        ? absoluteTime() : session.lastPlaybackPosition || 0;
      if (session.resume) session.lastPlaybackPosition = session.resume;
    }
    session.waitForSeek = session.waitForSeek || session.resume > 0;
  }

  function setPosition(target) {
    const local = Math.max(0, target - offset());
    try { if (Math.abs(video.currentTime - local) > 0.02) video.currentTime = local; }
    catch { return false; }
    session.lastPlaybackPosition = target;
    session.resume = 0;
    session.waitForSeek = false;
    if (!session.wantsPlayback) ready();
    return true;
  }

  function availableForSeek(target) {
    if (!attempt?.attached) return false;
    if (backend?.mode === 'direct') return video.readyState >= 1;
    const ranges = video.seekable.length ? video.seekable : video.buffered ?? video.seekable;
    const local = target - offset();
    for (let index = 0; index < ranges.length; index++) {
      if (local >= ranges.start(index) && local < ranges.end(index)) return true;
    }
    return false;
  }

  function seekTo(requested, commit = false) {
    if (!current() || !Number.isFinite(requested)) return;
    const fullDuration = duration();
    queuedSeek = Math.max(0, fullDuration ? Math.min(requested, fullDuration - 0.2) : requested);
    clearTimeout(seekTimer);
    function applySeek() {
      const target = queuedSeek;
      queuedSeek = null;
      if (!current()) return;
      if (availableForSeek(target) && setPosition(target)) {
        session.userSought = true;
        if (video.paused) playWhenReady();
      } else if (session.sourceDuration > 0 || backend?.mode === 'direct') {
        session.userSought = true;
        session.resume = target;
        session.waitForSeek = true;
        if (!(attempt?.attached && backend?.mode === 'direct')) void prepare(preference);
      }
      clockChanged();
    }
    if (commit && availableForSeek(queuedSeek)) applySeek();
    else {
      seekTimer = setTimeout(applySeek, commit ? 70 : 140);
      clockChanged();
    }
  }

  function clear(keepStream) {
    clearTimeout(reconnectTimer);
    clearTimeout(waitingTimer);
    clearTimeout(startupTimer);
    waitingTimer = null;
    recoveredAt = undefined;
    attempt?.abort.abort();
    attempt = null;
    video.onerror = null;
    player?.destroy();
    player = null;
    const released = keepStream ? undefined : stopStream(backend?.token);
    if (!keepStream) {
      backend = null;
    }
    video.pause();
    video.removeAttribute('src');
    video.load();
    return released;
  }

  function playWhenReady() {
    if (!current() || !attempt?.attached || session.waitForSeek || !session.wantsPlayback) return;
    const active = attempt;
    void Promise.resolve(video.play()).catch(error => {
      if (attempt === active && current() && error?.name === 'NotAllowedError') {
        clearTimeout(startupTimer);
        status('Press Play to continue.');
      }
    });
  }

  function reconnect() {
    rememberPosition();
    clear(true);
    connectionLost = true;
    if (navigator.onLine === false) {
      status('Waiting for Wi-Fi…');
      return;
    }
    if (reconnects >= delays.length) {
      if (television) {
        status('Waiting for your CineVault PC to return…', true);
        reconnectTimer = setTimeout(() => void prepare(preference, true), 15000);
      } else {
        status('The connection to your PC was lost. Check the Wi-Fi and that CineVault is running, then retry.', true);
      }
      return;
    }
    status('Reconnecting to your PC…');
    reconnectTimer = setTimeout(() => void prepare(preference, true), delays[reconnects++]);
  }

  function unavailable(message) {
    rememberPosition();
    clear(false);
    status(message, true);
  }

  function responseError(response) {
    if (response.status === 401) return 'Pair this device with CineVault again, then retry.';
    if (response.status === 503) return 'Your PC is preparing streams for two devices. Retry when one finishes.';
    if (response.status === 507) return 'Your PC needs more free space to convert this video. Free up space and retry.';
    if (response.status === 404) return 'This video is unavailable. Check that its drive is connected, then retry.';
    return 'Your PC could not open this video. Retry or use compatibility mode.';
  }

  async function prepare(nextPreference, reuse = false) {
    if (!current()) return;
    rememberPosition();
    const released = clear(reuse);
    preference = nextPreference;
    if (navigator.onLine === false) {
      connectionLost = true;
      status('Waiting for Wi-Fi…');
      return;
    }
    const active = attempt = { abort: new AbortController() };
    function attach() {
      active.attached = true;
      startupTimer = setTimeout(() => {
        if (isActive() && (session.waitForSeek || video.readyState < 2)) reconnect();
      }, 15_000);
    }
    const { signal } = active.abort;
    const isActive = () => current() && attempt === active && !signal.aborted;
    status(connectionLost ? 'Reconnecting to your PC…' : session.waitForSeek ? 'Finding playback position…' : 'Opening video…');

    function failed(network, message) {
      if (!isActive()) return;
      if (network) reconnect();
      else if (backend?.mode === 'direct') void prepare('hls');
      else if (backend && backend.mode !== 'transcode') void prepare('compatibility');
      else unavailable(message || 'This device could not play the stream. Retry to reconnect.');
    }

    try {
      if (released) await released;
      if (!isActive()) return;
      const retained = Boolean(backend);
      if (!backend || backend.mode === 'direct') {
        // Negotiating direct playback again validates the file after a PC/server restart.
        const headers = profileHeaders(session.profileId, { 'X-CineVault-Playback': preference });
        if ((television || preference === 'direct') && codecs) headers['X-CineVault-Codecs'] = codecs;
        if (session.audioId !== undefined) headers['X-CineVault-Audio'] = String(session.audioId);
        const start = session.resume > 0 ? '?start=' + session.resume.toFixed(3) : '';
        const response = await fetchPlayback('/convert/' + session.item.id + start, { method: 'POST', headers, signal });
        if (!response.ok) {
          if (isActive()) unavailable(responseError(response));
          return;
        }
        const started = await response.json();
        if (!isActive()) return stopStream(started.token);
        if (started.mode !== 'direct' && !started.token) return unavailable('Your PC returned an invalid stream. Retry to reconnect.');
        backend = started;
      }
      const { token, mode: streamMode } = backend;
      if (Number.isFinite(backend.duration)) session.sourceDuration = backend.duration;
      mode(streamMode, backend.quality);
      clockChanged();
      video.onerror = () => failed(video.error?.code === 2 || navigator.onLine === false);
      if (streamMode === 'direct') {
        attach();
        video.src = profileMediaUrl('/stream/' + session.item.id, session.profileId);
        connectionLost = false;
        status(session.waitForSeek ? 'Finding playback position…' : '');
        return playWhenReady();
      }
      const url = '/hls/' + token + '/';
      const converting = streamMode === 'transcode';
      if (!session.waitForSeek) status(converting ? 'Your PC is converting this video for your device…' : 'Your PC is preparing the video stream…');
      const deadline = Date.now() + (converting ? 120_000 : 15_000);
      let pollDelay = 150;
      while (isActive() && Date.now() < deadline) {
        const response = await fetchPlayback(url + 'status', { signal });
        if (!isActive()) return;
        if (response.status === 204) {
          const manifest = url + 'index.m3u8';
          if (video.canPlayType('application/vnd.apple.mpegurl')) {
            attach();
            video.src = manifest;
            playWhenReady();
          } else {
            const Hls = await loadHls();
            if (!isActive()) return;
            if (!Hls?.isSupported()) return unavailable('This browser could not open the converted stream.');
            const hls = player = new Hls({ enableWorker: false, startPosition: Math.max(0, session.resume - offset()) });
            hls.on(Hls.Events.MANIFEST_PARSED, () => { if (isActive()) playWhenReady(); });
            hls.on(Hls.Events.ERROR, (_event, details) => {
              if (details.fatal) failed(details.type === Hls.ErrorTypes.NETWORK_ERROR);
            });
            attach();
            hls.loadSource(manifest);
            hls.attachMedia(video);
          }
          if (isActive()) {
            connectionLost = false;
            status(session.waitForSeek ? 'Finding playback position…' : '');
          }
          return;
        }
        if (response.status === 404 && retained) return void prepare(preference);
        if (response.status === 422) return failed(false, await response.text());
        if (!response.ok) return unavailable(responseError(response));
        await new Promise(resolve => setTimeout(resolve, pollDelay));
        pollDelay = Math.min(600, pollDelay + 150);
      }
      failed(false, 'Your PC took too long to prepare this video. Retry to continue.');
    } catch (error) {
      if (isActive()) failed(error instanceof TypeError, error.message);
    }
  }

  function ready() {
    clearTimeout(startupTimer);
    clearTimeout(waitingTimer);
    waitingTimer = null;
    status('');
  }

  function playing() {
    if (!current() || !attempt?.attached || session.waitForSeek || video.paused) return;
    session.wantsPlayback = true;
    if (reconnects && recoveredAt === undefined) recoveredAt = absoluteTime();
    ready();
  }

  function loadedData() {
    if (current() && attempt?.attached && !session.waitForSeek && !session.wantsPlayback) ready();
  }

  function paused() {
    if (current() && attempt?.attached && !session.waitForSeek && video.paused && video.readyState >= 1 &&
        !video.ended && !video.error && navigator.onLine !== false) session.wantsPlayback = false;
    clearTimeout(waitingTimer);
    waitingTimer = null;
  }

  function waiting() {
    if (!current() || !attempt?.attached || video.paused || waitingTimer) return;
    const active = attempt;
    const stillWaiting = () => current() && attempt === active && !video.paused && video.readyState < 3;
    waitingTimer = setTimeout(() => {
      waitingTimer = null;
      if (!stillWaiting()) return;
      status('Buffering video from your PC…');
      waitingTimer = setTimeout(() => {
        waitingTimer = null;
        if (stillWaiting()) reconnect();
      }, 13_500);
    }, 1_500);
  }

  function online() {
    if (connectionLost && current()) {
      reconnects = 0;
      void prepare(preference, true);
    }
  }

  function offline() {
    if (current() && attempt && (!attempt.attached || session.waitForSeek || !video.paused && video.readyState < 3)) reconnect();
  }

  video.addEventListener('playing', playing);
  video.addEventListener('loadeddata', loadedData);
  video.addEventListener('pause', paused);
  video.addEventListener('timeupdate', recordPosition);
  video.addEventListener('waiting', waiting);
  video.addEventListener('stalled', waiting);
  window.addEventListener('online', online);
  window.addEventListener('offline', offline);
  return {
    start() { return prepare(preference); },
    retry(nextPreference = preference) {
      const switching = nextPreference !== preference;
      reconnects = 0;
      connectionLost = false;
      return prepare(nextPreference, !switching && Boolean(backend));
    },
    playWhenReady,
    position,
    duration,
    offset,
    setPosition,
    seekTo,
    seekPosition: () => queuedSeek ?? position(),
    canSeek: () => Boolean(video.seekable.length || session.sourceDuration > 0 && (backend || session.waitForSeek)),
    restorePoint() {
      if (!current() || !attempt?.attached || !session.waitForSeek) return null;
      const start = offset();
      if (backend?.mode !== 'direct' && video.readyState >= 1 && Math.abs(session.resume - start) <= 0.02) return start;
      const local = mobileRestorePoint(video, session.resume - start, session.sourceDuration - start, backend?.mode === 'direct');
      return local === null ? null : start + local;
    },
    suspend() {
      rememberPosition();
      clear(true);
    },
    stop() {
      clearTimeout(seekTimer);
      clear(false);
      video.removeEventListener('playing', playing);
      video.removeEventListener('loadeddata', loadedData);
      video.removeEventListener('pause', paused);
      video.removeEventListener('timeupdate', recordPosition);
      video.removeEventListener('waiting', waiting);
      video.removeEventListener('stalled', waiting);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
    }
  };
}

function createMobilePlayerControls(video, player) {
  const find = id => player.querySelector('#' + id);
  const timeline = find('player-timeline');
  const elapsed = find('player-elapsed');
  const total = find('player-total');
  const available = find('player-seek-available');
  const toggle = find('player-track-toggle');
  const panel = find('player-tracks');
  const trackStatus = find('player-track-status');
  const audio = find('player-audio-options');
  const captions = find('player-subtitle-options');
  let active;
  let track;
  let trackOffset = 0;
  let dragging = false;
  let preferences = {};

  function time(seconds) {
    const value = Math.max(0, Math.floor(seconds || 0));
    const minutes = Math.floor(value / 60);
    const tail = String(value % 60).padStart(2, '0');
    return minutes < 60 ? minutes + ':' + tail :
      Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0') + ':' + tail;
  }

  function updateTimeline() {
    if (dragging) return;
    const source = active?.session.source;
    const ranges = video.seekable;
    const end = ranges.length ? (source?.offset() || 0) + ranges.end(ranges.length - 1) : 0;
    const duration = Math.max(end, source?.duration() || 0);
    const position = source?.seekPosition() || 0;
    timeline.disabled = !source?.canSeek();
    timeline.min = active?.session.sourceDuration || !ranges.length ? 0 : ranges.start(0);
    timeline.max = duration;
    timeline.value = position;
    const endLabel = duration > 0 ? time(duration) : '–:––';
    if (total.textContent !== endLabel) total.textContent = endLabel;
    showTimelinePosition(position, duration);
    available.hidden = active?.session.sourceDuration > 0 || !end || duration - end < 2;
    available.textContent = 'Seek available to ' + time(end);
  }

  function showTimelinePosition(position, duration) {
    const label = time(position);
    if (elapsed.textContent !== label) elapsed.textContent = label;
    const valueText = label + (duration > 0 ? ' of ' + time(duration) : '');
    if (timeline.getAttribute('aria-valuetext') !== valueText) timeline.setAttribute('aria-valuetext', valueText);
    const minimum = Number(timeline.min);
    const ratio = duration > minimum ? (position - minimum) / (duration - minimum) : 0;
    timeline.style.setProperty('--cinema-progress', Math.min(100, Math.max(0, ratio * 100)) + '%');
  }

  timeline.addEventListener('input', () => {
    dragging = true;
    showTimelinePosition(Number(timeline.value), Number(timeline.max));
  });
  timeline.addEventListener('change', () => {
    dragging = false;
    active?.session.source.seekTo(Number(timeline.value), true);
  });
  function resetPreview() {
    if (!dragging) return;
    dragging = false;
    updateTimeline();
  }
  timeline.addEventListener('blur', resetPreview);
  timeline.addEventListener('pointercancel', resetPreview);
  for (const name of ['timeupdate', 'loadedmetadata', 'durationchange', 'progress', 'seeking', 'seeked', 'emptied']) {
    video.addEventListener(name, updateTimeline);
  }

  function usableLanguage(entry) {
    const language = typeof entry?.language === 'string' ? entry.language.trim().toLowerCase() : '';
    return language && language !== 'und' && language !== 'unknown' ? language : '';
  }

  function savePreference(kind, entry) {
    preferences[kind] = usableLanguage(entry);
    try { localStorage.setItem(profileStorageKey('cv-player-languages', active.session.profileId), JSON.stringify(preferences)); } catch {}
  }

  function preferredTracks(entries, language) {
    if (typeof language !== 'string' || !language) return [];
    const exact = entries.filter(entry => usableLanguage(entry) === language);
    return exact.length ? exact : entries.filter(entry =>
      usableLanguage(entry).split('-')[0] === language.split('-')[0]);
  }

  function installSubtitle(state) {
    if (active !== state) return;
    track?.remove();
    track = null;
    if (!state.subtitle) return;
    const element = document.createElement('track');
    track = element;
    track.kind = 'subtitles';
    track.label = state.subtitle.label;
    track.srclang = usableLanguage(state.subtitle) || 'und';
    trackOffset = state.session.source.offset();
    track.src = profileMediaUrl('/subtitles/' + encodeURIComponent(state.session.item.id) + '/' +
      encodeURIComponent(state.subtitle.id) + '.vtt' + (trackOffset ? '?start=' + trackOffset.toFixed(3) : ''), state.session.profileId);
    track.default = true;
    track.addEventListener('load', () => {
      if (track === element) element.track.mode = 'showing';
    });
    track.addEventListener('error', () => {
      if (track === element) trackStatus.textContent = 'This subtitle track could not be loaded.';
    });
    video.append(track);
    track.track.mode = 'showing';
  }

  video.addEventListener('loadedmetadata', () => {
    if (track && active?.subtitle) track.track.mode = 'showing';
  });

  function renderOptions(state) {
    if (active !== state || panel.hidden) return;
    const selected = document.activeElement;
    const same = selected?.dataset.trackChoice;
    const makeOption = (label, id, pressed, choose) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'secondary';
      option.dataset.trackChoice = id;
      option.setAttribute('aria-pressed', String(pressed));
      option.textContent = label;
      option.onclick = choose;
      return option;
    };
    audio.replaceChildren();
    captions.replaceChildren();
    if (!state.tracks) {
      trackStatus.textContent = state.error ? 'Audio and subtitle tracks are unavailable.' : 'Loading audio and subtitles…';
      return;
    }
    const audioOptions = state.tracks.audio;
    const subtitleOptions = state.tracks.subtitles;
    trackStatus.textContent = audioOptions.length || subtitleOptions.length ? '' : 'No selectable tracks found.';
    function chooseAudio(entry) {
      const next = entry?.id;
      savePreference('audio', entry);
      if (state.session.audioId !== next) {
        state.session.audioId = next;
        state.changeAudio();
      }
      renderOptions(state);
    }
    function chooseSubtitle(entry) {
      savePreference('subtitle', entry);
      state.subtitle = entry;
      installSubtitle(state);
      renderOptions(state);
    }
    audio.append(makeOption('Automatic', 'audio-auto', state.session.audioId === undefined, () => chooseAudio()));
    for (const entry of audioOptions) {
      audio.append(makeOption(entry.label, 'audio-' + entry.id, state.session.audioId === entry.id, () => chooseAudio(entry)));
    }
    captions.append(makeOption('Off', 'subtitle-off', !state.subtitle, () => chooseSubtitle()));
    for (const entry of subtitleOptions) {
      captions.append(makeOption(entry.label, 'subtitle-' + entry.id, state.subtitle?.id === entry.id, () => chooseSubtitle(entry)));
    }
    if (same) {
      [...panel.querySelectorAll('[data-track-choice]')]
        .find(option => option.dataset.trackChoice === same)?.focus({ preventScroll: true });
    }
  }

  function loadTracks(state) {
    state.loading ??= fetchPlayback('/tracks/' + encodeURIComponent(state.session.item.id), {
      signal: state.session.abort.signal, headers: profileHeaders(state.session.profileId)
    }).then(async response => {
      if (!response.ok) throw Error('Track metadata unavailable');
      const data = await response.json();
      if (active !== state) return;
      state.tracks = {
        audio: Array.isArray(data.audio) ? data.audio : [],
        subtitles: Array.isArray(data.subtitles) ? data.subtitles : [],
        duration: Number.isFinite(data.duration) ? data.duration : 0
      };
      if (state.tracks.duration > 0) state.session.sourceDuration = state.tracks.duration;
      const audioMatches = preferredTracks(state.tracks.audio, preferences.audio);
      state.session.audioId = (audioMatches.find(entry => entry.default) || audioMatches[0])?.id;
      const matches = preferredTracks(state.tracks.subtitles, preferences.subtitle);
      if (matches.length) {
        state.subtitle = matches.find(entry => !entry.forced) || matches[0];
        installSubtitle(state);
      }
      updateTimeline();
      renderOptions(state);
    }).catch(() => {
      if (active !== state) return;
      state.error = true;
      state.loading = null;
      renderOptions(state);
    });
    return state.loading;
  }

  function closeTracks(restoreFocus = true) {
    if (panel.hidden) return false;
    panel.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) toggle.focus({ preventScroll: true });
    return true;
  }

  toggle.onclick = () => {
    if (closeTracks()) return;
    if (!active) return;
    panel.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    renderOptions(active);
    find('player-close-tracks').focus();
    void loadTracks(active);
  };
  find('player-close-tracks').onclick = () => closeTracks();

  function begin(session, changeAudio) {
    closeTracks(false);
    track?.remove();
    track = null;
    dragging = false;
    active = { session, changeAudio };
    preferences = {};
    try {
      const saved = JSON.parse(localStorage.getItem(profileStorageKey('cv-player-languages', session.profileId)));
      if (saved && typeof saved === 'object') preferences = saved;
    } catch {}
    updateTimeline();
    if (preferences.audio) return loadTracks(active);
    void loadTracks(active);
    return Promise.resolve();
  }

  player.addEventListener('close', () => {
    if (player.open) return;
    closeTracks(false);
    track?.remove();
    track = null;
    active = null;
    dragging = false;
  });

  function seek(seconds) {
    const source = active?.session.source;
    if (!source?.canSeek()) return false;
    source.seekTo(source.seekPosition() + seconds, true);
    return true;
  }

  return {
    begin,
    closeTracks,
    seek,
    clockChanged() {
      if (track && active && trackOffset !== active.session.source.offset()) installSubtitle(active);
      updateTimeline();
    },
    handleKey(key, target) {
      if (target !== timeline || !['ArrowLeft', 'ArrowRight'].includes(key)) return false;
      seek(key === 'ArrowLeft' ? -10 : 10);
      return true;
    }
  };
}
