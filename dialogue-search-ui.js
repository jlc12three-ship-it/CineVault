(function () {
  let nextField = 0;

  function make(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }

  function timecode(seconds) {
    const whole = Math.floor(seconds);
    const minutes = Math.floor(whole / 60);
    const hours = Math.floor(minutes / 60);
    const rest = String(whole % 60).padStart(2, '0');
    return hours ? `${hours}:${String(minutes % 60).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
  }

  window.createDialogueSearch = function createDialogueSearch({ mount, search, play, scopes = [], expanded = false }) {
    const panel = make('details');
    panel.className = 'dialogue-search';
    panel.open = expanded;
    const summary = make('summary', 'Find a line of dialogue');
    const form = make('form');
    const label = make('label', 'Words spoken in the video');
    const query = make('input');
    query.id = 'dialogue-words-' + ++nextField;
    label.htmlFor = query.id;
    query.type = 'search';
    query.required = true;
    query.maxLength = 160;
    query.autocomplete = 'off';
    const scope = make('select');
    scope.setAttribute('aria-label', 'Episodes to search');
    const submit = make('button', 'Search subtitles');
    const status = make('p');
    status.setAttribute('role', 'status');
    const results = make('ul');
    const hint = make('p', 'Searches available text subtitles, with English preferred.');
    form.append(label, scope, query, submit);
    panel.append(summary, form, hint, status, results);
    mount.replaceChildren(panel);
    let active;
    let currentScopes;

    function cancel() {
      active?.abort();
      active = undefined;
      submit.disabled = false;
    }

    function clearResults() {
      cancel();
      status.textContent = '';
      results.replaceChildren();
    }

    function setScopes(replacement) {
      clearResults();
      currentScopes = replacement;
      scope.replaceChildren(...replacement.map(({ label }, index) => new Option(label, String(index))));
      scope.hidden = replacement.length <= 1;
      panel.hidden = !replacement.length;
    }
    setScopes(scopes);
    scope.onchange = clearResults;
    panel.addEventListener('toggle', () => { if (!panel.open && active) clearResults(); });
    form.onsubmit = async event => {
      event.preventDefault();
      const phrase = query.value.trim();
      if (phrase.length < 2) return;
      const entries = currentScopes[Number(scope.value)]?.entries;
      if (!entries?.length) return;
      clearResults();
      const controller = new AbortController();
      active = controller;
      submit.disabled = true;
      status.textContent = 'Searching subtitles…';
      try {
        const result = await search(entries, phrase, controller.signal);
        if (active !== controller || controller.signal.aborted) return;
        const valid = result.matches.filter(match => entries.some(entry => entry.id === match.id) && Number.isFinite(match.time));
        const unavailable = result.unavailable ? ` ${result.unavailable} ${result.unavailable === 1 ? 'video had' : 'videos had'} no usable text subtitles.` : '';
        const truncated = result.limited && valid.length ? ' Showing the top matches.' : '';
        status.textContent = (valid.length ? `${valid.length} ${valid.length === 1 ? 'match' : 'matches'}.` : 'No dialogue matches in the selected videos.') + unavailable + truncated;
        for (const match of valid) {
          const entry = entries.find(entry => entry.id === match.id);
          const item = make('li');
          const jump = make('button', ['Play at ' + timecode(match.time), entry.label, match.language?.toUpperCase()].filter(Boolean).join(' · '));
          jump.type = 'button';
          jump.onclick = () => play(entry, match.time);
          item.append(jump, make('p', match.text));
          results.append(item);
        }
        if (document.activeElement === document.body || document.activeElement === submit) {
          submit.disabled = false;
          submit.focus({ preventScroll: true });
        }
      } catch (error) {
        if (active === controller) status.textContent = error.message || 'Could not read subtitles.';
      } finally {
        if (active === controller) cancel();
      }
    };
    return { cancel, setScopes, focus: () => query.focus() };
  };
})();
