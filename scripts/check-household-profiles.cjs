const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { mock } = require('node:test');
const { createHouseholdProfiles } = require('../household-profiles');
const { createLibraryState } = require('../mobile-library-state');
const { createMobileStreaming, mobileMediaId } = require('../mobile-streaming');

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
    assert.equal((await (await profiles.state()).snapshot()).progress[familyId].value.position, 133);
    const [personal, children] = await Promise.all([profiles.save({ name: 'Josh' }), profiles.save({ name: 'Kids', kids: true })]);
    const personalId = personal.profiles.find(profile => profile.name === 'Josh').id;
    const kidsId = children.profiles.find(profile => profile.name === 'Kids').id;
    assert.deepEqual((await createHouseholdProfiles(root).list()).profiles.map(profile => profile.name), ['Default', 'Josh', 'Kids']);
    assert.deepEqual((await (await profiles.state(personalId)).snapshot()).progress, {});
    await assert.rejects(profiles.state('../other/profile'), { status: 404 });
    await assert.rejects(profiles.save({ name: 'josh' }), { status: 400 });
    await profiles.save({ id: 'default', name: 'Main', kids: true });
    assert.equal((await profiles.get()).kids, false);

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
    assert.match(await tv.text(), /cinevault-version/);
    const paired = await get('/connect', { method: 'POST', headers: { 'X-CineVault-Key': pairingKey } });
    const cookie = paired.headers.get('set-cookie').split(';')[0];
    function pairedGet(route, profileId) {
      return get(route, { headers: { Cookie: cookie, ...(profileId ? { 'X-CineVault-Profile': profileId } : {}) } });
    }
    const roster = await (await pairedGet('/profiles')).json();
    assert.equal(roster.defaultId, 'default');
    assert.deepEqual(roster.profiles.map(profile => profile.name), ['Main', 'Josh', 'Kids']);
    assert.equal((await get('/profiles', { method: 'POST', headers: { Cookie: cookie } })).status, 405);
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
    const [personalAfter, kidsAfter] = await Promise.all([
      change(personalId, [list(grownupId), { ...progress, value: { position: 220, duration: 3200 } }]),
      change(kidsId, [list(familyId), list(grownupId)])
    ]);
    assert.equal(personalAfter.progress[familyId].value.position, 220);
    assert.equal(personalAfter.list[grownupId].value, true);
    assert.deepEqual(kidsAfter.progress, {});
    assert.deepEqual(Object.keys(kidsAfter.list), [familyId]);
    const main = await (await pairedGet('/library-state')).json();
    assert.equal(main.progress[familyId].value.position, 133);
    assert.deepEqual(main.list, {});
    const restarted = createHouseholdProfiles(root);
    assert.deepEqual(await (await restarted.state(personalId)).snapshot(), personalAfter);
    assert.deepEqual(await (await restarted.state(kidsId)).snapshot(), kidsAfter);
    console.log('Profile checks passed for legacy history, isolated writes, Kids browsing, pairing and restart.');
  } finally {
    await server?.stop();
    mock.restoreAll();
    await fs.rm(root, { recursive: true, force: true });
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
