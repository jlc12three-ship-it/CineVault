function applyDesktopTheme(theme) {
  document.body.classList.toggle('light', theme === 'light');
  localStorage.setItem('cvTheme', theme);
}

function showDesktopUpdate({ phase, current, version, percent, detail }) {
  const messages = {
    checking: 'Checking for a new version…',
    available: `CineVault ${version} is available. You’re running ${current}.`,
    current: `CineVault ${current} is up to date.`,
    downloading: `Downloading CineVault ${version} · ${Math.floor(percent || 0)}%`,
    ready: `CineVault ${version} is ready to install.`,
    error: detail
  };
  if (phase === 'open') {
    if (!$('updateDialog').open) $('updateDialog').showModal();
    window.desktop.checkUpdate();
    return;
  }
  const actions = {
    available: ['Download update', window.desktop.downloadUpdate],
    ready: ['Restart and install', window.desktop.installUpdate],
    current: ['Check again', window.desktop.checkUpdate],
    error: ['Try again', window.desktop.checkUpdate]
  };
  const action = actions[phase];
  $('updateMessage').textContent = messages[phase];
  $('updateProgress').hidden = phase !== 'downloading';
  $('updateProgress').value = percent || 0;
  $('updateAction').hidden = !action;
  $('updateAction').textContent = action?.[0] || '';
  $('updateAction').onclick = action?.[1] || null;
  $('updateClose').textContent = phase === 'available' || phase === 'ready' ? 'Later' : 'Close';
}

async function startDesktop() {
  const desktop = window.desktop;
  desktop.onUpdate(showDesktopUpdate);
  $('updateClose').onclick = () => $('updateDialog').close();
  applyDesktopTheme(localStorage.getItem('cvTheme') || 'dark');
  try {
    const library = await desktop.library();
    $('appVersion').textContent = 'Desktop ' + library.version;
    token ||= library.tmdbCredential || '';
    let folder = library.folder;
    if (folder) localStorage.setItem('cvNativeRoot', folder);
    const cached = await dbGet('films');
    if (Array.isArray(cached)) films.splice(0, films.length, ...cached);
    render();

    const dialog = $('firstRun');
    const theme = $('setupTheme');
    const scan = $('setupScan');
    const skip = $('setupSkip');
    const choose = $('setupChoose');
    const feedback = $('setupStatus');
    theme.value = localStorage.getItem('cvTheme');
    theme.onchange = () => applyDesktopTheme(theme.value);
    function selectFolder() {
      if (folder) $('setupFolder').textContent = folder;
      scan.disabled = !folder;
    }
    selectFolder();
    choose.onclick = async () => {
      try {
        const selected = await desktop.choose();
        if (!selected) return;
        folder = selected;
        localStorage.setItem('cvNativeRoot', folder);
        feedback.textContent = '';
        selectFolder();
      } catch (error) {
        feedback.textContent = error.message;
      }
    };
    function finish() {
      localStorage.setItem('cvDesktopSetup', 'done');
      dialog.close();
    }
    skip.onclick = finish;
    dialog.addEventListener('cancel', event => event.preventDefault());
    $('setupForm').onsubmit = async event => {
      event.preventDefault();
      if (!folder || scan.disabled) return;
      scan.disabled = skip.disabled = choose.disabled = true;
      feedback.textContent = 'Scanning for films…';
      try {
        const found = await desktop.scan(folder);
        if (!found.length) {
          feedback.textContent = 'No supported films found. Choose another folder or set up later.';
          return;
        }
        await dbPut('films', found);
        films.splice(0, films.length, ...found);
        finish();
        go('Home');
        if (token) void scanMeta();
        else notify('Library scanned. TMDB artwork becomes available once a metadata key is configured.');
      } catch (error) {
        feedback.textContent = error.message;
      } finally {
        scan.disabled = skip.disabled = choose.disabled = false;
      }
    };

    if (!localStorage.getItem('cvDesktopSetup')) {
      if (folder && cached?.length) {
        localStorage.setItem('cvDesktopSetup', 'done');
        if (token) void scanMeta();
      } else {
        dialog.showModal();
      }
    }
  } catch (error) {
    notify('CineVault setup could not load. ' + error.message);
  }
}
