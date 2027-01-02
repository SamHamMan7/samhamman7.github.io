import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createTeamLogic} from '../web/team-logic.js';
import {effects, question, runners, speedOf, working} from '../web/speed-logic.js';
const read = n => readFileSync(new URL('../web/' + n, import.meta.url), 'utf8'), box = {window: {}}; vm.runInNewContext(read('sample-teams.js'), box);
const L = createTeamLogic(JSON.parse(read('team-data.json'))), list = runners(L, box.window.BATTLE_SAMPLE_TEAMS);
test('speed effects round the way the battle does', () => {
  assert.equal(speedOf(101, {scarf: true}), 151); assert.equal(speedOf(101, {stage: -1}), 67); assert.equal(speedOf(101, {stage: 1, scarf: true, tailwind: true}), 452); assert.equal(speedOf(101, {paralyzed: true}), 50);
});
test('questions are fair, never tied, and the answer follows the numbers', () => {
  assert.ok(list.length > 40 && list.every(x => x.base > 20 && x.base < 290)); let n = 7; const rng = () => (n = n * 16807 % 2147483647) / 2147483647; let rooms = 0;
  for (let i = 0; i < 3000; i++) { const q = question(list, i % 12, rng), [a, b] = q.sides; assert.notEqual(a.speed, b.speed); assert.notEqual(a.mon, b.mon); assert.equal(q.first, (a.speed > b.speed) !== q.room ? 0 : 1); if (i % 12 < 3) assert.equal(effects(a).length + effects(b).length, 0); rooms += q.room; assert.ok(working(a).startsWith(String(a.base))); }
  assert.ok(rooms > 200);
});
