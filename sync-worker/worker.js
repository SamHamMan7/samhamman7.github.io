// Sync server for the owner's site data: one end-to-end encrypted blob.
// It never sees the data or the passphrase: the browser encrypts with AES-GCM before sending.
// Both reads and writes require proof from the owner's site key. The durable
// store compares and swaps the version atomically.
export const PUBLIC_KEY = 'Hkx1gZ3vE-Nfy1JzpaVe0TRfI4kgAPMUVhbsnDWPaLs';
export const ORIGINS = ['https://samhamman7.github.io', 'http://127.0.0.1:4175'];
export const MAX_BYTES = 2 * 1024 * 1024; // ciphertext
export const WINDOW_MS = 5 * 60 * 1000;
const KEY = 'blob';

const fromB64u = s => {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('not base64url');
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
};
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export const message = (version, sha, ts) => `sync-v1:${version}:${sha}:${ts}`;
export const readMessage = ts => `sync-read-v1:${ts}`;
const fresh = (ts, now) => Number.isSafeInteger(ts) && Math.abs(now - ts) <= WINDOW_MS;
async function verify(publicKey, signature, signed) {
  const key = await crypto.subtle.importKey('raw', fromB64u(publicKey), {name: 'Ed25519'}, false, ['verify']);
  return signature.length === 64 &&
    crypto.subtle.verify({name: 'Ed25519'}, key, signature, new TextEncoder().encode(signed));
}

// Checks a PUT body; returns {ok: true, record} or {ok: false, status, error}.
export async function checkPut(body, {publicKey = PUBLIC_KEY, now = Date.now(), storedVersion = 0} = {}) {
  const fail = (status, error) => ({ok: false, status, error});
  if (!body || typeof body !== 'object') return fail(400, 'Expected a JSON body.');
  const {version, ts, ciphertext, sig} = body;
  if (!Number.isSafeInteger(version) || version < 1) return fail(400, 'Bad version.');
  if (!fresh(ts, now)) return fail(401, 'Timestamp outside the five-minute window.');
  let bytes, signature;
  try { bytes = fromB64u(ciphertext); signature = fromB64u(sig); } catch { return fail(400, 'Bad encoding.'); }
  if (bytes.length > MAX_BYTES) return fail(413, 'Blob too large.');
  if (bytes.length < 29 || signature.length !== 64) return fail(400, 'Bad blob or signature.');
  const sha = hex(await crypto.subtle.digest('SHA-256', bytes));
  const good = await verify(publicKey, signature, message(version, sha, ts));
  if (!good) return fail(401, 'Signature does not match the owner key.');
  if (version <= storedVersion) return {...fail(409, 'A newer copy is already stored. Pull first.'), version: storedVersion};
  return {ok: true, record: {version, ts, sha, ciphertext}};
}

function cors(request) {
  const origin = request.headers.get('Origin');
  const headers = {'Vary': 'Origin', 'Cache-Control': 'no-store'};
  if (origin && ORIGINS.includes(origin)) Object.assign(headers, {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Site-Sync-Time, X-Site-Sync-Proof',
    'Access-Control-Max-Age': '86400',
  });
  return headers;
}
const json = (data, status, headers) => new Response(JSON.stringify(data), {status, headers: {...headers, 'Content-Type': 'application/json'}});

export async function handle(request, store, options = {}) {
  const headers = cors(request);
  const origin = request.headers.get('Origin');
  if (origin && !ORIGINS.includes(origin)) return json({error: 'Origin not allowed.'}, 403, headers);
  const {pathname} = new URL(request.url);
  if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers});
  if (pathname !== '/blob') return json({error: 'Not found.'}, 404, headers);
  if (request.method === 'GET') {
    const ts = Number(request.headers.get('X-Site-Sync-Time'));
    let allowed = false;
    if (fresh(ts, options.now ?? Date.now())) {
      try { allowed = await verify(options.publicKey ?? PUBLIC_KEY, fromB64u(request.headers.get('X-Site-Sync-Proof')), readMessage(ts)); } catch {}
    }
    if (!allowed) return json({error: 'Owner sign-in required.'}, 401, headers);
    const stored = await store.read();
    return json(stored || {version: 0}, 200, headers);
  }
  if (request.method === 'PUT') {
    const length = Number(request.headers.get('Content-Length') || 0);
    if (length > MAX_BYTES * 1.4 + 4096) return json({error: 'Blob too large.'}, 413, headers);
    const text = await request.text();
    if (text.length > MAX_BYTES * 1.4 + 4096) return json({error: 'Blob too large.'}, 413, headers);
    let body;
    try { body = JSON.parse(text); } catch { return json({error: 'Expected a JSON body.'}, 400, headers); }
    const result = await checkPut(body, options);
    if (!result.ok) return json({error: result.error, version: result.version}, result.status, headers);
    const written = await store.replace(result.record);
    if (!written.accepted) return json({error: 'A newer copy is already stored. Pull first.', version: written.version}, 409, headers);
    return json({version: result.record.version}, 200, headers);
  }
  return json({error: 'Method not allowed.'}, 405, headers);
}

export class SyncStore {
  constructor(state) {
    const storage = state.storage;
    this.store = {
      read: () => storage.get(KEY),
      replace: record => storage.transaction(async txn => {
        const version = (await txn.get(KEY))?.version ?? 0;
        if (record.version !== version + 1) return {accepted: false, version};
        await txn.put(KEY, record);
        return {accepted: true, version: record.version};
      }),
    };
  }
  fetch(request) { return handle(request, this.store); }
}
export default {fetch: (request, env) => env.SYNC.get(env.SYNC.idFromName('owner')).fetch(request)};
