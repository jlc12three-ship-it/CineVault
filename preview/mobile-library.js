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
      mediaSources.set(item.id, () => openMedia(item.id,
        [item.title, item.subtitle].filter(Boolean).join(' · '), '/stream/' + item.id));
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
