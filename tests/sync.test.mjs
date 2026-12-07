// Owner sync: the browser-side encryption (web/sync.js) and the worker's signature check
// (sync-worker/worker.js), with a throwaway Ed25519 key in place of the owner's.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {checkPut, handle, message, PUBLIC_KEY, ORIGINS} from '../sync-worker/worker.js';

const subtle = webcrypto.subtle;
function loadClient() {
  const ctx = {crypto: webcrypto, TextEncoder, TextDecoder, atob, btoa, localStorage: {getItem: () => null, setItem() {}, removeItem() {}}};
  ctx.window = ctx;
  vm.runInNewContext(readFileSync(new URL('../web/sync.js', import.meta.url), 'utf8'), ctx);
  return ctx.SiteSync;
}
const sync = loadClient();
const pair = await subtle.generateKey({name: 'Ed25519'}, true, ['sign', 'verify']);
const testKey = Buffer.from(await subtle.exportKey('raw', pair.publicKey)).toString('base64url');
const key = await sync.deriveKey('test-only sync passphrase');

test('the shipped worker and client keep the owner key, a separate salt, and sync off until configured', () => {
  assert.equal(PUBLIC_KEY, 'Hkx1gZ3vE-Nfy1JzpaVe0TRfI4kgAPMUVhbsnDWPaLs');
  assert.deepEqual(ORIGINS, ['https://samhamman7.github.io', 'http://127.0.0.1:4175']);
  const client = readFileSync(new URL('../web/sync.js', import.meta.url), 'utf8');
  const gate = readFileSync(new URL('../web/gate.js', import.meta.url), 'utf8');
  const salt = /const SALT = '([^']+)'/;
  assert.notEqual(client.match(salt)[1], gate.match(salt)[1]);
  assert.match(client, /const SYNC_URL = '';/);
  assert.equal(sync.configured, false);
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
  const kv = new Map();
  const env = {SYNC: {get: async (k, type) => kv.has(k) ? (type === 'json' ? JSON.parse(kv.get(k)) : kv.get(k)) : null, put: async (k, v) => { kv.set(k, v); }}};
  const site = {Origin: 'https://samhamman7.github.io'};
  let r = await handle(new Request('https://w.example/blob', {headers: site}), env, {publicKey: testKey});
  assert.deepEqual(await r.json(), {version: 0});
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), 'https://samhamman7.github.io');
  const blob = await sync.encrypt({items: {a: '1'}}, key);
  const body = JSON.stringify(await sync.buildPut(1, blob, pair.privateKey));
  r = await handle(new Request('https://w.example/blob', {method: 'PUT', headers: {...site, 'Content-Type': 'application/json'}, body}), env, {publicKey: testKey});
  assert.equal(r.status, 200);
  r = await handle(new Request('https://w.example/blob', {method: 'PUT', headers: site, body}), env, {publicKey: testKey});
  assert.equal(r.status, 409);
  const stored = await (await handle(new Request('https://w.example/blob'), env)).json();
  assert.equal(stored.version, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(await sync.decrypt(Buffer.from(stored.ciphertext, 'base64url'), key))), {items: {a: '1'}});
  r = await handle(new Request('https://w.example/blob', {headers: {Origin: 'https://evil.example'}}), env);
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
  r = await handle(new Request('https://w.example/blob', {method: 'OPTIONS', headers: {Origin: 'http://127.0.0.1:4175'}}), env);
  assert.equal(r.status, 204);
  assert.match(r.headers.get('Access-Control-Allow-Methods'), /PUT/);
});
