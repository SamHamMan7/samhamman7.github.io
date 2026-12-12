// The WASM build of openVGCengine's engine (web/openvgc/engine) against values its Python module produced
// (tests/fixtures/openvgc-engine.json, written by openvgc/engine-parity.py --fixture). The full parity run
// (hundreds of battles, every dex id) is openvgc/engine-parity.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { loadVgcEngine, BattlePool } from '../web/openvgc/dex.js';

const fx = JSON.parse(readFileSync(new URL('./fixtures/openvgc-engine.json', import.meta.url), 'utf8'));
const ve = await loadVgcEngine();
const sha = (...arrays) => {
  const h = createHash('sha256');
  for (const a of arrays) h.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  return h.digest('hex');
};

test('constants and build match the Python engine', () => {
  for (const [k, v] of Object.entries(fx.constants)) assert.equal(ve[k], v, k);
  assert.equal(ve.ENGINE_BUILD, fx.engine_build);
});

test('dex functions match the Python engine', () => {
  for (const [kind, table] of Object.entries(fx.lookup)) for (const [name, id] of Object.entries(table)) assert.equal(ve.lookup(kind, name), id, `${kind} ${name}`);
  for (const [id, row] of Object.entries(fx.moves)) {
    const m = Number(id);
    assert.deepEqual([ve.move_target(m), ve.move_category(m), ve.move_choice_target(m), ve.z_base_move(m)], row.slice(3), `move ${m}`);
    assert.equal(ve.max_pp(m, fx.format), row[1].ok, `max_pp ${m}`);
  }
  for (const [id, row] of Object.entries(fx.species)) {
    const s = Number(id);
    assert.deepEqual([ve.species_types(s), ve.species_ability(s)], [row[0], row[2]], `species ${s}`);
  }
  for (const [item, s, forme] of fx.mega) assert.equal(ve.mega_forme(item, s), forme);
  for (const [k, sp, stats] of fx.set_stats) assert.deepEqual(ve.set_stats(fx.teams[0][k], sp, fx.format), stats, `set ${k}`);
});

test('BattlePool: reset, observe, greedy step match the Python engine', () => {
  const pool = new BattlePool(1);
  for (const t of fx.teams) pool.register_team(t, fx.format);
  pool.reset([0], [[0, 1]], [[[0, 1, 2, 3], [0, 1, 2, 3]]], [12345]);
  const o = [new Float32Array(ve.FIELD_FEATURES), new Int32Array(ve.MON_TOKENS * ve.MON_IDS), new Float32Array(ve.MON_TOKENS * ve.MON_FEATURES),
    new Int32Array(ve.HISTORY_LEN * ve.EVENT_FIELDS)];
  pool.observe(0, ...o);
  o.forEach((a, i) => assert.deepEqual(Array.from(a), Array.from(a instanceof Float32Array ? Float32Array.from(fx.observe[i]) : fx.observe[i]), `observe ${i}`));
  const g = [new Int32Array(4), new Int32Array(4)];
  pool.greedy_actions(0, 7, g[0]);
  pool.greedy_actions(1, 9, g[1]);
  assert.deepEqual(g.map((x) => Array.from(x)), fx.greedy);
  pool.step(Int32Array.from([...g[0], ...g[1]]));
  const after = {};
  for (const side of [0, 1]) {
    const p = [new Float32Array(ve.FIELD_FEATURES), new Int32Array(ve.MON_TOKENS * ve.MON_IDS), new Float32Array(ve.MON_TOKENS * ve.MON_FEATURES),
      new Int32Array(ve.HISTORY_LEN * ve.EVENT_FIELDS)];
    pool.observe(side, ...p);
    after[`obs${side}`] = sha(...p);
  }
  const m = [new Uint32Array(4), new Uint8Array(4), new Uint8Array(2), new Uint8Array(2), new Uint32Array(4), new Uint32Array(4), new Uint8Array(4)];
  pool.masks(...m);
  after.masks = sha(...m);
  const st = new Int8Array(1);
  pool.status(st);
  after.status = sha(st);
  after.turns = pool.turns();
  assert.deepEqual(after, fx.after_step);
  const snap = pool.inspect(0);
  assert.equal(snap.turn, fx.after_step.turns[0]);
  pool.free();
});
