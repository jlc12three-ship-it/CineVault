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
  const form = document.getElementById('connect');
  const address = document.getElementById('address');
  const open = document.getElementById('open');
  const status = document.getElementById('status');

  try {
    const saved = localStorage.getItem(storageKey) || '';
    if (tvAddress(saved)) address.value = saved;
  } catch (_error) {
    // The TV can still connect even if local storage is unavailable.
  }
  (address.value ? open : address).focus();

  address.addEventListener('input', function () {
    status.textContent = '';
    address.removeAttribute('aria-invalid');
  });

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    const destination = tvAddress(address.value);
    if (!destination) {
      status.textContent = 'Enter your PC’s local address, for example 192.168.1.15.';
      address.setAttribute('aria-invalid', 'true');
      address.focus();
      return;
    }

    try { localStorage.setItem(storageKey, new URL(destination).hostname); } catch (_error) {}
    status.textContent = 'Opening CineVault…';
    window.location.href = destination;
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
    if ((event.key === 'ArrowUp' || event.key === 'Up' || code === 38) && active === open) {
      event.preventDefault();
      address.focus();
    } else if ((event.key === 'ArrowDown' || event.key === 'Down' || code === 40) && active === address) {
      event.preventDefault();
      open.focus();
    } else if ((event.key === 'Enter' || event.key === 'OK' || code === 13) && active === open) {
      event.preventDefault();
      if (!event.repeat) open.click();
    } else if (event.key === 'BrowserBack' || code === 461) {
      event.preventDefault();
      if (!event.repeat) window.close();
    }
  });
})();
