// Owner sync: the browser-side encryption (web/sync.js) and the worker's signature check
// (sync-worker/worker.js), with a throwaway Ed25519 key in place of the owner's.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {checkPut, handle, message, PUBLIC_KEY, ORIGINS, SyncStore} from '../sync-worker/worker.js';

const subtle = webcrypto.subtle;
function loadClient({storage = {}, siteGate, fetch, url} = {}) {
  Object.defineProperties(storage, {
    getItem: {value: k => storage[k] ?? null},
    setItem: {value: (k, v) => { storage[k] = v; }},
    removeItem: {value: k => { delete storage[k]; }},
  });
  const ctx = {crypto: webcrypto, TextEncoder, TextDecoder, atob, btoa, AbortSignal, fetch, localStorage: storage, SiteGate: siteGate};
  ctx.window = ctx;
  const code = readFileSync(new URL('../web/sync.js', import.meta.url), 'utf8');
  vm.runInNewContext(url ? code.replace(/const SYNC_URL = '[^']*';/, `const SYNC_URL = '${url}';`) : code, ctx);
  return ctx.SiteSync;
}
const sync = loadClient();
const pair = await subtle.generateKey({name: 'Ed25519'}, true, ['sign', 'verify']);
const testKey = Buffer.from(await subtle.exportKey('raw', pair.publicKey)).toString('base64url');
const key = await sync.deriveKey('test-only sync passphrase');

test('the worker and client keep the owner key and a separate encryption salt', () => {
  assert.equal(PUBLIC_KEY, 'Hkx1gZ3vE-Nfy1JzpaVe0TRfI4kgAPMUVhbsnDWPaLs');
  assert.deepEqual(ORIGINS, ['https://samhamman7.github.io', 'http://127.0.0.1:4175']);
  const client = readFileSync(new URL('../web/sync.js', import.meta.url), 'utf8');
  const gate = readFileSync(new URL('../web/gate.js', import.meta.url), 'utf8');
  const salt = /const SALT = '([^']+)'/;
  assert.notEqual(client.match(salt)[1], gate.match(salt)[1]);
  assert.match(client, /const SYNC_URL = '(?:|https:\/\/[^']+\.workers\.dev)';/);
});

test('encrypt and decrypt round-trip the data', async () => {
  const data = {savedAt: 1, items: {'dash-notes': '"hello ✓"', profiles: '[]'}};
  const blob = await sync.encrypt(data, key);
  assert.ok(!Buffer.from(blob).toString().includes('hello'));
  assert.deepEqual(JSON.parse(JSON.stringify(await sync.decrypt(blob, key))), data);
});

test('a wrong passphrase cannot decrypt', async () => {
  const blob = await sync.encrypt({items: {a: '1'}}, key);
  const other = await sync.deriveKey('a different passphrase');
  await assert.rejects(sync.decrypt(blob, other));
});

test('a tampered blob is rejected', async () => {
  const blob = await sync.encrypt({items: {a: '1'}}, key);
  for (const at of [3, 20, blob.length - 1]) {
    const bad = new Uint8Array(blob); bad[at] ^= 1;
    await assert.rejects(sync.decrypt(bad, key));
  }
});

test('the worker accepts an owner-signed upload and refuses forged, stale, replayed or oversized ones', async () => {
  const blob = await sync.encrypt({items: {a: '1'}}, key);
  const now = Date.now();
  const put = await sync.buildPut(3, blob, pair.privateKey, now);
  const opts = {publicKey: testKey, now, storedVersion: 2};
  assert.equal((await checkPut(put, opts)).ok, true);
  const stranger = await subtle.generateKey({name: 'Ed25519'}, true, ['sign', 'verify']);
  assert.equal((await checkPut(await sync.buildPut(3, blob, stranger.privateKey, now), opts)).status, 401);
  assert.equal((await checkPut({...put, version: 4}, opts)).status, 401); // version is signed
  const swapped = await sync.encrypt({items: {a: '2'}}, key);
  assert.equal((await checkPut({...put, ciphertext: Buffer.from(swapped).toString('base64url')}, opts)).status, 401);
  assert.equal((await checkPut(put, {...opts, now: now + 6 * 60000})).status, 401); // outside five minutes
  assert.equal((await checkPut(put, {...opts, storedVersion: 3})).status, 409);
  const big = new Uint8Array(2 * 1024 * 1024 + 1);
  assert.equal((await checkPut(await sync.buildPut(3, big, pair.privateKey, now), opts)).status, 413);
  assert.equal(message(1, 'ab', 2), 'sync-v1:1:ab:2');
});

test('the worker stores and serves the blob, with CORS only for the site', async () => {
  const store = fakeStore();
  const site = {Origin: 'https://samhamman7.github.io'};
  const auth = {...site, ...await sync.readHeaders(pair.privateKey)};
  let r = await handle(new Request('https://w.example/blob', {headers: site}), store, {publicKey: testKey});
  assert.equal(r.status, 401);
  r = await handle(new Request('https://w.example/blob', {headers: auth}), store, {publicKey: testKey});
  assert.deepEqual(await r.json(), {version: 0});
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), 'https://samhamman7.github.io');
  const blob = await sync.encrypt({items: {a: '1'}}, key);
  const body = JSON.stringify(await sync.buildPut(1, blob, pair.privateKey));
  const put = () => handle(new Request('https://w.example/blob', {method: 'PUT', headers: {...site, 'Content-Type': 'application/json'}, body}), store, {publicKey: testKey});
  const outcomes = await Promise.all([put(), put()]);
  assert.deepEqual(outcomes.map(r => r.status).sort(), [200, 409]);
  const stored = await (await handle(new Request('https://w.example/blob', {headers: auth}), store, {publicKey: testKey})).json();
  assert.equal(stored.version, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(await sync.decrypt(Buffer.from(stored.ciphertext, 'base64url'), key))), {items: {a: '1'}});
  r = await handle(new Request('https://w.example/blob', {headers: {Origin: 'https://evil.example'}}), store);
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
  r = await handle(new Request('https://w.example/blob', {method: 'OPTIONS', headers: {Origin: 'http://127.0.0.1:4175'}}), store);
  assert.equal(r.status, 204);
  assert.match(r.headers.get('Access-Control-Allow-Methods'), /PUT/);
});

function fakeStore() {
  const kv = new Map();
  const txn = {get: async key => kv.get(key), put: async (key, value) => { kv.set(key, value); }};
  let chain = Promise.resolve();
  return new SyncStore({storage: {get: txn.get, transaction: fn => {
    const run = chain.then(() => fn(txn));
    chain = run.catch(() => {});
    return run;
  }}}).store;
}

test('owner sign-in restores a new browser before the dashboard initializes', async () => {
  const store = fakeStore(), url = 'https://w.example', pass = 'test-only sync passphrase';
  const opens = kind => ({status: () => ({kind}), ready: Promise.resolve(), consumeUnlock: () => pass, signer: () => pair.privateKey});
  const requests = [];
  const fetch = (dest, init) => {
    requests.push(init.method ?? 'GET');
    return handle(new Request(dest, init), store, {publicKey: testKey});
  };
  const home = {
    'dash-notes': '"home note"', showdown_teams: 'sample packed team',
    'site-gate-pass': 'local session', 'signed-in:': 'local proof', 'p:guest:dash-notes': '"guest note"',
    profiles: JSON.stringify([{id: '', name: 'Owner', lock: {hash: 'local proof'}}, {id: 'guest', name: 'Guest'}]),
  };
  await loadClient({url, siteGate: opens('owner'), fetch, storage: home}).boot();
  assert.deepEqual(requests, ['GET', 'PUT']);
  const school = {'site-look': '{}', 'study-section': 'general'};
  await loadClient({url, siteGate: opens('owner'), fetch, storage: school}).boot();
  assert.deepEqual(requests, ['GET', 'PUT', 'GET']);
  assert.equal(school['dash-notes'], home['dash-notes']);
  assert.equal(school.showdown_teams, home.showdown_teams);
  assert.deepEqual(JSON.parse(school.profiles), [{id: '', name: 'Owner'}]);
  for (const localOnly of ['site-gate-pass', 'signed-in:', 'p:guest:dash-notes']) assert.equal(school[localOnly], undefined);
  await loadClient({url, siteGate: opens('invite'), fetch, storage: {}}).boot();
  assert.equal(requests.length, 3);
});

test('replacing one copy with another never loses a team', () => {
  const storage = {showdown_teams: 'f]A|1\nf]B|2'}, S = loadClient({storage});
  assert.equal(S.mergeTeams('f]B|2\nf]A|9\nf]C|3'), 2);
  assert.equal(storage.showdown_teams, 'f]A|1\nf]B|2\nf]A (2)|9\nf]C|3');
  assert.equal(S.mergeTeams('f]B|2'), 0);
  assert.equal(S.mergeTeams(null), 0);
});

test('a server address pasted in Settings is used only when it is a workers.dev address', () => {
  const storage = {}, S = loadClient({storage});
  assert.equal(S.configured, false);
  for (const bad of ['', 'http://a.workers.dev', 'https://evil.example/workers.dev', 'https://a.workers.dev.evil.com']) assert.equal(S.setServer(bad), false, bad);
  assert.equal(S.setServer(' https://my-site-sync.sam.workers.dev/ '), true);
  assert.equal(S.configured, true); assert.equal(storage['site-sync-url'], 'https://my-site-sync.sam.workers.dev');
  assert.equal(loadClient({storage: {...storage}}).configured, true); assert.ok(!('site-sync-url' in S.snapshot()));
});
