(async function () {
  const $ = id => document.getElementById(id);
  const player = $('player');
  const video = player.querySelector('video');
  const buttons = [...document.querySelectorAll('[data-view]')];
  const search = $('search');
  const grid = $('catalogue-grid');
  const featured = $('featured');
  const pair = $('pair');
  let catalogue = [];
  let view = 'home';
  let limit = 36;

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
              void video.play().catch(() => {});
            } else if (window.Hls?.isSupported()) {
              const hls = session.hls = new window.Hls({ enableWorker: false });
              hls.on(window.Hls.Events.ERROR, (_event, details) => {
                if (details.fatal && current()) streamError();
              });
              hls.loadSource(manifest);
              hls.attachMedia(video);
            } else {
              throw Error('Open the pairing link in Safari on iPhone or Chrome on Android to play this video.');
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
    player.showModal();
    if (item.direct) {
      video.onerror = convert;
      video.src = '/stream/' + item.id;
      void video.play().catch(() => {});
    } else {
      void convert();
    }
  }

  $('close-player').onclick = () => player.close();

  function artwork(item, className) {
    const placeholder = document.createElement('span');
    placeholder.className = className;
    placeholder.textContent = 'CV';
    placeholder.setAttribute('aria-hidden', 'true');
    if (!item.poster) return placeholder;
    const image = document.createElement('img');
    image.alt = '';
    image.className = className;
    image.loading = className === 'poster' ? 'lazy' : 'eager';
    image.src = 'https://image.tmdb.org/t/p/' + (className === 'poster' ? 'w342' : 'w780') + item.poster;
    image.onerror = () => className === 'poster' ? image.replaceWith(placeholder) : image.remove();
    return image;
  }

  function render() {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.view === view));
    search.hidden = view !== 'search';
    featured.hidden = view !== 'home' || !catalogue.length;
    $('catalogue-heading').textContent = { home: 'Browse library', movie: 'Movies', tv: 'TV shows', search: 'Search results' }[view];
    if (!featured.hidden && !featured.childElementCount) {
      const item = catalogue.find(entry => entry.kind === 'movie' && entry.poster) || catalogue[0];
      const content = document.createElement('div');
      const title = document.createElement('h1');
      title.textContent = item.title;
      const label = document.createElement('p');
      label.textContent = [item.kind === 'tv' ? 'TV show' : 'Movie', item.subtitle].filter(Boolean).join(' · ');
      const action = document.createElement('button');
      action.className = 'primary';
      action.textContent = 'Watch';
      action.onclick = () => play(item);
      content.append(title, label, action);
      if (item.poster) featured.append(artwork(item, 'hero-art'));
      featured.append(content);
    }

    const query = view === 'search' ? search.value.trim().toLowerCase() : '';
    const items = catalogue.filter(item =>
      (view === 'home' || view === 'search' || item.kind === view) &&
      (!query || (item.title + ' ' + item.subtitle).toLowerCase().includes(query)));
    $('catalogue-message').textContent = items.length ? '' : catalogue.length ? 'No titles found.' : 'Your PC library is empty.';
    const cards = items.slice(0, limit).map(item => {
      const card = document.createElement('button');
      card.className = 'card';
      const title = document.createElement('strong');
      title.textContent = item.title;
      card.append(artwork(item, 'poster'), title);
      if (item.subtitle) {
        const subtitle = document.createElement('small');
        subtitle.textContent = item.subtitle;
        card.append(subtitle);
      }
      card.onclick = () => play(item);
      return card;
    });
    grid.replaceChildren(...cards);
    $('more').hidden = items.length <= limit;
  }
  for (const button of buttons) button.onclick = () => {
    view = button.dataset.view;
    limit = 36;
    render();
    if (view === 'search') search.focus();
  };
  search.oninput = () => { limit = 36; render(); };
  $('more').onclick = () => {
    const previous = limit;
    limit += 36;
    render();
    grid.children[previous]?.focus();
  };

  // TV remotes report arrow keys. Keep native keyboard input and video controls intact.
  document.addEventListener('keydown', event => {
    if (event.key === 'BrowserBack' && player.open) {
      event.preventDefault();
      player.close();
      return;
    }
    const offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (!Object.hasOwn(offsets, event.key) || event.target.closest('input, video')) return;
    const nodes = [...(player.open ? player : document).querySelectorAll('button, input, summary')]
      .filter(node => node.getClientRects().length && !node.disabled);
    if (!nodes.includes(document.activeElement)) return nodes[0]?.focus();
    const from = document.activeElement.getBoundingClientRect();
    const [x, y] = offsets[event.key];
    let nearest;
    let best = Infinity;
    for (const node of nodes) {
      const to = node.getBoundingClientRect();
      const dx = (to.left + to.right - from.left - from.right) / 2;
      const dy = (to.top + to.bottom - from.top - from.bottom) / 2;
      const ahead = dx * x + dy * y;
      if (ahead < 8) continue;
      const score = ahead + Math.abs(dx * y + dy * x) * 3;
      if (score < best) { nearest = node; best = score; }
    }
    if (nearest) {
      event.preventDefault();
      nearest.focus();
    }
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
    $('connection').textContent = 'Connected to your PC';
    pair.hidden = true;
    $('library').hidden = false;
    render();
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
