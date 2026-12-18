const defaultViewer = Object.freeze({ id: 'default', name: 'Default', kids: false });
const viewerSelectionKey = 'cvDesktopViewer';
const viewerFilmPrefix = 'cv35:viewer:';
const viewerCollectionPrefix = 'cvCollections:viewer:';
const viewerLimit = 8;

function validViewerId(id) {
  return id === 'default' || typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
}

function readProfileStorage(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  return {};
}

function displayViewer(profile) {
  return validViewerId(profile?.id) && typeof profile.name === 'string' && profile.name.trim()
    ? { id: profile.id, name: profile.name, kids: profile.id !== defaultViewer.id && profile.kids === true }
    : null;
}

let activeViewer = (window.desktop?.profiles && displayViewer(readProfileStorage(viewerSelectionKey))) || defaultViewer;
let desktopViewers = [defaultViewer];
let desktopProfileStatus = '';

function viewerFilmKey(profileId) {
  return profileId === defaultViewer.id ? 'cv35' : viewerFilmPrefix + profileId;
}

function viewerCollectionKey(profileId) {
  return profileId === defaultViewer.id ? 'cvCollections' : viewerCollectionPrefix + profileId;
}

function viewerKidsModeKey() {
  return activeViewer.id === defaultViewer.id ? 'cvKidsMode' : 'cvKidsMode:viewer:' + activeViewer.id;
}

function viewerFilmState(profileId = activeViewer.id) {
  if (profileId === activeViewer.id) return saved;
  if (profileId === defaultViewer.id) return householdFilmDetails;
  return readProfileStorage(viewerFilmKey(profileId));
}

function viewerCollectionState(profileId = activeViewer.id) {
  return profileId === activeViewer.id ? custom : readProfileStorage(viewerCollectionKey(profileId));
}

function saveViewerFilmState(profileId = activeViewer.id, records = viewerFilmState(profileId)) {
  localStorage.setItem(viewerFilmKey(profileId), JSON.stringify(records));
  if (profileId === activeViewer.id) saved = records;
  if (profileId === defaultViewer.id) householdFilmDetails = records;
}

function saveViewerCollections() {
  localStorage.setItem(viewerCollectionKey(activeViewer.id), JSON.stringify(custom));
}

function desktopViewerIds() {
  const ids = new Set([defaultViewer.id, activeViewer.id, ...desktopViewers.map(viewer => viewer.id)]);
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    const prefix = [viewerFilmPrefix, viewerCollectionPrefix].find(prefix => key?.startsWith(prefix));
    if (!prefix) continue;
    const id = key.slice(prefix.length);
    if (validViewerId(id)) ids.add(id);
  }
  return ids;
}

function installDesktopViewers(snapshot) {
  if (snapshot?.defaultId !== defaultViewer.id || !Array.isArray(snapshot.profiles)) throw Error('Could not read household profiles.');
  const viewers = snapshot.profiles.map(displayViewer);
  if (viewers.some(viewer => !viewer) || !viewers.some(viewer => viewer.id === defaultViewer.id)) {
    throw Error('Could not read household profiles.');
  }
  desktopViewers = viewers;
  desktopProfileStatus = '';
  const latest = viewers.find(viewer => viewer.id === activeViewer.id);
  if (!latest) {
    desktopProfileStatus = 'This profile is unavailable. Choose another profile to continue.';
  } else {
    const kidsChanged = latest.kids !== activeViewer.kids;
    activeViewer = latest;
    rememberDesktopViewer();
    if (kidsChanged) applyViewerKidsMode();
  }
  refreshDesktopProfileButton();
}

function rememberDesktopViewer() {
  try { localStorage.setItem(viewerSelectionKey, JSON.stringify(activeViewer)); } catch {}
}

function applyViewerKidsMode() {
  kidsMode = activeViewer.kids || localStorage.getItem(viewerKidsModeKey()) === 'yes';
  document.body.classList.toggle('kids-vault', kidsMode);
}

function refreshDesktopProfileButton() {
  const button = $('desktopProfileButton');
  if (!button) return;
  button.querySelector('.viewerInitial').textContent = Array.from(activeViewer.name)[0].toLocaleUpperCase();
  button.querySelector('.viewerName').textContent = activeViewer.name;
  button.setAttribute('aria-label', 'Switch profile. Current profile ' + activeViewer.name);
}

async function initializeDesktopProfiles() {
  if (!window.desktop?.profiles) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'desktopProfileButton';
  button.setAttribute('aria-haspopup', 'dialog');
  button.title = 'Household profiles';
  button.innerHTML = '<span class="viewerInitial" aria-hidden="true"></span><span class="viewerName"></span>';
  const bar = $('cvTitlebar');
  bar.insertBefore(button, bar.querySelector('[data-window="minimize"]'));
  button.addEventListener('click', openDesktopProfilePicker);
  refreshDesktopProfileButton();
  try { installDesktopViewers(await window.desktop.profiles()); }
  catch { desktopProfileStatus = 'Could not load profiles. Try again from the profile menu.'; }
}

function switchDesktopViewer(viewer, dialog) {
  if (cinemaLaunchPending) {
    dialog.querySelector('[data-profile-status]').textContent = 'Wait for the player to open, then switch profiles.';
    return;
  }
  dialog.close();
  if (viewer.id === activeViewer.id) return;
  activeViewer = viewer;
  saved = viewer.id === defaultViewer.id ? householdFilmDetails : readProfileStorage(viewerFilmKey(viewer.id));
  custom = readProfileStorage(viewerCollectionKey(viewer.id));
  rememberDesktopViewer();
  applyViewerKidsMode();
  refreshDesktopProfileButton();
  selected = null;
  collectionSectionsOpen.clear();
  collectionSectionsOpen.add('favourites');
  $('tvSearch').value = '';
  navigateLibrary('Home');
  window.scrollTo(0, 0);
  void desktopViewing?.updateCatalogue();
}

function openDesktopProfilePicker() {
  let dialog = $('desktopProfilesDialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'desktopProfilesDialog';
    dialog.setAttribute('aria-labelledby', 'desktopProfilesHeading');
    document.body.append(dialog);
  }
  renderDesktopProfilePicker(dialog);
  dialog.showModal();
  dialog.querySelector('[aria-current="true"]')?.focus();
  if (desktopProfileStatus) {
    void window.desktop.profiles().then(snapshot => {
      installDesktopViewers(snapshot);
      if (dialog.open && dialog.querySelector('[data-profile-picker]')) renderDesktopProfilePicker(dialog);
    }).catch(() => {});
  }
}

function renderDesktopProfilePicker(dialog) {
  const canManage = !activeViewer.kids && Boolean(window.desktop.saveProfile);
  dialog.innerHTML = '<section data-profile-picker><div class="viewerHeading"><h2 id="desktopProfilesHeading">Household profiles</h2><button type="button" data-close>Close</button></div><div class="viewerList"></div><p class="muted" role="status" data-profile-status></p></section>';
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  dialog.querySelector('[data-profile-status]').textContent = desktopProfileStatus;
  const list = dialog.querySelector('.viewerList');
  for (const viewer of desktopViewers) {
    const row = document.createElement('div');
    row.className = 'viewerRow';
    const choose = document.createElement('button');
    choose.type = 'button';
    choose.className = 'viewerChoice';
    choose.textContent = viewer.name + (viewer.kids ? ' · Kids' : '');
    choose.setAttribute('aria-current', String(viewer.id === activeViewer.id));
    choose.onclick = () => switchDesktopViewer(viewer, dialog);
    row.append(choose);
    if (canManage) {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.textContent = 'Edit';
      edit.setAttribute('aria-label', 'Edit ' + viewer.name);
      edit.onclick = () => renderDesktopProfileForm(dialog, viewer);
      row.append(edit);
    }
    list.append(row);
  }
  if (canManage && desktopViewers.length < viewerLimit) {
    const create = document.createElement('button');
    create.type = 'button';
    create.className = 'primary';
    create.textContent = '+ Add profile';
    create.onclick = () => renderDesktopProfileForm(dialog);
    dialog.querySelector('[data-profile-picker]').append(create);
  }
}

function renderDesktopProfileForm(dialog, viewer) {
  dialog.innerHTML = `<form class="viewerForm"><div class="viewerHeading"><h2 id="desktopProfilesHeading">${viewer ? 'Edit profile' : 'Add a profile'}</h2><button type="button" data-back>Back</button></div><label>Profile name<input name="viewerName" maxlength="32" required autocomplete="off"></label><label data-kind><input type="checkbox" name="viewerKids"> Kids library</label><p class="muted" role="status" data-profile-status></p><button class="primary" type="submit">Save profile</button></form>`;
  const form = dialog.querySelector('form');
  const name = form.elements.viewerName;
  const kids = form.elements.viewerKids;
  const button = form.querySelector('[type="submit"]');
  name.value = viewer?.name || '';
  kids.checked = viewer?.kids === true;
  form.querySelector('[data-kind]').hidden = viewer?.id === defaultViewer.id;
  form.querySelector('[data-back]').onclick = () => renderDesktopProfilePicker(dialog);
  form.onsubmit = async event => {
    event.preventDefault();
    const label = name.value.trim();
    const status = form.querySelector('[data-profile-status]');
    if (!label) { status.textContent = 'Enter a profile name.'; return; }
    button.disabled = true;
    status.textContent = '';
    try {
      const wasKids = activeViewer.kids;
      installDesktopViewers(await window.desktop.saveProfile({ id: viewer?.id, name: label, kids: kids.checked }));
      if (wasKids !== activeViewer.kids) navigateLibrary('Home');
      if (dialog.open && form.isConnected) renderDesktopProfilePicker(dialog);
    } catch (error) {
      status.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
      button.disabled = false;
    }
  };
  name.focus();
}
