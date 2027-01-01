// Owner sync: the site's browser data follows the owner to another computer.
// Everything the site keeps in localStorage (dashboard, profiles, tasks, notes, grades, teams, puzzle
// progress, look settings) is end-to-end encrypted here with AES-GCM, using a key derived from the
// owner passphrase (PBKDF2-SHA256, 600000 rounds, a salt of its own, not the gate's), and stored as
// one ciphertext blob by the sync worker (sync-worker/ in the repository). Every upload is signed with
// the owner's Ed25519 key from the gate, so the worker accepts writes only from the owner.
// Last writer wins, by version number; a device that changed while another saved a newer copy is asked
// to pull first. Invited visitors never sync. The passphrase is never stored.
(() => {
  'use strict';
  const SYNC_URL = ''; // the deployed worker, e.g. 'https://my-site-sync.NAME.workers.dev' (see sync-worker/README.md)
  const DEPLOY = 'https://deploy.workers.cloudflare.com/?url=https://github.com/SamHamMan7/samhamman7.github.io/tree/main/sync-worker';
  const SALT = 'vevKthX-ig-gK-3jKIi56A';
  const ITERATIONS = 600000;
  const AAD = new TextEncoder().encode('site-sync-v1');
  const META = 'site-sync-meta';
  const MAX_BYTES = 2 * 1024 * 1024;
  const LOOK_ONLY = new Set(['site-look', 'intro-look', 'study-section']);
  // Device sessions and invitee profiles stay on their original device.
  const skip = k => k === 'profile-active' || k === 'hac-pass' || ['site-gate-', 'site-sync-', 'signed-in:', 'p:', 'locked:'].some(prefix => k.startsWith(prefix));
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64u = bytes => { let s = ''; const a = new Uint8Array(bytes); for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const unb64u = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), c => c.charCodeAt(0));
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

  // ---- crypto ----
  async function deriveKey(pass) {
    const base = await subtle.importKey('raw', enc.encode(String(pass)), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey({name: 'PBKDF2', hash: 'SHA-256', salt: unb64u(SALT), iterations: ITERATIONS}, base, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
  }
  async function encrypt(data, key) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await subtle.encrypt({name: 'AES-GCM', iv, additionalData: AAD}, key, enc.encode(JSON.stringify(data))));
    const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
    return out;
  }
  // Throws when the key is wrong or a single byte was changed.
  async function decrypt(bytes, key) {
    bytes = new Uint8Array(bytes);
    const plain = await subtle.decrypt({name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: AAD}, key, bytes.subarray(12));
    return JSON.parse(dec.decode(plain));
  }
  const message = (version, sha, ts) => `sync-v1:${version}:${sha}:${ts}`;
  async function readHeaders(signer, ts = Date.now()) {
    const sig = await subtle.sign({name: 'Ed25519'}, signer, enc.encode(`sync-read-v1:${ts}`));
    return {'X-Site-Sync-Time': String(ts), 'X-Site-Sync-Proof': b64u(sig)};
  }
  async function buildPut(version, bytes, signer, ts = Date.now()) {
    const sha = hex(await subtle.digest('SHA-256', bytes));
    const sig = await subtle.sign({name: 'Ed25519'}, signer, enc.encode(message(version, sha, ts)));
    return {version, ts, ciphertext: b64u(bytes), sig: b64u(sig)};
  }

  // ---- this device's data ----
  const ls = {
    keys: () => { try { return Object.keys(localStorage); } catch { return []; } },
    get: k => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
    drop: k => { try { localStorage.removeItem(k); } catch {} },
  };
  function snapshot() {
    const out = {};
    for (const k of ls.keys().filter(k => !skip(k)).sort()) {
      if (k === 'profiles') {
        const owner = profiles(ls.get(k)).find(p => p?.id === '');
        if (owner) {
          out[k] = JSON.stringify([shareProfile(owner)]);
        }
      } else {
        out[k] = ls.get(k);
      }
    }
    return out;
  }
  function profiles(raw) {
    try { const value = JSON.parse(raw); return Array.isArray(value) ? value : []; } catch { return []; }
  }
  function shareProfile({id, name, accent, mode, classes}) {
    return {id, name, accent, mode, classes};
  }
  const digest = async obj => hex(await subtle.digest('SHA-256', enc.encode(JSON.stringify(obj))));
  const readMeta = () => { try { return JSON.parse(ls.get(META)) || {version: 0}; } catch { return {version: 0}; } };
  const writeMeta = m => ls.set(META, JSON.stringify(m));
  function apply(items) {
    for (const k of ls.keys()) if (k !== 'profiles' && !skip(k) && !Object.hasOwn(items, k)) ls.drop(k);
    for (const [k, v] of Object.entries(items)) if (k !== 'profiles' && !skip(k) && typeof v === 'string') ls.set(k, v);
    const local = profiles(ls.get('profiles'));
    const incoming = profiles(items.profiles).find(p => p?.id === '');
    if (incoming) {
      const oldOwner = local.find(p => p?.id === '');
      ls.set('profiles', JSON.stringify([{...shareProfile(incoming), ...(oldOwner?.lock ? {lock: oldOwner.lock} : {})}, ...local.filter(p => p?.id !== '')]));
    }
  }

  // ---- keys for this page (or remembered on this device, non-extractable, in IndexedDB) ----
  let keys = null; // {aes, signer}
  const idb = (mode, fn) => new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { resolve(null); return; }
    const open = indexedDB.open('site-sync', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('keys', mode), req = fn(tx.objectStore('keys'));
      tx.oncomplete = () => { open.result.close(); resolve(req && req.result); };
      tx.onerror = () => { open.result.close(); reject(tx.error); };
    };
  });
  const remembered = () => idb('readonly', s => s.get('owner')).catch(() => null);
  const remember = k => idb('readwrite', s => s.put(k, 'owner')).catch(() => null);
  const forgetKeys = () => idb('readwrite', s => s.delete('owner')).catch(() => null);

  // ---- state shown in Settings ----
  // The address in this file, or one pasted in Settings on this device. Only a workers.dev address is taken.
  const URL_KEY = 'site-sync-url', valid = u => /^https:\/\/[a-z0-9.-]+\.workers\.dev$/i.test(u);
  const server = () => { const own = ls.get(URL_KEY) || ''; return SYNC_URL || (valid(own) ? own : ''); };
  function setServer(text) { const u = String(text).trim().replace(/\/+$/, ''); if (!valid(u)) return false; ls.set(URL_KEY, u); state.configured = true; changed(); return true; }
  const state = {configured: !!server(), busy: false, note: '', conflict: null, remembered: false};
  const listeners = new Set();
  const changed = () => { for (const fn of listeners) try { fn(state); } catch {} };
  const say = note => { state.note = note; changed(); };
  const isOwner = () => !!(window.SiteGate && SiteGate.status() && SiteGate.status().kind === 'owner');
  const when = t => new Date(t).toLocaleString([], {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});

  async function remote() {
    const r = await fetch(server() + '/blob', {cache: 'no-store', headers: await readHeaders(keys.signer), signal: AbortSignal.timeout(8000)});
    if (!r.ok) throw new Error('The sync server answered ' + r.status + '.');
    return r.json();
  }
  async function pull(record, reload = true) {
    const data = await decrypt(unb64u(record.ciphertext), keys.aes);
    if (!data?.items || typeof data.items !== 'object' || Array.isArray(data.items)) throw new Error('Unexpected synced data');
    apply(data.items);
    writeMeta({version: record.version, hash: await digest(snapshot()), at: Date.now()});
    say('Pulled the copy saved ' + when(data.savedAt || record.ts) + '.');
    if (reload) setTimeout(() => location.reload(), 600);
  }
  async function push(base) {
    const items = snapshot();
    const bytes = await encrypt({savedAt: Date.now(), items}, keys.aes);
    if (bytes.length > MAX_BYTES) { say(`Too much to sync: ${(bytes.length / 1048576).toFixed(1)} MB, the limit is 2 MB.`); return false; }
    const body = await buildPut(base + 1, bytes, keys.signer);
    const r = await fetch(server() + '/blob', {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), keepalive: bytes.length < 60000, signal: AbortSignal.timeout(8000)});
    if (r.status === 409) return 'conflict';
    if (!r.ok) { let e = ''; try { e = (await r.json()).error; } catch {} throw new Error(e || 'The sync server answered ' + r.status + '.'); }
    writeMeta({version: body.version, hash: await digest(items), at: Date.now()});
    say('Synced ' + when(Date.now()) + '.');
    return true;
  }

  // Pull when the other copy is newer and this device hasn't changed; push when only this one has;
  // ask when both have.
  async function syncNow({quiet = false, reload = true} = {}) {
    if (!state.configured || !keys || state.busy || !isOwner()) return;
    state.busy = true; changed();
    try {
      const record = await remote();
      const meta = readMeta(), items = snapshot(), hash = await digest(items);
      const fresh = !meta.hash;
      const dirty = fresh ? Object.keys(items).some(k => !LOOK_ONLY.has(k)) : hash !== meta.hash;
      if ((record.version || 0) > (meta.version || 0)) {
        if (!dirty) { await pull(record, reload); return; }
        state.conflict = {record, fresh};
        say('');
        showConflict();
        return;
      }
      if (dirty || !record.version) {
        const pushed = await push(record.version || 0);
        if (pushed === 'conflict') { state.conflict = {record: await remote(), fresh}; showConflict(); }
      } else if (!quiet) say('Up to date (synced ' + when(meta.at || Date.now()) + ').');
      else changed();
    } catch (e) {
      say('Sync failed: ' + (e && e.message ? e.message : 'no connection') + ' Your data is still on this device.');
    } finally { state.busy = false; changed(); }
  }
  // Teams from the copy that is about to be replaced are kept next to the ones that replace it.
  function mergeTeams(raw) {
    const mine = (ls.get('showdown_teams') || '').split('\n').filter(Boolean), have = new Set(mine), heads = new Set(mine.map(l => l.slice(0, l.indexOf('|')))); let added = 0;
    for (const line of String(raw || '').split('\n').filter(Boolean)) {
      if (have.has(line)) continue;
      const bar = line.indexOf('|'), head = line.slice(0, bar); let name = head; for (let i = 2; heads.has(name); i++) name = `${head} (${i})`;
      const kept = name + line.slice(bar); mine.push(kept); have.add(kept); heads.add(name); added++;
    }
    if (added) ls.set('showdown_teams', mine.join('\n'));
    return added;
  }
  async function resolve(choice) {
    const c = state.conflict; state.conflict = null; hideConflict();
    if (!c) return;
    state.busy = true; changed();
    try {
      const before = ls.get('showdown_teams');
      if (choice === 'pull') { await pull(c.record, false); mergeTeams(before); setTimeout(() => location.reload(), 600); return; }
      mergeTeams((await decrypt(unb64u(c.record.ciphertext), keys.aes)).items?.showdown_teams);
      if (await push(c.record.version) === 'conflict') {
        state.conflict = {...c, record: await remote()};
        showConflict();
      }
    } catch (e) { say('Sync failed: ' + e.message); } finally { state.busy = false; changed(); }
  }

  async function start(pass, keep, options) {
    if (!state.configured) return false;
    const signer = window.SiteGate && SiteGate.signer();
    if (!signer) return false;
    keys = {aes: await deriveKey(pass), signer};
    state.remembered = !!keep;
    if (keep) await remember(keys);
    changed();
    await syncNow(options);
    return true;
  }
  async function enable(pass, keep) {
    if (!(await SiteGate.unlockSigner(pass))) { say('That passphrase isn’t right.'); return false; }
    SiteGate.consumeUnlock();
    return start(pass, keep);
  }
  async function forget() { await forgetKeys(); keys = null; state.remembered = false; say('This device no longer keeps the sync keys.'); }

  // ---- the "pull first" prompt ----
  let banner = null;
  function showConflict() {
    const c = state.conflict;
    if (!c || !document.body) return;
    banner?.remove();
    banner = document.createElement('div');
    banner.className = 'sync-banner glass';
    banner.setAttribute('role', 'alertdialog');
    banner.setAttribute('aria-label', 'Sync');
    const p = document.createElement('p');
    p.textContent = c.fresh
      ? 'This device has data of its own, and another device saved a copy ' + when(c.record.ts) + '. Pull that copy (it replaces this device’s data) or keep this device’s?'
      : 'This device is older: another device saved a newer copy ' + when(c.record.ts) + ', and this one changed too. Pull first?';
    const row = document.createElement('div'); row.className = 'row';
    const a = document.createElement('button'); a.type = 'button'; a.className = 'btn primary'; a.textContent = 'Pull the newer copy';
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = 'Keep this device’s';
    a.addEventListener('click', () => resolve('pull')); b.addEventListener('click', () => resolve('push'));
    row.append(a, b); banner.append(p, row); document.body.append(banner);
    a.focus();
  }
  function hideConflict() { banner?.remove(); banner = null; }

  // ---- Settings → Sync ----
  function renderPane(box) {
    const draw = () => {
      box.replaceChildren();
      const field = (title, ...nodes) => { const f = document.createElement('div'); f.className = 'field'; const s = document.createElement('span'); s.textContent = title; f.append(s, ...nodes); box.append(f); return f; };
      const note = text => { const n = document.createElement('p'); n.className = 'field-note'; n.textContent = text; return n; };
      const btn = (text, primary, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn' + (primary ? ' primary' : ''); b.textContent = text; b.addEventListener('click', fn); return b; };
      if (!state.configured) {
        if (!isOwner()) { field('Sync', note('Your data stays in this browser.')); return; }
        const a = document.createElement('a'); a.className = 'btn'; a.href = DEPLOY; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = '1. Set up my server';
        const label = document.createElement('label'); label.textContent = '2. Paste its address'; const input = document.createElement('input'); input.type = 'url'; input.placeholder = 'https://my-site-sync.NAME.workers.dev'; input.autocomplete = 'off'; label.append(input);
        const status = note(''); status.setAttribute('role', 'status');
        const use = btn('Use this server', true, () => { if (!setServer(input.value)) status.textContent = 'That isn’t a workers.dev address. It looks like https://my-site-sync.NAME.workers.dev'; });
        const row = document.createElement('div'); row.className = 'row'; row.append(use);
        field('Sync', note('Save your teams and everything else on your own free Cloudflare server, encrypted with your passphrase. Your data stays in this browser until you do.'), a, label, row, status); return;
      }
      if (!isOwner()) { field('Sync', note('Sync is for the owner. As an invited visitor, what you do here stays in this browser only.')); return; }
      const meta = readMeta();
      const status = note(state.busy ? 'Syncing…' : state.note || (meta.version ? 'Last synced ' + when(meta.at || Date.now()) + '.' : 'Not synced from this device yet.'));
      status.setAttribute('role', 'status');
      if (keys) {
        const row = document.createElement('div'); row.className = 'row';
        row.append(btn('Sync now', true, () => syncNow()));
        if (state.remembered) row.append(btn('Forget on this device', false, forget));
        field('Sync', status, row, note('Your data is encrypted in this browser before it leaves. Changes are sent when you leave the page and every few minutes.'));
      } else {
        const label = document.createElement('label'); label.textContent = 'Owner passphrase';
        const input = document.createElement('input'); input.type = 'password'; input.autocomplete = 'current-password'; label.append(input);
        const keep = document.createElement('label'); keep.className = 'check'; const box2 = document.createElement('input'); box2.type = 'checkbox'; keep.append(box2, ' Remember on this device (skip this next time)');
        const go = btn('Turn on sync', true, async () => { go.disabled = true; go.textContent = 'Checking…'; await enable(input.value, box2.checked); go.disabled = false; go.textContent = 'Turn on sync'; });
        input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go.click(); } });
        const row = document.createElement('div'); row.className = 'row'; row.append(go);
        field('Sync', status, label, keep, row, note('Needed once per visit unless remembered. Leave “Remember” off on a shared or school computer.'));
      }
    };
    draw();
    listeners.add(draw);
    return () => listeners.delete(draw);
  }

  // ---- automatic: right after the owner unlocks, with remembered keys, on leaving, and every few minutes ----
  async function boot() {
    if (!state.configured || !subtle) return;
    if (window.SiteGate) await SiteGate.ready;
    if (!isOwner()) return;
    try {
      const pass = SiteGate.consumeUnlock();
      if (pass) { await start(pass, false, {reload: false}); return; }
      const kept = await remembered();
      if (kept && kept.aes && kept.signer) { keys = kept; state.remembered = true; changed(); await syncNow({quiet: true, reload: false}); }
    } catch {
      say('Sync could not start. Your data is still on this device.');
    }
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => { if (document.hidden && keys && !state.conflict) syncNow({quiet: true}); });
    setInterval(() => { if (!document.hidden && keys && !state.conflict) syncNow({quiet: true}); }, 180000);
  }

  window.SiteSync = {get configured() { return state.configured; }, setServer, state, renderPane, boot, syncNow, enable, forget, on: fn => listeners.add(fn),
    deriveKey, encrypt, decrypt, buildPut, message, readHeaders, snapshot, mergeTeams, active: () => !!keys, lastSaved: () => readMeta().at || 0};
})();
