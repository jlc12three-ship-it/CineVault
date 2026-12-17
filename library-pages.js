const collectionSectionsOpen = new Set(['favourites']);
const libraryCount = (value, singular) => value + ' ' + singular + (value === 1 ? '' : 's');

function libraryMovies() {
  return films.flatMap((f,i) => f.libraryKind !== 'misc' && !tvEpisode(f) && visibleInKidsMode(f) ? [{f,i}] : []);
}

function collectionGroups() {
  return [
    { key:'favourites', name:'Favourites', flag:'fav' },
    { key:'watched', name:'Watched', flag:'watched' },
    ...Object.keys(custom).map(name => ({ key:'custom:'+name, name, custom:true }))
  ];
}

function inCollection(group, entry) {
  return group.custom ? custom[group.name].includes(entry.f.path) : Boolean(state(entry.i)[group.flag]);
}

function toggleCollectionFilm(group, entry) {
  const included = inCollection(group, entry);
  if (group.custom) {
    const paths = custom[group.name];
    custom[group.name] = included ? paths.filter(path => path !== entry.f.path) : [...paths, entry.f.path];
    localStorage.setItem('cvCollections', JSON.stringify(custom));
    updateStateUI(entry.i);
  } else set(entry.i, group.flag, !included);
}

function collectionFilmRow({f,i}) {
  const title = titleOf(f);
  const year = md(f).release_date?.slice(0,4);
  const poster = image(art(f),'w92');
  return `<button type="button" class="collectionFilm" onclick="openFilm(${i})">${poster?`<img src="${poster}" alt="" loading="lazy" decoding="async">`:'<span class="collectionPosterBlank"></span>'}<span><strong>${esc(title)}</strong>${year?`<small>${esc(year)}</small>`:''}</span></button>`;
}

function renderCollections() {
  const target = $('content');
  const entries = libraryMovies().sort((a,b) => titleOf(a.f).localeCompare(titleOf(b.f)));
  const groups = collectionGroups();
  target.innerHTML = `<div class="libraryHeading"><h1>Collections</h1><button type="button" class="primary" id="newCollection">+ New collection</button></div>
    <div class="collectionGroups">${groups.map((group,index) => {
      const paths = group.custom ? new Set(custom[group.name]) : null;
      const members = entries.filter(entry => paths ? paths.has(entry.f.path) : inCollection(group,entry));
      return `<details data-collection="${index}" ${collectionSectionsOpen.has(group.key)?'open':''}>
        <summary><span>${esc(group.name)}</span><small>${libraryCount(members.length,'film')}</small></summary>
        <div class="collectionBody"><button type="button" data-add="${index}">+ Add or remove films</button>
        ${members.length?`<div class="collectionFilmList">${members.map(collectionFilmRow).join('')}</div>`:'<p class="muted">No films in this collection yet.</p>'}</div>
      </details>`;
    }).join('')}</div>`;
  $('newCollection').onclick = createLibraryCollection;
  for (const item of target.querySelectorAll('[data-collection]')) {
    const group = groups[Number(item.dataset.collection)];
    item.ontoggle = () => {
      if (!item.isConnected) return;
      if (item.open) collectionSectionsOpen.add(group.key);
      else collectionSectionsOpen.delete(group.key);
    };
  }
  for (const button of target.querySelectorAll('[data-add]')) button.onclick = () => openCollectionPicker(groups[Number(button.dataset.add)]);
}

function createLibraryCollection() {
  const dialog = $('appPrompt');
  dialog.innerHTML = `<form class="libraryPicker"><div class="libraryHeading"><h2>New collection</h2><button type="button" data-close aria-label="Close">×</button></div>
    <label>Collection name<input name="collectionName" maxlength="64" required type="text" placeholder="Christmas 2026"></label>
    <p role="status" data-message></p><button type="submit" class="primary">Create collection</button></form>`;
  const form = dialog.querySelector('form');
  form.querySelector('[data-close]').onclick = () => dialog.close();
  form.onsubmit = event => {
    event.preventDefault();
    const name = form.elements.collectionName.value.trim();
    if (!name || ['__proto__','prototype','constructor'].includes(name.toLowerCase()) || Object.keys(custom).some(existing => existing.toLowerCase() === name.toLowerCase())) {
      form.querySelector('[data-message]').textContent = name ? 'Choose a different collection name.' : 'Enter a collection name.';
      return;
    }
    Object.defineProperty(custom,name,{value:[],enumerable:true,writable:true,configurable:true});
    localStorage.setItem('cvCollections',JSON.stringify(custom));
    const group = { key:'custom:'+name, name, custom:true };
    collectionSectionsOpen.add(group.key);
    renderCollections();
    openCollectionPicker(group);
  };
  if (!dialog.open) dialog.showModal();
  form.elements.collectionName.focus();
}

function openCollectionPicker(group) {
  const dialog = $('appPrompt');
  const entries = libraryMovies().sort((a,b) => titleOf(a.f).localeCompare(titleOf(b.f)));
  const normalTitles = new Map();
  function normalized(title) {
    if (!normalTitles.has(title)) normalTitles.set(title,norm(title));
    return normalTitles.get(title);
  }
  dialog.innerHTML = `<section class="libraryPicker"><div class="libraryHeading"><h2>${esc(group.name)}</h2><button type="button" data-close aria-label="Close">×</button></div>
    <label>Find a film<input type="search" placeholder="Search your collection"></label><div class="pickerResults"></div></section>`;
  const picker = dialog.firstElementChild, input = picker.querySelector('input'), results = picker.querySelector('.pickerResults');
  picker.querySelector('[data-close]').onclick = () => dialog.close();
  function showResults() {
    const query = norm(input.value);
    const matches = [];
    for (const entry of entries) {
      const {f} = entry;
      if (query && !normalized(titleOf(f)).includes(query) && !normalized(f.title).includes(query)) continue;
      matches.push(entry);
      if (matches.length === 60) break;
    }
    results.innerHTML = matches.map(entry => {
      const included = inCollection(group,entry), poster = image(art(entry.f),'w92');
      return `<button type="button" class="pickerFilm" data-film-index="${entry.i}" aria-pressed="${included}">
        ${poster?`<img src="${poster}" alt="" loading="lazy">`:'<span class="collectionPosterBlank"></span>'}<span>${esc(titleOf(entry.f))}</span><b>${included?'✓ Added':'+ Add'}</b></button>`;
    }).join('') || '<p class="muted">No matching films.</p>';
  }
  input.oninput = showResults;
  results.onclick = event => {
    const button = event.target.closest('button[data-film-index]');
    if (!button) return;
    const entry = entries.find(item => item.i === Number(button.dataset.filmIndex));
    if (!entry || films[entry.i] !== entry.f) return;
    toggleCollectionFilm(group,entry);
    const included = inCollection(group,entry);
    button.setAttribute('aria-pressed',String(included));
    button.querySelector('b').textContent = included ? '✓ Added' : '+ Add';
    renderCollections();
  };
  showResults();
  if (!dialog.open) dialog.showModal();
  input.focus();
}

function countLibraryValues(entries, values) {
  const counts = new Map();
  for (const entry of entries) {
    for (const value of new Set(values(entry).filter(Boolean))) counts.set(value,(counts.get(value)||0)+1);
  }
  return [...counts].sort((a,b) => b[1]-a[1] || a[0].localeCompare(b[0]));
}

function libraryRuntime(film) {
  return [film.localEvidence?.runtime,md(film).runtime].find(value => Number.isFinite(value) && value > 0) || 0;
}

function libraryTime(minutes) {
  const rounded = Math.round(minutes);
  return rounded >= 60 ? Math.floor(rounded/60)+'h '+rounded%60+'m' : rounded+' min';
}

function libraryMetric(label,value,detail='') {
  return `<div class="libraryMetric"><span>${esc(label)}</span><strong>${esc(value)}</strong>${detail?`<small>${esc(detail)}</small>`:''}</div>`;
}

function libraryBars(title,values,maxRows=6,empty='No metadata yet.') {
  const rows = values.slice(0,maxRows), largest = Math.max(1,...rows.map(([,value]) => value));
  return `<section class="libraryChart"><h2>${esc(title)}</h2>${rows.length?`<ul>${rows.map(([label,value]) => `<li><div><span>${esc(label)}</span><b>${value}</b></div><span class="libraryBar" aria-hidden="true" style="--amount:${value/largest*100}%"></span></li>`).join('')}</ul>`:`<p class="muted">${esc(empty)}</p>`}</section>`;
}

function viewingMonths(entries,genre='') {
  const now = new Date();
  const dates = Array.from({length:12},(_,index) => new Date(now.getFullYear(),now.getMonth()-11+index,1));
  const key = date => date.getFullYear()+'-'+date.getMonth();
  const counts = new Map(dates.map(date => [key(date),0]));
  for (const {f,i} of entries) {
    const watchedAt = state(i).watchedAt;
    if (!Number.isFinite(watchedAt) || (genre && !genresOf(f).includes(genre))) continue;
    const month = key(new Date(watchedAt));
    if (counts.has(month)) counts.set(month,counts.get(month)+1);
  }
  return dates.map(date => [date.toLocaleDateString(undefined,{month:'short'}),counts.get(key(date))]);
}

function viewingGraph(entries,genre) {
  const months = viewingMonths(entries,genre);
  const max = Math.max(1,...months.map(([,count]) => count));
  return `<div class="viewingGraph">${months.map(([month,count]) => `<div title="${esc(month)} · ${libraryCount(count,'film')}"><span aria-hidden="true"><i style="--amount:${count/max*100}%"></i></span><small>${esc(month)}</small><b>${count}</b></div>`).join('')}</div>`;
}

async function loadLibraryPalette(paths,output) {
  if (!window.desktop?.posterColours || !paths.length) {
    output.textContent = paths.length ? 'Poster analysis is available in the desktop app.' : 'Add film poster artwork to see a palette.';
    return;
  }
  try {
    const colours = await window.desktop.posterColours(paths);
    if (!output.isConnected) return;
    if (!colours.length) throw Error('No poster samples available.');
    const average = [0,1,2].map(channel => Math.round(colours.reduce((sum,colour) => sum+colour[channel],0)/colours.length));
    const hex = '#'+average.map(value => value.toString(16).padStart(2,'0')).join('').toUpperCase();
    output.innerHTML = `<div class="posterPalette" aria-label="Average poster colour ${hex}"><div style="--swatch:${hex}"></div><strong>${hex}</strong><small>${libraryCount(colours.length,'poster')} sampled</small></div>`;
  } catch {
    if (output.isConnected) output.textContent = 'Poster artwork could not be sampled.';
  }
}

function renderLibraryInsights(entries) {
  const runtimes = entries.map(({f}) => libraryRuntime(f)).filter(Boolean);
  const total = runtimes.reduce((sum,runtime) => sum+runtime,0);
  const genres = countLibraryValues(entries,({f}) => genresOf(f));
  const countries = countLibraryValues(entries,({f}) => (md(f).production_countries||[]).map(country => country.name || country.iso_3166_1));
  const decades = countLibraryValues(entries,({f}) => {
    const year = Number(md(f).release_date?.slice(0,4));
    return year ? [Math.floor(year/10)*10+'s'] : [];
  });
  const directors = countLibraryValues(entries,({f}) => (md(f).credits?.crew||[]).filter(person => person.job==='Director').map(person => person.name));
  const actors = countLibraryValues(entries,({f}) => (md(f).credits?.cast||[]).map(person => person.name));
  const languageNames = new Intl.DisplayNames(undefined,{type:'language'});
  const languages = countLibraryValues(entries,({f}) => {
    const code = md(f).original_language;
    if (!code) return [];
    try { return [languageNames.of(code) || code]; } catch { return [code]; }
  });
  const genrePairs = countLibraryValues(entries,({f}) => {
    const names = [...new Set(genresOf(f))].sort();
    return names.flatMap((name,index) => names.slice(index+1).map(other => name+' + '+other));
  });
  const watchedEntries = entries.filter(({i}) => state(i).watched);
  const watchedGenres = countLibraryValues(watchedEntries,({f}) => genresOf(f));
  const watched = watchedEntries.length;
  const favourites = entries.filter(({i}) => state(i).fav).length;
  const matched = entries.filter(({f}) => md(f).id).length;
  const percent = entries.length ? Math.round(watched/entries.length*100) : 0;
  const shows = tvSeries();
  const episodeCount = shows.reduce((count,show) => count+show.episodes.length,0);
  const longest = entries.map(({f,i})=>({f,i,runtime:libraryRuntime(f)})).filter(item=>item.runtime>0)
    .sort((a,b)=>b.runtime-a.runtime).slice(0,6);
  $('content').innerHTML = `<div class="insightsPage"><div class="libraryHeading"><h1>Vault Insights</h1></div>
    <section class="insightsHero" aria-label="Library overview">
      <div><span class="insightsLead">Films in your vault</span><strong class="insightsCount">${entries.length.toLocaleString()}</strong>
      <p>${matched.toLocaleString()} metadata matches · ${favourites.toLocaleString()} favourites</p></div>
      <div class="watchRing" style="--watched:${percent}%" aria-label="${percent}% watched"><div><strong>${percent}%</strong><small>Watched</small></div></div>
      <div class="insightsHeroFacts">${libraryMetric('Films watched',watched.toLocaleString())}
      ${libraryMetric('TV series',shows.length.toLocaleString(),libraryCount(episodeCount,'episode'))}</div>
    </section>
    <div class="libraryMetrics">${libraryMetric('Total runtime',libraryTime(total),libraryCount(runtimes.length,'film')+' with runtime')}
    ${libraryMetric('Average film',runtimes.length?libraryTime(total/runtimes.length):'—')}
    ${libraryMetric('Countries represented',countries.length)}${libraryMetric('Genres represented',genres.length)}</div>
    <div class="libraryCharts">
      <section class="libraryChart viewingChart"><div class="libraryHeading"><h2>Viewing over time</h2><select id="viewingGenre" aria-label="Viewing activity genre"><option value="">All genres</option>${genres.map(([name]) => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}</select></div>
      <div id="viewingGraph">${viewingGraph(entries,'')}</div><p class="muted">Films with a recorded watched date. Older watched films may have no date.</p></section>
      <section class="libraryChart"><h2>Average poster colour</h2><div id="libraryPalette" role="status" class="muted">Sampling poster artwork…</div></section>
      ${libraryBars('Genres in your vault',genres)}${libraryBars('Genres you watch',watchedGenres,6,'Mark a film as watched to see its genres here.')}
      ${libraryBars('Production countries',countries)}${libraryBars('Films by release decade',decades)}
      ${libraryBars('Most common directors',directors)}${libraryBars('Most common cast',actors)}
      ${libraryBars('Original languages',languages)}${libraryBars('Most common genre pairings',genrePairs)}
      <section class="libraryChart"><h2>Longest films</h2><ul class="libraryRuntimeList">${longest.map(({f,i,runtime}) => `<li><button type="button" onclick="openFilm(${i})">${esc(titleOf(f))}</button><b>${libraryTime(runtime)}</b></li>`).join('')||'<li class="muted">No runtimes available.</li>'}</ul></section>
    </div></div>`;
  $('viewingGenre').onchange = event => { $('viewingGraph').innerHTML = viewingGraph(entries,event.target.value); };
  const posters = [...new Set(entries.map(({f}) => art(f)).filter(Boolean))];
  const samples = Array.from({length:Math.min(24,posters.length)},(_,index) => posters[Math.floor(index*posters.length/Math.min(24,posters.length))]);
  void loadLibraryPalette(samples,$('libraryPalette'));
}
