(async function () {
  const $ = id => document.getElementById(id);
  const player = $('player');
  const details = $('title-details');
  const shelves = $('home-shelves');
  const wide = window.matchMedia('(min-width: 800px) and (orientation: landscape)');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const modalFocus = new WeakMap();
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
        modalFocus.get(dialog)?.focus({ preventScroll: true });
      }
    });
  }

  function openDialog(dialog, focus) {
    modalFocus.set(dialog, document.activeElement);
    dialog.showModal();
    $('library').setAttribute('inert', '');
    focus.focus();
  }
  const video = player.querySelector('video');
  const buttons = [...document.querySelectorAll('[data-view]')];
  const search = $('search');
  const grid = $('catalogue-grid');
  const featured = $('featured');
  const pair = $('pair');
  let catalogue = [];
  let view = 'home';
  let limit = 36;
  let featureIndex = 0;
  let features = [];

  function showPlayerStatus(text) {
    const status = $('player-status');
    status.textContent = text;
    status.hidden = !text;
  }

  let playback;
  function release(session) {
    session.hls?.destroy();
    if (session.token) {
      void fetch('/hls/' + session.token + '/status', { method: 'DELETE', keepalive: true }).catch(() => {});
    }
  }
  player.addEventListener('close', () => {
    if (!playback) return;
    const session = playback;
    playback = undefined;
    session.abort.abort();
    video.pause();
    video.onerror = null;
    video.removeAttribute('src');
    video.load();
    release(session);
  });

  function play(item) {
    if (player.open) return;
    const session = { abort: new AbortController() };
    playback = session;
    const { signal } = session.abort;
    function current() { return player.open && playback === session && !signal.aborted; }

    async function convert() {
      if (!current()) return;
      const streamError = () => showPlayerStatus('The stream stopped. Close the player and open this title again.');
      video.onerror = streamError;
      showPlayerStatus('Preparing this video on your PC…');
      video.removeAttribute('src');
      video.load();
      try {
        const response = await fetch('/convert/' + item.id, { method: 'POST' });
        if (!response.ok) throw Error('The PC could not open this video. Check that its drive is connected.');
        ({ token: session.token } = await response.json());
        if (!current()) return release(session);
        const url = '/hls/' + session.token + '/';
        const deadline = Date.now() + 120_000;
        while (current() && Date.now() < deadline) {
          const status = await fetch(url + 'status', { signal });
          if (status.status === 204) {
            const manifest = url + 'index.m3u8';
            if (video.canPlayType('application/vnd.apple.mpegurl')) {
              video.src = manifest;
              void Promise.resolve(video.play()).catch(() => {});
            } else if (window.Hls?.isSupported()) {
              const hls = session.hls = new window.Hls({ enableWorker: false });
              hls.on(window.Hls.Events.ERROR, (_event, details) => {
                if (details.fatal && current()) streamError();
              });
              hls.loadSource(manifest);
              hls.attachMedia(video);
            } else {
              throw Error('This device could not play the converted stream.');
            }
            showPlayerStatus('');
            return;
          }
          if (status.status === 422) throw Error(await status.text());
          if (!status.ok) throw Error('The PC ended this stream. Open the title again to retry.');
          await new Promise(resolve => setTimeout(resolve, 750));
        }
        if (current()) throw Error('The PC took too long to prepare this video. Open the title again to retry.');
      } catch (error) {
        if (current()) showPlayerStatus(error instanceof TypeError ? 'Connection to the CineVault PC was lost.' : error.message);
      }
    }

    $('player-title').textContent = [item.title, item.subtitle].filter(Boolean).join(' · ');
    showPlayerStatus('');
    openDialog(player, $('toggle-play'));
    if (item.direct) {
      video.onerror = convert;
      video.src = '/stream/' + item.id;
      void Promise.resolve(video.play()).catch(() => {});
    } else {
      void convert();
    }
  }

  $('close-player').onclick = () => player.close();
  $('close-details').onclick = () => details.close();
  $('toggle-play').onclick = () => {
    if (video.paused) void Promise.resolve(video.play()).catch(() => {});
    else video.pause();
  };
  function seek(seconds) {
    if (!video.seekable.length) return;
    const last = video.seekable.length - 1;
    video.currentTime = Math.min(video.seekable.end(last), Math.max(video.seekable.start(last), video.currentTime + seconds));
  }
  $('seek-back').onclick = () => seek(-10);
  $('seek-forward').onclick = () => seek(10);
  const fullscreen = $('fullscreen');
  const requestFullscreen = video.requestFullscreen || video.webkitRequestFullscreen || video.webkitEnterFullscreen;
  fullscreen.hidden = !requestFullscreen;
  fullscreen.onclick = () => {
    void Promise.resolve(requestFullscreen.call(video)).catch(() => showPlayerStatus('Full screen is unavailable on this device.'));
  };
  for (const name of ['play', 'pause', 'ended']) {
    video.addEventListener(name, () => { $('toggle-play').textContent = video.paused ? 'Play' : 'Pause'; });
  }

  function artwork(path, className, size) {
    const image = document.createElement('img');
    image.alt = '';
    image.className = className;
    image.loading = className === 'poster' ? 'lazy' : 'eager';
    image.src = 'https://image.tmdb.org/t/p/' + size + path;
    return image;
  }

  function describe(item) {
    return [item.subtitle, item.rating ? '★ ' + item.rating.toFixed(1) : '', ...(item.genres || [])].filter(Boolean).join(' · ');
  }

  function showTitle(item) {
    const layer = $('detail-art');
    layer.replaceChildren();
    if (item.backdrop) {
      const image = artwork(item.backdrop, 'detail-art', 'w780');
      image.onerror = () => image.remove();
      layer.append(image);
    }
    $('detail-heading').textContent = item.title;
    $('detail-meta').textContent = describe(item);
    $('detail-overview').textContent = item.overview || '';
    const watch = $('watch-title');
    watch.onclick = () => {
      const returnTo = modalFocus.get(details);
      details.close();
      // Native dialogs restore focus asynchronously through the close event.
      if (returnTo) returnTo.focus({ preventScroll: true });
      play(item);
      if (returnTo) modalFocus.set(player, returnTo);
    };
    openDialog(details, watch);
  }

  function card(item, landscape = false) {
    const node = document.createElement('button');
    node.className = 'card';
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
    node.onclick = () => showTitle(item);
    return node;
  }

  function shelf(title, items, landscape = false) {
    if (!items.length) return;
    const section = document.createElement('section');
    section.className = landscape ? 'shelf wide' : 'shelf';
    const heading = document.createElement('h2');
    heading.textContent = title;
    const row = document.createElement('div');
    row.className = 'grid';
    row.append(...items.slice(0, 16).map(item => card(item, landscape)));
    section.append(heading, row);
    shelves.append(section);
  }

  function renderFeature() {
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
    watch.textContent = '▶ Watch';
    watch.onclick = () => play(item);
    const info = document.createElement('button');
    info.className = 'secondary';
    info.textContent = 'Details';
    info.onclick = () => showTitle(item);
    actions.append(watch, info);
    content.append(title, label, actions);
    featured.replaceChildren();
    if (item.backdrop || item.poster) {
      const image = artwork(item.backdrop || item.poster, 'hero-art', 'w1280');
      image.onerror = () => image.remove();
      featured.append(image);
    }
    featured.append(content);
  }

  function render() {
    const home = view === 'home';
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.view === view));
    search.hidden = view !== 'search';
    featured.hidden = !home || !features.length;
    $('catalogue-heading').hidden = home;
    $('catalogue-heading').textContent = { movie: 'All films', tv: 'TV shows', search: 'Search results' }[view] || '';
    shelves.hidden = !home;
    grid.hidden = home;
    $('more').hidden = home;
    if (home) {
      if (!featured.childElementCount) renderFeature();
      if (!shelves.childElementCount) {
        const movies = catalogue.filter(item => item.kind === 'movie');
        const ranked = movies.filter(item => item.rating).sort((a, b) => b.rating - a.rating);
        shelf('Top rated', ranked, true);
        shelf('Films', movies);
        shelf('TV shows', catalogue.filter(item => item.kind === 'tv'), true);
        const genres = ['Action', 'Comedy', 'Science Fiction', 'Horror'];
        for (const genre of genres) shelf(genre, movies.filter(item => item.genres?.includes(genre)));
      }
      $('catalogue-message').textContent = catalogue.length ? '' : 'Your PC library is empty.';
      return;
    }

    const query = view === 'search' ? search.value.trim().toLowerCase() : '';
    const items = catalogue.filter(item => (view === 'search' || item.kind === view) &&
      (!query || [item.title, item.subtitle, ...(item.genres || [])].join(' ').toLowerCase().includes(query)));
    $('catalogue-message').textContent = items.length ? '' : catalogue.length ? 'No titles found.' : 'Your PC library is empty.';
    grid.replaceChildren(...items.slice(0, limit).map(item => card(item)));
    $('more').hidden = items.length <= limit;
  }
  for (const button of buttons) button.onclick = () => {
    view = button.dataset.view;
    limit = 36;
    render();
    window.scrollTo(0, 0);
    if (view === 'search' && !wide.matches) search.focus();
  };
  search.oninput = () => { limit = 36; render(); };
  $('more').onclick = () => {
    const previous = limit;
    limit += 36;
    render();
    grid.children[previous]?.focus();
  };

  setInterval(() => {
    if (view !== 'home' || features.length < 2 || document.hidden || reducedMotion.matches ||
        featured.contains(document.activeElement) || details.open || player.open ||
        featured.getBoundingClientRect().bottom < 150) return;
    featureIndex = (featureIndex + 1) % features.length;
    renderFeature();
  }, 8500);

  const offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const remoteKeys = { 13: 'Enter', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight',
    40: 'ArrowDown', 461: 'BrowserBack', 415: 'MediaPlay', 19: 'MediaPause' };
  function remoteFocus(node) {
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
  }

  document.addEventListener('mousemove', () => document.body.classList.remove('using-remote'));
  document.addEventListener('keydown', event => {
    const key = offsets[event.key] || ['Enter','Escape','BrowserBack','MediaPlay','MediaPause','MediaPlayPause'].includes(event.key)
      ? event.key : remoteKeys[event.keyCode];
    const modal = player.open ? player : details.open ? details : null;
    if ((key === 'BrowserBack' || key === 'Escape') && modal && !document.fullscreenElement) {
      event.preventDefault();
      modal.close();
      return;
    }
    if (player.open && ['MediaPlay','MediaPause','MediaPlayPause'].includes(key)) {
      event.preventDefault();
      if (key === 'MediaPause') video.pause();
      else if (key === 'MediaPlay') void Promise.resolve(video.play()).catch(() => {});
      else $('toggle-play').click();
      return;
    }
    if (!key || document.fullscreenElement || event.target.closest('video')) return;
    const active = document.activeElement;
    if (key === 'Enter' && active?.tagName === 'BUTTON') {
      event.preventDefault();
      active.click();
      return;
    }
    if (!offsets[key] || (active?.tagName === 'INPUT' && (key === 'ArrowLeft' || key === 'ArrowRight'))) return;
    event.preventDefault();
    document.body.classList.add('using-remote');
    const nodes = [...(modal || document).querySelectorAll('button, input, summary')]
      .filter(node => node.getClientRects().length && !node.disabled);
    if (!nodes.includes(active)) {
      const first = nodes.find(node => node.getAttribute('aria-pressed') === 'true') || nodes[0];
      if (first) remoteFocus(first);
      return;
    }
    const insideNav = buttons.includes(active);
    if (wide.matches && !modal && insideNav && key === 'ArrowRight') {
      const target = view === 'home' && !featured.hidden ? featured.querySelector('button') :
        view === 'search' ? search : grid.querySelector('button');
      if (target) remoteFocus(target);
      return;
    }
    const from = active.getBoundingClientRect();
    const [x, y] = offsets[key];
    const activeRail = active.closest('.shelf .grid');
    let nearest;
    let best = Infinity;
    for (const node of nodes) {
      if (wide.matches && insideNav && y && !buttons.includes(node)) continue;
      if (wide.matches && !insideNav && y && buttons.includes(node)) continue;
      if (activeRail && x && !activeRail.contains(node) && !buttons.includes(node)) continue;
      const to = node.getBoundingClientRect();
      const dx = (to.left + to.right - from.left - from.right) / 2;
      const dy = (to.top + to.bottom - from.top - from.bottom) / 2;
      const ahead = dx * x + dy * y;
      if (ahead < 8) continue;
      const score = ahead + Math.abs(dx * y + dy * x) * 4;
      if (score < best) { nearest = node; best = score; }
    }
    if (nearest) remoteFocus(nearest);
  });

  async function connect(headers) {
    const response = await fetch('/connect', { method: 'POST', headers });
    if (response.status === 429) throw Error('Too many attempts. Try again in a minute.');
    if (!response.ok) throw Error('Check the pairing code on your PC and try again.');
  }

  async function loadLibrary() {
    const response = await fetch('/catalogue');
    if (response.status === 401) {
      $('connection').textContent = 'Pairing required';
      pair.hidden = false;
      return;
    }
    if (!response.ok) throw Error('Could not load the library from your PC.');
    catalogue = (await response.json()).sort((a, b) => a.title.localeCompare(b.title));
    features = catalogue.filter(item => item.kind === 'movie' && item.backdrop)
      .sort((a, b) => (b.rating || 0) - (a.rating || 0)).slice(0, 12);
    if (!features.length && catalogue.length) features = [catalogue[0]];
    $('connection').textContent = 'Connected to your PC';
    pair.hidden = true;
    $('library').hidden = false;
    render();
    if (wide.matches) buttons[0].focus({ preventScroll: true });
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
