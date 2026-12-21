const defaultViewer = Object.freeze({ id: 'default', name: 'Default', kids: false, avatarId: null });
const viewerSelectionKey = 'cvDesktopViewer';
const viewerFilmPrefix = 'cv35:viewer:';
const viewerCollectionPrefix = 'cvCollections:viewer:';
const viewerLimit = 8;

function validViewerId(id) {
  return id === 'default' || id === 'kids' || typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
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
    ? {
      id: profile.id,
      name: profile.name,
      kids: profile.id === 'kids' || (profile.id !== defaultViewer.id && profile.kids === true),
      avatarId: typeof profile.avatarId === 'string' ? profile.avatarId : null
    }
    : null;
}

let activeViewer = (window.desktop?.profiles && displayViewer(readProfileStorage(viewerSelectionKey))) || defaultViewer;
let desktopViewers = [defaultViewer];
let desktopProfileStatus = '';
let desktopProfileRosterReady = false;
let finishDesktopProfileStart;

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
  desktopProfileRosterReady = true;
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
  button.querySelector('.viewerBadge').replaceChildren(desktopAvatar(activeViewer));
  button.querySelector('.viewerName').textContent = activeViewer.name;
  button.setAttribute('aria-label', 'Switch profile. Current profile ' + activeViewer.name);
}

function desktopAvatar(viewer) {
  const library = window.CineVaultAvatars;
  if (library) return library.render(document, viewer.avatarId, viewer.name);
  const initial = document.createElement('span');
  initial.className = 'viewerInitial';
  initial.setAttribute('aria-hidden', 'true');
  initial.textContent = Array.from(viewer.name.trim())[0]?.toLocaleUpperCase() || 'C';
  return initial;
}

async function initializeDesktopProfiles() {
  if (!window.desktop?.profiles) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'desktopProfileButton';
  button.setAttribute('aria-haspopup', 'dialog');
  button.title = 'Household profiles';
  button.innerHTML = '<span class="viewerBadge" aria-hidden="true"></span><span class="viewerName"></span>';
  const bar = $('cvTitlebar');
  bar.insertBefore(button, bar.querySelector('[data-window="minimize"]'));
  button.addEventListener('click', openDesktopProfilePicker);
  refreshDesktopProfileButton();
  const dialog = desktopProfilesDialog();
  dialog.dataset.launch = 'true';
  const chosen = new Promise(resolve => { finishDesktopProfileStart = resolve; });
  renderDesktopProfilePicker(dialog);
  dialog.showModal();
  void loadDesktopProfileChoices(dialog);
  return chosen;
}

function switchDesktopViewer(viewer, dialog) {
  if (cinemaLaunchPending) {
    dialog.querySelector('[data-profile-status]').textContent = 'Wait for the player to open, then switch profiles.';
    return;
  }
  const initialChoice = finishDesktopProfileStart;
  const changed = viewer.id !== activeViewer.id;
  activeViewer = viewer;
  desktopProfileStatus = '';
  if (changed) {
    saved = viewer.id === defaultViewer.id ? householdFilmDetails : readProfileStorage(viewerFilmKey(viewer.id));
    custom = readProfileStorage(viewerCollectionKey(viewer.id));
  }
  rememberDesktopViewer();
  applyViewerKidsMode();
  refreshDesktopProfileButton();
  if (initialChoice) {
    delete dialog.dataset.launch;
    finishDesktopProfileStart = undefined;
  }
  dialog.close();
  if (initialChoice) {
    initialChoice();
    return;
  }
  if (!changed) return;
  selected = null;
  collectionSectionsOpen.clear();
  collectionSectionsOpen.add('favourites');
  $('tvSearch').value = '';
  navigateLibrary('Home');
  window.scrollTo(0, 0);
  void desktopViewing?.updateCatalogue();
}

function desktopProfilesDialog() {
  let dialog = $('desktopProfilesDialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'desktopProfilesDialog';
    dialog.setAttribute('aria-labelledby', 'desktopProfilesHeading');
    document.body.append(dialog);
    dialog.addEventListener('cancel', event => {
      if (finishDesktopProfileStart) event.preventDefault();
    });
    dialog.addEventListener('keydown', moveDesktopProfileFocus);
  }
  return dialog;
}

function moveDesktopProfileFocus(event) {
  const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  const grid = event.target.closest('.viewerCards, .cv-avatar-picker');
  if (!direction || !grid || event.altKey || event.ctrlKey || event.metaKey) return;
  const rect = event.target.getBoundingClientRect();
  let best;
  let distance = Infinity;
  for (const button of grid.querySelectorAll('button:not(:disabled)')) {
    const box = button.getBoundingClientRect();
    const x = box.left + box.width / 2 - rect.left - rect.width / 2;
    const y = box.top + box.height / 2 - rect.top - rect.height / 2;
    const forward = x * direction[0] + y * direction[1];
    const sideways = Math.abs(x * direction[1] + y * direction[0]);
    const score = forward + sideways * 3;
    if (forward > 2 && score < distance) {
      best = button;
      distance = score;
    }
  }
  if (best) {
    event.preventDefault();
    best.focus();
  }
}

async function loadDesktopProfileChoices(dialog) {
  const previous = JSON.stringify(desktopViewers);
  const previousStatus = desktopProfileStatus;
  const ready = desktopProfileRosterReady;
  try {
    installDesktopViewers(await window.desktop.profiles());
  } catch {
    desktopProfileStatus = 'Could not load household profiles.';
  }
  if (!dialog.open || !dialog.querySelector('[data-profile-picker]')) return;
  if (ready && previous === JSON.stringify(desktopViewers) && previousStatus === desktopProfileStatus) return;
  const focused = document.activeElement;
  const target = renderDesktopProfilePicker(dialog, focused?.dataset.viewerId);
  if (ready && focused?.matches('[data-close],[data-manage-profiles]')) {
    const action = dialog.querySelector(focused.matches('[data-close]') ? '[data-close]' : '[data-manage-profiles]');
    if (action) { action.focus(); return; }
  }
  target?.focus();
}

function openDesktopProfilePicker() {
  const dialog = desktopProfilesDialog();
  if (dialog.open) return;
  const target = renderDesktopProfilePicker(dialog);
  dialog.showModal();
  target?.focus();
  void loadDesktopProfileChoices(dialog);
}

function canManageDesktopProfiles(dialog) {
  return Boolean(window.desktop.saveProfile && (dialog.dataset.launch || !activeViewer.kids));
}

function renderDesktopProfilePicker(dialog, focusId = activeViewer.id) {
  dialog.innerHTML = `<section class="viewerStage" data-profile-picker><div class="viewerStageTop"><span class="viewerBrand"><img src="build/logo.svg" alt="">CineVault</span><button type="button" data-close aria-label="${dialog.dataset.launch ? 'Close CineVault' : 'Close profile picker'}">×</button></div><div class="viewerStageBody"><h2 id="desktopProfilesHeading">Who’s watching?</h2><div class="viewerCards"></div><p class="viewerStatus" role="status" data-profile-status></p><div class="viewerStageActions"></div></div></section>`;
  const close = dialog.querySelector('[data-close]');
  close.onclick = () => dialog.dataset.launch ? window.desktop.windowControl('close') : dialog.close();
  const status = dialog.querySelector('[data-profile-status]');
  status.textContent = desktopProfileStatus || (desktopProfileRosterReady ? '' : 'Loading profiles…');
  const actions = dialog.querySelector('.viewerStageActions');
  if (!desktopProfileRosterReady) {
    if (desktopProfileStatus) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = 'Retry';
      retry.onclick = () => {
        retry.disabled = true;
        status.textContent = 'Loading profiles…';
        void loadDesktopProfileChoices(dialog);
      };
      actions.append(retry);
      return retry;
    }
    return null;
  }
  const cards = dialog.querySelector('.viewerCards');
  for (const [index, viewer] of desktopViewers.entries()) {
    const choose = document.createElement('button');
    choose.type = 'button';
    choose.className = 'viewerCard';
    choose.dataset.viewerId = viewer.id;
    choose.style.setProperty('--viewer-order', index);
    const name = document.createElement('span');
    name.className = 'viewerCardName';
    name.textContent = viewer.name;
    choose.append(desktopAvatar(viewer), name);
    if (viewer.kids) {
      const badge = document.createElement('span');
      badge.className = 'viewerCardKids';
      badge.textContent = 'Kids library';
      choose.append(badge);
    }
    choose.onclick = () => switchDesktopViewer(viewer, dialog);
    cards.append(choose);
  }
  if (canManageDesktopProfiles(dialog)) {
    const manage = document.createElement('button');
    manage.type = 'button';
    manage.dataset.manageProfiles = '';
    manage.textContent = 'Manage profiles';
    manage.onclick = () => renderDesktopProfileManager(dialog);
    actions.append(manage);
  }
  return Array.from(cards.children).find(card => card.dataset.viewerId === focusId) || cards.firstElementChild;
}

function renderDesktopProfileManager(dialog, focusId) {
  dialog.innerHTML = '<section class="viewerPanel"><div class="viewerHeading"><h2 id="desktopProfilesHeading">Manage profiles</h2><button type="button" data-back>Back</button></div><div class="viewerList"></div><div class="viewerPanelActions"></div></section>';
  const back = dialog.querySelector('[data-back]');
  back.onclick = () => renderDesktopProfilePicker(dialog)?.focus();
  const list = dialog.querySelector('.viewerList');
  let selectedButton;
  for (const viewer of desktopViewers) {
    const row = document.createElement('div');
    row.className = 'viewerRow';
    const label = document.createElement('span');
    label.className = 'viewerRowName';
    label.textContent = viewer.name + (viewer.kids ? ' · Kids library' : '');
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = 'Edit';
    edit.setAttribute('aria-label', 'Edit ' + viewer.name);
    edit.onclick = () => renderDesktopProfileForm(dialog, viewer);
    if (viewer.id === focusId) selectedButton = edit;
    row.append(desktopAvatar(viewer), label, edit);
    list.append(row);
  }
  if (desktopViewers.filter(viewer => viewer.id !== 'kids').length < viewerLimit) {
    const create = document.createElement('button');
    create.type = 'button';
    create.className = 'primary';
    create.textContent = 'Add profile';
    create.onclick = () => renderDesktopProfileForm(dialog);
    dialog.querySelector('.viewerPanelActions').append(create);
  }
  (selectedButton || back).focus();
}

function renderDesktopProfileForm(dialog, viewer) {
  dialog.innerHTML = `<form class="viewerPanel viewerForm"><div class="viewerHeading"><h2 id="desktopProfilesHeading">${viewer ? 'Edit profile' : 'Add a profile'}</h2><button type="button" data-back>Back</button></div><div class="viewerFormFields"><div class="viewerFormPortrait"></div><div><label>Profile name<input name="viewerName" maxlength="32" required autocomplete="off"></label><label data-kind><input type="checkbox" name="viewerKids"> Kids library</label></div></div><fieldset class="viewerAvatarField"><legend>Profile picture</legend><div class="viewerCreatureChoices"></div><button type="button" data-use-initials>Use initials</button></fieldset><p class="viewerStatus" role="status" data-profile-status></p><div class="viewerPanelActions"><button class="primary" type="submit">Save profile</button></div></form>`;
  const form = dialog.querySelector('form');
  const name = form.elements.viewerName;
  const kids = form.elements.viewerKids;
  const button = form.querySelector('[type="submit"]');
  const portraits = window.CineVaultAvatars;
  const avatarMount = form.querySelector('.viewerCreatureChoices');
  const avatarField = form.querySelector('.viewerAvatarField');
  const monogram = form.querySelector('[data-use-initials]');
  let avatarId = viewer?.avatarId ?? null;
  function updatePortrait() {
    form.querySelector('.viewerFormPortrait').replaceChildren(desktopAvatar({ avatarId, name: name.value || 'C' }));
    monogram.setAttribute('aria-pressed', String(avatarId === null));
  }
  function mountCreatures() {
    portraits?.mountChoices(document, avatarMount, avatarId, id => {
      avatarId = id;
      updatePortrait();
    });
  }
  name.value = viewer?.name || '';
  kids.checked = viewer?.kids === true;
  form.querySelector('[data-kind]').hidden = viewer?.id === defaultViewer.id || viewer?.id === 'kids';
  form.querySelector('[data-back]').onclick = () => renderDesktopProfileManager(dialog, viewer?.id);
  name.oninput = updatePortrait;
  monogram.onclick = () => {
    avatarId = null;
    mountCreatures();
    updatePortrait();
  };
  avatarField.hidden = !portraits;
  mountCreatures();
  updatePortrait();
  form.onsubmit = async event => {
    event.preventDefault();
    const label = name.value.trim();
    const status = form.querySelector('[data-profile-status]');
    if (!label) { status.textContent = 'Enter a profile name.'; return; }
    button.disabled = true;
    status.textContent = '';
    try {
      const wasKids = activeViewer.kids;
      installDesktopViewers(await window.desktop.saveProfile({ id: viewer?.id, name: label, kids: kids.checked, avatarId }));
      if (wasKids !== activeViewer.kids && !finishDesktopProfileStart) navigateLibrary('Home');
      if (dialog.open && form.isConnected) renderDesktopProfileManager(dialog, viewer?.id);
    } catch (error) {
      status.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
      button.disabled = false;
    }
  };
  name.focus();
}
