'use strict';

function tvAddress(value) {
  const address = /^(?:http:\/\/)?((?:\d{1,3}\.){3}\d{1,3})(?::47831)?(?:\/tv|\/)?$/i.exec(value.trim());
  if (!address) return '';
  const octets = address[1].split('.');
  if (octets.some(part => Number(part) > 255 || String(Number(part)) !== part)) return '';
  const [first, second] = octets.map(Number);
  const privateNetwork = first === 10 || (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31) || (first === 169 && second === 254);
  return privateNetwork ? 'http://' + address[1] + ':47831/tv?launcher=webos' : '';
}

(function setupLauncher() {
  const storageKey = 'cinevault-pc-address';
  const idKey = 'cinevault-pc-id';
  const secretKey = 'cinevault-pc-pairing';
  const returnKey = 'cinevault-back-to-pcs';
  const form = document.getElementById('connect');
  const address = document.getElementById('address');
  const open = document.getElementById('open');
  const status = document.getElementById('status');
  const pcs = document.getElementById('pcs');
  const find = document.getElementById('find');
  const manual = document.getElementById('manual');
  let savedId = '';
  let savedSecret = '';
  let returned = false;
  let searchId = 0;
  let nextSearch;
  let lastResults = [];
  let reconnectDelay = 4000;

  try {
    const saved = localStorage.getItem(storageKey) || '';
    if (tvAddress(saved)) address.value = saved;
    savedId = localStorage.getItem(idKey) || '';
    savedSecret = localStorage.getItem(secretKey) || '';
    returned = location.hash === '#cv-pcs' || (!location.hash && sessionStorage.getItem(returnKey) === '1');
    sessionStorage.removeItem(returnKey);
  } catch (_error) {
    // Discovery also works without saved preferences.
  }

  function connect(host, id, ticket, enroll) {
    const destination = tvAddress(host);
    if (!destination) return;
    clearTimeout(nextSearch);
    let secret = '';
    try {
      if (enroll && id && window.crypto) {
        const bytes = window.crypto.getRandomValues(new Uint8Array(32));
        secret = Array.from(bytes, byte => ('0' + byte.toString(16)).slice(-2)).join('');
      }
      localStorage.setItem(storageKey, new URL(destination).hostname);
      if (id) localStorage.setItem(idKey, id);
      else localStorage.removeItem(idKey);
      if (secret) localStorage.setItem(secretKey, secret);
      else if (id !== savedId) localStorage.removeItem(secretKey);
      sessionStorage.setItem(returnKey, '1');
    } catch (_error) {}
    address.value = new URL(destination).hostname;
    savedSecret = secret || (id === savedId ? savedSecret : '');
    savedId = id || '';
    // Both entries are local. Back opens the chooser, while network recovery
    // returns to the first entry so the launcher can rediscover the saved PC.
    history.replaceState(null, '', '#cv-reconnect');
    history.pushState(null, '', '#cv-pcs');
    status.textContent = 'Opening CineVault…';
    const managed = id ? '&pc=' + id : '';
    const credential = ticket ? '#tvTicket=' + ticket : secret ? '#tvPair=' + secret : '';
    window.location.href = destination + managed + credential;
  }

  function waitForPc() {
    status.textContent = 'Waiting for your CineVault PC to return…';
    nextSearch = setTimeout(function () { search(true); }, reconnectDelay);
    reconnectDelay = Math.min(15000, reconnectDelay * 2);
  }

  function reconnectPc(pc) {
    const attempt = searchId;
    status.textContent = 'Reconnecting to ' + pc.name + '…';
    let finished = false;
    const finish = function (ticket) {
      if (finished || attempt !== searchId) return;
      finished = true;
      clearTimeout(deadline);
      if (/^[a-f0-9]{64}$/.test(ticket || '')) connect(pc.address, pc.id, ticket);
      else waitForPc();
    };
    const deadline = setTimeout(function () { finish(null); }, 1800);
    try {
      window.webOS.service.request('luna://local.cinevault.tv.discovery', {
        method: 'reconnect',
        parameters: { address: pc.address, id: pc.id, secret: savedSecret },
        onSuccess: function (reply) { finish(reply.ticket); },
        onFailure: function () { finish(null); }
      });
    } catch (_error) {
      finish(null);
    }
  }

  function showResults(results, reconnect) {
    const valid = results.filter(pc => pc && typeof pc.address === 'string' && tvAddress(pc.address) &&
      /^[a-f0-9-]{36}$/.test(pc.id) && /^[A-Za-z0-9 ._-]{1,48}$/.test(pc.name));
    lastResults = valid;
    if (reconnect && savedId) {
      const remembered = valid.find(pc => pc.id === savedId);
      if (/^[a-f0-9]{64}$/.test(savedSecret)) {
        const candidate = remembered || (tvAddress(address.value) &&
          { address: address.value, id: savedId, name: 'your CineVault PC' });
        if (candidate) {
          reconnectPc(candidate);
          return;
        }
      } else if (remembered && remembered.address === address.value) {
        connect(remembered.address, savedId, null, true);
        return;
      }
    }
    pcs.textContent = '';
    for (const pc of valid) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = pc.name;
      button.addEventListener('click', function () { connect(pc.address, pc.id, null, true); });
      pcs.appendChild(button);
    }
    if (!valid.length && address.value) {
      const saved = document.createElement('button');
      saved.type = 'button';
      saved.textContent = 'Open saved PC';
      saved.addEventListener('click', function () { connect(address.value, savedId, null, true); });
      pcs.appendChild(saved);
    }
    if (reconnect && savedId) {
      waitForPc();
    } else {
      status.textContent = valid.length ? 'Choose your CineVault PC.' : 'No PCs found. Check that CineVault is running on your PC.';
    }
    if (form.hidden) (pcs.firstElementChild || find).focus();
  }

  function search(reconnect) {
    clearTimeout(nextSearch);
    const attempt = ++searchId;
    status.textContent = 'Finding CineVault PCs…';
    pcs.textContent = '';
    const finish = function (results) {
      if (attempt !== searchId) return;
      ++searchId;
      clearTimeout(deadline);
      showResults(results, reconnect && form.hidden);
    };
    const deadline = setTimeout(function () { finish([]); }, 2800);
    if (!window.webOS || !window.webOS.service) {
      finish([]);
      return;
    }
    try {
      window.webOS.service.request('luna://local.cinevault.tv.discovery', {
        method: 'find',
        parameters: { savedAddress: address.value },
        onSuccess: function (reply) { finish(Array.isArray(reply.servers) ? reply.servers : []); },
        onFailure: function () { finish([]); }
      });
    } catch (_error) {
      finish([]);
    }
  }

  find.addEventListener('click', function () { search(false); });
  manual.addEventListener('click', function () {
    clearTimeout(nextSearch);
    ++searchId;
    form.hidden = !form.hidden;
    manual.textContent = form.hidden ? 'Enter address' : 'Hide address';
    (form.hidden ? manual : address).focus();
  });
  window.addEventListener('pageshow', function (event) {
    if (event.persisted) {
      try { sessionStorage.removeItem(returnKey); } catch (_error) {}
      search(location.hash === '#cv-reconnect');
    }
  });
  address.addEventListener('input', function () {
    status.textContent = '';
    address.removeAttribute('aria-invalid');
  });
  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (tvAddress(address.value)) {
      const host = new URL(tvAddress(address.value)).hostname;
      const pc = lastResults.find(result => result.address === host);
      connect(host, pc && pc.id, null, true);
    }
    else {
      status.textContent = 'Enter the PC address shown in CineVault Settings.';
      address.setAttribute('aria-invalid', 'true');
      address.focus();
    }
  });

  let systemKeyboardVisible = false;
  document.addEventListener('keyboardStateChange', function (event) {
    systemKeyboardVisible = Boolean(event.detail && event.detail.visibility);
  });
  document.addEventListener('keydown', function (event) {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const code = event.keyCode || event.which;
    const active = document.activeElement;
    if (active === address && systemKeyboardVisible) return;
    const steps = Array.from(pcs.children).map(button => [button]);
    steps.push([find, manual]);
    if (!form.hidden) steps.push([address], [open]);
    const row = steps.findIndex(buttons => buttons.includes(active));
    const col = row < 0 ? 0 : steps[row].indexOf(active);
    let target;
    if (code === 38 || event.key === 'ArrowUp') target = steps[row - 1] && steps[row - 1][0];
    else if (code === 40 || event.key === 'ArrowDown') target = steps[row + 1] && steps[row + 1][0];
    else if (code === 37 || event.key === 'ArrowLeft') target = steps[row] && steps[row][col - 1];
    else if (code === 39 || event.key === 'ArrowRight') target = steps[row] && steps[row][col + 1];
    else if ((event.key === 'Enter' || event.key === 'OK' || code === 13) && active.tagName === 'BUTTON') {
      event.preventDefault();
      if (!event.repeat) active.click();
    } else if (event.key === 'BrowserBack' || code === 461) {
      event.preventDefault();
      if (!event.repeat) window.close();
    }
    if (target) {
      event.preventDefault();
      target.focus();
    }
  });

  find.focus();
  search(!returned);
})();
