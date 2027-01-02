const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { deviceId, proofFor, secretPattern, noncePattern } = require('./tv-reconnect');

function createTvPairings(directory, pcId, browserSession) {
  const file = directory && path.join(directory, 'tv-pairings.json');
  const scope = createHash('sha256').update(browserSession).digest('hex');
  const saved = new Map();
  const tickets = new Map();
  let ready;
  let writing = Promise.resolve();

  function load() {
    ready ??= (async () => {
      if (!file) return;
      const state = await fs.stat(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!state || state.size > 8192) return;
      const stateOnDisk = JSON.parse(await fs.readFile(file, 'utf8'));
      if (stateOnDisk?.scope !== scope || !Array.isArray(stateOnDisk.devices)) return;
      const records = stateOnDisk.devices;
      for (const secret of records.slice(-32)) {
        if (typeof secret === 'string' && secretPattern.test(secret)) saved.set(deviceId(secret), secret);
      }
    })();
    return ready;
  }

  function remember(secret) {
    const operation = writing.then(async () => {
      if (!file || !secretPattern.test(secret || '')) return false;
      await load();
      const id = deviceId(secret);
      if (saved.has(id)) return true;
      const next = [...saved.values(), secret].slice(-32);
      const temporary = file + '.' + randomUUID() + '.next';
      try {
        await fs.writeFile(temporary, JSON.stringify({ scope, devices: next }), { flag: 'wx', mode: 0o600 });
        await fs.rename(temporary, file);
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
      }
      if (saved.size === 32) saved.delete(saved.keys().next().value);
      saved.set(id, secret);
      return true;
    });
    writing = operation.catch(() => {});
    return operation;
  }

  async function challenge(device, nonce, peer) {
    if (!pcId || !(device === 'legacy' || noncePattern.test(device || '')) || !noncePattern.test(nonce || '')) return null;
    if (device !== 'legacy') await load();
    const secret = device === 'legacy' ? browserSession : saved.get(device);
    if (!secret) return null;
    const time = Date.now();
    let peerTickets = 0;
    for (const [ticket, record] of tickets) {
      if (record.expires <= time) tickets.delete(ticket);
      else if (record.peer === peer) peerTickets++;
    }
    if (tickets.size >= 128 || peerTickets >= 16) return null;
    const token = randomBytes(16).toString('hex');
    tickets.set(proofFor(secret, 'ticket', pcId, nonce, token), { peer, expires: time + 30000 });
    return { id: pcId, challenge: token, proof: proofFor(secret, 'server', pcId, nonce, token) };
  }

  function claim(ticket, peer) {
    if (!secretPattern.test(ticket || '')) return false;
    const record = tickets.get(ticket);
    if (!record || record.peer !== peer) return false;
    tickets.delete(ticket);
    return record.expires > Date.now();
  }

  return { remember, challenge, claim };
}

module.exports = { createTvPairings };
