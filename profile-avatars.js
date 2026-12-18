(function exposeProfileAvatars(root) {
  const rows = [
    { top: '6.67%', creatures: ['Moon Bunny', 'Moss Fox', 'Cloud Capybara', 'Button Bat', 'Ember Gecko'] },
    { top: '35.52%', creatures: ['Pocket Yeti', 'Honey Sloth', 'Bubble Axolotl', 'Sleepy Kraken', 'Gummy Snail'] },
    { top: '63.75%', creatures: ['Mushroom Moth', 'Lantern Owl', 'Reef Goblin', 'Puddle Dragon', 'Dumpling Toad'] },
    { top: '92.71%', creatures: ['Jelly Cyclops', 'Teacup Mimic', 'Space Mantis', 'Starfish Gremlin', 'Cosmic Tardigrade'] }
  ];
  const choices = [];
  const byId = new Map();
  for (const { top, creatures } of rows) {
    creatures.forEach((name, column) => {
      const id = name.toLowerCase().replace(/ /g, '-');
      choices.push(Object.freeze({ id, name }));
      byId.set(id, { name, position: `${column * 25}% ${top}` });
    });
  }
  Object.freeze(choices);

  function render(document, id, name) {
    const avatar = document.createElement('span');
    avatar.className = 'cv-avatar';
    avatar.setAttribute('role', 'img');
    const creature = byId.get(id);
    if (creature) {
      avatar.classList.add('cv-avatar-creature');
      avatar.style.setProperty('--cv-avatar-position', creature.position);
      avatar.setAttribute('aria-label', `${creature.name} avatar`);
    } else {
      const label = typeof name === 'string' && name.trim() ? name.trim() : '';
      avatar.textContent = Array.from(label || '?')[0].toLocaleUpperCase();
      avatar.setAttribute('aria-label', label ? `${label} avatar` : 'Profile avatar');
    }
    return avatar;
  }

  function mountChoices(document, container, activeId, onSelect) {
    const grid = document.createElement('div');
    grid.className = 'cv-avatar-grid';
    const buttons = new Map();
    for (const { id, name } of choices) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'cv-avatar-choice';
      button.dataset.avatarId = id;
      button.setAttribute('aria-pressed', String(id === activeId));

      const avatar = render(document, id, name);
      avatar.setAttribute('aria-hidden', 'true');
      const caption = document.createElement('span');
      caption.textContent = name;
      button.append(avatar, caption);
      button.addEventListener('click', () => {
        buttons.get(activeId)?.setAttribute('aria-pressed', 'false');
        activeId = id;
        button.setAttribute('aria-pressed', 'true');
        onSelect(id);
      });
      buttons.set(id, button);
      grid.append(button);
    }
    container.replaceChildren(grid);
    return grid;
  }

  const api = Object.freeze({ choices, render, mountChoices, has: id => byId.has(id) });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CineVaultAvatars = api;
})(globalThis);
