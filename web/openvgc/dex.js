// openVGCengine's engine and encoder (HibikiDev, MIT licence), built to WebAssembly from the parity-patched Rust
// crates (openvgc/build-engine-wasm.sh), behind the same API as its Python module `vgc_engine`:
//
//   const ve = await loadVgcEngine();            // browser: fetches ./engine/vgc_engine_bg.wasm next to this file
//   const ve = await loadVgcEngine({ wasm });    // or pass bytes / a WebAssembly.Module / a URL (Node reads the file)
//   ve.lookup('species', 'Charizard'); ve.SLOT_ACTIONS; new ve.BattlePool(1) ...
//
// Python -> JS: numpy out-arrays are typed arrays of the same element type and flat length (bool arrays: Uint8Array);
// dicts and lists of tuples are plain JS objects/arrays; Python ints used as seeds may be numbers or BigInts.
// An engine panic traps the WebAssembly call: the BattlePool that made it is marked `broken` (with the panic message)
// and must be discarded; Python would only mark that one battle failed.
import * as wasm from './engine/vgc_engine.js';

let loaded = null;

const u32 = (a) => (a instanceof Uint32Array ? a : Uint32Array.from(a ?? []));
const u64 = (a) => BigUint64Array.from((a ?? []).map((x) => BigInt.asUintN(64, BigInt(x))));
const fmtArg = (f) => (f == null ? undefined : String(f));

async function wasmSource(opts) {
  const src = opts.wasm ?? new URL('./engine/vgc_engine_bg.wasm', import.meta.url);
  if (src instanceof WebAssembly.Module || ArrayBuffer.isView(src) || src instanceof ArrayBuffer) return src;
  const url = src instanceof URL ? src : new URL(String(src), import.meta.url);
  if (url.protocol === 'file:') {
    const { readFile } = await import('node:fs/promises');
    return readFile(url);
  }
  return fetch(url);
}

export async function loadVgcEngine(opts = {}) {
  if (loaded) return loaded;
  const src = await wasmSource(opts);
  await wasm.default({ module_or_path: src });
  const constants = JSON.parse(wasm.constants());
  loaded = Object.freeze({
    ...constants,
    lookup: (kind, name) => wasm.lookup(kind, String(name ?? '')),
    max_pp: (move, format = null) => wasm.max_pp(move, fmtArg(format)),
    set_stats: (set, species, format = null) => Array.from(wasm.set_stats(JSON.stringify(set), species, fmtArg(format))),
    species_types: (species, format = null, ability = null, item = 0) => Array.from(wasm.species_types(species, fmtArg(format), ability == null ? -1 : ability, item)),
    species_ability: (species) => wasm.species_ability(species),
    move_target: (move) => wasm.move_target(move),
    move_category: (move) => wasm.move_category(move),
    move_choice_target: (move) => wasm.move_choice_target(move),
    mega_forme: (item, species, moves = [], format = null) => wasm.mega_forme(item, species, Uint16Array.from(moves), fmtArg(format)),
    z_capable: (item, species, moves, format = null) => wasm.z_capable(item, species, Uint16Array.from(moves), fmtArg(format)),
    z_move_of: (item, species, baseMove, format = null) => wasm.z_move_of(item, species, baseMove, fmtArg(format)),
    z_base_move: (zMove) => wasm.z_base_move(zMove),
    last_panic: () => wasm.last_panic(),
    BattlePool,
  });
  return loaded;
}

/** engine-py's BattlePool, method for method (snake_case names kept so the ported glue reads like the Python). */
export class BattlePool {
  constructor(n) {
    this.inner = new wasm.BattlePool(n);
    this.broken = null;
  }

  call(name, ...args) {
    if (this.broken) throw new Error(`BattlePool is unusable after an engine panic: ${this.broken}`);
    try {
      return this.inner[name](...args);
    } catch (e) {
      if (e instanceof WebAssembly.RuntimeError) {
        this.broken = wasm.last_panic() || String(e);
        throw new Error(`engine panic in ${name}: ${this.broken}`);
      }
      throw e;
    }
  }

  get length() { return this.call('len'); }
  len() { return this.call('len'); }
  free() { this.inner.free(); }

  register_team(sets, format = null) { return this.call('register_team', JSON.stringify(sets), fmtArg(format)); }
  sheet_ids(team, out, asOpponent = false, open = false, closed = false) { return this.call('sheet_ids', team, out, asOpponent, open, closed); }
  /** teams: [[t0, t1], ...]; bring: [[[4 sheet indices], [4]], ...]; seeds: numbers or BigInts. */
  reset(indices, teams, bring, seeds) {
    return this.call('reset', u32(indices), u32(teams.flat()), Uint8Array.from(bring.flat(2)), u64(seeds));
  }
  observe(side, field, monIds, monFeatures, history) { return this.call('observe', side, field, monIds, monFeatures, history); }
  /** guesses: per index, [[nature, [6 stat points], ability], ...]. */
  set_guesses(indices, side, guesses) { return this.call('set_guesses', u32(indices), side, JSON.stringify(guesses)); }
  calc(side, out) { return this.call('calc', side, out); }
  /** Out-arrays as engine-py's masks; gimmick/forced/kind optional (Uint32Array, Uint32Array, Uint8Array). */
  masks(actions, mega, toMove, minSwitches, gimmick = null, forced = null, kind = null) {
    const n = toMove.length / 2;
    return this.call('masks', actions, mega, toMove, minSwitches, gimmick ?? new Uint32Array(n * 4), forced ?? new Uint32Array(n * 4), kind ?? new Uint8Array(n * 4));
  }
  step(actions, only = null) { return this.call('step', actions instanceof Int32Array ? actions : Int32Array.from(actions), only == null ? undefined : u32(only)); }
  /** actions: [[[a, g], [a, g]], [[a, g], [a, g]]]; overrides: [[site, actor, move_id, target, k, value], ...]. */
  step_scripted(index, actions, overrides = []) {
    return JSON.parse(this.call('step_scripted', index, Int32Array.from(actions.flat(2)), u32(overrides.flat())));
  }
  errors() { return this.call('errors'); }
  greedy_actions(side, seed, out, only = null) { return this.call('greedy_actions', side, BigInt.asUintN(64, BigInt(seed)), out, only == null ? undefined : u32(only)); }
  status(out) { return this.call('status', out); }
  turns() { return Array.from(this.call('turns')); }
  copy_from(source, src, dst, seeds) {
    if (source === this) return this.call('copy_within', u32(src), u32(dst), u64(seeds));
    return this.call('copy_from', source.inner, u32(src), u32(dst), u64(seeds));
  }
  hidden_bench(indices, side) { return JSON.parse(this.call('hidden_bench', u32(indices), side)); }
  /** bench: per index, [[battle mon k, sheet index r], ...]. */
  mask_hidden(source, indices, side, teams, bench, hpRound) {
    if (source === this) return this.call('mask_hidden_within', u32(indices), side, u32(teams), JSON.stringify(bench), hpRound);
    return this.call('mask_hidden', source.inner, u32(indices), side, u32(teams), JSON.stringify(bench), hpRound);
  }
  /** spreads: per index, [[nature, [6 stat points]], ...]. */
  set_spreads(indices, side, spreads) { return this.call('set_spreads', u32(indices), side, JSON.stringify(spreads)); }
  set_open_sheets(indices, open) { return this.call('set_open_sheets', u32(indices), open); }
  set_closed_sheets(indices, closed) { return this.call('set_closed_sheets', u32(indices), closed); }
  shown_sets(index, side) { return JSON.parse(this.call('shown_sets', index, side)); }
  set_sets(indices, side, teams) { return this.call('set_sets', u32(indices), side, u32(teams)); }
  load_state(index, snapshot, seed) { return this.call('load_state', index, JSON.stringify(snapshot), BigInt.asUintN(64, BigInt(seed))); }
  dump(index) { return this.call('dump', index); }
  inspect(index) { return JSON.parse(this.call('inspect', index)); }
  drop_battles(indices) { return this.call('drop_battles', u32(indices)); }
}
