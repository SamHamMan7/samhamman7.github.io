// Sync server for the owner's site data: one end-to-end encrypted blob in Workers KV.
// It never sees the data or the passphrase: the browser encrypts with AES-GCM before sending.
// GET /blob returns the stored ciphertext; PUT /blob replaces it, only with an Ed25519 signature by the
// owner's key (the site gate's public key) over "sync-v1:<version>:<sha256 hex of the ciphertext>:<ts>",
// with ts within five minutes of now and a version newer than the stored one.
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

// Checks a PUT body; returns {ok: true, record} or {ok: false, status, error}.
export async function checkPut(body, {publicKey = PUBLIC_KEY, now = Date.now(), storedVersion = 0} = {}) {
  const fail = (status, error) => ({ok: false, status, error});
  if (!body || typeof body !== 'object') return fail(400, 'Expected a JSON body.');
  const {version, ts, ciphertext, sig} = body;
  if (!Number.isSafeInteger(version) || version < 1) return fail(400, 'Bad version.');
  if (!Number.isFinite(ts) || Math.abs(now - ts) > WINDOW_MS) return fail(401, 'Timestamp outside the five-minute window.');
  let bytes, signature;
  try { bytes = fromB64u(ciphertext); signature = fromB64u(sig); } catch { return fail(400, 'Bad encoding.'); }
  if (bytes.length > MAX_BYTES) return fail(413, 'Blob too large.');
  if (bytes.length < 29 || signature.length !== 64) return fail(400, 'Bad blob or signature.');
  const sha = hex(await crypto.subtle.digest('SHA-256', bytes));
  const key = await crypto.subtle.importKey('raw', fromB64u(publicKey), {name: 'Ed25519'}, false, ['verify']);
  const good = await crypto.subtle.verify({name: 'Ed25519'}, key, signature, new TextEncoder().encode(message(version, sha, ts)));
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
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  });
  return headers;
}
const json = (data, status, headers) => new Response(JSON.stringify(data), {status, headers: {...headers, 'Content-Type': 'application/json'}});

export async function handle(request, env, options = {}) {
  const headers = cors(request);
  const origin = request.headers.get('Origin');
  if (origin && !ORIGINS.includes(origin)) return json({error: 'Origin not allowed.'}, 403, headers);
  const {pathname} = new URL(request.url);
  if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers});
  if (pathname !== '/blob') return json({error: 'Not found.'}, 404, headers);
  if (request.method === 'GET') {
    const stored = await env.SYNC.get(KEY, 'json');
    return json(stored || {version: 0}, 200, headers);
  }
  if (request.method === 'PUT') {
    const length = Number(request.headers.get('Content-Length') || 0);
    if (length > MAX_BYTES * 1.4 + 4096) return json({error: 'Blob too large.'}, 413, headers);
    const text = await request.text();
    if (text.length > MAX_BYTES * 1.4 + 4096) return json({error: 'Blob too large.'}, 413, headers);
    let body;
    try { body = JSON.parse(text); } catch { return json({error: 'Expected a JSON body.'}, 400, headers); }
    const stored = await env.SYNC.get(KEY, 'json');
    const result = await checkPut(body, {...options, storedVersion: stored ? stored.version : 0});
    if (!result.ok) return json({error: result.error, version: result.version}, result.status, headers);
    await env.SYNC.put(KEY, JSON.stringify(result.record));
    return json({version: result.record.version}, 200, headers);
  }
  return json({error: 'Method not allowed.'}, 405, headers);
}

export default {fetch: (request, env) => handle(request, env)};
