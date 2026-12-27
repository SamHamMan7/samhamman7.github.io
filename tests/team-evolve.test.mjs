import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createTeamLogic} from '../web/team-logic.js';
import {engineTeam, metaTeams, proposals, schedule, margin} from '../web/evolve-logic.js';
import {createArena, randomFrom} from '../web/evolve-games.js';
import {evolve, FINALISTS} from '../web/evolve-run.js';

const read = name => readFileSync(new URL('../web/' + name, import.meta.url), 'utf8');
const L = createTeamLogic(JSON.parse(read('team-data.json')));
const box = {window: {}}; vm.runInNewContext(read('sample-teams.js'), box);
const samples = box.window.BATTLE_SAMPLE_TEAMS, meta = metaTeams(L, samples), mine = L.fill([L.suggestSet('kingambit', [])]);

test('opponents are credited teams of six, most common line-ups first', () => {
  assert.equal(meta.length, 40); assert.ok(meta.every(t => t.credit && t.sets.length === 6));
  assert.ok(meta.every((t, i) => !i || t.weight <= meta[i - 1].weight)); assert.equal(new Set(meta.map(t => t.id)).size, 40);
});

test('every change touches one slot and keeps the item and species rules', () => {
  const before = JSON.stringify(mine), list = proposals(L, mine); assert.ok(list.length > 30); assert.equal(JSON.stringify(mine), before);
  for (const p of list) {
    assert.equal(p.sets.length, 6); p.sets.forEach((s, i) => i === p.slot ? assert.notDeepEqual(s, mine[i]) : assert.deepEqual(s, mine[i]));
    const items = p.sets.map(s => s.item).filter(Boolean); assert.equal(new Set(items).size, items.length, p.text);
    assert.equal(new Set(p.sets.map(s => L.mons.get(s.mon).num)).size, 6, p.text);
    const s = p.sets[p.slot]; assert.equal(new Set(s.moves).size, 4, p.text); assert.ok(s.moves.every(m => L.canLearn(s.mon, m)), p.text); assert.ok(s.sp.reduce((a, b) => a + b) <= 66 && Math.max(...s.sp) <= 32);
  }
  assert.ok(proposals(L, mine, {locked: new Set([0, 1, 2])}).every(p => p.slot > 2));
  assert.ok(proposals(L, mine, {swaps: false}).every(p => p.kind !== 'swap')); assert.ok(proposals(L, mine, {tweaks: false}).every(p => p.kind === 'swap'));
});

test('opponents come up by weight', () => {
  const n = schedule([{weight: 9}, {weight: 1}], 400, randomFrom(3)).reduce((a, i) => (a[i]++, a), [0, 0]); assert.ok(Math.abs(n[0] - 300) <= 2, String(n));
});

test('the margin rarely calls equal teams different and finds a clear gain', () => {
  const rng = randomFrom(5), trial = gain => { const s = {n: 0, sum: 0, squares: 0}; for (let i = 1; i <= 1200; i++) { const d = (rng() < 0.5 + gain) - (rng() < 0.5); s.n++; s.sum += d; s.squares += d * d; if (i % 8 === 0) { const {mean, half} = margin(s, 0.01); if (Math.abs(mean) > half) return Math.sign(mean); } } return 0; };
  let wrong = 0, found = 0; for (let i = 0; i < 400; i++) { if (trial(0)) wrong++; if (trial(0.15) === 1) found++; }
  assert.ok(wrong <= 12, `wrong ${wrong}`); assert.ok(found >= 392, `found ${found}`);
});

test('the search finds a change that really wins more, and stops when told', async () => {
  const good = proposals(L, mine)[7], power = team => team.key === engineTeam(L, good.sets).key ? 0.75 : 0.45;
  const rng = randomFrom(9), helper = async (kind, {teams, jobs}) => kind === 'check' ? '' : jobs.map(([a]) => kind === 'guess' ? power(teams[a]) + rng() * 0.05 : +(rng() < power(teams[a])));
  const done = await evolve({L, sets: mine, meta, helpers: [helper, helper], maxGames: 400});
  assert.equal(done.phase, 'done'); assert.equal(done.rows.length, FINALISTS); assert.equal(done.rows.find(r => r.change.text === good.text).verdict, 'better');
  let calls = 0; const cut = await evolve({L, sets: mine, meta, helpers: [helper], onUpdate: () => calls++, stopped: () => calls > 3}); assert.equal(cut.phase, 'stopped');
  await assert.rejects(evolve({L, sets: mine, meta, helpers: [async () => 'unknown move']}), /unknown move/);
});

test('real practice games finish and read the right winner', {timeout: 120000}, async () => {
  const {loadModels} = await import('../web/openvgc/practice.js'), arena = createArena(await loadModels(), {side: 4});
  const a = engineTeam(L, mine), weak = engineTeam(L, mine.map(s => ({...s, item: '', moves: ['protect', '', '', ''], sp: [0, 0, 0, 0, 0, 0]})));
  assert.equal(arena.supports(a), ''); for (const t of meta) assert.equal(arena.supports(engineTeam(L, t.sets)), '', t.id);
  const g = await arena.guess(a, engineTeam(L, meta[0].sets)); assert.ok(g > 0 && g < 1);
  // Both seats (odd and even seeds) against a team that can only use Protect.
  assert.deepEqual(await arena.play([{a, b: weak, seed: 10}, {a, b: weak, seed: 11}, {a: weak, b: a, seed: 12}, {a: weak, b: a, seed: 13}]), [1, 1, 0, 0]);
});
