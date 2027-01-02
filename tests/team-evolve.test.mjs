import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createTeamLogic} from '../web/team-logic.js';
import {engineTeam, metaTeams, proposals, schedule, margin, differences} from '../web/evolve-logic.js';
import {createArena, randomFrom} from '../web/evolve-games.js';
import {evolve, sprint, compare, latest, timeline, matchups, likely, partial, CHALLENGERS, PATIENCE} from '../web/evolve-run.js';

const read = name => readFileSync(new URL('../web/' + name, import.meta.url), 'utf8');
const L = createTeamLogic(JSON.parse(read('team-data.json')));
const box = {window: {}}; vm.runInNewContext(read('sample-teams.js'), box);
const samples = box.window.BATTLE_SAMPLE_TEAMS, meta = metaTeams(L, samples), mine = L.fill([L.suggestSet('kingambit', [])]);

test('opponents are credited teams of six, most common line-ups first', () => {
  assert.equal(meta.length, samples.filter(t => t.credit).length); assert.ok(meta.every(t => t.credit && t.sets.length === 6));
  assert.ok(meta.every((t, i) => !i || t.weight <= meta[i - 1].weight)); assert.equal(new Set(meta.map(t => t.id)).size, meta.length);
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
  const spreads = meta.flatMap(t => proposals(L, t.sets, {swaps: false})).filter(p => p.kind === 'spread'); assert.ok(spreads.length > 5); assert.ok(spreads.every(p => p.sets[p.slot].sp.reduce((a, b) => a + b) <= 66));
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

// A pretend bot: each team has a fixed strength, so the tests know which changes are real.
const fake = (power, rng) => async (kind, {teams, jobs}) => kind === 'check' ? '' : jobs.map(([a]) => kind === 'guess' ? power(teams[a]) + (rng() - 0.5) * 0.06 : +(rng() < power(teams[a])));

test('generations keep real gains, build on them and record what changed', async () => {
  const good = proposals(L, mine)[7], better = proposals(L, good.sets).find(c => c.slot !== good.slot && c.kind === 'swap'), a = engineTeam(L, good.sets).key, b = engineTeam(L, better.sets).key;
  const rng = randomFrom(9), helper = fake(t => t.key === b ? 0.85 : t.key === a ? 0.65 : 0.4, rng), seen = [];
  const out = await evolve({L, sets: mine, meta, helpers: [helper, helper], games: 120, generations: 6, onUpdate: s => seen.push(s.phase)}), kept = out.gens.filter(g => g.kept >= 0).map(g => g.tried[g.kept].text);
  assert.deepEqual(kept, [good.text, better.text]); assert.equal(engineTeam(L, latest(out.gens)).key, b); assert.equal(out.phase, 'settled'); assert.equal(out.gens.length, 2 + PATIENCE); assert.ok(seen.includes('guess') && seen.includes('play'));
  for (const g of out.gens) { assert.equal(g.tried.length, CHALLENGERS); assert.equal(g.tried.filter(t => t.out).length, 2); assert.equal(g.games, 120); assert.equal(g.foes.reduce((x, [, n]) => x + n, 0), 120); assert.equal(g.guess.length, meta.length); }
  const all = out.gens.flatMap(g => g.tried.map(t => JSON.stringify(t.sets))); assert.equal(new Set(all).size, all.length, 'nothing is tried twice');
  const line = timeline(out.gens); assert.equal(line.length, 6); assert.deepEqual(line.map(p => !!p.kept), [false, true, true, false, false, false]); assert.equal(line[0].games, 120); assert.equal(line[2].games, 360); assert.ok(line[0].wins / line[0].games < line[1].wins / line[1].games && line[1].wins / line[1].games < line[2].wins / line[2].games);
  const m = matchups(out.gens[0]); assert.ok(m.every((x, i) => !i || x.rate >= m[i - 1].rate)); assert.deepEqual(JSON.parse(JSON.stringify(out.gens)), out.gens); // plain data, so it can be saved
  // Carrying on keeps the history and numbers on from it.
  const more = await evolve({L, sets: latest(out.gens), meta, helpers: [helper], games: 40, generations: 1, from: out.gens}); assert.equal(more.gens.length, 6); assert.equal(more.gens[5].n, 6); assert.equal(out.gens.length, 5);
  const c = await compare({L, first: mine, last: latest(out.gens), meta, helpers: [helper], games: 200}); assert.equal(c.first[1], 200); assert.ok(c.mean - c.half > 0);
});
test('until it is the best: more games once it runs dry, near misses get a second look', async () => {
  const small = proposals(L, mine)[5], key = engineTeam(L, small.sets).key, helper = fake(t => t.key === key ? 0.58 : 0.5, randomFrom(6)), stages = [[20, 1], [400, 2]];
  const out = await evolve({L, sets: mine, meta, helpers: [helper], stages, generations: 60}); assert.equal(out.phase, 'settled'); assert.equal(out.stage, 1);
  const sizes = out.gens.map(g => g.games); assert.equal(sizes[0], 20); assert.equal(sizes.at(-1), 400); assert.ok(sizes.every((x, i) => !i || x >= sizes[i - 1])); assert.ok(out.gens.slice(-2).every(g => g.kept < 0));
});
test('evolving stops when told and reports a broken team', async () => {
  const helper = fake(() => 0.5, randomFrom(2)); let calls = 0; const cut = await evolve({L, sets: mine, meta, helpers: [helper], onUpdate: () => calls++, stopped: () => calls > 3}); assert.equal(cut.phase, 'stopped'); assert.equal(cut.gens.length, 0);
  await assert.rejects(evolve({L, sets: mine, meta, helpers: [async () => 'unknown move']}), /unknown move/);
});
test('a kept Pokemon can still change its set, a locked one can change nothing', () => {
  const list = proposals(L, mine, {kept: new Set([0]), locked: new Set([1])}); assert.ok(list.some(p => p.slot === 0)); assert.ok(list.filter(p => p.slot === 0).every(p => p.kind !== 'swap' && p.sets[0].mon === mine[0].mon)); assert.ok(list.every(p => p.slot !== 1)); assert.ok(list.some(p => p.slot === 2 && p.kind === 'swap'));
});
test('stopping keeps what the unfinished generation had found', async () => {
  const helper = fake(() => 0.5, randomFrom(4)); for (const phase of ['guess', 'play']) {
    let last = null, n = 0; await evolve({L, sets: mine, meta, helpers: [helper], games: 80, onUpdate: s => { if (s.now) { last = {...s}; if (s.phase === phase && (phase === 'play' ? s.done >= 16 : s.leading.length)) n++; } }, stopped: () => n > 0});
    const c = partial(last); assert.equal(c.n, 1); assert.ok(phase === 'play' ? c.rows.length === CHALLENGERS && c.rows[0].games >= 16 && c.games >= 16 : c.leading.length && c.leading[0].guess > 0.3); assert.deepEqual(JSON.parse(JSON.stringify(c)), c);
  }
  assert.equal(partial(null), null);
});
test('a lucky streak alone is not enough, and more games make a gain count for more', () => {
  const s = (n, d) => ({n, sum: n * d, squares: n * 0.45}); assert.ok(likely(s(40, 0.05)) < 0); assert.ok(likely(s(40, 0.2)) > 0); assert.ok(likely(s(200, 0.06)) > 0); assert.ok(likely(s(200, 0.15)) > likely(s(40, 0.15))); assert.ok(likely(s(200, 0.15)) < 0.15);
});
test('differences name what changed, slot by slot', () => {
  for (const p of proposals(L, mine)) { const d = differences(L, mine, p.sets); assert.equal(d.length, 1, p.text); assert.equal(d[0].slot, p.slot); assert.ok(d[0].lines.length); assert.equal(!!d[0].was, p.kind === 'swap'); assert.ok(!/undefined|null/.test(d[0].lines.join()), d[0].lines.join()); if (p.kind === 'spread') assert.ok(d[0].lines.some(([k]) => k === 'EVs' || k === 'Nature')); }
  assert.deepEqual(differences(L, mine, structuredClone(mine)), []);
});

test('real practice games finish and read the right winner', {timeout: 120000}, async () => {
  const {loadModels} = await import('../web/openvgc/practice.js'), arena = createArena(await loadModels(), {side: 4});
  const a = engineTeam(L, mine), weak = engineTeam(L, mine.map(s => ({...s, item: '', moves: ['protect', '', '', ''], sp: [0, 0, 0, 0, 0, 0]})));
  assert.equal(arena.supports(a), ''); for (const t of meta) assert.equal(arena.supports(engineTeam(L, t.sets)), '', t.id);
  const g = await arena.guess(a, engineTeam(L, meta[0].sets)); assert.ok(g > 0 && g < 1);
  const plan = await arena.plan(a, engineTeam(L, meta[0].sets)); assert.equal(plan.best.length, 3); assert.equal(new Set(plan.best.map(b => String(b.lead))).size, 3); assert.ok(plan.best.every(b => new Set([...b.lead, ...b.back]).size === 4 && b.win > 0 && b.win < 1)); assert.ok(Math.abs(plan.brought.reduce((x, y) => x + y) - 4) < 1e-6);
  // The live board always shows the tested team as `mine`, in either seat, with the Pokemon it brought.
  for (const seed of [10, 11]) { const boards = []; await arena.play([{a, b: weak, seed}], {onBoard: b => boards.push(b)}); assert.ok(boards.length > 1); for (const b of boards) { assert.equal(new Set(b.mine.mons.map(m => m.slot)).size, 4); assert.ok(b.mine.mons.every(m => m.hp >= 0 && m.hp <= 1)); } assert.ok(boards.at(-1).theirs.mons.every(m => m.hp === 0)); assert.ok(boards.flatMap(b => b.moves).some(m => m.mine && m.move !== 'Protect')); assert.ok(boards.flatMap(b => b.moves).filter(m => !m.mine).every(m => ['Protect', 'Struggle'].includes(m.move)), JSON.stringify(boards.flatMap(b => b.moves).filter(m => !m.mine))); }
  // Both seats (odd and even seeds) against a team that can only use Protect.
  assert.deepEqual(await arena.play([{a, b: weak, seed: 10}, {a, b: weak, seed: 11}, {a: weak, b: a, seed: 12}, {a: weak, b: a, seed: 13}]), [1, 1, 0, 0]);
});

test('the compact network is built exactly and plays like the full one', {timeout: 180000}, async () => {
  const {loadModels} = await import('../web/openvgc/practice.js'), full = createArena(await loadModels(), {side: 2}), models = await loadModels(undefined, {small: true}), small = createArena(models, {side: 2}); assert.equal(models.small, true);
  const a = engineTeam(L, mine); for (const t of meta.slice(0, 8)) { const b = engineTeam(L, t.sets); assert.ok(Math.abs(await full.guess(a, b) - await small.guess(a, b)) < 0.02); }
});
test('the five-minute version climbs by estimate, never repeats a team, and stops on time', async () => {
  const good = proposals(L, mine)[7], a = engineTeam(L, good.sets).key, est = t => t.key === a ? 0.6 : 0.5; let clock = 0;
  const helper = async (kind, {teams}) => { clock += 1; return kind === 'check' ? '' : kind === 'scout' ? teams.slice(1).map(() => ({win: est(teams[0]), quick: est(teams[0]), sd: 1, picks: [0]})) : teams.slice(1).map(() => est(teams[0])); };
  const out = await sprint({L, sets: mine, meta, helpers: [helper, helper], now: () => clock, ms: 1e9}); assert.equal(out.phase, 'settled'); assert.deepEqual(out.gens.filter(g => g.kept >= 0).map(g => g.tried[g.kept].text), [good.text]); assert.equal(engineTeam(L, latest(out.gens)).key, a);
  const line = timeline(out.gens); assert.ok(Math.abs(line[0].est - 0.5) < 1e-9); assert.ok(Math.abs(line[1].est - 0.6) < 1e-9); assert.deepEqual(JSON.parse(JSON.stringify(out.gens)), out.gens);
  clock = 0; const cut = await sprint({L, sets: mine, meta, helpers: [helper], now: () => clock, ms: 40}); assert.equal(cut.phase, 'time'); assert.ok(clock < 300);
});
