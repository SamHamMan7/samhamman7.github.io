// WASM engine vs openVGCengine's Python vgc_engine (the parity-patched build): dex functions, set_stats, BattlePool.
//
//   node openvgc/engine-parity.mjs --python <python> --engine <dir holding vgc_engine> --src <openVGCengine src>
//        [--battles 300] [--work <dir>] [--botRepo <checkout with @pkmn/sim>] [--ref <existing ref.json: skips the Python run>] [--out report.json]
//        (engine-parity.py --fixture writes the small fixture tests/openvgc-engine.test.mjs checks)
//
// The Python side (openvgc/engine-parity.py) plays a few hundred battles with recorded actions and hashes every state
// it passes through; this side replays the same calls on web/openvgc/engine and compares bit for bit.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { loadVgcEngine, BattlePool } from '../web/openvgc/dex.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const work = resolve(args.work || join(tmpdir(), 'openvgc-engine-parity'));
mkdirSync(work, { recursive: true });

function showdownNames() {
  // Every species/move/item/ability name Showdown knows, plus a few odd spellings (lookup round trips).
  const require = createRequire(resolve(args.botRepo || '.', 'package.json'));
  const { Dex } = require('@pkmn/sim');
  const all = (t) => [...new Set(Object.values(Dex.data[t]).map((x) => x.name).filter(Boolean))];
  const extra = ['', '???', 'pikachu', 'Mega Charizard X', 'charizardmegax', 'Floette-Mega', 'Staraptite', 'Special Order', 'hiddenpowerfire', 'Hidden Power [Fire]'];
  return { species: [...all('Species'), ...extra], move: [...all('Moves'), ...extra], item: [...all('Items'), ...extra], ability: [...all('Abilities'), ...extra] };
}

let refPath = args.ref;
if (!refPath) {
  const names = join(work, 'names.json');
  writeFileSync(names, JSON.stringify(showdownNames()));
  refPath = join(work, 'ref.json');
  execFileSync(args.python, [join(HERE, 'engine-parity.py'), '--engine', args.engine, '--src', args.src, '--names', names, '--out', refPath,
    '--battles', String(args.battles || 300)], { stdio: 'inherit' });
}
const ref = JSON.parse(readFileSync(refPath, 'utf8'));
const ve = await loadVgcEngine();

const report = { checks: {}, mismatches: [] };
function check(cat, ok, detail) {
  const c = (report.checks[cat] ??= { n: 0, bad: 0 });
  c.n++;
  if (!ok) {
    c.bad++;
    if (report.mismatches.length < 40) report.mismatches.push({ cat, ...detail });
  }
}
const attempt = (f) => { try { return { ok: f() }; } catch (e) { return { err: String(e.message || e) }; } };
const sameAttempt = (a, b) => ('ok' in a) === ('ok' in b) && (!('ok' in a) || isDeepStrictEqual(a.ok, b.ok));
const sha = (...arrays) => {
  const h = createHash('sha256');
  for (const a of arrays) h.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  return h.digest('hex');
};

// ---- dex ----
const d = ref.dex;
for (const [k, v] of Object.entries(d.constants)) check('constants', ve[k] === v, { k, py: v, wasm: ve[k] });
for (const [kind, table] of Object.entries(d.lookup)) {
  for (const [name, id] of Object.entries(table)) check(`lookup.${kind}`, ve.lookup(kind, name) === id, { name, py: id, wasm: ve.lookup(kind, name) });
}
const FMT = 'gen9championsvgc2026regmd';
d.moves.forEach((row, i) => {
  const m = i + 1;
  const mine = [attempt(() => ve.max_pp(m)), attempt(() => ve.max_pp(m, FMT)), attempt(() => ve.max_pp(m, 'gen9vgc2025regi')),
    ve.move_target(m), ve.move_category(m), ve.move_choice_target(m), ve.z_base_move(m)];
  check('moves', row.every((x, j) => (j < 3 ? sameAttempt(x, mine[j]) : x === mine[j])), { m, py: row, wasm: mine });
});
d.species.forEach((row, i) => {
  const s = i + 1;
  const ab = ve.species_ability(s);
  const mine = [ve.species_types(s), ve.species_types(s, 'gen9vgc2025regi'), ab, ve.species_types(s, null, ab, 0), ve.species_types(s, FMT, ab, 0)];
  check('species', isDeepStrictEqual(row, mine), { s, py: row, wasm: mine });
});
const mega = [];
for (let item = 1; item < ve.ITEM_VOCAB; item++) {
  for (let s = 1; s < ve.SPECIES_VOCAB; s++) {
    const f = ve.mega_forme(item, s);
    if (f) mega.push([item, s, f]);
  }
}
check('mega_forme (all items x species)', isDeepStrictEqual(mega, d.mega), { py: d.mega.length, wasm: mega.length });
const ray = ve.lookup('species', 'Rayquaza'), da = ve.lookup('zmove', 'Dragon Ascent');
for (const [f, r] of d.mega_moves) check('mega_forme (moves)', sameAttempt(r, attempt(() => ve.mega_forme(0, ray, [da], f))), { f });
const zs = ['Pikachu', 'Eevee', 'Snorlax', 'Decidueye', 'Incineroar', 'Tapu Koko', 'Lycanroc'].map((n) => ve.lookup('species', n));
const zm = ['Thunderbolt', 'Last Resort', 'Giga Impact', 'Spirit Shackle'].map((n) => ve.lookup('zmove', n));
const z = [];
for (let item = 1; item < ve.ITEM_VOCAB; item++) {
  for (const s of zs) if (attempt(() => ve.z_capable(item, s, zm, 'gen7vgc2019')).ok) z.push([item, s, zm.map((m) => ve.z_move_of(item, s, m, 'gen7vgc2019'))]);
}
check('z moves', isDeepStrictEqual(z, d.z), { py: d.z.length, wasm: z.length });
for (const [bucket, t, k, sp, r] of ref.set_stats) {
  const b = ref.buckets[bucket];
  const mine = attempt(() => ve.set_stats(b.teams[t][k], sp, b.format));
  check('set_stats', sameAttempt(r, mine), { bucket, t, k, py: r, wasm: mine });
}

// ---- BattlePool ----
const P = ref.pool;
const n = P.n;
const C = ve;
const teams = ref.buckets[FMT].teams;
const obsArrays = (k) => [new Float32Array(k * C.FIELD_FEATURES), new Int32Array(k * C.MON_TOKENS * C.MON_IDS),
  new Float32Array(k * C.MON_TOKENS * C.MON_FEATURES), new Int32Array(k * C.HISTORY_LEN * C.EVENT_FIELDS)];
function stateHashes(pool, k, guesses) {
  const out = {};
  for (const side of [0, 1]) {
    const o = obsArrays(k);
    pool.observe(side, ...o);
    out[`obs${side}`] = sha(...o);
  }
  const m = [new Uint32Array(k * 4), new Uint8Array(k * 4), new Uint8Array(k * 2), new Uint8Array(k * 2), new Uint32Array(k * 4), new Uint32Array(k * 4), new Uint8Array(k * 4)];
  pool.masks(...m);
  out.masks = sha(...m);
  const st = new Int8Array(k);
  pool.status(st);
  out.status = sha(st);
  out.turns = pool.turns();
  if (guesses) {
    for (const side of [0, 1]) {
      const c = new Float32Array(k * C.CALC_FEATURES);
      pool.calc(side, c);
      out[`calc${side}`] = sha(c);
    }
  }
  return out;
}
function compareHashes(cat, py, mine, where) {
  for (const [k, v] of Object.entries(py)) check(`${cat}.${k}`, isDeepStrictEqual(v, mine[k]), { where, k });
}
function replayRound(cat, pool, k, rec, where) {
  if (rec.greedy_seed != null) {
    const g = new Int32Array(k * 4);
    pool.greedy_actions(0, BigInt(rec.greedy_seed), g);
    check(`${cat}.greedy`, sha(g) === rec.greedy, { where });
  }
  const actions = new Int32Array(k * 8);
  for (const [i, row] of rec.steps ?? []) {
    if (!row) continue;
    actions.set(row, i * 8);
    const r = attempt(() => pool.step(actions, [i]));
    check(`${cat}.step`, 'ok' in r, { where, i, err: r.err });
  }
  check(`${cat}.errors`, isDeepStrictEqual(pool.errors(), rec.errors ?? []), { where });
  compareHashes(cat, rec.hash, stateHashes(pool, k, 'calc0' in rec.hash), where);
}

const pool = new BattlePool(n);
const tids = teams.map((t) => pool.register_team(t, FMT));
for (const [key, py] of Object.entries(P.sheet_ids)) {
  const [tid, flags] = key.split(':');
  const o = new Int32Array(C.ROSTER_SIZE * C.MON_IDS);
  pool.sheet_ids(Number(tid), o, flags[0] === '1', flags[1] === '1', flags[2] === '1');
  check('sheet_ids', isDeepStrictEqual(Array.from(o), py), { key });
}
check('register_team ids', isDeepStrictEqual(tids, teams.map((_, i) => i)), {});
pool.reset([...Array(n).keys()], P.pairs, P.brings, P.seeds.map(BigInt));
for (const side of [0, 1]) pool.set_guesses([...Array(n).keys()], side, P.guesses[side]);
compareHashes('pool', P.record[0].hash, stateHashes(pool, n, true), 'reset');
const tStep = [];
for (let r = 1; r < P.record.length; r++) {
  if (r === 5) {
    // Python copied the pool after round 4.
    var copy = new BattlePool(n);
    copy.copy_from(pool, [...Array(n).keys()], [...Array(n).keys()], P.copy_seeds.map(BigInt));
  }
  const t0 = performance.now();
  replayRound('pool', pool, n, P.record[r], `round ${r}`);
  tStep.push(performance.now() - t0);
}
P.final.forEach((f, i) => {
  check('final.inspect', isDeepStrictEqual(pool.inspect(i), f.inspect), { i });
  check('final.dump', pool.dump(i) === f.dump, { i });
  check('final.shown_sets', isDeepStrictEqual([pool.shown_sets(i, 0), pool.shown_sets(i, 1)], f.shown), { i });
});
// The copy.
const CR = P.copy_record;
compareHashes('copy', CR[0].hash, stateHashes(copy, n, false), 'copy');
check('hidden_bench', isDeepStrictEqual(copy.hidden_bench([...Array(n).keys()], 1), P.hidden_bench), {});
copy.set_spreads(P.spreads_idx, 1, P.spreads_idx.map(() => Array(4).fill(['Modest', [32, 0, 2, 32, 0, 0]])));
copy.set_open_sheets([...Array(n).keys()].filter((i) => i % 3 === 0), true);
copy.set_closed_sheets([...Array(n).keys()].filter((i) => i % 3 === 1), true);
compareHashes('copy', CR[1].hash, stateHashes(copy, n, false), 'spreads+sheets');
const alt = teams.map((t) => copy.register_team(t.map((s) => ({ ...s, nature: 'Bold', evs: { hp: 32, def: 32 } })), FMT));
const ss = attempt(() => copy.set_sets(P.set_sets_idx, 1, P.set_sets_idx.map((i) => alt[P.pairs[i][1]])));
check('set_sets.err', ('err' in ss) === (CR[2].set_sets_err != null), { py: CR[2].set_sets_err, wasm: ss.err });
compareHashes('copy', CR[2].hash, stateHashes(copy, n, false), 'set_sets');
const mh = attempt(() => copy.mask_hidden(pool, P.mask_hidden.idx, 1, P.mask_hidden.idx.map((i) => P.pairs[i][1]), P.mask_hidden.bench, true));
check('mask_hidden.err', ('err' in mh) === (CR[3].mask_hidden_err != null), { py: CR[3].mask_hidden_err, wasm: mh.err });
compareHashes('copy', CR[3].hash, stateHashes(copy, n, false), 'mask_hidden');
for (let r = 4; r < CR.length; r++) replayRound('copy', copy, n, CR[r], `copy round ${r}`);
// load_state.
const lp = new BattlePool(1);
for (const t of teams) lp.register_team(t, FMT);
P.loads.forEach((L, j) => {
  const s = P.snapshots[j];
  const r = attempt(() => lp.load_state(0, s.snap, BigInt(s.seed)));
  check('load_state.err', ('err' in r) === ('err' in L), { j, py: L.err, wasm: r.err });
  if (L.err) {
    check('load_state.err message', r.err && L.err.endsWith(r.err), { j, py: L.err, wasm: r.err });
    return;
  }
  compareHashes('load_state', L.hash, stateHashes(lp, 1, false), `snapshot ${j}`);
  check('load_state.inspect', isDeepStrictEqual(lp.inspect(0), L.inspect), { j });
  for (const rec of L.play) replayRound('load_state.play', lp, 1, rec, `snapshot ${j}`);
});

// step_scripted.
const sp = new BattlePool(1);
for (const t of teams) sp.register_team(t, FMT);
for (const S of P.scripted) {
  const j = P.snapshots.findIndex((x) => x.battle === S.battle);
  sp.load_state(0, P.snapshots[j].snap, BigInt(P.snapshots[j].seed));
  const r = attempt(() => sp.step_scripted(0, S.actions, S.overrides));
  check('step_scripted', sameAttempt(S, r), { battle: S.battle, py: S.err ?? 'ok', wasm: r.err ?? 'ok' });
  compareHashes('step_scripted', S.hash, stateHashes(sp, 1, false), `scripted ${S.battle}`);
}

// ---- timings (Node, one battle per call) ----
const tp = new BattlePool(1);
tp.register_team(teams[0], FMT);
tp.register_team(teams[1], FMT);
let steps = 0, stepMs = 0, obsMs = 0, obsN = 0, maskMs = 0;
const o = obsArrays(1);
const m = [new Uint32Array(4), new Uint8Array(4), new Uint8Array(2), new Uint8Array(2), new Uint32Array(4), new Uint32Array(4), new Uint8Array(4)];
for (let g = 0; g < 200; g++) {
  tp.reset([0], [[0, 1]], [[[0, 1, 2, 3], [0, 1, 2, 3]]], [BigInt(g + 1)]);
  const st = new Int8Array(1);
  for (let turn = 0; turn < 60; turn++) {
    tp.status(st);
    if (st[0] !== -1) break;
    let t = performance.now();
    tp.observe(0, ...o);
    obsMs += performance.now() - t;
    obsN++;
    t = performance.now();
    tp.masks(...m);
    maskMs += performance.now() - t;
    const greedy = new Int32Array(4);
    tp.greedy_actions(0, BigInt(g * 100 + turn), greedy);
    const greedy1 = new Int32Array(4);
    tp.greedy_actions(1, BigInt(g * 100 + turn + 7), greedy1);
    const a = Int32Array.from([...greedy, ...greedy1]);
    t = performance.now();
    try { tp.step(a); } catch { break; }
    stepMs += performance.now() - t;
    steps++;
  }
}
report.timingsNode = { steps, stepUs: Math.round((1000 * stepMs) / steps), observeUs: Math.round((1000 * obsMs) / obsN), masksUs: Math.round((1000 * maskMs) / obsN),
  poolRoundMs300: { mean: +(tStep.reduce((s, x) => s + x, 0) / tStep.length).toFixed(1) } };
report.summary = { total: Object.values(report.checks).reduce((s, c) => s + c.n, 0), bad: Object.values(report.checks).reduce((s, c) => s + c.bad, 0) };
console.log(JSON.stringify(report, null, 1));
if (args.out) writeFileSync(args.out, JSON.stringify(report, null, 1));
