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
  let dragging = false;
  let preferences = {};
  try {
    const saved = JSON.parse(localStorage.getItem('cv-player-languages'));
    if (saved && typeof saved === 'object') preferences = saved;
  } catch {}

  function time(seconds) {
    const value = Math.max(0, Math.floor(seconds || 0));
    const minutes = Math.floor(value / 60);
    const tail = String(value % 60).padStart(2, '0');
    return minutes < 60 ? minutes + ':' + tail :
      Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0') + ':' + tail;
  }

  function updateTimeline() {
    if (dragging) return;
    const ranges = video.seekable;
    const end = ranges.length ? ranges.end(ranges.length - 1) : 0;
    const duration = Math.max(end, active?.tracks?.duration || 0, Number.isFinite(video.duration) ? video.duration : 0);
    const position = video.currentTime || 0;
    timeline.disabled = !ranges.length;
    timeline.min = ranges.length ? ranges.start(0) : 0;
    timeline.max = end;
    timeline.value = position;
    elapsed.textContent = time(position);
    total.textContent = duration > 0 ? time(duration) : '–:––';
    timeline.setAttribute('aria-valuetext', time(position) + (duration > 0 ? ' of ' + time(duration) : ''));
    available.hidden = !end || duration - end < 2;
    available.textContent = 'Seek available to ' + time(end);
  }

  function seekTo(target) {
    const ranges = video.seekable;
    if (!ranges.length || !Number.isFinite(target)) return;
    let nearest;
    for (let index = 0; index < ranges.length; index++) {
      const point = Math.max(ranges.start(index), Math.min(target, ranges.end(index)));
      if (nearest === undefined || Math.abs(point - target) < Math.abs(nearest - target)) nearest = point;
    }
    try { video.currentTime = nearest; } catch {}
    updateTimeline();
  }

  timeline.addEventListener('input', () => {
    dragging = true;
    elapsed.textContent = time(Number(timeline.value));
  });
  timeline.addEventListener('change', () => {
    dragging = false;
    seekTo(Number(timeline.value));
  });
  timeline.addEventListener('blur', () => {
    dragging = false;
    updateTimeline();
  });
  for (const name of ['timeupdate', 'loadedmetadata', 'durationchange', 'progress', 'seeking', 'emptied']) {
    video.addEventListener(name, updateTimeline);
  }

  function usableLanguage(entry) {
    const language = typeof entry?.language === 'string' ? entry.language.trim().toLowerCase() : '';
    return language && language !== 'und' && language !== 'unknown' ? language : '';
  }

  function savePreference(kind, entry) {
    preferences[kind] = usableLanguage(entry);
    try { localStorage.setItem('cv-player-languages', JSON.stringify(preferences)); } catch {}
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
    track.src = '/subtitles/' + encodeURIComponent(state.session.item.id) + '/' + encodeURIComponent(state.subtitle.id) + '.vtt';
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
    state.loading ??= fetch('/tracks/' + encodeURIComponent(state.session.item.id), {
      signal: state.session.abort.signal
    }).then(async response => {
      if (!response.ok) throw Error('Track metadata unavailable');
      const data = await response.json();
      if (active !== state) return;
      state.tracks = {
        audio: Array.isArray(data.audio) ? data.audio : [],
        subtitles: Array.isArray(data.subtitles) ? data.subtitles : [],
        duration: Number.isFinite(data.duration) ? data.duration : 0
      };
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
    updateTimeline();
    if (preferences.audio || preferences.subtitle) return loadTracks(active);
    void loadTracks(active);
    return Promise.resolve();
  }

  player.addEventListener('close', () => {
    closeTracks(false);
    track?.remove();
    track = null;
    active = null;
    dragging = false;
  });

  return {
    begin,
    closeTracks,
    seek: seconds => seekTo(video.currentTime + seconds),
    handleKey(key, target) {
      if (target !== timeline || !['ArrowLeft', 'ArrowRight'].includes(key)) return false;
      seekTo(video.currentTime + (key === 'ArrowLeft' ? -10 : 10));
      return true;
    }
  };
}
