import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const box = {window: {}}; for (const f of ['sample-teams.js', 'sample-filter.js']) vm.runInNewContext(readFileSync(new URL('../web/' + f, import.meta.url), 'utf8'), box);
const F = box.window.SampleFilter, all = F.index(box.window.BATTLE_SAMPLE_TEAMS), ids = l => l.map(t => t.team.id);

test('every published team is found, and filters only narrow the list', () => {
  assert.equal(F.search(all).length, all.length);
  const heat = F.search(all, {text: 'heatran'}); assert.ok(heat.length > 5 && heat.length < all.length); assert.ok(heat.every(t => t.mons.some(m => m.startsWith('Heatran'))));
  const both = F.search(all, {mons: ['Heatran', 'Whimsicott']}); assert.ok(both.every(t => t.mons.includes('Heatran') && t.mons.includes('Whimsicott')));
  assert.deepEqual(ids(F.search(all, {text: 'heatran -whimsicott'})).length + ids(F.search(heat, {text: 'whimsicott'})).length, heat.length);
});
test('styles, results and players', () => {
  assert.ok(F.search(all, {style: 'Trick Room'}).every(t => t.team.packed.includes('TrickRoom'))); for (const s of F.styles) assert.ok(F.search(all, {style: s}).length, s);
  assert.deepEqual([F.place('Champion'), F.place('Runner Up'), F.place('Top 8'), F.place('13th'), F.place('')], [1, 2, 8, 13, Infinity]); assert.equal(F.place('Peak 1st'), Infinity);
  const best = F.sort(all); assert.ok(best[0].team.major && best[0].place === 1); assert.equal(best.length, all.length); assert.ok(F.search(all, {reg: 'M-C'}).every(t => t.team.reg === 'M-C'));
 
  assert.ok(F.search(all, {top: 8}).every(t => t.place <= 8)); assert.ok(F.search(all, {text: 'MichaelderBeste'}).length >= 1); assert.equal(F.search(all, {text: 'zzzzz'}).length, 0);
});
