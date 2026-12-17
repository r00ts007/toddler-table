// ============================================================
// MY KITCHEN — your own recipes + optional sign-in and sync (2026-12-06)
// ============================================================
// Loaded after app_bundle.js. Everything here works signed out and offline:
// recipes you build are saved on this device first. Signing in (optional)
// copies your saved data to your account so it follows you to other devices.
//
// Sign-in uses Supabase (email + 6-digit code). It stays switched off until
// supabase-config.js holds the project's URL and public "anon" key; until
// then the Account tab says sign-in isn't available yet.
//
// What syncs: favorites, allergen filters, grocery list, age setting,
// household counts, weekly-reset checks, and your own recipes.
(function () {
  'use strict';

  const CFG = window.ROOTS_SUPABASE || {};
  const CONFIGURED = !!(CFG.url && CFG.anonKey);
  // 'password' = email + password (works with Supabase's default emails).
  // 'code' = emailed 6-digit code; needs custom email (SMTP) set up first.
  const SIGN_IN_MODE = CFG.signIn === 'code' ? 'code' : 'password';
  const TABLE = 'roots_user_data';
  const AUTH_STORAGE_KEY = 'roots_auth';
  const RECIPES_KEY = 'roots_my_recipes';
  const META_KEY = 'roots_sync_meta';
  const REOPEN_KEY = 'roots_kitchen_reopen';
  // App settings that follow you between devices. The app reads these once at
  // start-up, so a newer copy from another device is applied on the next load.
  const AVOID_KEY = 'roots_custom_avoid';
  const SYNC_NEEDS_PREF = 'roots_sync_needs'; // this device only; never synced
  const SYNC_KEYS = ['roots_favorites', 'roots_allergen_filters', AVOID_KEY, 'roots_grocery', 'roots_household', 'roots_age', 'roots_offline_checks'];
  // A family's food needs can reveal a child's allergies, so they stay on the
  // device unless the parent turns on "also sync our family's food needs".
  const NEEDS_KEYS = new Set(['roots_allergen_filters', AVOID_KEY]);
  const SYNC_SET = new Set(SYNC_KEYS);
  function syncNeeds() { return lsGetEarly(SYNC_NEEDS_PREF) === '1'; }
  function activeSyncKeys() { return SYNC_KEYS.filter(k => syncNeeds() || !NEEDS_KEYS.has(k)); }
  function lsGetEarly(k) { try { return Storage.prototype.getItem.call(localStorage, k); } catch (_) { return null; } }

  // Same lists the app's own filters use, so warnings line up.
  const ALLERGENS = ['Egg', 'Fish', 'Soy', 'Gluten', 'Sesame', 'Peanut', 'Sunflower', 'Coconut'];
  const FORMULAS = ['Porridge', 'Bowl', 'Stew', 'Spread', 'Cake/Patty', 'Leftover', 'Other'];
  const MEALS = [['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner'], ['snack', 'Snack']];
  // The book's five nutritional jobs, in the glossary's own words (shortened).
  const BLOCKS = [
    ['anchor', 'Anchor', 'protein / iron-rich foundation — fish, eggs, lentils, beans, chickpeas, tofu'],
    ['energy', 'Energy', 'grain, starch or root — rice, oats, quinoa, potato, sweet potato, plantain, pasta'],
    ['color', 'Color', 'fruits and vegetables'],
    ['fat', 'Fat', 'avocado, olive oil, tahini, nut and seed butters, fatty fish'],
    ['cover', 'Cover', 'planned sources of calcium, vitamin D, B12 and iodine']
  ];
  const AGES = [['1-3', 'Ages 1–3'], ['4-6', 'Ages 4–6'], ['7+', 'Ages 7+']];

  // ---------- storage (raw prototype methods, so our own writes aren't
  // mistaken for user edits) ----------
  const SP = Storage.prototype;
  const rawGet = SP.getItem, rawSet = SP.setItem, rawRemove = SP.removeItem;
  function lsGet(k) { try { return rawGet.call(localStorage, k); } catch (_) { return null; } }
  function lsSet(k, v) { try { rawSet.call(localStorage, k, v); return true; } catch (_) { return false; } }
  function lsRemove(k) { try { rawRemove.call(localStorage, k); } catch (_) {} }
  function readJSON(k, fallback) { try { const s = lsGet(k); return s ? JSON.parse(s) : fallback; } catch (_) { return fallback; } }

  function readMeta() {
    const m = readJSON(META_KEY, null) || {};
    if (!m.t || typeof m.t !== 'object') m.t = {};
    return m;
  }
  function writeMeta(m) { lsSet(META_KEY, JSON.stringify(m)); }

  // Note every change the app makes to a synced setting, with the time, so
  // the newer copy wins when two devices disagree.
  try {
    SP.setItem = function (k, v) {
      const watch = this === localStorage && SYNC_SET.has(k);
      const before = watch ? rawGet.call(this, k) : null;
      rawSet.call(this, k, v);
      if (watch && before !== String(v)) markDirty(k);
    };
    SP.removeItem = function (k) {
      const watch = this === localStorage && SYNC_SET.has(k);
      rawRemove.call(this, k);
      if (watch) markDirty(k);
    };
  } catch (_) { /* storage blocked: nothing to track */ }

  function markDirty(k) {
    const m = readMeta();
    m.t[k] = Date.now();
    writeMeta(m);
    schedulePush();
  }

  // ---------- helpers ----------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function uid() {
    try { if (crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (_) {}
    return 'r-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  function lines(text) { return String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean); }
  function fmtTime(ms) {
    if (!ms) return '';
    try { return new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch (_) { return new Date(ms).toISOString(); }
  }
  function excludedAllergens() {
    try { return (typeof AppState !== 'undefined' && AppState.getState().excludedAllergens) || []; } catch (_) { return []; }
  }

  // ---------- your recipes (device first) ----------
  const Recipes = {
    raw() { const a = readJSON(RECIPES_KEY, []); return Array.isArray(a) ? a.filter(r => r && r.id) : []; },
    all() { return this.raw().filter(r => !r.deleted).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)); },
    get(id) { return this.raw().find(r => r.id === id && !r.deleted) || null; },
    write(list) {
      if (!lsSet(RECIPES_KEY, JSON.stringify(list))) { toast('Could not save on this device — storage may be full or blocked.'); return false; }
      schedulePush();
      return true;
    },
    save(rec) {
      const list = this.raw();
      const i = list.findIndex(r => r.id === rec.id);
      rec.updatedAt = Date.now();
      if (i > -1) list[i] = rec; else list.push(rec);
      return this.write(list);
    },
    remove(id) {
      // Keep a small "deleted" marker so the deletion reaches your other devices.
      const list = this.raw().map(r => r.id === id ? { id, deleted: true, updatedAt: Date.now() } : r);
      return this.write(list);
    }
  };

  // ---------- Supabase client (loaded only when needed) ----------
  let client = null, session = null, libPromise = null;
  const sync = { busy: false, again: false, timer: null, status: 'idle', error: '', pendingRemote: false };

  function loadLib() {
    if (window.supabase && window.supabase.createClient) return Promise.resolve();
    if (libPromise) return libPromise;
    libPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = './vendor/supabase.js';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { libPromise = null; reject(new Error('Sign-in could not load. Check your connection and try again.')); };
      document.head.appendChild(s);
    });
    return libPromise;
  }

  async function ensureClient() {
    if (!CONFIGURED) return null;
    if (client) return client;
    await loadLib();
    client = window.supabase.createClient(CFG.url, CFG.anonKey, {
      auth: { storageKey: AUTH_STORAGE_KEY, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
    });
    const { data } = await client.auth.getSession();
    session = (data && data.session) || null;
    client.auth.onAuthStateChange((_event, s) => {
      const was = !!session;
      session = s || null;
      if (was !== !!session) refreshPanel();
    });
    return client;
  }

  function hasStoredSession() { return !!lsGet(AUTH_STORAGE_KEY); }

  // ---------- sync ----------
  function schedulePush() {
    if (!session) return;
    clearTimeout(sync.timer);
    sync.timer = setTimeout(() => syncNow('push'), 2500);
  }

  function mergeRecipes(localList, remoteMap) {
    const out = {};
    localList.forEach(r => { out[r.id] = r; });
    Object.keys(remoteMap || {}).forEach(id => {
      const r = remoteMap[id];
      if (!r || !r.id) return;
      if (!out[id] || (r.updatedAt || 0) > (out[id].updatedAt || 0)) out[id] = r;
    });
    return out;
  }

  function unionJSONArrays(a, b) {
    try {
      const x = JSON.parse(a), y = JSON.parse(b);
      if (Array.isArray(x) && Array.isArray(y)) return JSON.stringify(Array.from(new Set(x.concat(y))));
    } catch (_) {}
    return null;
  }

  // reason: 'start' | 'signin' | 'manual' apply newer settings from your other
  // devices right away (the page reloads once so the app picks them up).
  // 'push' (after an edit, coming back online, returning to the tab) never
  // reloads under you: newer settings wait, and the Account tab offers them.
  async function syncNow(reason) {
    if (!session || !client) return;
    if (!navigator.onLine) { setStatus('offline'); return; }
    if (sync.busy) { sync.again = true; return; }
    sync.busy = true;
    setStatus('syncing');
    try {
      const userId = session.user.id;
      const res = await client.from(TABLE).select('data').eq('user_id', userId).maybeSingle();
      if (res.error) throw res.error;
      const remote = (res.data && res.data.data) || {};
      const rKeys = remote.keys || {};
      const meta = readMeta();
      const now = Date.now();
      const firstSyncPending = readMeta().userId !== userId;
      // A device's first sync with an account always applies right away (one reload).
      const applyNow = firstSyncPending || reason === 'start' || reason === 'signin' || reason === 'manual';
      const merged = { v: 1, keys: {}, recipes: {} };
      const toApply = {};
      let pending = false;

      // First sync of this device with this account: lists from both sides
      // are combined (nothing saved on either device is lost); for other
      // settings the account's copy wins. After that, the newest change wins.
      const firstSync = meta.userId !== userId;
      activeSyncKeys().forEach(k => {
        const L = lsGet(k);
        const lt = meta.t[k] || 0;
        const R = rKeys[k];
        if (firstSync && R) {
          let v = R.v;
          if (L !== null && R.v !== L) {
            const u = k === 'roots_favorites' ? unionJSONArrays(L, R.v) : k === 'roots_grocery' ? unionGrocery(L, R.v) : null;
            if (u) v = u;
          }
          merged.keys[k] = v === R.v ? R : { v, t: now };
          if (v !== L) { toApply[k] = merged.keys[k]; }
          return;
        }
        if (R && R.t > lt && R.v !== L) {
          merged.keys[k] = R;
          if (applyNow) toApply[k] = R; else pending = true;
        } else if (L !== null) {
          merged.keys[k] = { v: L, t: lt || now };
          if (!lt) meta.t[k] = merged.keys[k].t;
        } else if (R) {
          merged.keys[k] = R;
        }
      });

      // Food needs not synced from this device: leave whatever another device
      // saved to the account untouched.
      NEEDS_KEYS.forEach(k => { if (!merged.keys[k] && !activeSyncKeys().includes(k) && rKeys[k]) merged.keys[k] = rKeys[k]; });

      const localRecipes = Recipes.raw();
      merged.recipes = mergeRecipes(localRecipes, remote.recipes);
      const mergedList = Object.keys(merged.recipes).map(id => merged.recipes[id]);
      const recipesChanged = JSON.stringify(sortById(mergedList)) !== JSON.stringify(sortById(localRecipes));
      if (recipesChanged) lsSet(RECIPES_KEY, JSON.stringify(mergedList));

      const remoteComparable = JSON.stringify({ v: 1, keys: sortKeys(rKeys), recipes: sortKeys(remote.recipes || {}) });
      const mergedComparable = JSON.stringify({ v: 1, keys: sortKeys(merged.keys), recipes: sortKeys(merged.recipes) });
      if (remoteComparable !== mergedComparable) {
        const up = await client.from(TABLE).upsert({ user_id: userId, data: merged, updated_at: new Date().toISOString() });
        if (up.error) throw up.error;
      }

      Object.keys(toApply).forEach(k => {
        if (toApply[k].v === null || toApply[k].v === undefined) lsRemove(k); else lsSet(k, toApply[k].v);
        meta.t[k] = toApply[k].t;
      });
      meta.lastSync = Date.now();
      meta.userId = userId;
      writeMeta(meta);
      sync.pendingRemote = pending;
      setStatus('synced');

      if (Object.keys(toApply).length) {
        // The app reads these settings at start-up — reload once to show them.
        try { sessionStorage.setItem(REOPEN_KEY, isOpen() ? state.tab : ''); } catch (_) {}
        location.reload();
        return;
      }
      if (recipesChanged && isOpen() && state.tab === 'recipes' && state.view !== 'edit') render();
    } catch (err) {
      sync.error = friendlyError(err);
      setStatus('error');
    } finally {
      sync.busy = false;
      if (sync.again) { sync.again = false; setTimeout(() => syncNow('push'), 300); }
    }
  }

  function unionGrocery(a, b) {
    try {
      const x = JSON.parse(a), y = JSON.parse(b);
      if (!x || !y || !Array.isArray(x.items) || !Array.isArray(y.items)) return null;
      const items = y.items.slice();
      x.items.forEach(it => { if (it && !items.some(o => o && o.key === it.key)) items.push(it); });
      return JSON.stringify({ version: y.version || x.version || 2, items, checked: Object.assign({}, y.checked || {}, x.checked || {}) });
    } catch (_) { return null; }
  }

  function sortById(list) { return list.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); }
  function sortKeys(obj) { const o = {}; Object.keys(obj || {}).sort().forEach(k => { o[k] = obj[k]; }); return o; }

  function friendlyError(err) {
    const msg = (err && (err.message || err.error_description || err.msg)) || String(err || '');
    if (/fetch|network|Failed to load|load/i.test(msg)) return 'Couldn’t reach the sync service. Your changes are safe on this device and will sync later.';
    if (/expired|invalid.*(token|otp|code)|otp.*(invalid|expired)/i.test(msg)) return 'That code didn’t work — it may have expired. Request a new code and try again.';
    if (/rate|seconds|too many/i.test(msg)) return 'Please wait a minute before asking for another code.';
    if (/JWT|not authenticated|401|403|permission|policy/i.test(msg)) return 'Your sign-in has expired. Sign out and sign in again.';
    return 'Something went wrong while syncing. Your data is still saved on this device.';
  }

  function setStatus(s) {
    sync.status = s;
    if (s !== 'error') sync.error = '';
    const el = document.getElementById('kitchen-sync-status');
    if (el) el.textContent = statusText();
  }
  function statusText() {
    const meta = readMeta();
    switch (sync.status) {
      case 'syncing': return 'Syncing…';
      case 'offline': return 'You’re offline. Changes are saved on this device and will sync when you’re back online.';
      case 'error': return sync.error;
      default:
        return meta.lastSync ? `Last synced ${fmtTime(meta.lastSync)}.` : 'Not synced yet.';
    }
  }

  // ---------- panel ----------
  const state = { tab: 'recipes', view: 'list', id: null, draft: null, confirm: null, account: { step: 'email', email: '', msg: '', busy: false } };

  function el(id) { return document.getElementById(id); }
  function isOpen() { const p = el('kitchen-panel'); return !!(p && p.classList.contains('open')); }

  function buildPanel() {
    if (el('kitchen-panel')) return;
    const panel = document.createElement('div');
    panel.className = 'kitchen-panel';
    panel.id = 'kitchen-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-labelledby', 'kitchen-title');
    panel.setAttribute('aria-modal', 'false');
    panel.setAttribute('aria-hidden', 'true');
    panel.inert = true;
    panel.innerHTML = `
      <div class="kitchen-header">
        <h2 id="kitchen-title">🍲 My Kitchen</h2>
        <button type="button" class="kitchen-close" id="close-kitchen" aria-label="Close My Kitchen">✕</button>
      </div>
      <div class="kitchen-tabs" role="tablist" aria-label="My Kitchen">
        <button type="button" role="tab" id="kitchen-tab-recipes" aria-controls="kitchen-body" data-tab="recipes">My recipes</button>
        <button type="button" role="tab" id="kitchen-tab-needs" aria-controls="kitchen-body" data-tab="needs">Family needs</button>
        <button type="button" role="tab" id="kitchen-tab-account" aria-controls="kitchen-body" data-tab="account">Account &amp; sync</button>
      </div>
      <div class="kitchen-body" id="kitchen-body" role="tabpanel" tabindex="-1"></div>`;
    document.body.appendChild(panel);

    el('close-kitchen').addEventListener('click', closePanel);
    panel.querySelectorAll('.kitchen-tabs [data-tab]').forEach(b => b.addEventListener('click', () => {
      captureDraft();
      state.tab = b.getAttribute('data-tab');
      state.confirm = null;
      render();
      if (state.tab === 'account') prepareAccount();
    }));
    panel.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key) || !e.target.matches('[role="tab"]')) return;
      const tabs = Array.from(panel.querySelectorAll('[role="tab"]'));
      const i = tabs.indexOf(e.target);
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      next.focus(); next.click();
    });
    panel.addEventListener('click', onPanelClick);
    panel.addEventListener('submit', onPanelSubmit);
  }

  function openPanel(tab) {
    buildPanel();
    if (tab) state.tab = tab;
    const panel = el('kitchen-panel');
    if (panel.classList.contains('open')) { render(); return; }
    // Close the mobile Plan / Contents drawers first so only one drawer holds the screen.
    try { if (typeof isMobile === 'function' && isMobile()) { if (typeof closeTools === 'function') closeTools(); if (typeof closeSidebar === 'function') closeSidebar(); } } catch (_) {}
    try { if (typeof closeGroceryPanel === 'function') closeGroceryPanel(); } catch (_) {}
    render();
    panel.inert = false;
    panel.classList.add('open');
    panel.setAttribute('aria-hidden', 'false');
    if (typeof OverlayLock !== 'undefined') OverlayLock.acquire();
    if (typeof FocusManager !== 'undefined') FocusManager.trap(panel);
    setTimeout(() => { const c = el('close-kitchen'); if (c && isOpen() && !panel.contains(document.activeElement)) c.focus(); }, 100);
    syncHeaderButton();
    if (state.tab === 'account') prepareAccount();
  }

  function closePanel() {
    const panel = el('kitchen-panel');
    if (!panel) return;
    const wasOpen = panel.classList.contains('open');
    captureDraft();
    panel.classList.remove('open');
    panel.setAttribute('aria-hidden', 'true');
    panel.inert = true;
    if (wasOpen && typeof OverlayLock !== 'undefined') OverlayLock.release();
    if (typeof FocusManager !== 'undefined') FocusManager.release(panel);
    syncHeaderButton();
  }

  function syncHeaderButton() {
    const b = el('toggle-kitchen');
    if (b) b.setAttribute('aria-expanded', isOpen() ? 'true' : 'false');
  }

  // Background events (sign-in state, sync) never redraw a recipe form the
  // parent is typing in.
  function refreshPanel() {
    if (isOpen() && !(state.tab === 'recipes' && state.view === 'edit')) render();
    updateBadge();
  }

  function render() {
    const body = el('kitchen-body');
    if (!body) return;
    // Keep what's typed and where the cursor is across a redraw.
    const act = document.activeElement;
    const keep = act && body.contains(act) && act.id && /^(INPUT|TEXTAREA|SELECT)$/.test(act.tagName)
      ? { id: act.id, s: act.selectionStart, e: act.selectionEnd } : null;
    if (state.tab === 'recipes' && state.view === 'edit' && el('kitchen-form')) captureDraft();
    document.querySelectorAll('#kitchen-panel [role="tab"]').forEach(t => {
      const on = t.getAttribute('data-tab') === state.tab;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      t.classList.toggle('active', on);
    });
    body.setAttribute('aria-labelledby', 'kitchen-tab-' + state.tab);
    const where = state.tab + ':' + state.view + ':' + (state.id || '');
    body.innerHTML = state.tab === 'account' ? renderAccount() : state.tab === 'needs' ? renderNeeds() : renderRecipes();
    if (where !== state.lastWhere) body.scrollTop = 0; // new screen starts at the top
    state.lastWhere = where;
    if (state.focus) {
      const f = body.querySelector(state.focus);
      state.focus = null;
      if (f) f.focus();
    } else if (keep) {
      const f = el(keep.id);
      if (f) { f.focus(); try { if (keep.s != null) f.setSelectionRange(keep.s, keep.e); } catch (_) {} }
    }
  }

  // ----- recipes views -----
  function renderRecipes() {
    if (state.view === 'edit') return renderForm();
    if (state.view === 'detail') {
      const r = Recipes.get(state.id);
      if (r) return renderDetail(r);
      state.view = 'list';
    }
    const list = Recipes.all();
    const ex = excludedAllergens();
    const intro = `<p class="kitchen-hint">Build your own recipes with the book's five jobs — Anchor, Energy, Color, Fat and Cover. They're saved on this device${session ? ' and synced to your account' : ''}.</p>`;
    const add = `<button type="button" class="kitchen-btn primary" data-act="new">＋ Build a recipe</button>`;
    if (!list.length) {
      return `${intro}${add}<div class="kitchen-empty">No recipes yet. Tap “Build a recipe” to save your first family favorite.</div>`;
    }
    const items = list.map(r => {
      const warn = (r.contains || []).filter(a => ex.includes(a));
      return `<li><button type="button" class="kitchen-recipe-row" data-act="open" data-id="${esc(r.id)}">
        <span class="kr-name">${esc(r.name)}</span>
        <span class="kr-meta">${esc([r.formula && r.formula !== 'Other' ? 'Roots ' + r.formula : '', mealLabel(r.meal)].filter(Boolean).join(' · '))}</span>
        ${warn.length ? `<span class="kr-warn">⚠️ Contains ${esc(warn.join(', '))} (you filter these out)</span>` : ''}
      </button></li>`;
    }).join('');
    return `${intro}${add}<ul class="kitchen-recipe-list" aria-label="Your recipes">${items}</ul>`;
  }

  function mealLabel(m) { const f = MEALS.find(x => x[0] === m); return f ? f[1] : ''; }

  function renderDetail(r) {
    const ex = excludedAllergens();
    const contains = r.contains || [];
    const warn = contains.filter(a => ex.includes(a));
    const blocks = BLOCKS.filter(b => r.blocks && r.blocks[b[0]]).map(b => `<li><strong>${b[1]}:</strong> ${esc(r.blocks[b[0]])}</li>`).join('');
    const ages = AGES.filter(a => r.ages && r.ages[a[0]]).map(a => `<li><strong>${a[1]}:</strong> ${esc(r.ages[a[0]])}</li>`).join('');
    const tags = [r.formula && r.formula !== 'Other' ? `Roots ${r.formula}` : '', mealLabel(r.meal)].filter(Boolean).map(t => `<span class="badge-tag">${esc(t)}</span>`).join(' ');
    const allergenTags = contains.length || r.otherAllergens
      ? contains.map(a => `<span class="badge-tag allergen">⚠️ ${esc(a)}</span>`).join(' ') + (r.otherAllergens ? ` <span class="badge-tag allergen">⚠️ ${esc(r.otherAllergens)}</span>` : '')
      : '<span class="kitchen-muted">No allergens marked.</span>';
    const confirm = state.confirm === 'delete'
      ? `<div class="kitchen-confirm" role="alertdialog" aria-labelledby="kc-del-title">
          <p id="kc-del-title"><strong>Delete “${esc(r.name)}”?</strong> This removes it from this device${session ? ' and your account' : ''}. It can't be undone.</p>
          <button type="button" class="kitchen-btn danger" data-act="delete-yes" data-id="${esc(r.id)}">Delete</button>
          <button type="button" class="kitchen-btn" data-act="delete-no">Keep it</button>
        </div>` : '';
    return `
      <button type="button" class="kitchen-back" data-act="list">← All my recipes</button>
      <article class="kitchen-recipe" aria-labelledby="kr-title">
        <h3 id="kr-title" tabindex="-1">${esc(r.name)}</h3>
        <div class="kitchen-tags">${tags}</div>
        <p class="kitchen-note">Your own recipe — not one of the book's reviewed recipes. Before serving children under 4, check textures and shapes against <button type="button" class="kitchen-link" data-act="safety">Toddler Safety at a Glance</button>.</p>
        ${warn.length ? `<p class="kitchen-warn" role="note">⚠️ This recipe contains ${esc(warn.join(', '))}, which you've chosen to filter out of the book's recipes.</p>` : ''}
        <div class="kitchen-allergens"><strong>Contains:</strong> ${allergenTags}</div>
        ${blocks ? `<h4>Building blocks</h4><ul>${blocks}</ul>` : ''}
        ${r.ingredients && r.ingredients.length ? `<h4>Ingredients</h4><ul>${r.ingredients.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}
        ${r.method && r.method.length ? `<h4>Method</h4><ol>${r.method.map(i => `<li>${esc(i)}</li>`).join('')}</ol>` : ''}
        ${ages ? `<h4>One meal, adapted</h4><ul>${ages}</ul>` : ''}
        ${r.notes ? `<h4>Notes</h4><p>${esc(r.notes).replace(/\n/g, '<br>')}</p>` : ''}
      </article>
      <div class="kitchen-actions">
        <button type="button" class="kitchen-btn primary" data-act="edit" data-id="${esc(r.id)}">Edit</button>
        <button type="button" class="kitchen-btn" data-act="grocery" data-id="${esc(r.id)}" ${r.ingredients && r.ingredients.length ? '' : 'disabled'}>🛒 Add to grocery list</button>
        <button type="button" class="kitchen-btn danger-outline" data-act="delete" data-id="${esc(r.id)}">Delete</button>
      </div>
      ${confirm}`;
  }

  function blankRecipe() {
    return { id: '', name: '', formula: 'Bowl', meal: 'dinner', blocks: {}, ingredients: [], method: [], ages: {}, contains: [], otherAllergens: '', notes: '' };
  }

  function renderForm() {
    const r = state.draft || blankRecipe();
    const isNew = !r.id;
    const opt = (v, cur, label) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label || v)}</option>`;
    return `
      <button type="button" class="kitchen-back" data-act="${isNew ? 'list' : 'cancel-edit'}">← ${isNew ? 'All my recipes' : 'Back to recipe'}</button>
      <form class="kitchen-form" id="kitchen-form" novalidate aria-labelledby="kf-title">
        <h3 id="kf-title" tabindex="-1">${isNew ? 'Build a recipe' : 'Edit recipe'}</h3>
        <div class="kf-error" id="kf-error" role="alert"></div>
        <label for="kf-name">Recipe name <span class="kf-req">(required)</span></label>
        <input id="kf-name" name="name" type="text" maxlength="120" autocomplete="off" value="${esc(r.name)}" required>
        <div class="kf-row">
          <div><label for="kf-formula">Roots formula</label>
            <select id="kf-formula" name="formula">${FORMULAS.map(f => opt(f, r.formula, f === 'Other' ? 'Other / none' : f)).join('')}</select></div>
          <div><label for="kf-meal">Meal</label>
            <select id="kf-meal" name="meal">${MEALS.map(m => opt(m[0], r.meal, m[1])).join('')}</select></div>
        </div>
        <fieldset class="kf-blocks"><legend>Building blocks <span class="kf-opt">(optional)</span></legend>
          <p class="kitchen-hint">What does each of the five jobs in this meal? Leave any blank.</p>
          ${BLOCKS.map(b => `<label for="kf-b-${b[0]}">${b[1]} <span class="kf-desc">— ${esc(b[2])}</span></label>
            <input id="kf-b-${b[0]}" name="b-${b[0]}" type="text" maxlength="160" autocomplete="off" value="${esc((r.blocks || {})[b[0]] || '')}">`).join('')}
        </fieldset>
        <label for="kf-ingredients">Ingredients <span class="kf-desc">— one per line, e.g. “½ cup cooked lentils”</span></label>
        <textarea id="kf-ingredients" name="ingredients" rows="6">${esc((r.ingredients || []).join('\n'))}</textarea>
        <label for="kf-method">Method <span class="kf-desc">— one step per line</span></label>
        <textarea id="kf-method" name="method" rows="5">${esc((r.method || []).join('\n'))}</textarea>
        <fieldset><legend>One meal, adapted <span class="kf-opt">(optional)</span></legend>
          <p class="kitchen-hint">How you change texture or portion for each age.</p>
          ${AGES.map(a => `<label for="kf-age-${a[0].replace('+', 'plus')}">${a[1]}</label>
            <input id="kf-age-${a[0].replace('+', 'plus')}" name="age-${a[0]}" type="text" maxlength="200" autocomplete="off" value="${esc((r.ages || {})[a[0]] || '')}">`).join('')}
        </fieldset>
        <fieldset><legend>Contains</legend>
          <div class="kf-checks">${ALLERGENS.map(a => `<label class="kf-check"><input type="checkbox" name="contains" value="${a}"${(r.contains || []).includes(a) ? ' checked' : ''}> ${a}</label>`).join('')}</div>
          <label for="kf-other-allergens">Other allergens</label>
          <input id="kf-other-allergens" name="otherAllergens" type="text" maxlength="120" autocomplete="off" value="${esc(r.otherAllergens || '')}" placeholder="e.g. tree nuts, shellfish">
        </fieldset>
        <label for="kf-notes">Notes</label>
        <textarea id="kf-notes" name="notes" rows="3">${esc(r.notes || '')}</textarea>
        <div class="kitchen-actions">
          <button type="submit" class="kitchen-btn primary">Save recipe</button>
          <button type="button" class="kitchen-btn" data-act="${isNew ? 'list' : 'cancel-edit'}">Cancel</button>
        </div>
      </form>`;
  }

  function readForm() {
    const f = el('kitchen-form');
    if (!f) return null;
    const v = n => (f.elements[n] ? f.elements[n].value : '');
    const base = state.draft || blankRecipe();
    const blocks = {};
    BLOCKS.forEach(b => { const x = v('b-' + b[0]).trim(); if (x) blocks[b[0]] = x; });
    const ages = {};
    AGES.forEach(a => { const x = v('age-' + a[0]).trim(); if (x) ages[a[0]] = x; });
    return Object.assign({}, base, {
      name: v('name').trim(),
      formula: v('formula'),
      meal: v('meal'),
      blocks,
      ingredients: lines(v('ingredients')),
      method: lines(v('method')),
      ages,
      contains: Array.from(f.querySelectorAll('input[name="contains"]:checked')).map(c => c.value),
      otherAllergens: v('otherAllergens').trim(),
      notes: v('notes').trim()
    });
  }

  // Keep a half-written recipe if the panel is closed (Escape, backdrop, tab switch).
  function captureDraft() {
    if (state.tab === 'recipes' && state.view === 'edit') {
      const d = readForm();
      if (d) state.draft = d;
    }
  }

  function addToGrocery(r) {
    if (typeof AppState === 'undefined' || !AppState.addGroceryEntries) return 0;
    const entries = [];
    (r.ingredients || []).forEach(text => {
      let p = null, name = '';
      try { p = typeof parseIngredient === 'function' ? parseIngredient(text) : null; } catch (_) { p = null; }
      try { name = typeof groceryName === 'function' ? groceryName(p && p.qty != null ? (p.rest || text) : text) : ''; } catch (_) { name = ''; }
      if (!name) name = text.replace(/^[\d\s.,/½¼¾⅓⅔⅛-]+/, '').trim().toLowerCase() || text.toLowerCase();
      try { if (typeof GROCERY_SKIP !== 'undefined' && GROCERY_SKIP.has(name)) return; } catch (_) {}
      if (p && p.qty != null) entries.push({ name: p.unit === 'egg' ? 'eggs' : name, unit: p.unit, lo: p.qty, hi: p.qty, note: '' });
      else entries.push({ name, unit: '', lo: null, hi: null, note: text });
    });
    return AppState.addGroceryEntries(entries, r.name);
  }

  // ----- family needs: avoid list, food list, recipe options -----
  const Avoid = {
    get() {
      const v = readJSON(AVOID_KEY, null) || {};
      return { items: Array.isArray(v.items) ? v.items.filter(x => typeof x === 'string' && x) : [], hide: v.hide !== false };
    },
    set(v) {
      // Through the tracked setter, so the change is timed for sync.
      try { localStorage.setItem(AVOID_KEY, JSON.stringify({ items: v.items, hide: v.hide !== false })); }
      catch (_) { toast('Could not save on this device — storage may be full or blocked.'); }
    }
  };

  let library = null, libraryPromise = null;
  function loadLibrary() {
    if (library) return Promise.resolve(library);
    if (!libraryPromise) {
      libraryPromise = fetch('./food_library.json').then(r => { if (!r.ok) throw new Error('food list'); return r.json(); })
        .then(d => { library = d; return d; })
        .catch(err => { libraryPromise = null; throw err; });
    }
    return libraryPromise;
  }

  function reEscape(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  // "mangoes" → matches mango / mangoes; "berries" → berry / berries.
  function termPattern(term) {
    let t = term.toLowerCase().trim();
    let stem = t, tail = '(?:s|es)?';
    if (/ies$/.test(t)) { stem = t.slice(0, -3); tail = '(?:y|ies)'; }
    else if (/y$/.test(t) && !/[aeiou]y$/.test(t)) { stem = t.slice(0, -1); tail = '(?:y|ies)'; }
    else if (/(?:ch|sh|x|o)es$/.test(t)) stem = t.slice(0, -2);
    else if (/[^s]s$/.test(t)) stem = t.slice(0, -1);
    return new RegExp('(^|[^a-z])' + reEscape(stem) + tail + '(?![a-z])', 'i');
  }
  function expandTerm(term) {
    const t = term.toLowerCase().trim();
    const groups = (library && library.groups) || {};
    const key = Object.keys(groups).find(g => termPattern(g).test(t) && termPattern(t).test(g));
    return key ? Array.from(new Set([t].concat(groups[key]))) : [t];
  }
  function matchesAny(text, terms) {
    const out = [];
    terms.forEach(term => { if (expandTerm(term).some(x => termPattern(x).test(text))) out.push(term); });
    return out;
  }
  function avoidHits(r) {
    const items = Avoid.get().items;
    if (!items.length || !r) return { main: [], variation: [] };
    const main = matchesAny(((r.title || '') + ' ; ' + (r.ingredients || '')), items);
    const variation = matchesAny(r.variations || '', items).filter(x => !main.includes(x));
    return { main, variation };
  }

  // Book recipes that use an avoided food are hidden everywhere the allergen
  // filters already apply (recipe list, search, Dinner tonight, sidebar).
  try {
    const origPass = window.passesDietFilters;
    if (typeof origPass === 'function') {
      window.passesDietFilters = function (s, excluded, plantOnly) {
        if (!origPass(s, excluded, plantOnly)) return false;
        const a = Avoid.get();
        if (!a.hide || !a.items.length) return true;
        try { if (typeof isRecipe === 'function' && !isRecipe(s)) return true; } catch (_) {}
        return !avoidHits(s).main.length;
      };
    }
  } catch (_) {}

  function bookRecipes() { try { return typeof RECIPES !== 'undefined' && Array.isArray(RECIPES) ? RECIPES : []; } catch (_) { return []; } }

  function flagRecipeCard() {
    const card = document.querySelector('#main .recipe-card[data-recipe-id]');
    if (!card || card.querySelector('.kitchen-avoid-banner')) return;
    const r = bookRecipes().find(x => x.id === card.getAttribute('data-recipe-id'));
    const hits = avoidHits(r);
    if (!hits.main.length && !hits.variation.length) return;
    const p = document.createElement('p');
    p.className = 'kitchen-avoid-banner';
    p.setAttribute('role', 'note');
    p.textContent = hits.main.length
      ? `⚠️ Uses ${hits.main.join(', ')} — on your family's avoid list.`
      : `A variation mentions ${hits.variation.join(', ')}, which is on your family's avoid list.`;
    const meta = card.querySelector('.recipe-meta');
    (meta || card.firstElementChild).insertAdjacentElement('afterend', p);
  }

  function afterNeedsChange(focusSel) {
    try { if (typeof renderNav === 'function') renderNav(); if (typeof renderMain === 'function') renderMain(); } catch (_) {}
    state.focus = focusSel || null;
    render();
  }

  function goSection(id) {
    closePanel();
    try {
      AppState.setSection(id);
      renderNav(); renderMain(); syncHash(); scrollToTop();
    } catch (_) { try { location.hash = id; } catch (__) {} }
  }

  function needsState() {
    const st = (typeof AppState !== 'undefined' && AppState.getState()) || {};
    const excluded = (st.excludedAllergens || []).slice();
    const avoid = Avoid.get();
    // "fish" or "eggs" typed as an avoid item counts as the allergen for guidance.
    ((library && library.allergenList) || ALLERGENS).forEach(a => {
      if (!excluded.includes(a) && avoid.items.some(t => termPattern(a).test(t) && termPattern(t).test(a))) excluded.push(a);
    });
    return { excluded, plantOnly: !!st.plantOnly, avoid };
  }

  function foodList() {
    const ns = needsState();
    const kept = [], removed = [];
    (library.foods || []).forEach(f => {
      let why = '';
      const hard = (f.allergens || []).filter(a => ns.excluded.includes(a) && !(f.allergenOptional || []).includes(a));
      if (hard.length) why = 'contains ' + hard.join(', ').toLowerCase();
      else if (ns.plantOnly && !f.plant) why = 'not plant-based';
      else {
        const hit = matchesAny([f.name].concat(f.keywords || []).join(' ; '), ns.avoid.items);
        if (hit.length) why = 'on your avoid list (' + hit.join(', ') + ')';
      }
      (why ? removed : kept).push(Object.assign({ why }, f));
    });
    const guidance = (library.guidance || []).filter(g => {
      const w = g.when || {};
      if (w.always) return true;
      if (w.plantOnly) return ns.plantOnly;
      return (w.excluded || []).length && w.excluded.every(a => ns.excluded.includes(a));
    });
    return { ns, kept, removed, guidance };
  }

  function addFoodListToGrocery() {
    if (typeof AppState === 'undefined' || !AppState.addGroceryEntries || !library) return 0;
    const { kept } = foodList();
    const entries = kept.filter(f => f.id !== 'iodized-salt').map(f => ({ name: f.name.toLowerCase(), unit: '', lo: null, hi: null, note: '' }));
    return AppState.addGroceryEntries(entries, 'Family food list');
  }

  const CATS = [['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner'], ['snack', 'Snacks'], ['foundation', 'Foundations']];

  function renderNeeds() {
    if (!library) {
      loadLibrary().then(() => { if (isOpen() && state.tab === 'needs') render(); })
        .catch(() => { const b = el('kitchen-body'); if (b && state.tab === 'needs') b.insertAdjacentHTML('beforeend', '<p class="kitchen-msg" role="alert">The food list couldn’t load. Check your connection and try again.</p>'); });
      return '<p class="kitchen-hint">Loading your food list…</p>';
    }
    const st = (typeof AppState !== 'undefined' && AppState.getState()) || {};
    const ex = st.excludedAllergens || [];
    const avoid = Avoid.get();
    const { kept, removed, guidance } = foodList();
    const chips = `<button type="button" class="kitchen-chip${st.plantOnly ? ' on' : ''}" data-act="toggle-plant" aria-pressed="${st.plantOnly ? 'true' : 'false'}">🌱 Plant-based only</button>` +
      ((library.allergenList) || ALLERGENS).map(a => `<button type="button" class="kitchen-chip${ex.includes(a) ? ' on' : ''}" data-act="toggle-allergen" data-allergen="${esc(a)}" aria-pressed="${ex.includes(a) ? 'true' : 'false'}">No ${esc(a.toLowerCase())}</button>`).join('');
    const avoidList = avoid.items.length
      ? `<ul class="kitchen-avoid-list" aria-label="Foods to avoid">${avoid.items.map(t => `<li><span>${esc(t)}</span><button type="button" class="kitchen-avoid-x" data-act="avoid-remove" data-term="${esc(t)}" aria-label="Remove ${esc(t)} from avoid list">✕</button></li>`).join('')}</ul>`
      : '<p class="kitchen-muted">Nothing added yet.</p>';

    const jobs = library.jobs || {};
    const byJob = Object.keys(jobs).map(j => {
      const items = kept.filter(f => (f.jobs || []).includes(j));
      const notes = guidance.filter(g => g.job === j);
      return `<section class="kitchen-job" aria-labelledby="kj-${j}">
        <h4 id="kj-${j}">${esc(jobs[j].label)} <span class="kitchen-muted">— ${esc(jobs[j].means)}</span></h4>
        ${items.length ? `<ul>${items.map(f => `<li><strong>${esc(f.name)}</strong>${(f.allergenOptional || []).some(a => ex.includes(a)) ? ' <span class="kr-warn">(choose a ' + esc((f.allergenOptional || []).filter(a => ex.includes(a)).join(', ').toLowerCase()) + '-free one)</span>' : ''}<br><span class="kitchen-prep">${esc(f.prep)}${f.allergenNote ? ' ' + esc(f.allergenNote) : ''}</span></li>`).join('')}</ul>`
          : `<p class="kitchen-warn">Nothing from the book's list is left for this job with your family's needs. See the notes below, and check in with your child's pediatrician or a pediatric dietitian.</p>`}
        ${notes.map(g => `<p class="kitchen-guide">📘 ${esc(g.text)} <button type="button" class="kitchen-link" data-act="section" data-section="${esc(g.section)}">Read in the book</button></p>`).join('')}
      </section>`;
    }).join('');

    const books = bookRecipes();
    const fits = books.filter(r => { try { return window.passesDietFilters(r, ex, !!st.plantOnly) && !avoidHits(r).main.length; } catch (_) { return false; } });
    const mine = Recipes.all().filter(r => !(r.contains || []).some(a => ex.includes(a)) && !matchesAny([r.name].concat(r.ingredients || []).join(' ; '), avoid.items).length);
    const options = CATS.map(([c, label]) => {
      const list = fits.filter(r => r.category === c);
      if (!list.length) return '';
      return `<h4>${label} <span class="kitchen-muted">(${list.length})</span></h4><ul class="kitchen-options">${list.map(r => `<li><button type="button" class="kitchen-link" data-act="open-book" data-id="${esc(r.id)}">${esc(r.title)}</button></li>`).join('')}</ul>`;
    }).join('');

    return `
      <h3 class="kitchen-h3">Your family's food needs</h3>
      <p class="kitchen-hint">The book's recipes, search and Dinner tonight follow these, and your food list below updates to match.</p>
      <div class="kitchen-chips" role="group" aria-label="Allergens to avoid">${chips}</div>
      <form class="kitchen-form kitchen-avoid-form" id="kitchen-avoid-form" novalidate>
        <label for="kitchen-avoid-input">Other foods to avoid</label>
        <div class="kitchen-inline">
          <input id="kitchen-avoid-input" name="term" type="text" maxlength="120" autocomplete="off" placeholder="e.g. mango, tree nuts, shellfish">
          <button type="submit" class="kitchen-btn primary">Add</button>
        </div>
      </form>
      ${avoidList}
      <label class="kf-check"><input type="checkbox" data-act="toggle-hide"${avoid.hide ? ' checked' : ''}> Hide book recipes that use these foods (unchecked: show them with a warning)</label>
      <p class="kitchen-note">The avoid list matches ingredient names, so check labels and packaged foods yourself. For a medical condition — like anemia, diabetes or a kidney problem — talk with your child's pediatrician or a registered dietitian. This app doesn't tailor food for medical conditions.</p>

      <h3 class="kitchen-h3">Your family food list</h3>
      <p class="kitchen-hint">Built only from foods the book itself names for each job. ${kept.length} foods fit your family's needs${removed.length ? `; ${removed.length} taken out` : ''}.</p>
      ${byJob}
      ${removed.length ? `<details class="kitchen-removed"><summary>Taken out for your family (${removed.length})</summary><ul>${removed.map(f => `<li>${esc(f.name)} — ${esc(f.why)}</li>`).join('')}</ul></details>` : ''}
      <div class="kitchen-actions"><button type="button" class="kitchen-btn" data-act="list-grocery">🛒 Add this food list to my grocery list</button></div>

      <h3 class="kitchen-h3">Recipe options</h3>
      <p class="kitchen-hint">${fits.length} of the book's ${books.length} recipes fit your family's needs.</p>
      ${options || '<p class="kitchen-warn">None of the book’s recipes fit every need on your list. Try loosening one, and check the notes above.</p>'}
      ${mine.length ? `<h4>Your own recipes <span class="kitchen-muted">(${mine.length})</span></h4><ul class="kitchen-options">${mine.map(r => `<li><button type="button" class="kitchen-link" data-act="open-mine" data-id="${esc(r.id)}">${esc(r.name)}</button></li>`).join('')}</ul>` : ''}`;
  }

  // ----- account view -----
  function renderAccount() {
    const what = `<p class="kitchen-hint">Signing in is optional — everything works without it. When you're signed in, these follow you to your other devices: favorites, grocery list, age and household settings, weekly checks, and your own recipes${syncNeeds() ? ', plus your family’s food needs' : ''}.</p>
      ${CONFIGURED ? `<label class="kf-check kitchen-needs-toggle"><input type="checkbox" data-act="toggle-sync-needs"${syncNeeds() ? ' checked' : ''}> Also sync our family's food needs on this device (allergen filters and avoid list)</label>
      <p class="kitchen-hint">Off by default. These can reveal a child's allergies, so they stay on this device unless you turn this on.</p>` : ''}`;
    if (!CONFIGURED) {
      return `${what}<div class="kitchen-empty">Sign-in isn't switched on yet. Your recipes and settings are saved on this device in the meantime.</div>`;
    }
    const a = state.account;
    if (session) {
      const email = (session.user && session.user.email) || 'your account';
      const confirm = state.confirm === 'wipe'
        ? `<div class="kitchen-confirm" role="alertdialog" aria-labelledby="kc-wipe-title">
            <p id="kc-wipe-title"><strong>Delete everything saved to your account?</strong> This removes your synced recipes and settings from the sync service and signs you out. Copies already on your devices stay. It can't be undone.</p>
            <button type="button" class="kitchen-btn danger" data-act="wipe-yes">Delete my synced data</button>
            <button type="button" class="kitchen-btn" data-act="wipe-no">Cancel</button>
          </div>` : '';
      return `
        <p class="kitchen-signed">Signed in as <strong>${esc(email)}</strong></p>
        <p class="kitchen-status" id="kitchen-sync-status" role="status" aria-live="polite">${esc(statusText())}</p>
        ${sync.pendingRemote ? `<p class="kitchen-warn">Newer settings from your other device are ready. <button type="button" class="kitchen-link" data-act="sync">Get them now</button> (the page will refresh).</p>` : ''}
        ${what}
        <div class="kitchen-actions">
          <button type="button" class="kitchen-btn primary" data-act="sync">Sync now</button>
          <button type="button" class="kitchen-btn" data-act="signout">Sign out</button>
        </div>
        <p class="kitchen-hint">Signing out keeps everything on this device.</p>
        <button type="button" class="kitchen-btn danger-outline" data-act="wipe">Delete my synced data…</button>
        ${confirm}`;
    }
    const msg = a.msg ? `<p class="kitchen-msg" role="alert">${esc(a.msg)}</p>` : '';
    if (SIGN_IN_MODE === 'password') {
      if (a.step === 'check-email') {
        return `${what}
          <div class="kitchen-form">
            ${msg}
            <p>Almost done. We sent a confirmation email to <strong>${esc(a.email)}</strong>. Tap the link in it (check spam too), then come back here and sign in with your email and password.</p>
            <div class="kitchen-actions">
              <button type="button" class="kitchen-btn primary" data-act="restart">I’ve confirmed — sign in</button>
            </div>
          </div>`;
      }
      return `${what}
        <form class="kitchen-form" id="kitchen-pw-form" novalidate>
          ${msg}
          <label for="kitchen-email">Email</label>
          <input id="kitchen-email" name="email" type="email" autocomplete="username" inputmode="email" value="${esc(a.email)}" required>
          <label for="kitchen-password">Password</label>
          <input id="kitchen-password" name="password" type="password" autocomplete="current-password" minlength="8" maxlength="72" required>
          <div class="kitchen-actions">
            <button type="submit" class="kitchen-btn primary" name="mode" value="signin" ${a.busy ? 'disabled' : ''}>${a.busy ? 'Please wait…' : 'Sign in'}</button>
            <button type="submit" class="kitchen-btn" name="mode" value="signup" ${a.busy ? 'disabled' : ''}>Create account</button>
          </div>
          <p class="kitchen-hint">New here? Enter your email and a password of at least 8 characters, then tap Create account. Password reset by email is coming in a later update.</p>
        </form>`;
    }
    if (a.step === 'code') {
      return `${what}
        <form class="kitchen-form" id="kitchen-code-form" novalidate>
          <p>We sent a 6-digit code to <strong>${esc(a.email)}</strong>. It can take a minute to arrive — check spam too.</p>
          ${msg}
          <label for="kitchen-code">Code from the email</label>
          <input id="kitchen-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" maxlength="10" required>
          <div class="kitchen-actions">
            <button type="submit" class="kitchen-btn primary" ${a.busy ? 'disabled' : ''}>${a.busy ? 'Checking…' : 'Sign in'}</button>
            <button type="button" class="kitchen-btn" data-act="restart">Use a different email</button>
          </div>
          <button type="button" class="kitchen-link" data-act="resend" ${a.busy ? 'disabled' : ''}>Send a new code</button>
        </form>`;
    }
    return `${what}
      <form class="kitchen-form" id="kitchen-email-form" novalidate>
        ${msg}
        <label for="kitchen-email">Email</label>
        <input id="kitchen-email" name="email" type="email" autocomplete="email" inputmode="email" value="${esc(a.email)}" required>
        <div class="kitchen-actions">
          <button type="submit" class="kitchen-btn primary" ${a.busy ? 'disabled' : ''}>${a.busy ? 'Sending…' : 'Email me a sign-in code'}</button>
        </div>
        <p class="kitchen-hint">No password needed. New here? This creates your account.</p>
      </form>`;
  }

  async function prepareAccount() {
    if (!CONFIGURED || client) return;
    try { await ensureClient(); refreshPanel(); }
    catch (err) { state.account.msg = err.message || 'Sign-in could not load.'; refreshPanel(); }
  }

  async function sendCode(email) {
    const a = state.account;
    a.busy = true; a.msg = ''; a.email = email; render();
    try {
      await ensureClient();
      const { error } = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
      if (error) throw error;
      a.step = 'code';
      state.focus = '#kitchen-code';
    } catch (err) {
      a.msg = /rate|seconds|too many/i.test((err && err.message) || '') ? 'Please wait a minute before asking for another code.' : (navigator.onLine ? 'We couldn’t send the code. Check the email address and try again.' : 'You’re offline. Connect to the internet to sign in.');
      state.focus = '#kitchen-email';
    } finally { a.busy = false; render(); }
  }

  async function verifyCode(code) {
    const a = state.account;
    a.busy = true; a.msg = ''; render();
    try {
      await ensureClient();
      const { data, error } = await client.auth.verifyOtp({ email: a.email, token: code, type: 'email' });
      if (error) throw error;
      session = (data && data.session) || session;
      a.step = 'email'; a.msg = '';
      a.busy = false;
      render();
      updateBadge();
      await syncNow('signin');
    } catch (err) {
      a.msg = friendlyError(err);
      state.focus = '#kitchen-code';
    } finally { a.busy = false; if (isOpen()) render(); }
  }

  function pwError(err, signingUp) {
    const m = (err && (err.message || err.msg)) || '';
    if (!navigator.onLine) return 'You’re offline. Connect to the internet to sign in.';
    if (/invalid login credentials/i.test(m)) return 'That email and password don’t match. Check them and try again.';
    if (/email not confirmed/i.test(m)) return 'Please confirm your email first — tap the link in the email we sent, then sign in.';
    if (/already registered|already exists/i.test(m)) return 'That email already has an account. Tap Sign in instead.';
    if (/password/i.test(m) && /(least|short|weak|characters)/i.test(m)) return 'Choose a longer password (at least 8 characters).';
    if (/rate|seconds|too many/i.test(m)) return 'Too many tries. Please wait a few minutes and try again.';
    return signingUp ? 'We couldn’t create the account. Please try again.' : 'We couldn’t sign you in. Please try again.';
  }

  async function passwordAuth(email, password, signingUp) {
    const a = state.account;
    a.busy = true; a.msg = ''; a.email = email; render();
    try {
      await ensureClient();
      if (signingUp) {
        const { data, error } = await client.auth.signUp({ email, password });
        if (error) throw error;
        if (data && data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          throw new Error('User already registered');
        }
        if (!(data && data.session)) {
          a.step = 'check-email'; a.busy = false; render(); return;
        }
        session = data.session;
      } else {
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
        session = (data && data.session) || session;
      }
      a.step = 'email'; a.msg = ''; a.busy = false;
      render(); updateBadge();
      await syncNow('signin');
    } catch (err) {
      a.msg = pwError(err, signingUp);
      state.focus = '#kitchen-password';
    } finally { a.busy = false; if (isOpen()) render(); }
  }

  async function signOut() {
    try { if (client) await client.auth.signOut({ scope: 'local' }); } catch (_) {}
    lsRemove(AUTH_STORAGE_KEY);
    session = null;
    const m = readMeta(); delete m.lastSync; delete m.userId; m.t = {}; writeMeta(m);
    state.account = { step: 'email', email: '', msg: 'You’re signed out. Everything is still saved on this device.', busy: false };
    render(); updateBadge();
  }

  async function wipeRemote() {
    if (!session || !client) return;
    try {
      const { error } = await client.from(TABLE).delete().eq('user_id', session.user.id);
      if (error) throw error;
      state.confirm = null;
      await signOut();
      state.account.msg = 'Your synced data was deleted and you’re signed out. Your recipes and settings are still on this device.';
      render();
    } catch (err) {
      state.confirm = null;
      sync.error = navigator.onLine ? 'Couldn’t delete your synced data. Please try again.' : 'You’re offline. Connect to the internet to delete your synced data.';
      setStatus('error'); render();
    }
  }

  // ----- events -----
  function onPanelClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.getAttribute('data-act');
    const id = b.getAttribute('data-id');
    switch (act) {
      case 'new': state.draft = blankRecipe(); state.view = 'edit'; state.focus = '#kf-name'; render(); break;
      case 'open': state.id = id; state.view = 'detail'; state.confirm = null; state.focus = '#kr-title'; render(); break;
      case 'list': state.view = 'list'; state.draft = null; state.confirm = null; render(); break;
      case 'edit': state.draft = JSON.parse(JSON.stringify(Recipes.get(id))); state.view = 'edit'; state.focus = '#kf-name'; render(); break;
      case 'cancel-edit': state.view = state.draft && state.draft.id ? 'detail' : 'list'; state.id = state.draft && state.draft.id; state.draft = null; render(); break;
      case 'delete': state.confirm = 'delete'; state.focus = '[data-act="delete-no"]'; render(); break;
      case 'delete-no': state.confirm = null; render(); break;
      case 'delete-yes': Recipes.remove(id); state.confirm = null; state.view = 'list'; render(); toast('Recipe deleted.'); break;
      case 'grocery': {
        const r = Recipes.get(id);
        if (!r) break;
        const n = addToGrocery(r);
        b.textContent = n ? '✅ Added to grocery list' : '✅ Already on your list';
        setTimeout(() => { if (document.body.contains(b)) b.textContent = '🛒 Add to grocery list'; }, 2200);
        break;
      }
      case 'safety': goSection('safety'); break;
      case 'section': goSection(b.getAttribute('data-section')); break;
      case 'open-book': goSection(id); break;
      case 'open-mine': state.tab = 'recipes'; state.id = id; state.view = 'detail'; state.focus = '#kr-title'; render(); break;
      case 'toggle-allergen':
        if (typeof AppState !== 'undefined') AppState.toggleExcludeAllergen(b.getAttribute('data-allergen'));
        afterNeedsChange('#kitchen-body [data-act="toggle-allergen"][data-allergen="' + b.getAttribute('data-allergen') + '"]');
        break;
      case 'toggle-plant':
        if (typeof AppState !== 'undefined') AppState.setPlantOnly(!AppState.getState().plantOnly);
        afterNeedsChange('#kitchen-body [data-act="toggle-plant"]');
        break;
      case 'avoid-remove': {
        const a = Avoid.get();
        a.items = a.items.filter(x => x !== b.getAttribute('data-term'));
        Avoid.set(a); afterNeedsChange('#kitchen-avoid-input');
        toast('Removed from your avoid list.');
        break;
      }
      case 'toggle-hide': { const a = Avoid.get(); a.hide = !!b.checked; Avoid.set(a); afterNeedsChange('#kitchen-body [data-act="toggle-hide"]'); break; }
      case 'list-grocery': {
        const n = addFoodListToGrocery();
        b.textContent = n ? `✅ Added ${n} to grocery list` : '✅ Already on your list';
        setTimeout(() => { if (document.body.contains(b)) b.textContent = '🛒 Add this food list to my grocery list'; }, 2400);
        break;
      }
      case 'toggle-sync-needs':
        lsSet(SYNC_NEEDS_PREF, b.checked ? '1' : '0');
        render();
        if (session) syncNow('push');
        break;
      case 'restart': state.account = { step: 'email', email: state.account.email, msg: '', busy: false }; state.focus = '#kitchen-email'; render(); break;
      case 'resend': sendCode(state.account.email); break;
      case 'sync': syncNow('manual').then(() => { if (isOpen()) render(); }); break;
      case 'signout': signOut(); break;
      case 'wipe': state.confirm = 'wipe'; state.focus = '[data-act="wipe-no"]'; render(); break;
      case 'wipe-no': state.confirm = null; render(); break;
      case 'wipe-yes': wipeRemote(); break;
    }
  }

  function onPanelSubmit(e) {
    e.preventDefault();
    const form = e.target;
    if (form.id === 'kitchen-avoid-form') {
      const raw = (form.elements.term.value || '').trim().replace(/\s+/g, ' ');
      if (!raw) return;
      const a = Avoid.get();
      raw.split(',').map(x => x.trim().toLowerCase()).filter(Boolean).slice(0, 20).forEach(t => {
        if (t.length <= 40 && !a.items.includes(t) && a.items.length < 50) a.items.push(t);
      });
      Avoid.set(a);
      afterNeedsChange('#kitchen-avoid-input');
      return;
    }
    if (form.id === 'kitchen-form') {
      const r = readForm();
      if (!r.name) {
        state.draft = r;
        render();
        const err = el('kf-error'); if (err) err.textContent = 'Give your recipe a name.';
        const n = el('kf-name'); if (n) { n.setAttribute('aria-invalid', 'true'); n.setAttribute('aria-describedby', 'kf-error'); n.focus(); }
        return;
      }
      if (!r.id) { r.id = uid(); r.createdAt = Date.now(); }
      if (Recipes.save(r)) {
        state.draft = null; state.id = r.id; state.view = 'detail'; state.focus = '#kr-title';
        render(); toast('Recipe saved.');
      }
    } else if (form.id === 'kitchen-pw-form') {
      const email = (form.elements.email.value || '').trim();
      const password = form.elements.password.value || '';
      const signingUp = !!(e.submitter && e.submitter.value === 'signup');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        state.account.msg = 'Enter a valid email address.'; state.account.email = email; state.focus = '#kitchen-email'; render(); return;
      }
      if (password.length < 8) {
        state.account.msg = signingUp ? 'Choose a password of at least 8 characters.' : 'Enter your password (at least 8 characters).';
        state.account.email = email; state.focus = '#kitchen-password'; render(); return;
      }
      passwordAuth(email, password, signingUp);
    } else if (form.id === 'kitchen-email-form') {
      const email = (form.elements.email.value || '').trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        state.account.msg = 'Enter a valid email address.'; state.account.email = email; state.focus = '#kitchen-email'; render(); return;
      }
      sendCode(email);
    } else if (form.id === 'kitchen-code-form') {
      const code = (form.elements.code.value || '').replace(/\s+/g, '');
      if (!/^\d{6,10}$/.test(code)) { state.account.msg = 'Enter the 6-digit code from the email.'; state.focus = '#kitchen-code'; render(); return; }
      verifyCode(code);
    }
  }

  function toast(msg) {
    let t = el('kitchen-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'kitchen-toast';
      t.className = 'kitchen-toast';
      t.setAttribute('role', 'status');
      t.setAttribute('aria-live', 'polite');
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._h);
    t._h = setTimeout(() => t.classList.remove('show'), 2600);
  }

  // ---------- entry points ----------
  function updateBadge() {
    const b = el('toggle-kitchen');
    if (b) b.classList.toggle('signed-in', !!session || (CONFIGURED && hasStoredSession()));
  }

  function addEntryPoints() {
    const actions = document.querySelector('.header-actions');
    if (actions && !el('toggle-kitchen')) {
      const b = document.createElement('button');
      b.type = 'button';
      b.id = 'toggle-kitchen';
      b.className = 'btn-kitchen no-print';
      b.setAttribute('aria-label', 'Open My Kitchen: your recipes and sign-in');
      b.setAttribute('aria-expanded', 'false');
      b.setAttribute('aria-controls', 'kitchen-panel');
      b.innerHTML = '<span aria-hidden="true">🍲</span><span>My Kitchen</span>';
      b.addEventListener('click', () => (isOpen() ? closePanel() : openPanel()));
      actions.insertBefore(b, el('toggle-tools') || null);
    }
    const dash = el('dashboard');
    if (dash && !el('kitchen-dash-card')) {
      const card = document.createElement('div');
      card.className = 'card';
      card.id = 'kitchen-dash-card';
      card.innerHTML = `<h3>My Kitchen</h3>
        <p class="hint">Your own recipes, your family's food needs and a food list built from the book. Sign in (optional) to keep them on all your devices.</p>
        <div class="kitchen-dash-actions">
          <button type="button" class="kitchen-btn primary" data-kitchen="recipes">My recipes</button>
          <button type="button" class="kitchen-btn" data-kitchen="needs">Family needs</button>
          <button type="button" class="kitchen-btn" data-kitchen="account">Account &amp; sync</button>
        </div>`;
      const bar = dash.querySelector('.mobile-bar');
      dash.insertBefore(card, bar ? bar.nextSibling : dash.firstChild);
      card.addEventListener('click', e => {
        const t = e.target.closest('[data-kitchen]');
        if (t) openPanel(t.getAttribute('data-kitchen'));
      });
    }
    addHomeCard();
    const main = el('main');
    if (main && 'MutationObserver' in window) new MutationObserver(() => { addHomeCard(); flagRecipeCard(); }).observe(main, { childList: true });
    flagRecipeCard();
  }

  function addHomeCard() {
    const grid = document.querySelector('#main .quick-start-grid:not(.home-hero)') || document.querySelector('#main .quick-start-grid');
    if (!grid || grid.querySelector('.kitchen-home-card')) return;
    const card = document.createElement('div');
    card.className = 'quick-start-card kitchen-home-card';
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.innerHTML = '<span class="icon" aria-hidden="true">🍲</span><div class="label">My Kitchen</div><div class="desc">Your recipes · sign-in</div>';
    // Handled here, not by the home grid's own handler (which expects a section to open).
    const go = e => { e.stopPropagation(); e.preventDefault(); openPanel('recipes'); };
    card.addEventListener('click', go);
    card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') go(e); });
    grid.appendChild(card);
  }

  // Escape closes My Kitchen first when it's open (it sits on top), keeping
  // any half-written recipe for next time.
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && isOpen()) {
      e.stopPropagation();
      e.preventDefault();
      closePanel();
    }
  }, true);

  function init() {
    buildPanel();
    addEntryPoints();
    updateBadge();
    const bd = el('backdrop');
    if (bd) bd.addEventListener('click', () => { if (isOpen()) closePanel(); });

    let reopen = null;
    try { reopen = sessionStorage.getItem(REOPEN_KEY); sessionStorage.removeItem(REOPEN_KEY); } catch (_) {}
    if (reopen) openPanel(['account', 'needs'].includes(reopen) ? reopen : 'recipes');

    if (CONFIGURED && hasStoredSession()) {
      ensureClient().then(() => {
        updateBadge();
        refreshPanel();
        if (session) {
          if (reopen !== null) { setStatus('synced'); return; } // just reloaded after applying a sync
          syncNow('start');
        }
      }).catch(() => { /* offline or blocked: stay local */ });
    }
    window.addEventListener('online', () => { if (session) syncNow('push'); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && session && Date.now() - (readMeta().lastSync || 0) > 120000) syncNow('push');
    });
  }

  // Small surface for tests and future features.
  window.RootsKitchen = { open: openPanel, close: closePanel, isOpen, syncNow: r => syncNow(r || 'manual'), recipes: () => Recipes.all(), configured: CONFIGURED, avoid: () => Avoid.get(), loadLibrary };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
