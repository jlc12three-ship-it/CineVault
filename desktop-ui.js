const desktopThemes = new Map([
  ['dark', 'Dark'],
  ['light', 'Light'],
  ['midnight-blue', 'Midnight Blue'],
  ['forest', 'Forest'],
  ['burgundy', 'Burgundy']
]);

function desktopThemeOptions() {
  const current = localStorage.getItem('cvTheme');
  return Array.from(desktopThemes, ([value, label]) =>
    `<option value="${value}"${value === current ? ' selected' : ''}>${label}</option>`
  ).join('');
}

function applyDesktopTheme(theme) {
  if (!desktopThemes.has(theme)) theme = 'dark';
  document.body.classList.toggle('light', theme === 'light');
  if (theme === 'dark' || theme === 'light') {
    delete document.body.dataset.theme;
  } else {
    document.body.dataset.theme = theme;
  }
  localStorage.setItem('cvTheme', theme);
}

function showDesktopUpdate({ phase, current, version, percent, detail, size, canConnect, fullInstall }) {
  if (phase === 'available' && !$('updateDialog').open) $('updateDialog').showModal();
  const messages = {
    checking: 'Checking for a new version…',
    available: (fullInstall ? `CineVault ${version} needs the full Windows installer.` :
      `CineVault ${version} is available. You’re running ${current}.`) +
      (size ? ' Download size: ' + (size / 1048576).toFixed(1) + ' MB.' : ''),
    connect: detail || 'Connect GitHub once to receive CineVault updates.',
    full: `CineVault ${version} needs a new Windows installer. Open GitHub Releases to get it.`,
    installing: 'Installing the update and restarting CineVault…',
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
    available: [fullInstall ? 'Download installer' : 'Download update', window.desktop.downloadUpdate],
    ready: [fullInstall ? 'Open installer' : 'Restart and install', window.desktop.installUpdate],
    current: ['Check again', window.desktop.checkUpdate],
    error: ['Try again', window.desktop.checkUpdate]
  };
  const action = actions[phase];
  $('updateMessage').textContent = messages[phase];
  $('updateConnect').hidden = phase !== 'connect' && !canConnect;
  $('updateToken').value = '';
  $('updateReleaseLink').hidden = phase !== 'full';
  const changelog = $('updateChangelog');
  const release = phase === 'current' ? current : version;
  changelog.hidden = !['available', 'ready', 'full', 'current'].includes(phase) || !/^\d+\.\d+\.\d+$/.test(release || '');
  if (!changelog.hidden) changelog.href = 'https://github.com/jlc12three-ship-it/CineVault/releases/tag/v' + release;
  $('updateProgress').hidden = phase !== 'downloading';
  $('updateProgress').value = percent || 0;
  $('updateAction').hidden = !action;
  $('updateAction').textContent = action?.[0] || '';
  $('updateAction').onclick = action?.[1] || null;
  $('updateClose').textContent = phase === 'available' || phase === 'ready' ? 'Later' : 'Close';
}

async function startDesktop() {
  const desktop = window.desktop;
  document.documentElement.classList.add('desktop-shell');
  $('cvTitlebar').hidden = false;
  document.querySelectorAll('[data-window]').forEach(button => button.onclick = () => desktop.windowControl(button.dataset.window));

  let desktopReady = false;
  let pendingUpdate;
  desktop.onUpdate(status => {
    if (desktopReady) showDesktopUpdate(status);
    else pendingUpdate = status;
  });
  if (typeof setTimeout === 'function') setTimeout(() => desktop.checkUpdate(), 3000);
  $('updateClose').onclick = () => $('updateDialog').close();
  $('updateConnect').onsubmit = event => {
    event.preventDefault();
    const key = $('updateToken').value;
    $('updateToken').value = '';
    desktop.connectUpdate(key);
  };
  applyDesktopTheme(localStorage.getItem('cvTheme') || 'dark');
  try {
    const profileChoice = initializeDesktopProfiles();
    async function loadCatalogue() {
      if (typeof recoverDriveMoveState === 'function') await recoverDriveMoveState();
      return dbGet('films');
    }
    const [library, cached] = await Promise.all([desktop.library(), loadCatalogue()]);
    $('appVersion').textContent = 'Desktop ' + library.version;
    let folder = library.folder;
    if (folder) localStorage.setItem('cvNativeRoot', folder);
    if (Array.isArray(library.roots)) localStorage.setItem('cvLibraryRoots', JSON.stringify(library.roots));
    if (Array.isArray(cached)) films.splice(0, films.length, ...cached);
    if (desktop.rebuildSearchIndex) invalidateSearchIndex();
    if (desktop.startMobileStreaming && localStorage.getItem('cvMobileAutoStart') !== 'off') {
      void changeMobileStreaming('auto');
    }
    await profileChoice;
    if (typeof desktopViewing !== 'undefined') void desktopViewing?.updateCatalogue();
    render();

    const dialog = $('firstRun');
    const theme = $('setupTheme');
    const scan = $('setupScan');
    const skip = $('setupSkip');
    const choose = $('setupChoose');
    const feedback = $('setupStatus');
    theme.innerHTML = desktopThemeOptions();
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
        feedback.textContent = 'Reading local runtimes and film tags…';
        const found = await desktop.scan(folder, films);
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
      dialog.showModal();
    } else if (folder || library.roots?.length) {
      void scanDesktopLibrary(true);
    }
    desktopReady = true;
    if (pendingUpdate) showDesktopUpdate(pendingUpdate);
  } catch (error) {
    notify('CineVault setup could not load. ' + error.message);
  }
}
