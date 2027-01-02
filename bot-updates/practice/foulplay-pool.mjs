// Runs the bot's searches on several processor cores at once, so it can think about four times as much in the same wait.
// Computers only: on a phone the memory it takes matters more, so there it searches on one core and takes longer.
// MOST bounds the search tree: about 80 MB of memory per helper.
export const MOST = 300000;
const cores = () => { const n = globalThis.navigator?.hardwareConcurrency || 1, mobile = /Android|iPhone|iPad|Mobile/i.test(globalThis.navigator?.userAgent || ''); return mobile || n < 4 ? 1 : n < 6 ? 2 : n < 8 ? 3 : 4; };
let pool;
/** {size, run(states, ms) -> texts}, or null where there is only room for one search at a time. */
export function searchPool() {
  if (pool !== undefined) return pool; const size = cores(); if (size < 2 || typeof Worker === 'undefined') return pool = null;
  try {
    const helpers = Array.from({length: size}, () => { const w = new Worker(new URL('./search.worker.js', self.location.href), {type: 'module'}), h = {w, job: null}; w.onmessage = ({data}) => { const j = h.job; h.job = null; data.error ? j?.reject(Error(data.error)) : j?.resolve(data.out); }; w.onerror = e => { e.preventDefault?.(); h.job?.reject(Error(e.message || 'a search helper stopped')); h.job = null; h.dead = true; }; return h; });
    const ask = (h, state, ms) => h.dead ? Promise.reject(Error('a search helper stopped')) : new Promise((resolve, reject) => { const t = setTimeout(() => { h.job = null; reject(Error('a search helper did not answer')); }, ms + 8000); h.job = {resolve: x => { clearTimeout(t); resolve(x); }, reject: e => { clearTimeout(t); reject(e); }}; h.w.postMessage({id: 0, state, ms, most: MOST}); });
    return pool = {size, async run(states, ms) { const out = new Array(states.length); let next = 0; await Promise.all(helpers.map(async h => { while (next < states.length) { const i = next++; out[i] = await ask(h, states[i], ms); } })); return out; }, stop() { for (const h of helpers) h.w.terminate(); pool = null; }};
  } catch { return pool = null; }
}
