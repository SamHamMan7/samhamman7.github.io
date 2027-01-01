import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {ranking, byPokemon} from '../web/meta-logic.js';
const read = name => readFileSync(new URL('../web/' + name, import.meta.url), 'utf8');

test('the ranking weighs popular opponents more and says how sure it is', () => {
  const data = {teams: ['a', 'b', 'c'], weights: [1, 9, 1], wins: [[0, 8, 2], [2, 0, 5], [8, 5, 0]], games: [[0, 10, 10], [10, 0, 10], [10, 10, 0]]}, r = ranking(data);
  assert.deepEqual(r.map(t => t.id), ['a', 'c', 'b']); assert.ok(Math.abs(r[0].rate - (3 * 0.8 + 0.2) / 4) < 1e-9); assert.ok(r[0].half > 0.05 && r[0].half < 0.4); assert.equal(r[0].foes[0].id, 'b');
  assert.deepEqual(byPokemon(r, id => id === 'a' ? ['x', 'y'] : ['y'], 1).map(m => m.mon), ['x', 'y']);
});
test('the shipped rankings belong to the published teams and add up', () => {
  const d = JSON.parse(read('meta-ranks.json')), box = {window: {}}; vm.runInNewContext(read('sample-teams.js'), box); const ids = new Set(box.window.BATTLE_SAMPLE_TEAMS.map(t => t.id));
  assert.equal(d.teams.length, 40); for (const t of d.teams) assert.ok(ids.has(t), t);
  d.teams.forEach((_, i) => d.teams.forEach((_, j) => { assert.equal(d.games[i][j], d.games[j][i]); assert.ok(Math.abs(d.wins[i][j] + d.wins[j][i] - d.games[i][j]) < 1e-6); if (i !== j) assert.ok(d.games[i][j] >= 8); }));
  for (const t of ranking(d)) assert.ok(t.rate > 0.1 && t.rate < 0.9 && t.half < 0.08, `${t.id} ${t.rate} ${t.half}`);
});
