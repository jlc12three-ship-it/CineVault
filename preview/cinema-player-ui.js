function bindPhonePlaybackGestures(video, { enabled, dismiss, seek, feedback }) {
  let contact;
  let tap;
  let feedbackTimer;

  function reset() {
    contact = tap = undefined;
  }

  video.addEventListener('pointerdown', event => {
    if (!enabled() || event.pointerType !== 'touch') return;
    if (!event.isPrimary) return reset();
    contact = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp };
    video.setPointerCapture(event.pointerId);
  });
  video.addEventListener('pointercancel', reset);
  video.addEventListener('pointerup', event => {
    if (!contact || contact.id !== event.pointerId || !enabled()) return;
    const dx = event.clientX - contact.x;
    const dy = event.clientY - contact.y;
    const held = event.timeStamp - contact.time;
    contact = undefined;
    if (held < 700 && dy >= 80 && dy > Math.abs(dx) * 1.5) {
      reset();
      dismiss();
      return;
    }
    if (held > 250 || Math.hypot(dx, dy) > 20) return reset();
    const bounds = video.getBoundingClientRect();
    const fraction = (event.clientX - bounds.left) / bounds.width;
    const side = fraction < .42 ? -1 : fraction > .58 ? 1 : 0;
    const previous = tap;
    tap = side ? { side, time: event.timeStamp, x: event.clientX, y: event.clientY } : undefined;
    if (!side || previous?.side !== side || event.timeStamp - previous.time > 320 ||
        Math.hypot(event.clientX - previous.x, event.clientY - previous.y) > 56) return;
    tap = undefined;
    if (!seek(side * 10)) return;
    feedback.dataset.side = side < 0 ? 'left' : 'right';
    feedback.textContent = side < 0 ? '−10 sec' : '+10 sec';
    feedback.hidden = false;
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => { feedback.hidden = true; }, 700);
  });
  const player = video.closest('dialog');
  player.addEventListener('close', () => {
    if (player.open) return;
    reset();
    clearTimeout(feedbackTimer);
    feedback.hidden = true;
  });
}

(function () {
  const player = document.getElementById('player');
  const surface = document.getElementById('player-surface');
  const video = player.querySelector('video');
  const play = document.getElementById('toggle-play');
  const mute = document.getElementById('cinema-mute');
  const info = document.getElementById('cinema-info');
  const tracks = document.getElementById('player-tracks');
  const displayedTime = surface.querySelector('.cinema-time');
  const timeline = document.getElementById('player-timeline');
  const elapsed = document.getElementById('player-elapsed');
  const total = document.getElementById('player-total');
  const streamInfo = document.getElementById('player-stream-mode');
  const retry = document.getElementById('retry-playback');
  const status = document.getElementById('player-status');
  let hideTimer;
  let scrubbing;
  const hiddenHudKeys = new WeakSet();

  function setLabel(button, label) {
    button.querySelector('.cinema-label').textContent = label;
  }

  function reveal() {
    surface.removeAttribute('data-hud-hidden');
    clearTimeout(hideTimer);
    if (!player.open || scrubbing || video.paused || !tracks.hidden || surface.hasAttribute('data-info-open') ||
        !retry.hidden || !status.hidden) return;
    hideTimer = setTimeout(() => surface.setAttribute('data-hud-hidden', ''), 3000);
  }

  function closeInfo(restoreFocus = true) {
    if (!surface.hasAttribute('data-info-open')) return false;
    surface.removeAttribute('data-info-open');
    info.setAttribute('aria-expanded', 'false');
    if (restoreFocus && !info.hidden) info.focus({ preventScroll: true });
    reveal();
    return true;
  }

  function updateTime() {
    const clock = elapsed.textContent + ' / ' + total.textContent;
    if (displayedTime.textContent !== clock) displayedTime.textContent = clock;
  }

  function updatePlaying() {
    if (video.paused) play.removeAttribute('data-playing');
    else play.setAttribute('data-playing', '');
    setLabel(play, video.paused ? 'Play' : 'Pause');
    reveal();
  }

  function updateMute() {
    if (video.muted) mute.setAttribute('data-muted', '');
    else mute.removeAttribute('data-muted');
    setLabel(mute, video.muted ? 'Unmute' : 'Mute');
  }

  mute.onclick = () => { video.muted = !video.muted; };
  info.onclick = () => {
    if (closeInfo()) return;
    surface.setAttribute('data-info-open', '');
    info.setAttribute('aria-expanded', 'true');
    reveal();
  };
  for (const event of ['play', 'pause', 'ended', 'emptied']) video.addEventListener(event, updatePlaying);
  video.addEventListener('volumechange', updateMute);
  document.addEventListener('fullscreenchange', reveal);
  document.addEventListener('webkitfullscreenchange', reveal);
  document.addEventListener('keydown', event => {
    if (!player.open) return;
    if (surface.hasAttribute('data-hud-hidden')) hiddenHudKeys.add(event);
    reveal();
  }, true);
  timeline.addEventListener('pointerdown', event => {
    scrubbing = event.pointerId;
    reveal();
  });
  for (const name of ['pointerup', 'pointercancel']) window.addEventListener(name, event => {
    if (scrubbing !== event.pointerId) return;
    scrubbing = undefined;
    reveal();
  });
  player.addEventListener('mousemove', reveal, { passive: true });
  video.addEventListener('click', reveal);
  player.addEventListener('focusin', reveal);
  player.addEventListener('close', () => {
    if (player.open) return;
    scrubbing = undefined;
    closeInfo(false);
    reveal();
  });
  const timeObserver = new MutationObserver(updateTime);
  for (const clock of [elapsed, total]) timeObserver.observe(clock, { childList: true });
  const hudObserver = new MutationObserver(reveal);
  for (const panel of [tracks, streamInfo, retry, status]) {
    hudObserver.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  }

  window.CineVaultCinemaUI = { closeInfo, wasHidden: event => hiddenHudKeys.has(event) };
})();
