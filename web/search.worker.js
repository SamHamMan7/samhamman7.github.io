// One helper of the OU and Random Battle bot: searches one guess of the hidden information with poke-engine (MIT,
// pmariglia) and sends the result back. The bot runs a few of these side by side (foulplay-pool.mjs).
import init, {search} from './poke-engine.js';
const ready = init({module_or_path: new URL('./poke-engine.wasm', self.location.href)});
self.onmessage = async ({data: {id, state, ms, most}}) => { try { await ready; postMessage({id, out: search(state, ms, most)}); } catch (e) { postMessage({id, error: String(e?.message || e)}); } };
