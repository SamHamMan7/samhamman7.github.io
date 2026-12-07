// The site gate (web/gate.js) with a throwaway owner key: the test derives its own key pair from a
// test passphrase and salt and swaps them in for the shipped constants, which stay untouched.
import assert from 'node:assert/strict';
import {createPrivateKey, pbkdf2Sync, randomBytes, sign, webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const SHIPPED = readFileSync(new URL('../web/gate.js', import.meta.url), 'utf8');
const REAL_KEY = 'Hkx1gZ3vE-Nfy1JzpaVe0TRfI4kgAPMUVhbsnDWPaLs', REAL_SALT = 'oFOplLhhYQkjx8azFvEeng';
const b64u = b => Buffer.from(b).toString('base64url');
const PASS = 'test-only passphrase for the gate';
const SALT = b64u(randomBytes(16));
const seed = pbkdf2Sync(PASS, Buffer.from(SALT, 'base64url'), 600000, 32, 'sha256');
const ownerKey = createPrivateKey({key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8'});
const TEST_KEY = ownerKey.export({format: 'jwk'}).x;
const strangerKey = createPrivateKey({key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), randomBytes(32)]), format: 'der', type: 'pkcs8'});
const CODE = SHIPPED.replace(REAL_KEY, TEST_KEY).replace(REAL_SALT, SALT);
const DAY = 864e5;
const plain = v => JSON.parse(JSON.stringify(v)); // objects from the page's realm

const signed = (payload, key = ownerKey) => {
  const data = Buffer.from(JSON.stringify(payload));
  return b64u(data) + '.' + b64u(sign(null, data, key));
};
const invite = (over = {}) => signed({id: b64u(randomBytes(9)), name: 'Friend', created: Date.now(), expires: Date.now() + 30 * DAY, v: 1, ...over});
const storage = (initial = {}) => {
  const values = new Map(Object.entries(initial));
  return {getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: k => values.delete(k), values};
};

function page({local = storage(), hash = '', revoked = [], crypto = webcrypto} = {}) {
  const root = {style: {visibility: ''}, dataset: {}};
  const location = {hash, pathname: '/', search: '', origin: 'https://example.test', reloads: 0, reload() { this.reloads++; }};
  const ctx = {
    localStorage: local, location, crypto, TextEncoder, TextDecoder, atob, btoa, setTimeout, clearTimeout, AbortController, Event,
    history: {replaceState: () => { location.hash = ''; }},
    fetch: async () => ({ok: true, json: async () => ({revoked})}),
    matchMedia: () => ({matches: false}),
    dispatchEvent() {}, addEventListener() {},
    document: {documentElement: root, body: null, readyState: 'loading', hidden: false, addEventListener() {}, getElementById: () => null},
  };
  ctx.window = ctx;
  vm.runInNewContext(CODE, ctx);
  return {gate: ctx.SiteGate, root, local, location};
}

test('the shipped gate keeps the owner public key, salt and 600000 iterations', () => {
  assert.ok(SHIPPED.includes(`'${REAL_KEY}'`) && SHIPPED.includes(`'${REAL_SALT}'`));
  assert.match(SHIPPED, /ITERATIONS = 600000;/);
  assert.doesNotMatch(SHIPPED, /localStorage\.setItem\([^)]*(pass|seed|jwk)/i);
});

test('a stranger stays locked; the page is hidden until let in', async () => {
  const p = page();
  assert.equal(p.root.style.visibility, 'hidden');
  assert.equal((await p.gate.ready).unlocked, false);
});

test('owner passphrase unlocks, is not stored, and the device pass is re-verified on the next load', async () => {
  const p = page();
  assert.deepEqual(plain(await p.gate.ownerUnlock('not the passphrase')), {ok: false, reason: 'wrong'});
  assert.equal(p.root.style.visibility, 'hidden');
  assert.equal((await p.gate.ownerUnlock(PASS)).ok, true);
  assert.equal(p.root.style.visibility, '');
  assert.equal(p.gate.status().kind, 'owner');
  for (const value of p.local.values.values()) assert.ok(!value.includes(PASS));
  const next = page({local: p.local});
  const state = await next.gate.ready;
  assert.equal(state.unlocked, true);
  assert.equal(state.kind, 'owner');
  assert.equal(next.gate.hasSigner(), false); // the signing key lives only in the page that derived it
});

test('the owner creates an invite that lets a visitor in from the link, and it is remembered', async () => {
  const owner = page();
  await owner.gate.ownerUnlock(PASS);
  const made = await owner.gate.createInvite({name: 'Alex', days: 7});
  assert.match(made.link, /^https:\/\/example\.test\/#invite=[\w-]+\.[\w-]+$/);
  assert.equal(owner.gate.invitesMade()[0].id, made.payload.id);
  const visitor = page({hash: '#invite=' + made.code});
  const state = await visitor.gate.ready;
  assert.equal(state.unlocked, true);
  assert.equal(state.kind, 'invite');
  assert.equal(state.name, 'Alex');
  assert.equal(visitor.location.hash, '');
  assert.equal((await page({local: visitor.local}).gate.ready).unlocked, true);
});

test('a valid invite pasted by hand works; a code signed by another key does not', async () => {
  const p = page();
  assert.equal((await p.gate.acceptInvite(signed({id: 'x', name: '', created: 0, expires: Date.now() + DAY, v: 1}, strangerKey))).reason, 'invalid');
  assert.equal(p.root.style.visibility, 'hidden');
  assert.equal((await p.gate.acceptInvite('https://example.test/#invite=' + invite())).ok, true);
  assert.equal(p.root.style.visibility, '');
});

test('expired invites are refused, and a remembered one that expires stops working', async () => {
  const old = invite({expires: Date.now() - 1000});
  assert.equal((await page({hash: '#invite=' + old}).gate.ready).reason, 'expired');
  const local = storage({'site-gate-pass': old});
  const p = page({local});
  assert.equal((await p.gate.ready).unlocked, false);
  assert.equal(local.getItem('site-gate-pass'), null);
});

test('tampered invites are refused', async () => {
  const [body, sig] = invite({name: 'Alex'}).split('.');
  const changed = b64u(Buffer.from(Buffer.from(body, 'base64url').toString().replace('Alex', 'Eve!'))) + '.' + sig;
  assert.equal((await page({hash: '#invite=' + changed}).gate.ready).reason, 'invalid');
  const signature = Buffer.from(sig, 'base64url');
  signature[0] ^= 1;
  const flipped = body + '.' + b64u(signature);
  assert.equal((await page({hash: '#invite=' + flipped}).gate.ready).reason, 'invalid');
  assert.equal((await page({hash: '#invite=garbage'}).gate.ready).reason, 'invalid');
});

test('revoked invites are refused, and a remembered one is locked out once the list says so', async () => {
  const code = invite({id: 'withdrawn-1'});
  assert.equal((await page({hash: '#invite=' + code, revoked: ['withdrawn-1']}).gate.ready).reason, 'revoked');
  const local = storage({'site-gate-pass': code});
  const p = page({local, revoked: [{id: 'withdrawn-1', note: 'lost phone'}]});
  await p.gate.ready; // let in from the copy on this device, then checked against the fresh list
  await new Promise(r => setTimeout(r, 50));
  assert.equal(p.root.style.visibility, 'hidden');
  assert.equal(local.getItem('site-gate-pass'), null);
});

test('without Ed25519 in Web Crypto the gate stays locked and says so', async () => {
  const subtle = {importKey: async () => { throw new DOMException('Unrecognized name.', 'NotSupportedError'); }};
  const p = page({crypto: {subtle, getRandomValues: a => webcrypto.getRandomValues(a)}, local: storage({'site-gate-pass': invite()})});
  assert.deepEqual(plain(await p.gate.ready), {unlocked: false, reason: 'unsupported'});
  assert.equal(p.root.style.visibility, 'hidden');
});
