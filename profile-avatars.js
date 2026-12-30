(function exposeProfileAvatars(root) {
  const byId = new Map();
  function collection(id, name, rows, columns = [0, 25, 50, 75, 100], artworkClass) {
    const choices = rows.flatMap(({ top, portraits }) => portraits.map((name, column) => {
      const portraitId = name.toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-');
      byId.set(portraitId, { name, collection: id, position: `${columns[column]}% ${top}`, artworkClass });
      return Object.freeze({ id: portraitId, name });
    }));
    return Object.freeze({ id, name, choices: Object.freeze(choices) });
  }

  // Leave a narrow gutter around the 240 px square crops of this 1254 px atlas.
  const bargainCast = collection('bargain-cast', 'Bargain Cast', [
    { top: '0%', portraits: ['Coupon Jones', 'The Refundinator', 'Agent 0.07', 'Backorder Max', 'Bargain Boxer'] },
    { top: '31.07%', portraits: ['Darth Toaster', 'Lord Moldymort', 'Than-Oops', 'The Jokester', 'Count Snackula'] },
    { top: '61.93%', portraits: ['Pawfasa', 'The Grate White', 'Puss in Crocs', 'Pudding-Ton', 'Discount Donkey'] },
    { top: '92.5%', portraits: ['E.Tea', 'Shrimpzilla', 'Parkasaurus Rex', 'The Ring Goblin', 'Gremlin After Lunch'] }
  ], [0.53, 25.27, 50, 74.73, 99.47], 'cv-avatar-movie');
  const creatureCrew = collection('creature-crew', 'Creature Crew', [
    { top: '6.67%', portraits: ['Moon Bunny', 'Moss Fox', 'Cloud Capybara', 'Button Bat', 'Ember Gecko'] },
    { top: '35.52%', portraits: ['Pocket Yeti', 'Honey Sloth', 'Bubble Axolotl', 'Sleepy Kraken', 'Gummy Snail'] },
    { top: '63.75%', portraits: ['Mushroom Moth', 'Lantern Owl', 'Reef Goblin', 'Puddle Dragon', 'Dumpling Toad'] },
    { top: '92.71%', portraits: ['Jelly Cyclops', 'Teacup Mimic', 'Space Mantis', 'Starfish Gremlin', 'Cosmic Tardigrade'] }
  ]);
  const studioColumns = [0, 100 / 3, 200 / 3, 100];
  const spaceCrew = collection('space-crew', 'Space Crew', [
    { top: '0%', portraits: ['Brass Bot', 'Alien Botanist', 'Amber Sentinel', 'Blue Astronaut'] },
    { top: `${100 / 3}%`, portraits: ['Copper Rover', 'Mint Pilot', 'Violet Relay', 'Orange Astronaut'] }
  ], studioColumns, 'cv-avatar-studio');
  const cinemaClassics = collection('cinema-classics', 'Cinema Classics', [
    { top: `${200 / 3}%`, portraits: ['Clapperboard', 'Film Camera', '3D Glasses', 'Popcorn'] },
    { top: '100%', portraits: ['Cinema Seat', 'Film Reel', 'Studio Lantern', 'Director’s Chair'] }
  ], studioColumns, 'cv-avatar-studio');
  const collections = Object.freeze([bargainCast, creatureCrew, spaceCrew, cinemaClassics]);

  function render(document, id, name) {
    const avatar = document.createElement('span');
    avatar.className = 'cv-avatar';
    avatar.setAttribute('role', 'img');
    const creature = byId.get(id);
    if (creature) {
      avatar.classList.add('cv-avatar-creature');
      if (creature.artworkClass) avatar.classList.add(creature.artworkClass);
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
    container.classList.add('cv-avatar-picker');
    const collectionMenu = document.createElement('div');
    collectionMenu.className = 'cv-avatar-collections';
    collectionMenu.setAttribute('role', 'group');
    collectionMenu.setAttribute('aria-label', 'Avatar collections');
    const grid = document.createElement('div');
    grid.className = 'cv-avatar-grid';
    const collectionButtons = new Map();
    function showCollection(collection) {
      container.dataset.avatarCollection = collection.id;
      for (const [id, button] of collectionButtons) button.setAttribute('aria-pressed', String(id === collection.id));
      const portraitButtons = new Map();
      for (const { id, name } of collection.choices) {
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
          portraitButtons.get(activeId)?.setAttribute('aria-pressed', 'false');
          activeId = id;
          button.setAttribute('aria-pressed', 'true');
          onSelect(id);
        });
        portraitButtons.set(id, button);
      }
      grid.replaceChildren(...portraitButtons.values());
    }
    for (const collection of collections) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'cv-avatar-collection';
      button.dataset.avatarCollection = collection.id;
      button.textContent = collection.name;
      button.addEventListener('click', () => showCollection(collection));
      collectionButtons.set(collection.id, button);
      collectionMenu.append(button);
    }
    const preferredCollection = container.dataset.avatarCollection || byId.get(activeId)?.collection;
    showCollection(collections.find(collection => collection.id === preferredCollection) || bargainCast);
    container.replaceChildren(collectionMenu, grid);
    return grid;
  }

  const api = Object.freeze({ choices: bargainCast.choices, collections, render, mountChoices, has: id => byId.has(id) });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CineVaultAvatars = api;
})(globalThis);
