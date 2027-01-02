const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { mock } = require('node:test');
const { createHouseholdProfiles } = require('../household-profiles');
const { createLibraryState } = require('../mobile-library-state');
const { createMobileStreaming, mobileMediaId } = require('../mobile-streaming');
const avatars = require('../profile-avatars');

async function check() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cinevault-profiles-'));
  const pairingKey = 'c4'.repeat(24);
  const familyFile = path.join(root, 'A Family Film.mp4');
  const grownupFile = path.join(root, 'A Grownup Film.mp4');
  const familyId = mobileMediaId(pairingKey, familyFile);
  const grownupId = mobileMediaId(pairingKey, grownupFile);
  const legacy = createLibraryState(path.join(root, 'viewing-state.json'));
  const progress = { kind: 'progress', key: familyId, value: { position: 133, duration: 3200 }, baseRevision: 0 };
  await legacy.apply([progress]);
  const profiles = createHouseholdProfiles(root);
  let server;
  try {
    assert.equal(avatars.choices.length, 20);
    assert.deepEqual(avatars.collections.map(collection => collection.choices.length), [20, 20, 8, 8]);
    assert.equal(new Set(avatars.collections.flatMap(collection => collection.choices.map(({ id }) => id))).size, 56);
    assert.ok(avatars.has('moss-fox') && avatars.has('darth-toaster'));
    assert.equal((await (await profiles.state()).snapshot()).progress[familyId].value.position, 133);
    const [personal] = await Promise.all([
      profiles.save({ name: 'Josh', avatarId: 'bubble-axolotl' }),
      profiles.save({ id: 'kids', name: 'Kids', kids: false })
    ]);
    const personalId = personal.profiles.find(profile => profile.name === 'Josh').id;
    const kidsId = 'kids';
    assert.deepEqual((await createHouseholdProfiles(root).list()).profiles.map(profile => profile.name), ['Default', 'Kids', 'Josh']);
    assert.equal((await profiles.get(kidsId)).kids, true);
    assert.equal((await profiles.get(kidsId)).avatarId, 'moon-bunny');
    assert.equal((await profiles.get(personalId)).avatarId, 'bubble-axolotl');
    assert.deepEqual((await (await profiles.state(personalId)).snapshot()).progress, {});
    await assert.rejects(profiles.state('../other/profile'), { status: 404 });
    await assert.rejects(profiles.save({ name: 'josh' }), { status: 400 });
    await profiles.save({ id: 'default', name: 'Main', kids: true });
    assert.equal((await profiles.get()).kids, false);
    assert.equal((await profiles.get()).avatarId, 'moss-fox');

    const legacyRoot = path.join(root, 'legacy-household');
    await fs.mkdir(legacyRoot);
    const legacyKidsId = '12345678-1234-4123-8123-123456789abc';
    await fs.writeFile(path.join(legacyRoot, 'household-profiles.json'), JSON.stringify({ version: 1, profiles: [
      { id: 'default', name: 'Legacy', kids: false }, { id: legacyKidsId, name: 'Juniors', kids: true }
    ] }));
    const legacyProfiles = createHouseholdProfiles(legacyRoot);
    assert.deepEqual((await legacyProfiles.list()).profiles.map(({ id }) => id), ['default', legacyKidsId]);
    assert.equal((await legacyProfiles.get()).avatarId, 'moss-fox');
    await legacyProfiles.save({ id: legacyKidsId, name: 'Juniors', kids: false });
    assert.equal((await legacyProfiles.get('kids')).kids, true);

    mock.method(os, 'networkInterfaces', () => ({ lan: [{ family: 'IPv4', internal: false, address: '192.168.1.2' }] }));
    let searchProfile;
    server = createMobileStreaming(file => file, undefined, 'ffmpeg', {
      loadKey: () => pairingKey, profiles,
      search: (_query, profile) => { searchProfile = profile; return [grownupFile, familyFile]; }
    });
    await Promise.all([fs.writeFile(familyFile, 'family'), fs.writeFile(grownupFile, 'grownup')]);
    const { urls } = await server.start([
      { path: familyFile, title: 'A Family Film', kidsAllowed: true },
      { path: grownupFile, title: 'A Grownup Film' }
    ]);
    const origin = 'http://127.0.0.1:' + new URL(urls[0]).port;
    const get = (route, init) => fetch(origin + route, init);
    assert.equal((await get('/profiles')).status, 401);
    assert.equal((await get('/catalogue')).status, 401);
    const tv = await get('/tv?launcher=webos');
    assert.equal(tv.status, 200);
    assert.match(tv.headers.get('content-security-policy'), /style-src 'self' 'unsafe-inline'/);
    assert.match(await tv.text(), /cinevault-version.*profile-avatars\.css/);
    assert.equal((await get('/profile-avatars.js')).status, 200);
    const creatureImage = await get('/profile-creatures.webp');
    assert.equal(creatureImage.headers.get('content-type'), 'image/webp');
    assert.equal(Buffer.from(await creatureImage.arrayBuffer()).subarray(8, 12).toString(), 'WEBP');
    const spoofImage = await get('/profile-movie-spoofs.webp');
    assert.equal(spoofImage.headers.get('content-type'), 'image/webp');
    assert.equal(Buffer.from(await spoofImage.arrayBuffer()).subarray(8, 12).toString(), 'WEBP');
    const spoofHeaders = await get('/profile-movie-spoofs.webp', { method: 'HEAD' });
    assert.equal(spoofHeaders.headers.get('content-length'), spoofImage.headers.get('content-length'));
    const studioImage = await get('/profile-avatars.studio.webp');
    assert.equal(studioImage.status, 200);
    assert.equal(studioImage.headers.get('content-type'), 'image/webp');
    assert.equal(Buffer.from(await studioImage.arrayBuffer()).subarray(8, 12).toString(), 'WEBP');
    const paired = await get('/connect', { method: 'POST', headers: { 'X-CineVault-Key': pairingKey } });
    const cookie = paired.headers.get('set-cookie').split(';')[0];
    function pairedGet(route, profileId) {
      return get(route, { headers: { Cookie: cookie, ...(profileId ? { 'X-CineVault-Profile': profileId } : {}) } });
    }
    const roster = await (await pairedGet('/profiles')).json();
    assert.equal(roster.defaultId, 'default');
    assert.deepEqual(roster.profiles.map(profile => profile.name), ['Main', 'Kids', 'Josh']);
    assert.equal((await get('/profiles', { method: 'POST', headers: { Cookie: cookie } })).status, 405);
    const setAvatar = (body, extraHeaders = { Cookie: cookie }) => get('/profiles/avatar', {
      method: 'POST', headers: { ...extraHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.equal((await setAvatar({ id: kidsId, avatarId: 'mushroom-moth' }, {})).status, 401);
    assert.equal((await setAvatar({ id: kidsId, avatarId: '/tmp/photo.png' })).status, 400);
    assert.equal((await setAvatar({ id: kidsId, avatarId: 'a'.repeat(600) })).status, 413);
    const newRoster = await (await setAvatar({ id: kidsId, avatarId: 'mushroom-moth', name: 'Ignore me', kids: false })).json();
    assert.deepEqual(newRoster.profiles.find(({ id }) => id === kidsId), { id: kidsId, name: 'Kids', kids: true, avatarId: 'mushroom-moth' });
    const spoofRoster = await (await setAvatar({ id: personalId, avatarId: 'darth-toaster' })).json();
    assert.equal(spoofRoster.profiles.find(({ id }) => id === personalId).avatarId, 'darth-toaster');
    assert.equal(spoofRoster.profiles.find(({ id }) => id === kidsId).avatarId, 'mushroom-moth');
    await profiles.save({ id: personalId, name: 'Josh', avatarId: 'brass-bot' });
    const studioRoster = await (await setAvatar({ id: kidsId, avatarId: 'film-reel' })).json();
    assert.equal(studioRoster.profiles.find(({ id }) => id === personalId).avatarId, 'brass-bot');
    assert.equal(studioRoster.profiles.find(({ id }) => id === kidsId).avatarId, 'film-reel');
    assert.equal((await pairedGet('/catalogue', 'forged')).status, 404);
    assert.equal((await pairedGet('/catalogue?profile=default', kidsId)).status, 400);
    assert.deepEqual((await (await pairedGet('/catalogue', kidsId)).json()).map(item => item.id), [familyId]);
    assert.deepEqual((await (await pairedGet('/catalogue')).json()).map(item => item.id), [familyId, grownupId]);
    assert.deepEqual(await (await pairedGet('/search?q=film', kidsId)).json(), { ids: [familyId] });
    assert.equal(searchProfile.id, kidsId);
    assert.equal((await pairedGet(`/scene-search?ids=${grownupId}&q=dialogue`, kidsId)).status, 404);
    assert.equal((await pairedGet(`/stream/${grownupId}?profile=${kidsId}`)).status, 404);
    assert.equal(await (await pairedGet(`/stream/${familyId}?profile=${kidsId}`)).text(), 'family');

    const change = (profileId, changes) => get('/library-state', {
      method: 'POST', headers: { Cookie: cookie, 'X-CineVault-Profile': profileId, 'Content-Type': 'application/json' },
      body: JSON.stringify({ changes })
    }).then(response => response.json());
    const list = key => ({ kind: 'list', key, value: true, baseRevision: 0 });
    const watched = key => ({ kind: 'watched', key, value: true, baseRevision: 0 });
    const [personalAfter, kidsAfter] = await Promise.all([
      change(personalId, [list(grownupId), watched(grownupId), { ...progress, value: { position: 220, duration: 3200 } }]),
      change(kidsId, [list(familyId), list(grownupId), watched(familyId), watched(grownupId)])
    ]);
    assert.equal(personalAfter.progress[familyId].value.position, 220);
    assert.equal(personalAfter.list[grownupId].value, true);
    assert.equal(personalAfter.watched[grownupId].value, true);
    assert.deepEqual(Object.keys(kidsAfter.watched), [familyId]);
    assert.deepEqual(kidsAfter.progress, {});
    assert.deepEqual(Object.keys(kidsAfter.list), [familyId]);
    const main = await (await pairedGet('/library-state')).json();
    assert.equal(main.progress[familyId].value.position, 133);
    assert.deepEqual(main.list, {});
    assert.deepEqual(main.watched, {});
    const restarted = createHouseholdProfiles(root);
    assert.deepEqual(await (await restarted.state(personalId)).snapshot(), personalAfter);
    assert.deepEqual(await (await restarted.state(kidsId)).snapshot(), kidsAfter);
    assert.equal((await restarted.get(kidsId)).avatarId, 'film-reel');
    assert.equal((await restarted.get(personalId)).avatarId, 'brass-bot');
    console.log('Profile checks passed for legacy history, Kids mode, avatar collections, isolated viewing state and restart.');
  } finally {
    await server?.stop();
    mock.restoreAll();
    await fs.rm(root, { recursive: true, force: true });
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
