// ── STORAGE KEYS ───────────────────────────────────────────────────────────
const DATA_KEY     = 'cafe_origen_data_v2';   // { dishes: {}, characters: {}, customCharacters: [] } — keyed by name
const SETTINGS_KEY = 'cafe_origen_settings';
const SETUPS_KEY   = 'cafe_origen_setups';    // { prev, today }: the best setup of the latest and of an earlier trend day

// Master data from data.json (never mutated, never stored)
let masterData = { ingredients: [], dishes: [], characters: [] };

// User state: { dishes: { [name]: { owned, level } }, characters: { [name]: { owned, level } }, customCharacters: [{name, skills}] }
let userState = { dishes: {}, characters: {}, customCharacters: [] };

let settings = { cafesOwned: 5, trendCategory: '', trendBonus: 1.0, popularityBonus: 0, hotoriCatDecor: false};
let lastView = null;

// ── LOAD ───────────────────────────────────────────────────────────────────
function init() {
  masterData = MASTER_DATA;
  I18N.apply();
  renderPopularityHint();
  loadSettings();
  syncTrendToRotation();
  loadUserState();
  reconcileCustomCharacters();
  seedUserState();
  populateTrendDropdown();
  renderDishes();
  renderCharacters();
  initCustomCharacterForm();
  updateRosterSummary();
  applySettings();
  initRotationPanel();
  renderRotation();
  setInterval(tickRotation, 30 * 1000);
}

// Combined list of built-in + user-created characters.
function getAllCharacters() {
  return [...masterData.characters, ...userState.customCharacters];
}
function isCustomCharacterName(name) {
  return userState.customCharacters.some(c => c.name === name);
}

// If a game-data update introduces an official character whose name matches
// an existing custom character, names would collide as a shared state key
// (userState.characters is keyed by name) and the custom card would render
// using the master character's identity. Detect that here and rename the
// custom character to a unique name, migrating its saved owned/level state
// so the user doesn't lose it and the new official character gets a clean
// default entry.
function reconcileCustomCharacters() {
  const masterNames = new Set(masterData.characters.map(c => c.name));
  const renamed = [];

  userState.customCharacters.forEach(c => {
    if (!masterNames.has(c.name)) return;

    const oldName = c.name;
    const taken = new Set([
      ...masterData.characters.map(x => x.name),
      ...userState.customCharacters.map(x => x.name),
    ]);
    let newName = `${oldName} (Custom)`;
    let n = 2;
    while (taken.has(newName)) { newName = `${oldName} (Custom ${n})`; n++; }

    // Migrate saved owned/level state to the new unique key, and clear the
    // old key so the official character gets a fresh default entry instead
    // of inheriting the custom character's owned/level state.
    if (userState.characters[oldName]) {
      userState.characters[newName] = { ...userState.characters[oldName] };
      delete userState.characters[oldName];
    }

    c.name = newName;
    renamed.push({ oldName, newName });
  });

  if (renamed.length) {
    saveUserState();
    alert(
      I18N.t('characters.renameNotice') + '\n' +
      renamed.map(r => `"${r.oldName}" → "${r.newName}"`).join('\n')
    );
  }
}

// Fills in default entries for any dish/character not yet in userState.
// This runs after loadUserState so existing saves are preserved.
function seedUserState() {
  masterData.dishes.forEach(d => {
    if (!userState.dishes[d.name]) userState.dishes[d.name] = { owned: false, level: 1 };
  });
  masterData.characters.forEach(c => {
    if (!userState.characters[c.name]) userState.characters[c.name] = { owned: false, level: 1 };
  });
  userState.customCharacters.forEach(c => {
    if (!userState.characters[c.name]) userState.characters[c.name] = { owned: false, level: 1 };
  });
  saveUserState();
}

function loadUserState() {
  try {
    const saved = localStorage.getItem(DATA_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      // Guard against corrupted array data from a previous bad save
      if (Array.isArray(parsed.dishes) || Array.isArray(parsed.characters)) {
        console.warn('Corrupt userState detected in localStorage, resetting.');
        localStorage.removeItem(DATA_KEY);
        return;
      }
      userState.dishes     = (parsed.dishes     && typeof parsed.dishes === 'object')     ? parsed.dishes     : {};
      userState.characters = (parsed.characters && typeof parsed.characters === 'object') ? parsed.characters : {};
      userState.customCharacters = Array.isArray(parsed.customCharacters) ? parsed.customCharacters : [];
    }
  } catch (e) {
    console.warn('Could not load user state:', e);
  }
}

function saveUserState() {
  try {
    localStorage.setItem(DATA_KEY, JSON.stringify(userState));
  } catch (e) {
    console.warn('Could not save user state:', e);
  }
}

function loadSettings() {
  try {
    const saved = localStorage.getItem(SETTINGS_KEY);
    if (saved) settings = { ...settings, ...JSON.parse(saved) };
  } catch {}
}

function persistSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
}

function saveSettings() {
  settings.cafesOwned     = parseInt(document.getElementById('cafesOwned').value) || 1;
  settings.trendCategory  = document.getElementById('trendCategory').value;
  settings.trendBonus     = parseFloat(document.getElementById('trendBonus').value) || 0;
  settings.popularityBonus = parseFloat(document.getElementById('popularityBonus').value) || 0;
  settings.hotoriCatDecor = document.getElementById('hotoriCatDecor').checked;
  persistSettings();
}

function applySettings() {
  document.getElementById('cafesOwned').value     = settings.cafesOwned;
  document.getElementById('trendCategory').value  = settings.trendCategory;
  document.getElementById('trendBonus').value     = settings.trendBonus;
  document.getElementById('popularityBonus').value = settings.popularityBonus;
  document.getElementById('hotoriCatDecor').checked = !!settings.hotoriCatDecor;
}

// ── TABS ───────────────────────────────────────────────────────────────────
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('tab-' + tab.dataset.tab).classList.add('active');
  });
});

// ── TREND ROTATION ─────────────────────────────────────────────────────────
// The daily trend follows a fixed six-day cycle (checked in-game 2026-11-20 → 12-04)
// and changes at 12:00 US Eastern, DST or not. A "trend day" is numbered by the
// Eastern calendar date on which it started (days since 1970-01-01).
const TREND_ROTATION = ['Coffee Beans', 'Main Dishes', 'Desserts', 'Beverages', 'Flour', 'Fruit'];
const TREND_TIME_ZONE = 'America/New_York';
const TREND_CHANGE_HOUR = 12;
const DAY_MS = 24 * 60 * 60 * 1000;
// Used until the user anchors the rotation themselves: Coffee Beans from 2026-12-03 noon ET.
const DEFAULT_TREND_ANCHOR = { day: Date.UTC(2026, 11, 3) / DAY_MS, index: 0 };

const easternFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TREND_TIME_ZONE, hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
});
// Eastern wall-clock time of an instant, expressed as if it were UTC milliseconds.
function easternWallMs(ms) {
  const p = Object.fromEntries(easternFormat.formatToParts(new Date(ms)).map(x => [x.type, +x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

function trendDayAt(ms = Date.now()) {
  return Math.floor((easternWallMs(ms) - TREND_CHANGE_HOUR * 3600 * 1000) / DAY_MS);
}

// The instant the trend day after `day` begins (noon Eastern of the next date).
function nextTrendChangeMs(day) {
  const wall = (day + 1) * DAY_MS + TREND_CHANGE_HOUR * 3600 * 1000;
  return wall - (easternWallMs(wall) - wall);
}

// The rotation each user has set (or the default order) and which entry is today.
function getRotation() {
  const r = settings.trendRotation;
  return Array.isArray(r) && r.length ? r : TREND_ROTATION;
}
function rotationIndexAt(day) {
  const anchor = settings.trendAnchor || DEFAULT_TREND_ANCHOR;
  const n = getRotation().length;
  return (((anchor.index + day - anchor.day) % n) + n) % n;
}
function predictedTrend(day) {
  return getRotation()[rotationIndexAt(day)];
}
function autoFillOn() {
  return settings.rotationAutoFill !== false;
}

// Puts today's rotation trend (and its default bonus) in the Trend field.
function fillTodaysTrend() {
  const day = trendDayAt();
  settings.trendDay = day;
  settings.trendCategory = predictedTrend(day);
  settings.trendBonus = TREND_BONUS_DEFAULTS[settings.trendCategory] ?? settings.trendBonus;
  persistSettings();
}

// Once per trend day, fill in that day's trend. Within a day the user's own choice
// is left alone. Returns true when it changed the trend.
function syncTrendToRotation() {
  if (!autoFillOn()) return false;
  if (settings.trendDay === trendDayAt()) return false;
  fillTodaysTrend();
  return true;
}

// With auto-fill on, a run with any trend other than today's rotation trend is a
// preview: it shows results but doesn't replace today's saved setup.
function isPreviewTrend(trend) {
  return autoFillOn() && trend !== predictedTrend(trendDayAt());
}

// Runs every 30 s. Re-renders the list only when the trend day changes, so an open
// dropdown in the panel isn't closed under the user.
let renderedTrendDay = null;
function tickRotation() {
  if (syncTrendToRotation()) {
    applySettings();
    if (lastView?.type === 'results') runOptimizer();
  }
  if (trendDayAt() !== renderedTrendDay) renderRotation();
  else updateTrendHint();
}

function formatDuration(ms) {
  const mins = Math.max(0, Math.ceil(ms / 60000));
  return I18N.t('time.hm', { h: Math.floor(mins / 60), m: mins % 60 });
}

function trendLabel(trend) {
  const type = masterData.dishes.some(d => d.type === trend)
    ? 'dishTypes'
    : masterData.ingredients.some(i => i.category === trend)
      ? 'ingredientCategories'
      : 'ingredients';
  return I18N.data(type, trend);
}

// ── TREND ROTATION PANEL ───────────────────────────────────────────────────
// Changes the rotation while keeping today on the entry at `todayIndex`.
function setRotation(rotation, todayIndex) {
  settings.trendRotation = rotation;
  settings.trendAnchor = { day: trendDayAt(), index: todayIndex };
  persistSettings();
}

// After today's entry changes, update the Trend field to match (when auto-fill is on).
function todaysEntryChanged() {
  if (autoFillOn()) { fillTodaysTrend(); applySettings(); }
  renderRotation();
}

function initRotationPanel() {
  const autoFill = document.getElementById('rotationAutoFill');
  autoFill.checked = autoFillOn();
  autoFill.addEventListener('change', () => {
    settings.rotationAutoFill = autoFill.checked;
    persistSettings();
    if (autoFill.checked) todaysEntryChanged(); else renderRotation();
  });

  document.getElementById('btnAddRotationRow').addEventListener('click', () => {
    const rotation = [...getRotation()];
    const todayIndex = rotationIndexAt(trendDayAt());
    rotation.push(TREND_ROTATION.find(t => !rotation.includes(t)) || TREND_ROTATION[0]);
    setRotation(rotation, todayIndex);
    renderRotation();
  });

  document.getElementById('btnResetRotation').addEventListener('click', () => {
    if (!confirm(I18N.t('rotation.resetConfirm'))) return;
    delete settings.trendRotation;
    delete settings.trendAnchor;
    persistSettings();
    todaysEntryChanged();
  });

  const list = document.getElementById('rotationList');
  list.addEventListener('change', e => {
    const rotation = [...getRotation()];
    const todayIndex = rotationIndexAt(trendDayAt());
    if (e.target.dataset.rotTrend !== undefined) {
      const i = +e.target.dataset.rotTrend;
      rotation[i] = e.target.value;
      setRotation(rotation, todayIndex);
      if (i === todayIndex) todaysEntryChanged(); else renderRotation();
    } else if (e.target.dataset.rotToday !== undefined) {
      setRotation(rotation, +e.target.dataset.rotToday);
      todaysEntryChanged();
    }
  });
  list.addEventListener('click', e => {
    const btn = e.target.closest('[data-rot-remove]');
    if (!btn) return;
    const rotation = [...getRotation()];
    if (rotation.length <= 1) return;
    const i = +btn.dataset.rotRemove;
    let todayIndex = rotationIndexAt(trendDayAt());
    rotation.splice(i, 1);
    if (i < todayIndex) todayIndex--;
    setRotation(rotation, todayIndex % rotation.length);
    if (i === todayIndex) todaysEntryChanged(); else renderRotation();
  });
}

function renderRotation() {
  const rotation = getRotation();
  const day = trendDayAt();
  const todayIndex = rotationIndexAt(day);
  const n = rotation.length;
  renderedTrendDay = day;
  const list = document.getElementById('rotationList');
  list.innerHTML = '';
  rotation.forEach((trend, i) => {
    const offset = (i - todayIndex + n) % n;
    const when = offset === 0 ? I18N.t('rotation.today')
      : offset === 1 ? I18N.t('rotation.tomorrow')
      : formatTrendDay(day + offset);
    const li = document.createElement('li');
    li.className = `rotation-row${offset === 0 ? ' today' : ''}`;
    li.innerHTML = `
      <span class="rotation-num">${i + 1}</span>
      <select data-rot-trend="${i}" aria-label="${I18N.t('rotation.entry', { n: i + 1 })}"></select>
      <label class="rotation-when" title="${I18N.t('rotation.setToday')}">
        <input type="radio" name="rotationToday" data-rot-today="${i}" ${offset === 0 ? 'checked' : ''} />
        <span>${when}</span>
      </label>
      <button type="button" class="rotation-remove" data-rot-remove="${i}" ${n <= 1 ? 'disabled' : ''}
        title="${I18N.t('rotation.remove')}" aria-label="${I18N.t('rotation.remove')}">✕</button>`;
    fillTrendOptions(li.querySelector('select'), trend, false);
    list.appendChild(li);
  });
  updateTrendHint();
}

function updateTrendHint() {
  const hint = document.getElementById('trendRotationHint');
  if (!autoFillOn()) { hint.innerHTML = I18N.t('rotation.off'); return; }
  const day = trendDayAt();
  const selected = document.getElementById('trendCategory').value;
  let html = I18N.t('rotation.next', {
    next: trendLabel(predictedTrend(day + 1)),
    time: formatDuration(nextTrendChangeMs(day) - Date.now()),
  });
  if (isPreviewTrend(selected)) {
    html += '<br>' + I18N.t('rotation.preview', { today: trendLabel(predictedTrend(day)) });
  }
  hint.innerHTML = html;
}

// ── TREND DROPDOWN ─────────────────────────────────────────────────────────
function populateTrendDropdown() {
  fillTrendOptions(document.getElementById('trendCategory'), settings.trendCategory, true);
}

// Fills a <select> with every trend option, grouped by kind.
function fillTrendOptions(sel, selectedValue, includeNone) {
  sel.innerHTML = includeNone ? `<option value="">${I18N.t('settings.none')}</option>` : '';

  // Collect options: dish types + ingredient names + ingredient categories (like 'Fruit')
  const dishTypes = [...new Set(masterData.dishes.map(d => d.type))].sort();
  const ingNames  = masterData.ingredients.map(i => i.name).sort();
  const ingCats   = [...new Set(masterData.ingredients.map(i => i.category).filter(Boolean))].sort();

  const addGroup = (type, items) => {
    if (!items.length) return;
    const grp = document.createElement('optgroup');
    grp.label = I18N.t(`trend.${type}`);
    items.forEach(item => {
      const opt = document.createElement('option');
      opt.value = item;
      opt.textContent = I18N.data(type, item);
      if (item === selectedValue) opt.selected = true;
      grp.appendChild(opt);
    });
    sel.appendChild(grp);
  };

  addGroup('dishTypes', dishTypes);
  addGroup('ingredientCategories', ingCats);
  addGroup('ingredients', ingNames);
}

// ── DISHES ─────────────────────────────────────────────────────────────────
function renderDishes() {
  const tbody = document.getElementById('dishTableBody');
  tbody.innerHTML = '';

  masterData.dishes.forEach(d => {
    if (!userState.dishes[d.name]) userState.dishes[d.name] = { owned: false, level: 1 };
    const us = userState.dishes[d.name];
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="text-align:center">
        <input type="checkbox" data-dish-owned="${d.name}" ${us.owned ? 'checked' : ''} />
      </td>
      <td>
        <select data-dish-lvl="${d.name}" style="width:70px">
          <option value="1" ${us.level == 1 ? 'selected' : ''}>L1</option>
          <option value="2" ${us.level == 2 ? 'selected' : ''}>L2</option>
        </select>
      </td>
      <td class="name-col">${I18N.data('dishes', d.name)}</td>
      <td class="type-col">${I18N.data('dishTypes', d.type)}</td>
      <td style="font-size:0.75rem;max-width:200px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text3)">${I18N.list('ingredients', d.ingredients)}</td>
      <td>${d.priceL1}</td>
      <td>${d.priceL2}</td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll('[data-dish-owned]').forEach(cb => {
    cb.addEventListener('change', () => {
      const name = cb.dataset.dishOwned;
      userState.dishes[name].owned = cb.checked;
      saveUserState(); updateRosterSummary();
    });
  });

  tbody.querySelectorAll('[data-dish-lvl]').forEach(sel => {
    sel.addEventListener('change', () => {
      const name = sel.dataset.dishLvl;
      userState.dishes[name].level = parseInt(sel.value);
      saveUserState();
    });
  });

  // ── Bulk toggle: Own All / Unown All
  const btnOwned = document.getElementById('btnToggleAllOwned');
  const allOwned = masterData.dishes.every(d => userState.dishes[d.name]?.owned);
  btnOwned.textContent = I18N.t(allOwned ? 'dishes.unownAll' : 'dishes.ownAll');
  btnOwned.classList.toggle('active', allOwned);
  btnOwned.onclick = () => {
    const nowAllOwned = masterData.dishes.every(d => userState.dishes[d.name]?.owned);
    masterData.dishes.forEach(d => {
      if (!userState.dishes[d.name]) userState.dishes[d.name] = { owned: false, level: 1 };
      userState.dishes[d.name].owned = !nowAllOwned;
    });
    saveUserState(); updateRosterSummary(); renderDishes();
  };

  // ── Bulk toggle: Set All L2 / Set All L1
  const btnLevel = document.getElementById('btnToggleAllLevel');
  const allL2 = masterData.dishes.every(d => userState.dishes[d.name]?.level === 2);
  btnLevel.textContent = I18N.t(allL2 ? 'dishes.setAllL1' : 'dishes.setAllL2');
  btnLevel.classList.toggle('active', allL2);
  btnLevel.onclick = () => {
    const nowAllL2 = masterData.dishes.every(d => userState.dishes[d.name]?.level === 2);
    masterData.dishes.forEach(d => {
      if (!userState.dishes[d.name]) userState.dishes[d.name] = { owned: false, level: 1 };
      userState.dishes[d.name].level = nowAllL2 ? 1 : 2;
    });
    saveUserState(); renderDishes();
  };
}

// ── CHARACTERS ─────────────────────────────────────────────────────────────
function renderCharacters() {
  const container = document.getElementById('charCards');
  // Remember which cards were expanded so a re-render (e.g. bulk toggle) keeps them open.
  const openNames = new Set([...container.querySelectorAll('.char-card.open [data-char-owned]')]
    .map(el => el.dataset.charOwned));
  container.innerHTML = '';

  getAllCharacters().forEach(c => {
    if (!userState.characters[c.name]) userState.characters[c.name] = { owned: false, level: 1 };
    const us = userState.characters[c.name];
    const isOwned = us.owned;
    const isCustom = isCustomCharacterName(c.name);
    const displayName = isCustom ? c.name : I18N.data('characters', c.name);

    const card = document.createElement('div');
    card.className = `char-card${isOwned ? ' owned' : ''}${openNames.has(c.name) ? ' open' : ''}`;

    // Build skills preview (read-only)
    const skillsHtml = (c.skills || []).map(s => `
      <div class="skill-item">
        <span class="skill-lvl">L${s.level}</span>
        <span class="skill-val">${s.val > 0 && s.type.includes('Traffic') ? '+'+s.val : s.val > 0 && s.val < 1 ? '+'+s.val.toFixed(3) : s.val}</span>
        <span class="skill-type">${I18N.data('skillTypes', s.type)}</span>
        ${s.tag !== 'None' ? `<span class="skill-tag">/ ${isCustom ? s.tag : I18N.data(s.tag === 'Any' ? 'skillTags' : 'dishTypes', s.tag)}</span>` : ''}
        ${s.req > 0 ? `<span class="skill-req">${I18N.t('characters.requirement', { count: s.req })}</span>` : ''}
      </div>
    `).join('');

    card.innerHTML = `
      <div class="char-card-header">
        <div class="char-card-left">
          <span class="char-name">${displayName}${isCustom ? ` <span class="skill-req">${I18N.t('characters.customLabel')}</span>` : ''}</span>
          <span class="char-owned-badge ${isOwned ? 'owned' : 'unowned'}">${I18N.t(isOwned ? 'characters.owned' : 'characters.notOwned')}</span>
        </div>
        <span class="char-chevron">▼</span>
      </div>
      <div class="char-card-body">
        <div class="char-controls">
          <div class="char-control-item">
            <label>${I18N.t('characters.owned')}</label>
            <input type="checkbox" data-char-owned="${c.name}" ${isOwned ? 'checked' : ''} />
          </div>
          <div class="char-control-item">
            <label>${I18N.t('characters.level')}</label>
            <input type="number" min="1" max="5" value="${us.level || 1}" data-char-lvl="${c.name}" />
          </div>
          ${isCustom ? `<button type="button" class="btn-bulk" data-delete-char="${c.name}">🗑 ${I18N.t('characters.delete')}</button>` : ''}
        </div>
        <div class="skills-section">
          <div class="skills-title">${I18N.t('characters.skills')}</div>
          <div class="skill-list">${skillsHtml}</div>
        </div>
      </div>
    `;

    container.appendChild(card);
  });

  // Toggle open/close
  container.querySelectorAll('.char-card-header').forEach(header => {
    header.addEventListener('click', () => {
      header.closest('.char-card').classList.toggle('open');
    });
  });

  // Owned checkbox
  container.querySelectorAll('[data-char-owned]').forEach(cb => {
    cb.addEventListener('change', () => {
      const name = cb.dataset.charOwned;
      userState.characters[name].owned = cb.checked;
      const card = cb.closest('.char-card');
      const badge = card.querySelector('.char-owned-badge');
      if (cb.checked) {
        card.classList.add('owned');
        badge.className = 'char-owned-badge owned';
        badge.textContent = I18N.t('characters.owned');
      } else {
        card.classList.remove('owned');
        badge.className = 'char-owned-badge unowned';
        badge.textContent = I18N.t('characters.notOwned');
      }
      saveUserState(); updateRosterSummary(); updateCharacterBulkButtons();
    });
  });

  // Level input
  container.querySelectorAll('[data-char-lvl]').forEach(inp => {
    inp.addEventListener('change', () => {
      const name = inp.dataset.charLvl;
      userState.characters[name].level = Math.max(1, Math.min(5, parseInt(inp.value) || 1));
      inp.value = userState.characters[name].level;
      saveUserState(); updateCharacterBulkButtons();
    });
  });

  // Delete custom character
  container.querySelectorAll('[data-delete-char]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteCustomCharacter(btn.dataset.deleteChar);
    });
  });

  updateCharacterBulkButtons();
}

// ── Bulk toggles: Own All / Unown All, Set All L5 / Set All L1
// Applies to every character, including custom ones.
const CHAR_MAX_LEVEL = 5;
function updateCharacterBulkButtons() {
  const chars = getAllCharacters();
  const allOwned = chars.length > 0 && chars.every(c => userState.characters[c.name]?.owned);
  const btnOwned = document.getElementById('btnToggleAllCharsOwned');
  btnOwned.textContent = I18N.t(allOwned ? 'characters.unownAll' : 'characters.ownAll');
  btnOwned.classList.toggle('active', allOwned);
  btnOwned.onclick = () => {
    chars.forEach(c => {
      if (!userState.characters[c.name]) userState.characters[c.name] = { owned: false, level: 1 };
      userState.characters[c.name].owned = !allOwned;
    });
    saveUserState(); updateRosterSummary(); renderCharacters();
  };

  const allMax = chars.length > 0 && chars.every(c => userState.characters[c.name]?.level === CHAR_MAX_LEVEL);
  const btnLevel = document.getElementById('btnToggleAllCharsLevel');
  btnLevel.textContent = I18N.t(allMax ? 'characters.setAllL1' : 'characters.setAllL5');
  btnLevel.classList.toggle('active', allMax);
  btnLevel.onclick = () => {
    chars.forEach(c => {
      if (!userState.characters[c.name]) userState.characters[c.name] = { owned: false, level: 1 };
      userState.characters[c.name].level = allMax ? 1 : CHAR_MAX_LEVEL;
    });
    saveUserState(); renderCharacters();
  };
}

// ── CUSTOM CHARACTERS ───────────────────────────────────────────────────────
function initCustomCharacterForm() {
  const toggleBtn = document.getElementById('btnToggleAddCharForm');
  const form = document.getElementById('addCharForm');

  toggleBtn.addEventListener('click', () => {
    const showing = form.style.display !== 'none';
    form.style.display = showing ? 'none' : 'block';
    if (!showing && document.getElementById('newCharSkills').children.length === 0) {
      addSkillRow();
    }
  });

  document.getElementById('btnAddSkillRow').addEventListener('click', addSkillRow);
  document.getElementById('btnSaveCustomChar').addEventListener('click', saveCustomCharacter);
}

function dishTypeOptions() {
  const types = [...new Set(masterData.dishes.map(d => d.type))];
  return types.map(t => `<option value="${t}">${I18N.data('dishTypes', t)}</option>`).join('');
}

function addSkillRow() {
  const container = document.getElementById('newCharSkills');
  const row = document.createElement('div');
  row.className = 'skill-row';
  row.innerHTML = `
    <div class="skill-field">
      <label>${I18N.t('skillForm.type')}</label>
      <select data-skill-type>
        <option value="Price_Flat">${I18N.data('skillTypes', 'Price_Flat')}</option>
        <option value="Traffic_Flat">${I18N.data('skillTypes', 'Traffic_Flat')}</option>
        <option value="Price_Multiply">${I18N.data('skillTypes', 'Price_Multiply')}</option>
        <option value="Traffic_Multiply">${I18N.data('skillTypes', 'Traffic_Multiply')}</option>
      </select>
    </div>
    <div class="skill-field">
      <label>${I18N.t('skillForm.level')}</label>
      <input type="number" data-skill-level value="1" min="1" max="5" />
    </div>
    <div class="skill-field">
      <label>${I18N.t('skillForm.value')}</label>
      <input type="number" data-skill-val value="0" step="0.01" />
    </div>
    <div class="skill-field">
      <label>${I18N.t('skillForm.tag')}</label>
      <select data-skill-tag>
        <option value="None">${I18N.t('skillForm.tagNone')}</option>
        <option value="Any">${I18N.t('skillForm.tagAny')}</option>
        ${dishTypeOptions()}
      </select>
    </div>
    <div class="skill-field">
      <label>${I18N.t('skillForm.requirement')}</label>
      <input type="number" data-skill-req value="0" min="0" />
    </div>
    <button type="button" class="btn-bulk skill-remove-btn" data-remove-skill
      title="${I18N.t('skillForm.removeSkill')}" aria-label="${I18N.t('skillForm.removeSkill')}">✕</button>
  `;
  row.querySelector('[data-remove-skill]').addEventListener('click', () => row.remove());
  container.appendChild(row);
}

function saveCustomCharacter() {
  const nameInput = document.getElementById('newCharName');
  const name = nameInput.value.trim();
  if (!name) { alert(I18N.t('characters.errorNoName')); return; }
  if (getAllCharacters().some(c => c.name.toLowerCase() === name.toLowerCase())) {
    alert(I18N.t('characters.errorDuplicateName'));
    return;
  }

  const rows = document.querySelectorAll('#newCharSkills .skill-row');
  const skills = [];
  rows.forEach(row => {
    skills.push({
      type:  row.querySelector('[data-skill-type]').value,
      level: parseInt(row.querySelector('[data-skill-level]').value) || 1,
      val:   parseFloat(row.querySelector('[data-skill-val]').value) || 0,
      tag:   row.querySelector('[data-skill-tag]').value,
      req:   parseInt(row.querySelector('[data-skill-req]').value) || 0,
    });
  });
  if (skills.length === 0) { alert(I18N.t('characters.errorNoSkills')); return; }

  userState.customCharacters.push({ name, skills });
  userState.characters[name] = { owned: true, level: 1 };
  saveUserState();

  // Reset form
  nameInput.value = '';
  document.getElementById('newCharSkills').innerHTML = '';
  document.getElementById('addCharForm').style.display = 'none';

  renderCharacters();
  updateRosterSummary();
}

function deleteCustomCharacter(name) {
  if (!confirm(I18N.t('characters.deleteConfirm', { name }))) return;
  userState.customCharacters = userState.customCharacters.filter(c => c.name !== name);
  delete userState.characters[name];
  saveUserState();
  renderCharacters();
  updateRosterSummary();
}

// ── ROSTER SUMMARY ─────────────────────────────────────────────────────────
function updateRosterSummary() {
  const cafes = parseInt(document.getElementById('cafesOwned').value) || 1;
  const maxD = cafes, maxC = cafes * 2;
  const ownedDishes = masterData.dishes.filter(d => (userState.dishes[d.name] || {}).owned).length;
  const ownedChars  = getAllCharacters().filter(c => (userState.characters[c.name] || {}).owned).length;

  document.getElementById('rosterSummary').innerHTML = `
    ${I18N.t('summary.dishes', { owned: ownedDishes, slots: maxD })}<br>
    ${I18N.t('summary.characters', { owned: ownedChars, slots: maxC })}<br>
    ${I18N.t('summary.dishCombos', { count: nCr(ownedDishes, Math.min(ownedDishes, maxD)) })}<br>
    ${I18N.t('summary.charCombos', { count: nCr(ownedChars, Math.min(ownedChars, maxC)) })}
  `;
}
['cafesOwned', 'trendCategory', 'trendBonus', 'popularityBonus', 'hotoriCatDecor'].forEach(id => {
  document.getElementById(id).addEventListener('input', () => { saveSettings(); updateRosterSummary(); });
  document.getElementById(id).addEventListener('change', () => { saveSettings(); updateRosterSummary(); });
});

// The Popularity Bonus only scales the income shown, so results on screen are redrawn
// with the new value instead of waiting for the next run.
function refreshResultsForPopularity() {
  if (lastView?.type === 'results') showResults(lastView.data);
}
['input', 'change'].forEach(type =>
  document.getElementById('popularityBonus').addEventListener(type, refreshResultsForPopularity));

// Highest Popularity Bonus in-game: the "Total Income Multiplier for All Shops" upgrade
// tops out at 0.090 (checked in-game 2026-12-09). The hint under the field is filled from this.
const MAX_POPULARITY_BONUS = 0.09;
function renderPopularityHint() {
  document.getElementById('popularityHint').textContent = I18N.t('settings.popularityHint', {
    max: MAX_POPULARITY_BONUS.toFixed(2),
    percent: +(MAX_POPULARITY_BONUS * 100).toFixed(2),
  });
}
document.getElementById('btnPopularityMax').addEventListener('click', () => {
  document.getElementById('popularityBonus').value = MAX_POPULARITY_BONUS;
  saveSettings();
  refreshResultsForPopularity();
});

// Default Trend Bonus for known trends. Picking one of these fills in the bonus;
// other trends keep whatever bonus is currently entered, and the user can still edit it.
const TREND_BONUS_DEFAULTS = {
  'Flour': 0.75,
  'Fruit': 0.75,
  'Coffee Beans': 0.75,
  'Beverages': 1.0,
  'Main Dishes': 1.0,
  'Desserts': 1.0,
};
document.getElementById('trendCategory').addEventListener('change', e => {
  updateTrendHint();
  const bonus = TREND_BONUS_DEFAULTS[e.target.value];
  if (bonus === undefined) return;
  document.getElementById('trendBonus').value = bonus.toFixed(2);
  saveSettings();
});

function nCr(n, r) {
  if (r > n || r < 0) return 0;
  if (r === 0 || r === n) return 1;
  r = Math.min(r, n - r);
  let result = 1;
  for (let i = 0; i < r; i++) result = result * (n - i) / (i + 1);
  return Math.round(result);
}

// ── OPTIMIZER ──────────────────────────────────────────────────────────────
document.getElementById('btnRun').addEventListener('click', () => {
  saveSettings();
  updateTrendHint();
  updateRosterSummary();
  runOptimizer();
});

// ── SETUP CHANGES ──────────────────────────────────────────────────────────
// The best setup of each run is kept per trend day, so a run can show what to swap
// compared with the setup from the last earlier day the optimizer was run.
function loadSetups() {
  try { return JSON.parse(localStorage.getItem(SETUPS_KEY)) || {}; } catch { return {}; }
}

function baselineSetup(day) {
  const { prev, today } = loadSetups();
  if (today && today.day !== day) return today;
  return prev || null;
}

function saveSetup(setup) {
  const setups = loadSetups();
  if (setups.today && setups.today.day !== setup.day) setups.prev = setups.today;
  setups.today = setup;
  try { localStorage.setItem(SETUPS_KEY, JSON.stringify(setups)); } catch {}
}

// Trends whose bonus the game adds after Price_Multiply instead of scaling it (lowercase).
const POST_MULTIPLIER_TRENDS = new Set(['coffee beans']);

function runOptimizer() {
  const { cafesOwned, trendCategory, trendBonus } = settings;
  const trendMatch = trendCategory.toLowerCase();
  const maxDishes = cafesOwned;
  const maxChars  = cafesOwned * 2;

  // Build trending ingredient set
  const trendingSubItems = trendMatch
    ? new Set(masterData.ingredients
        .filter(r => r.category.toLowerCase() === trendMatch)
        .map(r => r.name.toLowerCase()))
    : new Set();

  // Build owned dish pool from master data + user state
  const ownedDishes = [];
  masterData.dishes.forEach(d => {
    const us = userState.dishes[d.name] || {};
    if (!us.owned) return;
    const lvl = us.level || 1;
    const base = (lvl == 2) ? d.priceL2 : d.priceL1;
    const ingredients = d.ingredients.toLowerCase();
    const typeMatch = trendMatch && d.type.toLowerCase().includes(trendMatch);
    let subMatch = false;
    for (const sub of trendingSubItems) { if (ingredients.includes(sub)) { subMatch = true; break; } }
    const ingMatch = trendMatch && (ingredients.includes(trendMatch) || subMatch);
    const isTrending = typeMatch || ingMatch;
    // How the game applies the trend bonus depends on the trend (checked in-game):
    // - Coffee Beans: flat add after the price multiplier (upstream issue #4);
    // - every other trend seen so far (Main Dishes, Desserts, Beverages, Flour, Fruit): raises the
    //   base price, so Price_Multiply scales it.
    // basePrice therefore includes a scaled bonus; trendBonus holds only the post-multiplier add.
    const postMult = isTrending && POST_MULTIPLIER_TRENDS.has(trendMatch);
    const scaledBonus = isTrending && !postMult ? trendBonus : 0;
    const flatBonus   = postMult ? trendBonus : 0;
    ownedDishes.push({ name: d.name, type: d.type, basePrice: base + scaledBonus, trendBonus: flatBonus, isTrending });
  });

  // Build owned character pool from master data + custom + user state
  const ownedChars = [];
  getAllCharacters().forEach(c => {
    const us = userState.characters[c.name] || {};
    if (!us.owned) return;
    const charLvl = us.level || 1;
    const skills = (c.skills || [])
      .filter(s => charLvl >= (s.level || 1) && s.val > 0)
      .map(s => ({ val: s.val, req: s.req || 0, type: s.type, tag: s.tag || 'None' }));
    if (skills.length > 0) ownedChars.push({ name: c.name, skills });
  });

  // Validation
  if (ownedDishes.length === 0) { showError('error.noOwnedDishes'); return; }
  if (ownedDishes.length < maxDishes) {
    showError('error.notEnoughDishes', { needed: maxDishes, cafes: cafesOwned, owned: ownedDishes.length });
    return;
  }

  const dishCombos = getBestMenusByType(ownedDishes, maxDishes);
  const charCombos = ownedChars.length > 0
    ? getCombinations(ownedChars, Math.min(ownedChars.length, maxChars))
    : [[]];

  const day = trendDayAt();
  const preview = isPreviewTrend(trendCategory);
  // A preview is compared with the latest saved setup (normally today's) to show what
  // to change for that trend; a real run with the last earlier day's setup.
  const baseline = preview ? (loadSetups().today || null) : baselineSetup(day);
  const baseDishes = new Set(baseline?.dishes || []);
  const baseChars  = new Set(baseline?.chars || []);
  // Among equally good setups, prefer the one closest to the previous setup.
  const overlapWithBaseline = (menu, log) =>
    menu.filter(d => baseDishes.has(d.name)).length + log.filter(l => baseChars.has(l.name)).length;
  const EPS = 1e-6;

  let bestScore = 0, bestOverlap = -1, bestData = null;

  dishCombos.forEach(testMenu => {
    const tagCounts = {};
    testMenu.forEach(d => { tagCounts[d.type] = (tagCounts[d.type] || 0) + 1; });
    const maxTagCount = Math.max(...Object.values(tagCounts), 0);

    charCombos.forEach(testTeam => {
      let currentTraffic = 2400;
      let currentPriceBuff = 0;
      let currentPriceMultiplier = 1.0;
      const tempLog = [];

      function getTagCount(skill) {
        if (skill.tag === 'None') return 0;
        if (skill.tag === 'Any') return maxTagCount;
        return tagCounts[skill.tag] || 0;
      }
      function skillActivates(skill) {
        const tc = skill.tag === 'None' ? skill.req : getTagCount(skill);
        return tc >= skill.req;
      }
      function appendLog(name, traffic, price, multiplier) {
        const parts = [];
        if (traffic > 0)    parts.push({ key: 'buff.traffic', value: traffic.toFixed(2) });
        if (price > 0)      parts.push({ key: 'buff.price', value: price.toFixed(2) });
        if (multiplier > 0) parts.push({ key: 'buff.pricePercent', value: (multiplier * 100).toFixed(1) });
        if (!parts.length) return;
        const idx = tempLog.findIndex(l => l.name === name);
        if (idx >= 0) tempLog[idx].buffs.push(...parts);
        else tempLog.push({ name, buffs: parts });
      }

      // Pass 1: Flat skills
      testTeam.forEach(c => {
        let tt = 0, tp = 0, activated = false;
        c.skills.forEach(skill => {
          if (skill.type === 'Traffic_Multiply' || skill.type === 'Price_Multiply') return;
          if (!skillActivates(skill)) return;
          activated = true;
          if (skill.type === 'Traffic_Flat') tt += skill.val;
          if (skill.type === 'Price_Flat')   tp += skill.val;
        });
        if (activated) { currentTraffic += tt; currentPriceBuff += tp; appendLog(c.name, tt, tp, 0); }
      });

      // Pass 2: Traffic_Multiply (against post-flat traffic)
      let tt = 0, activated = false;
      testTeam.forEach(c => {
        let bonusTraffic = 0;
        c.skills.forEach(skill => {
          if (skill.type !== 'Traffic_Multiply') return;
          if (!skillActivates(skill)) return;
          activated = true;
          bonusTraffic += currentTraffic * skill.val;
        });
        tt += bonusTraffic;
        appendLog(c.name, bonusTraffic, 0, 0);
      });
      // Hotori Cat Decor: +1% traffic
      if (settings.hotoriCatDecor) {
        const hotoriCatDecorTrafficMultiply = 0.01;
        activated = true;
        const bonusTraffic = currentTraffic * hotoriCatDecorTrafficMultiply;
        tt += bonusTraffic;
        appendLog('Hotori Cat Decor', bonusTraffic, 0, 0);
      }
      if (activated) { currentTraffic += tt; }

      // Pass 3: Price_Multiply (multiplies final dish price)
      testTeam.forEach(c => {
        let pm = 0, activated = false;
        c.skills.forEach(skill => {
          if (skill.type !== 'Price_Multiply') return;
          if (!skillActivates(skill)) return;
          activated = true;
          pm += skill.val;
        });
        if (activated) { currentPriceMultiplier += pm; appendLog(c.name, 0, 0, pm); }
      });

      const trafficRatio = currentTraffic / 100;
      const totalIncome = testMenu.reduce((sum, d) =>
        sum + ((d.basePrice + currentPriceBuff) * currentPriceMultiplier + d.trendBonus) * trafficRatio, 0);

      const better = totalIncome > bestScore + EPS;
      const tied = !better && baseline && totalIncome > bestScore - EPS;
      const overlap = (better || tied) && baseline ? overlapWithBaseline(testMenu, tempLog) : -1;
      if (better || (tied && overlap > bestOverlap)) {
        bestScore = totalIncome;
        bestOverlap = overlap;
        bestData = {
          dishes: testMenu, traffic: currentTraffic,
          priceBuff: currentPriceBuff, priceMultiplier: currentPriceMultiplier,
          income: totalIncome, log: tempLog
        };
      }
    });
  });

  if (!bestData) { showError('error.noRoster'); return; }
  const setup = {
    day, trend: trendCategory,
    dishes: bestData.dishes.map(d => d.name),
    chars: bestData.log.map(l => l.name).filter(n => n !== 'Hotori Cat Decor'),
  };
  bestData.preview = preview;
  bestData.trendCategory = trendCategory;
  bestData.trendBonus = trendBonus;
  if (!preview) saveSetup(setup);
  bestData.baseline = baseline;
  showResults(bestData);
}

function getCombinations(array, size) {
  const result = [];
  function helper(start, combo) {
    if (combo.length === size) { result.push([...combo]); return; }
    for (let i = start; i < array.length; i++) helper(i + 1, [...combo, array[i]]);
  }
  helper(0, []);
  return result;
}

// Skills only depend on dish-type counts. For each possible count distribution,
// the most valuable menu is therefore the top-priced dishes from each type.
function getBestMenusByType(dishes, size) {
  const groups = [...new Set(dishes.map(d => d.type))].map(type => ({
    dishes: dishes.filter(d => d.type === type)
      .sort((a, b) => (b.basePrice + b.trendBonus) - (a.basePrice + a.trendBonus))
  }));
  const result = [];

  function build(groupIndex, remaining, menu) {
    if (groupIndex === groups.length) {
      if (remaining === 0) result.push(menu);
      return;
    }

    const group = groups[groupIndex].dishes;
    const laterCapacity = groups
      .slice(groupIndex + 1)
      .reduce((sum, item) => sum + item.dishes.length, 0);
    const minCount = Math.max(0, remaining - laterCapacity);
    const maxCount = Math.min(group.length, remaining);

    for (let count = minCount; count <= maxCount; count++) {
      build(groupIndex + 1, remaining - count, [...menu, ...group.slice(0, count)]);
    }
  }

  build(0, size, []);
  return result;
}

// ── RESULTS ────────────────────────────────────────────────────────────────
function showError(key, variables = {}) {
  lastView = { type: 'error', key, variables };
  document.getElementById('resultsArea').innerHTML = `
    <div class="results-placeholder">
      <div class="placeholder-icon">⚠️</div>
      <p style="color:var(--red)">${I18N.t(key, variables)}</p>
    </div>`;
}

function showResults(data) {
  lastView = { type: 'results', data };
  // The trend the run used, not the current field, since results can be redrawn later.
  const { trendCategory, trendBonus } = data;
  const trafficRatio = data.traffic / 100;

  const trendHtml = trendCategory
    ? `<div style="font-family:var(--mono);font-size:0.78rem;color:var(--accent);margin-bottom:0.5rem">🔥 ${I18N.t('results.trend', { category: trendLabel(trendCategory), bonus: trendBonus.toFixed(2) })}</div>`
    : '';

  // What changed since the previous trend day's setup.
  const base = data.baseline;
  const isNewDish = name => base && !base.dishes.includes(name);
  const isNewChar = name => base && name !== 'Hotori Cat Decor' && !base.chars.includes(name);
  const currentChars = data.log.map(l => l.name);
  const dishOrder = new Map(masterData.dishes.map((d, i) => [d.name, i]));
  const charOrder = new Map(getAllCharacters().map((c, i) => [c.name, i]));
  const byOrder = order => (a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity);
  const removedDishes = base ? base.dishes.filter(n => !data.dishes.some(d => d.name === n)).sort(byOrder(dishOrder)) : [];
  const removedChars  = base ? base.chars.filter(n => !currentChars.includes(n)).sort(byOrder(charOrder)) : [];
  // Pair each new dish/character with one it replaces, so a row reads "old → new".
  // Dishes of the same type are paired first; the rest pair up in game order.
  // Whatever is left over keeps a NEW badge or goes on a "Swap out" line.
  const pairUp = (added, removed, sameKind = () => false) => {
    const pairs = new Map();
    const left = [...removed];
    for (const pass of [true, false]) {
      added.forEach(a => {
        if (pairs.has(a)) return;
        const i = left.findIndex(r => !pass || sameKind(a, r));
        if (i >= 0) pairs.set(a, left.splice(i, 1)[0]);
      });
    }
    return { pairs, unpaired: left };
  };
  const dishType = name => masterData.dishes.find(d => d.name === name)?.type;
  const dishSwaps = pairUp(
    data.dishes.map(d => d.name).filter(isNewDish).sort(byOrder(dishOrder)),
    removedDishes, (a, b) => dishType(a) === dishType(b));
  const charSwaps = pairUp(currentChars.filter(isNewChar).sort(byOrder(charOrder)), removedChars);
  const newBadge = `<span class="swap-badge">${I18N.t('changes.swapIn')}</span>`;
  // Marker shown before a new dish/character's name: "old →" when paired, otherwise after it a NEW badge.
  const swapFrom = (swaps, name, label) => swaps.pairs.has(name)
    ? `<span class="swap-from">${label(swaps.pairs.get(name))}</span><span class="swap-arrow">→</span>`
    : '';
  const swapBadge = (swaps, isNew, name) => isNew(name) && !swaps.pairs.has(name) ? newBadge : '';
  let changesHtml = '';
  if (base) {
    const vars = { date: formatTrendDay(base.day), trend: base.trend ? trendLabel(base.trend) : I18N.t('settings.none') };
    const nDishes = data.dishes.filter(d => isNewDish(d.name)).length;
    const nChars  = data.log.filter(l => isNewChar(l.name)).length;
    changesHtml = (nDishes || nChars || removedDishes.length || removedChars.length)
      ? `<div class="result-changes">🔁 ${I18N.t(data.preview ? 'changes.previewSince' : 'changes.since', vars)}<br><span>${I18N.t('changes.count', { dishes: nDishes, chars: nChars })}</span></div>`
      : `<div class="result-changes unchanged">✓ ${I18N.t(data.preview ? 'changes.previewNone' : 'changes.none', vars)}</div>`;
  }
  const previewHtml = data.preview
    ? `<div class="result-preview">👁 ${I18N.t('results.preview')}</div>`
    : '';
  const swapOutHtml = (key, names, label) => names.length
    ? `<div class="swap-out">↩ ${I18N.t(key, { list: names.map(label).join(I18N.t('common.listSep')) })}</div>`
    : '';

  const statsHtml = `
    <div class="result-stat-row">
      <div class="result-stat">
        <div class="result-stat-label">${I18N.t('results.traffic')}</div>
        <div class="result-stat-value">${data.traffic.toFixed(2)}</div>
      </div>
      <div class="result-stat">
        <div class="result-stat-label">${I18N.t('results.priceBuff')}</div>
        <div class="result-stat-value">+${data.priceBuff.toFixed(2)}</div>
      </div>
      <div class="result-stat">
        <div class="result-stat-label">${I18N.t('results.priceMultiplier')}</div>
        <div class="result-stat-value">×${data.priceMultiplier.toFixed(3)}</div>
      </div>
      <div class="result-stat" style="border-color:var(--accent);background:rgba(245,166,35,0.06)">
        <div class="result-stat-label">${I18N.t('results.displayedIncome')}</div>
        <div class="result-stat-value">${data.income.toFixed(2)} <span style="font-size:0.7rem;color:var(--text3)">${I18N.t('unit.fonsPerHour')}</span></div>
      </div>
      <div class="result-stat" style="border-color:var(--accent);background:rgba(245,166,35,0.06)">
        <div class="result-stat-label">${I18N.t('results.actualIncome')}</div>
        <div class="result-stat-value">${(data.income * (1 + settings.popularityBonus)).toFixed(2)} <span style="font-size:0.7rem;color:var(--text3)">${I18N.t('unit.fonsPerHour')}</span></div>
      </div>
    </div>`;

  // Show the menu in game order (data.js order) rather than the optimizer's type/price grouping.
  const sortedDishes = [...data.dishes].sort((a, b) => dishOrder.get(a.name) - dishOrder.get(b.name));

  const dishesHtml = `
    <div class="result-section-title">🍽️ ${I18N.t('results.bestMenu')}</div>
    <div class="result-menu">
      ${sortedDishes.map(d => {
        const finalPrice = (d.basePrice + data.priceBuff) * data.priceMultiplier + d.trendBonus;
        return `
          <div class="result-dish${isNewDish(d.name) ? ' swap-in' : ''}">
            <div class="result-dish-name">
              ${swapFrom(dishSwaps, d.name, n => I18N.data('dishes', n))}
              ${d.isTrending ? '<span class="trend-badge">🔥</span>' : ''}
              <span class="dish-label">${I18N.data('dishes', d.name)}</span>
              ${swapBadge(dishSwaps, isNewDish, d.name)}
              <span style="font-size:0.7rem;color:var(--text3);font-family:var(--mono)">${I18N.data('dishTypes', d.type)}</span>
            </div>
            <div style="display:flex;gap:1rem;font-family:var(--mono);font-size:0.8rem">
              <span class="result-dish-price">${finalPrice.toFixed(2)} Fons</span>
              <span class="result-dish-income">${(finalPrice * trafficRatio).toFixed(2)}${I18N.t('unit.perHour')}</span>
            </div>
          </div>`;
      }).join('')}
    </div>
    ${swapOutHtml('changes.swapOutDishes', dishSwaps.unpaired, n => I18N.data('dishes', n))}`;

  // Show buffs in game order (data.js order, then custom characters), with Hotori Cat Decor last.
  const logRank = e => e.name === 'Hotori Cat Decor' ? Infinity
    : (charOrder.get(e.name) ?? Number.MAX_SAFE_INTEGER);
  const sortedLog = [...data.log].sort((a, b) => logRank(a) - logRank(b));

  const logHtml = sortedLog.length > 0 ? `
    <div class="result-section-title" style="margin-top:1rem">👥 ${I18N.t('results.characterBuffs')}</div>
    <div class="result-log">
      ${sortedLog.map(e => {
        const nameLabel = e.name === 'Hotori Cat Decor' ? I18N.data('decorations', e.name) : characterLabel(e.name);
        return `
        <div class="log-entry${isNewChar(e.name) ? ' swap-in' : ''}">
          <span class="log-name">${swapFrom(charSwaps, e.name, characterLabel)}${nameLabel}${swapBadge(charSwaps, isNewChar, e.name) ? ' ' + newBadge : ''}</span>
          <span class="log-buffs">${e.buffs.map(buff => I18N.t(buff.key, { value: buff.value })).join(I18N.t('common.and'))}</span>
        </div>`;
      }).join('')}
    </div>` : '';
  const charSwapOutHtml = swapOutHtml('changes.swapOutChars', charSwaps.unpaired, characterLabel);

  document.getElementById('resultsArea').innerHTML = `
    <div class="results-output">${trendHtml}${previewHtml}${changesHtml}${statsHtml}${dishesHtml}${logHtml}${charSwapOutHtml}</div>`;
}

function characterLabel(name) {
  return isCustomCharacterName(name) ? name : I18N.data('characters', name);
}

function formatTrendDay(day) {
  const locale = I18N.getLanguage() === 'zh-CN' ? 'zh-CN' : 'en-US';
  return new Date(day * DAY_MS).toLocaleDateString(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

// ── START ──────────────────────────────────────────────────────────────────
document.getElementById('languageSelect').addEventListener('change', event => {
  I18N.setLanguage(event.target.value);
});

document.addEventListener('languagechange', () => {
  populateTrendDropdown();
  renderDishes();
  renderCharacters();
  updateRosterSummary();
  renderRotation();
  renderPopularityHint();
  if (lastView?.type === 'results') showResults(lastView.data);
  if (lastView?.type === 'error') showError(lastView.key, lastView.variables);
});

init();
