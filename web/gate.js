// Site gate: loaded first in every page's <head>. It hides the page until this browser is let in,
// by the owner's passphrase or by an invite the owner signed.
//
// A static site in a public repository cannot truly restrict access: every file, this one included,
// can be downloaded and read. The gate keeps casual visitors out. Only the owner's Ed25519 public key,
// the PBKDF2 salt and the iteration count are stored here; never a passphrase or a private key.
//
// Owner: seed = PBKDF2-SHA256(passphrase, SALT, 600000, 32 bytes); the private key is that seed
// wrapped as PKCS#8; the browser is let in only if its public key is PUBLIC_KEY. The signing key is
// then kept in memory, non-extractable, for this page only.
// Invite: base64url(JSON {id, name, created, expires, v: 1}) + "." + base64url(Ed25519 signature).
// Withdrawn invites are listed by id in /gate-revoked.json (see README).
(() => {
  'use strict';
  const PUBLIC_KEY = 'Hkx1gZ3vE-Nfy1JzpaVe0TRfI4kgAPMUVhbsnDWPaLs';
  const SALT = 'oFOplLhhYQkjx8azFvEeng';
  const ITERATIONS = 600000;
  const PKCS8_PREFIX = '302e020100300506032b657004220420';
  const PASS = 'site-gate-pass', REVOKED = 'site-gate-revoked', MADE = 'site-gate-invites';
  const REVOKED_URL = '/gate-revoked.json';
  const DAY = 864e5;
  const ED = {name: 'Ed25519'};
  const root = document.documentElement;
  root.style.visibility = 'hidden';

  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  const store = {
    get: k => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
    drop: k => { try { localStorage.removeItem(k); } catch {} },
  };
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64u = s => {
    if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('not base64url');
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
    return Uint8Array.from(bin, c => c.charCodeAt(0));
  };
  const fromHex = h => Uint8Array.from(h.match(/../g), x => parseInt(x, 16));
  const newId = () => b64u(crypto.getRandomValues(new Uint8Array(9)));

  // ---- keys and codes ----
  let verifyKey = null, signer = null, current = null, lastCode = '', handoff = null;
  const publicKey = () => (verifyKey ||= subtle.importKey('raw', unb64u(PUBLIC_KEY), ED, false, ['verify']));
  async function supported() {
    if (!subtle) return false;
    try { await publicKey(); return true; } catch { verifyKey = null; return false; }
  }

  // The owner's key, re-derived from the passphrase. Returns a non-extractable signing key, or null
  // when the passphrase is not the owner's.
  async function deriveSigner(pass) {
    await publicKey();
    const base = await subtle.importKey('raw', enc.encode(String(pass)), 'PBKDF2', false, ['deriveBits']);
    const seed = new Uint8Array(await subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-256', salt: unb64u(SALT), iterations: ITERATIONS}, base, 256));
    const pkcs8 = new Uint8Array(48);
    pkcs8.set(fromHex(PKCS8_PREFIX));
    pkcs8.set(seed, 16);
    let jwk;
    try { jwk = await subtle.exportKey('jwk', await subtle.importKey('pkcs8', pkcs8, ED, true, ['sign'])); }
    finally { seed.fill(0); pkcs8.fill(0); }
    if (jwk.x !== PUBLIC_KEY) return null;
    const key = await subtle.importKey('jwk', {kty: 'OKP', crv: 'Ed25519', d: jwk.d, x: jwk.x}, ED, false, ['sign']);
    jwk.d = '';
    return key;
  }

  async function sign(payload) {
    const data = enc.encode(JSON.stringify(payload));
    return b64u(data) + '.' + b64u(await subtle.sign(ED, signer, data));
  }

  const cachedRevoked = () => { try { const v = JSON.parse(store.get(REVOKED)); return Array.isArray(v) ? v : []; } catch { return []; } };
  // The list in the repository; null when it can't be fetched (offline), so the last copy is used.
  async function freshRevoked(timeout = 4000) {
    let timer;
    try {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      timer = setTimeout(() => ctrl && ctrl.abort(), timeout);
      const response = await fetch(REVOKED_URL, {cache: 'no-store', signal: ctrl ? ctrl.signal : undefined});
      if (!response.ok) return null;
      const data = await response.json();
      const ids = (Array.isArray(data) ? data : data.revoked || []).map(x => typeof x === 'string' ? x : x && x.id).filter(x => typeof x === 'string');
      store.set(REVOKED, JSON.stringify(ids));
      return ids;
    } catch { return null; } finally { clearTimeout(timer); }
  }

  // Is this code a valid, unexpired, unwithdrawn pass signed by the owner?
  async function check(code, revoked = cachedRevoked()) {
    const parts = typeof code === 'string' ? code.trim().split('.') : [];
    if (parts.length !== 2) return {ok: false, reason: 'invalid'};
    let data, sig, payload;
    try { data = unb64u(parts[0]); sig = unb64u(parts[1]); payload = JSON.parse(dec.decode(data)); } catch { return {ok: false, reason: 'invalid'}; }
    let key;
    try { key = await publicKey(); } catch { return {ok: false, reason: 'unsupported'}; }
    let good = false;
    try { good = sig.length === 64 && await subtle.verify(ED, key, sig, data); } catch { good = false; }
    if (!good || !payload || payload.v !== 1 || typeof payload.id !== 'string' || !Number.isFinite(payload.expires)) return {ok: false, reason: 'invalid'};
    if (payload.expires <= Date.now()) return {ok: false, reason: 'expired', payload};
    if (revoked.includes(payload.id)) return {ok: false, reason: 'revoked', payload};
    return {ok: true, payload};
  }

  // ---- letting in and locking ----
  let settle;
  const ready = new Promise(resolve => { settle = resolve; });
  const status = () => current ? {kind: current.owner ? 'owner' : 'invite', id: current.id, name: current.name || '', expires: current.expires, created: current.created} : null;
  function letIn(payload, code) {
    store.set(PASS, code);
    store.drop('site-gate-v1'); // the old passphrase gate's flag
    current = payload;
    document.getElementById('site-gate')?.remove();
    root.style.visibility = '';
    settle({unlocked: true, ...status()});
    try { dispatchEvent(new Event('sitegate')); } catch {}
  }
  function lock(reason) {
    store.drop(PASS);
    current = null;
    root.style.visibility = 'hidden';
    show(reason);
    settle({unlocked: false, reason});
    try { dispatchEvent(new Event('sitegate')); } catch {}
  }
  // A pass stays checked: withdrawn in the repository, or expired while the page is open, it locks.
  async function recheck() {
    if (!current) return;
    const ids = await freshRevoked();
    if (current && ids && ids.includes(current.id)) lock('revoked');
  }
  function expiryCheck() { if (current && current.expires <= Date.now()) lock('expired'); }

  async function ownerUnlock(pass) {
    if (!(await supported())) return {ok: false, reason: 'unsupported'};
    const key = await deriveSigner(pass);
    if (!key) return {ok: false, reason: 'wrong'};
    signer = key;
    handoff = {pass: String(pass), at: Date.now()};
    const now = Date.now();
    const payload = {id: newId(), name: 'Owner', created: now, expires: now + 365 * DAY, v: 1, owner: true};
    letIn(payload, await sign(payload));
    return {ok: true};
  }

  async function acceptInvite(code) {
    code = String(code || '').trim().replace(/^.*#invite=/, '');
    lastCode = code;
    const result = await check(code, (await freshRevoked()) || cachedRevoked());
    if (!result.ok) return result;
    if (current && current.owner) return {ok: true, payload: current, kept: true}; // the owner stays the owner
    letIn(result.payload, code);
    return result;
  }

  // Signing invites needs the owner's key: still in memory after unlocking on this page, or
  // re-derived from the passphrase.
  async function unlockSigner(pass) {
    const key = await deriveSigner(pass);
    if (!key) return false;
    signer = key;
    return true;
  }
  const invitesMade = () => { try { const v = JSON.parse(store.get(MADE)); return Array.isArray(v) ? v : []; } catch { return []; } };
  async function createInvite({name = '', days = 30} = {}) {
    if (!signer) throw new Error('Enter your passphrase first.');
    const created = Date.now();
    const payload = {id: newId(), name: String(name).trim().slice(0, 60), created, expires: created + Math.max(1, Number(days) || 30) * DAY, v: 1};
    const code = await sign(payload);
    store.set(MADE, JSON.stringify([{id: payload.id, name: payload.name, created, expires: payload.expires}, ...invitesMade()].slice(0, 50)));
    return {code, link: location.origin + '/#invite=' + code, payload};
  }
  function lockDevice() { store.drop(PASS); current = null; signer = null; location.reload(); }
  // Sync (sync.js) derives its own encryption key from the passphrase the owner just typed. It may take
  // it once, within a minute of unlocking; after that only the in-memory signing key remains.
  function consumeUnlock() { const h = handoff; handoff = null; return h && Date.now() - h.at < 60000 && current && current.owner ? h.pass : null; }
  async function unlockSignerFor(pass) { const ok = await unlockSigner(pass); if (ok) handoff = {pass: String(pass), at: Date.now()}; return ok; }

  // ---- the lock screen, in the site's own look (it also shows on the battle and game pages) ----
  const MESSAGES = {
    wrong: 'That passphrase isn’t right.',
    invalid: 'That isn’t a valid invite code. Check that you copied all of it.',
    expired: 'This invite has expired. Ask for a new one.',
    revoked: 'This invite was withdrawn. Ask the owner if you need a new one.',
    unsupported: 'This browser can’t check passphrases or invites here: it needs Ed25519 in Web Crypto (current Chrome, Edge, Firefox or Safari) on a secure https page. Update the browser or open the site in another one.',
  };
  const TONES = {slate: ['#8b9dff', '#3b55d9', '#3f51d8', '#8a3fd6'], moss: ['#86d39b', '#2a7a48', '#1f8a55', '#8aa827'], tide: ['#62cfd9', '#0e6f82', '#0f86a0', '#2a62d4'],
    plum: ['#f39ab8', '#ad2f66', '#b0347a', '#6d43c9'], honey: ['#f0b659', '#8a5a00', '#c07a14', '#c9482c'], mono: ['#ffffff', '#111111', '#6b6f78', '#3a3d45']};
  const CSS = `#site-gate{visibility:visible;position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;overflow:auto;padding:24px 16px;box-sizing:border-box;
--g-ink:#f4f5f8;--g-muted:#c6cad4;--g-line:rgb(255 255 255/.13);--g-well:rgb(0 0 0/.3);--g-pane:rgb(16 18 26/.42);--g-bg:#0a0b12;--g-err:#ffa198;
background:radial-gradient(120% 55% at 50% 112%,color-mix(in srgb,var(--g-w1) 40%,transparent),transparent 72%),radial-gradient(46% 52% at 8% 4%,color-mix(in srgb,var(--g-w1) 38%,transparent),transparent 72%),radial-gradient(40% 46% at 96% 16%,color-mix(in srgb,var(--g-w2) 30%,transparent),transparent 72%),var(--g-bg);
color:var(--g-ink);font:16px/1.5 "Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,sans-serif;color-scheme:dark}
#site-gate[data-light]{--g-ink:#14161c;--g-muted:#474b56;--g-line:rgb(20 24 40/.12);--g-well:rgb(255 255 255/.6);--g-pane:rgb(255 255 255/.5);--g-bg:#e6e9f2;--g-err:#a32222;color-scheme:light}
#site-gate *{box-sizing:border-box;font:inherit;margin:0}
#site-gate .g-card{position:relative;width:min(400px,100%);display:grid;gap:14px;padding:28px 26px 24px;border-radius:26px;background:linear-gradient(150deg,rgb(255 255 255/.08),transparent 44%),var(--g-pane);-webkit-backdrop-filter:blur(18px) saturate(170%);backdrop-filter:blur(18px) saturate(170%);box-shadow:inset 0 1px 0 rgb(255 255 255/.25),inset 0 0 0 1px var(--g-line),0 34px 90px -34px rgb(0 0 0/.7)}
#site-gate .g-brand{display:flex;align-items:center;gap:10px;font-weight:600;font-size:14px;color:var(--g-muted)}
#site-gate .g-mark{width:22px;height:22px;border-radius:7px;background:linear-gradient(135deg,var(--g-acc),var(--g-w2));box-shadow:inset 0 1px 0 rgb(255 255 255/.35)}
#site-gate h1{font:600 26px/1.2 "Segoe UI Variable Display","Segoe UI",system-ui,-apple-system,sans-serif;letter-spacing:-.01em;color:var(--g-ink)}
#site-gate p{color:var(--g-muted);font-size:15px}
#site-gate form{display:grid;gap:10px}
#site-gate label{font-size:13px;font-weight:600;color:var(--g-muted)}
#site-gate input{width:100%;min-height:46px;padding:10px 16px;border-radius:999px;border:1px solid var(--g-line);background:var(--g-well);color:var(--g-ink);font-size:16px;font-weight:400}
#site-gate input:focus-visible,#site-gate button:focus-visible{outline:2px solid var(--g-acc);outline-offset:3px}
#site-gate button{min-height:46px;padding:10px 20px;border-radius:999px;border:0;cursor:pointer;font-weight:600;background:color-mix(in srgb,var(--g-acc) 86%,transparent);color:var(--g-on);box-shadow:inset 0 1px 0 rgb(255 255 255/.4),0 8px 18px -10px var(--g-acc)}
#site-gate button:disabled{opacity:.6;cursor:progress}
#site-gate .g-row{display:flex;gap:8px}
#site-gate .g-row input{flex:1;min-width:0}
#site-gate .g-row button{flex:none}
#site-gate .g-alt{justify-self:start;min-height:40px;padding:8px 16px;background:transparent;color:var(--g-ink);box-shadow:inset 0 0 0 1px var(--g-line)}
#site-gate .g-alt[aria-expanded=true]{box-shadow:inset 0 0 0 1px var(--g-acc)}
#site-gate .g-invite{border-top:1px solid var(--g-line);padding-top:12px}
@media (max-width:360px){#site-gate .g-row{flex-direction:column}}
#site-gate .g-msg{min-height:1.5em;font-size:14px;color:var(--g-err)}
#site-gate .g-msg:empty{display:none}
#site-gate .g-note{font-size:12.5px}
@media (prefers-reduced-transparency:reduce){#site-gate .g-card{background:var(--g-bg);-webkit-backdrop-filter:none;backdrop-filter:none}}`;

  function show(reason) {
    if (!document.body) { document.addEventListener('DOMContentLoaded', () => { if (!current) show(reason); }, {once: true}); return; }
    let box = document.getElementById('site-gate');
    if (!box) {
      box = document.createElement('div');
      box.id = 'site-gate';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.setAttribute('aria-labelledby', 'site-gate-title');
      document.body.append(box);
    }
    let look = {};
    try { look = JSON.parse(store.get('site-look')) || {}; } catch {}
    const light = root.dataset.time ? root.dataset.time === 'day' : look.mode === 'light' || (look.mode !== 'dark' && matchMedia('(prefers-color-scheme: light)').matches);
    const tone = TONES[root.dataset.tone || look.tone] || TONES.slate;
    box.toggleAttribute('data-light', light);
    box.style.cssText = `--g-acc:${light ? tone[1] : tone[0]};--g-on:${light ? '#ffffff' : '#0c0e14'};--g-w1:${tone[2]};--g-w2:${tone[3]}`;
    const unsupported = reason === 'unsupported';
    box.innerHTML = `<style>${CSS}</style><div class="g-card"><div class="g-brand"><span class="g-mark" aria-hidden="true"></span>my site</div>
<h1 id="site-gate-title">This site is private</h1>
<p>${unsupported ? 'The lock screen can’t run in this browser.' : 'Enter the passphrase, or open the invite link you were sent.'}</p>
<p class="g-msg" role="alert"></p>
${unsupported ? '' : `<form class="g-owner"><label for="site-gate-pass">Passphrase</label><div class="g-row"><input id="site-gate-pass" type="password" name="pass" autocomplete="current-password" required><button type="submit">Unlock</button></div></form>
<button type="button" class="g-alt" aria-expanded="false" aria-controls="site-gate-invite">I have an invite code</button>
<form class="g-invite" id="site-gate-invite" hidden><label for="site-gate-code">Invite code</label><div class="g-row"><input id="site-gate-code" type="text" name="code" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste the code or the whole link" required><button type="submit">Use invite</button></div></form>`}
<p class="g-note">The passphrase and invites are checked in this browser. Nothing you type is sent anywhere.</p></div>`;
    box.querySelector('.g-msg').textContent = MESSAGES[reason] || '';
    const msg = box.querySelector('.g-msg');
    const owner = box.querySelector('.g-owner'), invite = box.querySelector('.g-invite');
    const busy = (form, on, label) => { const b = form.querySelector('button'); b.disabled = on; if (label) b.textContent = label; };
    owner?.addEventListener('submit', async event => {
      event.preventDefault();
      const input = owner.elements.pass;
      busy(owner, true, 'Checking…'); msg.textContent = '';
      let result;
      try { result = await ownerUnlock(input.value); } catch { result = {ok: false, reason: 'unsupported'}; }
      if (result.ok) return;
      busy(owner, false, 'Unlock'); msg.textContent = MESSAGES[result.reason]; input.select();
    });
    invite?.addEventListener('submit', async event => {
      event.preventDefault();
      busy(invite, true, 'Checking…'); msg.textContent = '';
      let result;
      try { result = await acceptInvite(invite.elements.code.value); } catch { result = {ok: false, reason: 'invalid'}; }
      if (result.ok) return;
      busy(invite, false, 'Use invite'); msg.textContent = MESSAGES[result.reason] || MESSAGES.invalid;
    });
    const alt = box.querySelector('.g-alt');
    const openInvite = (focus = true) => { invite.hidden = false; alt.setAttribute('aria-expanded', 'true'); if (focus) invite.elements.code.focus(); };
    alt?.addEventListener('click', () => { if (invite.hidden) openInvite(); else { invite.hidden = true; alt.setAttribute('aria-expanded', 'false'); owner.elements.pass.focus(); } });
    // A link's code that didn't work is put back in the field, so it can be checked or replaced.
    if (invite && lastCode) { invite.elements.code.value = lastCode; openInvite(false); }
    if (invite && ['invalid', 'expired', 'revoked'].includes(reason)) openInvite(false);
    (owner?.elements.pass)?.focus();
  }

  // ---- on load ----
  const pending = (() => {
    const m = /^#invite=([A-Za-z0-9_.-]+)/.exec(location.hash || '');
    if (!m) return null;
    try { history.replaceState(null, '', location.pathname + location.search); } catch {}
    return m[1];
  })();
  (async () => {
    if (!(await supported())) { lock('unsupported'); return; }
    let reason = '';
    const saved = store.get(PASS);
    if (saved) {
      const r = await check(saved);
      if (r.ok) {
        current = r.payload;
        if (pending && !r.payload.owner) {
          const p = await check(pending, (await freshRevoked()) || cachedRevoked());
          if (p.ok) { letIn(p.payload, pending); recheck(); return; }
        }
        letIn(r.payload, saved);
        recheck();
        return;
      }
      store.drop(PASS);
      reason = r.reason;
    }
    if (pending) {
      const p = await acceptInvite(pending);
      if (p.ok) { recheck(); return; }
      reason = p.reason;
    }
    lock(reason);
  })().catch(() => lock('unsupported'));
  try { document.addEventListener('visibilitychange', () => { if (!document.hidden) expiryCheck(); }); } catch {}

  window.SiteGate = {ready, status, hasSigner: () => !!signer, signer: () => (current && current.owner ? signer : null), ownerUnlock, unlockSigner: unlockSignerFor, acceptInvite, createInvite, invitesMade, lockDevice, check, consumeUnlock, publicKey: PUBLIC_KEY};
})();
