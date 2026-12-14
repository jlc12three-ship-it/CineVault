(async function () {
  const section = document.createElement('section');
  section.className = 'shelf';
  section.id = 'mobileCatalogue';
  section.innerHTML = '<div class="section-head"><h2>PC Library</h2></div>' +
    '<p id="catalogueStatus" role="status"></p><div class="catalogue-filters" hidden>' +
    '<input type="search" aria-label="Search library" placeholder="Search your library">' +
    '<select aria-label="Library type"><option value="">All</option><option value="movie">Movies</option><option value="tv">TV</option></select></div>' +
    '<div class="catalogue-grid"></div><button id="catalogueMore" type="button" hidden>Load more</button>';
  document.querySelector('main').append(section);
  const message = $('catalogueStatus');
  const filters = section.querySelector('.catalogue-filters');
  const grid = section.querySelector('.catalogue-grid');
  const search = section.querySelector('input');
  const kind = section.querySelector('select');
  const more = $('catalogueMore');
  const key = location.hash.slice(1);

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

    openMedia(item.id, [item.title, item.subtitle].filter(Boolean).join(' · '),
      item.direct ? '/stream/' + item.id : null, { onError: convert });
    if (!item.direct) void convert();
  }

  try {
    if (key) {
      const response = await fetch('/connect', { method: 'POST', headers: { 'X-CineVault-Key': key } });
      if (!response.ok) throw Error('Open the current link from CineVault on your PC.');
      history.replaceState(null, '', '/');
    }
    const response = await fetch('/catalogue');
    if (response.status === 401) throw Error('Open the Mobile Streaming link from CineVault on your PC.');
    if (!response.ok) throw Error('Your PC library could not be loaded.');
    const items = await response.json();
    items.sort((a, b) => a.title.localeCompare(b.title));
    for (const item of items) {
      mediaSources.set(item.id, () => play(item));
    }
    let limit = 48;
    function renderCatalogue() {
      const query = search.value.trim().toLowerCase();
      const matches = items.filter(item => (!kind.value || item.kind === kind.value) &&
        (item.title + ' ' + item.subtitle).toLowerCase().includes(query));
      grid.replaceChildren();
      message.textContent = matches.length ? '' : 'No titles found.';
      for (const item of matches.slice(0, limit)) {
        const card = document.createElement('button');
        card.className = 'catalogue-card';
        card.type = 'button';
        const fallback = document.createElement('span');
        fallback.className = 'catalogue-art';
        fallback.textContent = '▣';
        fallback.setAttribute('aria-hidden', 'true');
        if (item.poster) {
          const poster = document.createElement('img');
          poster.alt = '';
          poster.loading = 'lazy';
          poster.onerror = () => poster.replaceWith(fallback);
          poster.src = 'https://image.tmdb.org/t/p/w342' + item.poster;
          card.append(poster);
        } else card.append(fallback);
        const title = document.createElement('strong');
        title.textContent = item.title;
        card.append(title);
        if (item.subtitle) {
          const subtitle = document.createElement('small');
          subtitle.textContent = item.subtitle;
          card.append(subtitle);
        }
        card.onclick = mediaSources.get(item.id);
        grid.append(card);
      }
      more.hidden = matches.length <= limit;
    }
    filters.hidden = false;
    search.oninput = kind.onchange = () => { limit = 48; renderCatalogue(); };
    more.onclick = () => { limit += 48; renderCatalogue(); };
    $('heroTitle').textContent = 'Library night.';
    renderRecent();
    renderCatalogue();
  } catch (error) {
    message.textContent = error instanceof TypeError ? 'Could not reach the CineVault PC.' : error.message;
  }
})();
