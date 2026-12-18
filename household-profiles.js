const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createLibraryState, LibraryStateError } = require('./mobile-library-state');

const defaultProfileId = 'default';
const defaultProfile = { id: defaultProfileId, name: 'Default', kids: false };
const profileIdPattern = /^(?:default|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
const limit = 8;

function profileName(input) {
  const name = typeof input === 'string' ? input.normalize('NFC').trim().replace(/\s+/gu, ' ') : '';
  if (!name || name.length > 32 || /[\u0000-\u001f\u007f]/u.test(name)) {
    throw new LibraryStateError('Enter a profile name with up to 32 characters.');
  }
  return name;
}

function createHouseholdProfiles(directory) {
  const manifest = path.join(directory, 'household-profiles.json');
  const stores = new Map();
  let profiles;
  let loading;
  let pending = Promise.resolve();

  async function read() {
    try {
      const data = JSON.parse(await fs.readFile(manifest, 'utf8'));
      if (data.version !== 1 || !Array.isArray(data.profiles) || data.profiles.length > limit ||
          data.profiles[0]?.id !== defaultProfileId || data.profiles[0]?.kids !== false ||
          new Set(data.profiles.map(profile => profile?.id)).size !== data.profiles.length ||
          data.profiles.some(profile => !profile || typeof profile.id !== 'string' || !profileIdPattern.test(profile.id) ||
            typeof profile.kids !== 'boolean' || profileName(profile.name) !== profile.name)) {
        throw Error('The CineVault profile list could not be read.');
      }
      profiles = data.profiles;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      profiles = [{ ...defaultProfile }];
    }
    return profiles;
  }

  function load() {
    if (profiles) return Promise.resolve(profiles);
    loading ??= read().finally(() => { loading = undefined; });
    return loading;
  }

  const project = entries => ({ defaultId: defaultProfileId, profiles: entries.map(({ id, name, kids }) => ({ id, name, kids })) });

  async function list() {
    await pending;
    return project(await load());
  }

  async function get(id = defaultProfileId) {
    if (typeof id !== 'string' || !profileIdPattern.test(id)) throw new LibraryStateError('Profile unavailable.', 404);
    await pending;
    const profile = (await load()).find(profile => profile.id === id);
    if (!profile) throw new LibraryStateError('Profile unavailable.', 404);
    const { name, kids } = profile;
    return { id, name, kids };
  }

  function save(draft) {
    const result = pending.then(async () => {
      const name = profileName(draft?.name);
      const entries = await load();
      const editing = draft.id !== undefined && draft.id !== null && draft.id !== '';
      const index = editing ? entries.findIndex(profile => profile.id === draft.id) : -1;
      if (editing && index < 0) throw new LibraryStateError('Profile unavailable.', 404);
      if (!editing && entries.length >= limit) throw new LibraryStateError('CineVault supports up to eight household profiles.');
      if (entries.some((profile, position) => position !== index && profile.name.toLowerCase() === name.toLowerCase())) {
        throw new LibraryStateError('Choose a different name for this profile.');
      }
      const id = editing ? entries[index].id : randomUUID();
      const kids = typeof draft.kids === 'boolean' ? draft.kids : entries[index]?.kids === true;
      const profile = { id, name, kids: id !== defaultProfileId && kids };
      const next = entries.slice();
      if (editing) next[index] = profile;
      else next.push(profile);
      const temporary = manifest + '.next';
      await fs.mkdir(directory, { recursive: true });
      try {
        await fs.writeFile(temporary, JSON.stringify({ version: 1, profiles: next }), { mode: 0o600 });
        await fs.rename(temporary, manifest);
      } catch (error) {
        await fs.rm(temporary, { force: true }).catch(() => {});
        throw error;
      }
      profiles = next;
      return project(next);
    });
    pending = result.catch(() => {});
    return result;
  }

  async function state(id) {
    const profile = await get(id);
    if (!stores.has(profile.id)) {
      const file = profile.id === defaultProfileId ? 'viewing-state.json' : `viewing-state-${profile.id}.json`;
      stores.set(profile.id, createLibraryState(path.join(directory, file)));
    }
    return stores.get(profile.id);
  }

  return { list, get, save, state };
}

module.exports = { createHouseholdProfiles, defaultProfile, defaultProfileId };
