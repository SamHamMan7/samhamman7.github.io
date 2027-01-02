// Offline copy of the site. Files come in packs named by their contents (see finalize() in assemble.py):
// a new release fetches only the packs that changed, and inside a changed pack only the files that changed.
// Packs live in one cache shared by all releases; each release has a small cache for its page shell.
const VERSION = '__VERSION__';
const CACHE = 'math-play-' + VERSION, PACKS = 'math-play-packs';
const CORE = ['/index.html', '/gate.js', '/look.js', '/look.css', '/site.css', '/site.js', '/site-icon.svg', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest', '/offline-manifest.json'];
let manifestPromise, downloading;
const blobs = new Map();
async function manifest() {
  if (!manifestPromise) manifestPromise = (async () => {
    const response = await (await caches.open(CACHE)).match('/offline-manifest.json');
    if (!response) throw new Error('Offline file list is missing. Reload while online.');
    return response.json();
  })().catch(error => { manifestPromise = null; throw error; });
  return manifestPromise;
}
const have = async () => new Set((await (await caches.open(PACKS)).keys()).map(r => new URL(r.url).pathname));
async function ready() { const m = await manifest(), kept = await have(); return m.packs.every(p => kept.has(p.url)); }
async function broadcast(data) {
  for (const client of await self.clients.matchAll({includeUncontrolled: true, type: 'window'})) client.postMessage(data);
}
const hex = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');

// The newest complete offline copy from an earlier release, if this device has one.
async function earlier() {
  const packs = await caches.open(PACKS);
  for (const name of (await caches.keys()).filter(k => k.startsWith('math-play-') && k !== CACHE && k !== PACKS).reverse()) {
    const cache = await caches.open(name), response = await cache.match('/offline-manifest.json'); if (!response) continue;
    const old = await response.json(), blob = new Map(); let complete = true;
    for (const p of old.packs) { const r = await packs.match(p.url) || await cache.match(p.url); if (!r) { complete = false; break; } blob.set(p.url, r); }
    if (!complete) continue;
    const opened = new Map();
    return {files: old.files, async read(path) {
      const e = old.files[path]; if (!e) return null;
      const url = old.packs[e.pack].url;
      if (!opened.has(url)) { if (opened.size > 3) opened.delete(opened.keys().next().value); opened.set(url, await blob.get(url).clone().blob()); }
      return new Uint8Array(await opened.get(url).slice(e.offset, e.offset + e.bytes).arrayBuffer());
    }};
  }
  return null;
}
// What is missing, and which of it has to come from the network.
let planned;
function plan() {
  return planned ||= (async () => {
    const m = await manifest(), kept = await have(), missing = m.packs.map((p, i) => ({...p, i})).filter(p => !kept.has(p.url)), old = missing.length ? await earlier() : null;
    const inside = m.packs.map(() => []); for (const [path, e] of Object.entries(m.files)) inside[e.pack].push([path, e]);
    let need = 0;
    for (const p of missing) {
      p.parts = inside[p.i]; p.fetch = new Set();
      for (const [path, e] of p.parts) {
        const o = old?.files[path]; let same = !!o && o.bytes === e.bytes && (!o.h || o.h === e.h);
        if (same && !o.h) same = (await hex(await old.read(path))).startsWith(e.h); // copies saved before files had hashes
        if (!same) p.fetch.add(path);
      }
      const bytes = p.parts.reduce((n, [path, e]) => n + (p.fetch.has(path) ? e.bytes : 0), 0);
      p.whole = !old || p.fetch.size > 40 || bytes > p.bytes * 0.8; p.need = p.whole ? p.bytes : bytes; need += p.need;
    }
    return {missing, need, old};
  })().catch(error => { planned = null; throw error; });
}
async function get(url, bytes, onBytes) {
  const response = await fetch(url, {cache: 'no-store'});
  if (!response.ok || !response.body) throw new Error('A game download failed.');
  const out = new Uint8Array(bytes), reader = response.body.getReader(); let count = 0;
  while (true) {
    const {done, value} = await reader.read(); if (done) break;
    if (count + value.length > bytes) throw new Error('A downloaded file could not be verified.');
    out.set(value, count); count += value.length; await onBytes(value.length);
  }
  if (count !== bytes) throw new Error('The game download was incomplete.');
  return out;
}
async function download(auto = false) {
  const {missing, need, old} = await plan(), packs = await caches.open(PACKS); let loaded = 0, previous = 0;
  const tick = async n => { loaded += n; if (Date.now() - previous > 180) { previous = Date.now(); await broadcast({type: 'download-progress', loaded, total: need, auto, update: !!old}); } };
  for (const p of missing) {
    let bytes = null;
    if (!p.whole) {
      const start = loaded;
      try {
        bytes = new Uint8Array(p.bytes);
        for (const [path, e] of p.parts) bytes.set(p.fetch.has(path) ? await get(path, e.bytes, tick) : await old.read(path), e.offset);
        if (await hex(bytes) !== p.sha256) bytes = null;
      } catch (error) { if (error instanceof TypeError) throw error; bytes = null; }
      if (!bytes) loaded = start;
    }
    if (!bytes) { bytes = await get(p.url, p.bytes, tick); if (await hex(bytes) !== p.sha256) throw new Error('A downloaded file could not be verified.'); }
    await packs.put(p.url, new Response(bytes, {headers: {'Content-Type': 'application/octet-stream'}}));
  }
  planned = null;
  if (!await ready()) throw new Error('Your browser did not keep all the files. Check available storage.');
}
// Deletes everything this release doesn't use. Before the new copy is complete, the old one stays
// (it saves downloading), except when there never was an offline copy.
async function clean() {
  const done = await ready(), m = await manifest(), cache = await caches.open(CACHE);
  if (!done && await earlier()) return;
  const others = (await caches.keys()).filter(k => k.startsWith('math-play-') && k !== CACHE && k !== PACKS);
  if (done) {
    const used = new Set(m.packs.map(p => p.url)), packs = await caches.open(PACKS);
    for (const r of await packs.keys()) if (!used.has(new URL(r.url).pathname)) await packs.delete(r);
    for (const r of await cache.keys()) if (!CORE.includes(new URL(r.url).pathname)) await cache.delete(r); // now served from the packs
  } else for (const name of others) {
    // Online only: keep files opened before that didn't change (the practice bot alone is over 100 MB).
    const old = await caches.open(name), list = await (await old.match('/offline-manifest.json'))?.json().catch(() => null);
    for (const r of await old.keys()) {
      const path = decodeURI(new URL(r.url).pathname), e = m.files[path], o = list?.files[path];
      if (!e || !o || CORE.includes(path) || o.bytes !== e.bytes || await cache.match(path)) continue;
      const response = await old.match(r);
      if (o.h ? o.h === e.h : (await hex(await response.clone().arrayBuffer())).startsWith(e.h)) await cache.put(path, response).catch(() => {});
    }
  }
  await Promise.all(others.map(k => caches.delete(k)));
}
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(CORE.map(path => new Request(path, {cache: 'reload'})));
  // A device with an offline copy gets the changed files before the new version takes over, so it
  // always has one complete version. Without a connection the old one simply stays.
  try {
    if (await earlier()) await download(true);
  } catch (error) { if (error instanceof TypeError) throw error; planned = null; }
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  await clean().catch(() => {});
  await self.clients.claim();
  if (await ready().catch(() => false)) await broadcast({type: 'download-complete'}); else auto(); // not awaited: pages would wait for it
})()));
// Saves the site by itself whenever something is missing. Only the first copy (about 180 MB) waits for
// Wi-Fi or the button; updates are small.
function start() {
  return downloading ||= download().then(async () => { await clean(); await broadcast({type: 'download-complete'}); })
    .catch(e => { planned = null; return broadcast({type: 'download-error', error: e.name === 'QuotaExceededError' ? 'There is not enough browser storage.' : e.message}); }).finally(() => { downloading = null; });
}
const waits = old => !old && navigator.connection?.type === 'cellular';
let tried = 0;
async function auto() {
  if (downloading || navigator.onLine === false || Date.now() - tried < 60000) return;
  tried = Date.now();
  try { if (!await ready() && !waits((await plan()).old)) await start(); } catch {}
}
self.addEventListener('message', event => {
  const answer = data => event.ports[0]?.postMessage(data);
  if (event.data?.type === 'status') event.waitUntil((async () => {
    const isReady = await ready(); if (isReady) return answer({ready: true, downloading: false});
    const {need, old} = await plan(); answer({ready: false, downloading: !!downloading, need, update: !!old, waits: waits(old)});
  })().catch(e => answer({error: e.message})));
  if (event.data?.type === 'download') {
    event.waitUntil(start());
  }
});
async function fromPack(path) {
  const m = await manifest(), entry = m.files[path];
  if (!entry) return;
  const pack = m.packs[entry.pack];
  if (!blobs.has(pack.url)) {
    const response = await (await caches.open(PACKS)).match(pack.url); if (!response) return;
    if (blobs.size >= 12) blobs.delete(blobs.keys().next().value);
    blobs.set(pack.url, await response.blob());
  }
  return new Response(blobs.get(pack.url).slice(entry.offset, entry.offset + entry.bytes, entry.type), {headers: {'Content-Type': entry.type, 'Content-Length': String(entry.bytes)}});
}
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return;
  if (event.request.mode === 'navigate') event.waitUntil(new Promise(r => setTimeout(r, 3000)).then(auto)); // the page itself goes first
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const path = url.pathname === '/' ? '/index.html' : decodeURI(url.pathname);
    // The gate's list of withdrawn invites is read fresh whenever the network is there.
    if (path === '/gate-revoked.json') {
      try { const response = await fetch(event.request, {cache: 'no-store'}); if (response.ok) event.waitUntil(cache.put(path, response.clone()).catch(() => {})); return response; }
      catch { const kept = (await cache.match(path)) || await fromPack(path); if (kept) return kept; return new Response('', {status: 503}); }
    }
    const cached = await cache.match(path); if (cached) return cached;
    const packed = await fromPack(path); if (packed) return packed;
    try {
      const response = await fetch(event.request);
      // Source archives are intentionally excluded from the offline game download.
      if (response.ok && !path.startsWith('/downloads/') && !path.startsWith('/offline-packs/')) {
        const clone = response.clone(); event.waitUntil(cache.put(path, clone).catch(() => {}));
      }
      return response;
    } catch {
      if (event.request.mode === 'navigate') return new Response('This page has not been saved. Open the home page while online and download the game first.', {status: 503, headers: {'Content-Type': 'text/plain; charset=utf-8'}});
      return new Response('File not saved for offline use', {status: 504});
    }
  })());
});
