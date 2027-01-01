import test from 'node:test';
import assert from 'node:assert/strict';
import {rankedReviewRows} from '../web/openvgc/analysis.js';
import {chanceAt, chanceNear, grade, happened, linesTo, luck, planGrid, retries, series, totals} from '../web/review-logic.js';

const move = (loss, best = 60, extra = {}) => ({kind: 'move', turn: 1, same: loss === 0, loss, yours: {label: 'a', chance: best - loss}, bot: {label: 'b', chance: best}, lines: [], ...extra});

test('grades follow the points of win chance given up', () => {
  assert.deepEqual([0, 0.9, 1, 2.9, 3, 6.9, 7, 14.9, 15, 60].map(l => grade(move(l)).id),
    ['best', 'best', 'good', 'good', 'inaccuracy', 'inaccuracy', 'mistake', 'mistake', 'blunder', 'blunder']);
  assert.equal(grade(move(-2)).id, 'best');
  assert.equal(grade({...move(20), same: true}).id, 'best');
});

test('preview, replacements and failed searches are not graded', () => {
  for (const s of [{kind: 'preview', yours: {label: 'x', chance: 40}}, {kind: 'replace', yours: {label: 'x', chance: 40}}, {kind: 'move', yours: {label: 'x'}, error: 'no'}, undefined]) assert.equal(grade(s), null);
  assert.equal(chanceAt({kind: 'preview', bot: {chance: 50}}), null);
});

test('totals: no loss is 100% accuracy, more loss is less, nothing graded is not NaN', () => {
  assert.ok(Math.abs(totals([move(0), move(0)]).accuracy - 100) < 0.01);
  const t = totals([{kind: 'preview', yours: {}}, move(0), move(10), move(20)]);
  assert.equal(t.n, 3); assert.equal(t.lost, 10); assert.ok(t.accuracy > 0 && t.accuracy < 100);
  assert.deepEqual(t.count, {best: 1, good: 0, inaccuracy: 0, mistake: 1, blunder: 1});
  assert.deepEqual([totals([]).accuracy, totals([]).lost], [0, 0]);
});

test('the win-chance line ends in the result and the bar keeps the last estimate', () => {
  const steps = [{kind: 'preview', yours: {}}, move(0, 55), {kind: 'replace', yours: {}}, move(4, 30)];
  assert.deepEqual(series(steps, 'loss').map(p => p.value), [null, 55, null, 30, 0]);
  assert.equal(series(steps, 'win').at(-1).value, 100);
  assert.equal(series(steps, '').length, 4);
  assert.deepEqual([0, 1, 2, 3, 9].map(i => chanceNear(steps, i)), [null, 55, 55, 30, 30]);
});

test('lines and actions come from the right stretch of the log', () => {
  const steps = [{kind: 'preview', turn: 0, lines: ['a']}, {...move(0), lines: ['b']}], tail = ['|move|p1a: Y|Protect|p1a: Y', '|move|p2a: X|Protect|p2a: X'];
  assert.deepEqual(linesTo(steps, tail, 0), ['a']); assert.deepEqual(linesTo(steps, tail, 1), ['a', 'b']);
  assert.deepEqual(linesTo(steps, tail, 2), ['a', 'b', ...tail]);
  const seen = happened(steps, tail, 1);
  assert.equal(seen.you.length, 1); assert.equal(seen.foe.length, 1);
});

test('luck compares each turn with its average, and the last one with the result', () => {
  const steps = [{kind: 'preview', yours: {}}, {...move(0), chance: 50, even: 52}, {...move(0), turn: 2, chance: 60, even: 55}, {...move(0), turn: 3, chance: 40, even: 70}];
  const l = luck(steps, 'win'); assert.deepEqual(l.turns.map(t => [t.turn, t.value]), [[1, 8], [2, -15], [3, 30]]); assert.equal(l.total, 23); assert.equal(luck(steps, '').n, 2); assert.equal(luck([], 'win').total, 0);
});
test('the plan grid takes the two best plans and the two likeliest replies', () => {
  const s = {...move(5), net: true, rows: [{label: 'x', chance: 40, share: 10, grid: [30, 60, 1]}, {label: 'y', chance: 55, share: 50, grid: [50, 61, 2], you: true}, {label: 'z', chance: 52, share: 5, grid: [52, 50, 3]}], replies: [{label: 'r1', share: 60}, {label: 'r2', share: 20}, {label: 'r3', share: 5}]};
  const g = planGrid(s); assert.deepEqual(g.plans.map(p => p.label), ['y', 'z']); assert.deepEqual(g.cells, [[50, 61], [52, 50]]); assert.deepEqual(g.replies.map(r => r.label), ['r1', 'r2']); assert.equal(planGrid({...s, replies: s.replies.slice(0, 1)}), null); assert.equal(planGrid({kind: 'preview'}), null);
});
test('mistakes come back as puzzles with one best answer and no order that gives it away', () => {
  const rows = ['a', 'b', 'c', 'd'].map((label, i) => ({label, chance: 60 - i * 6, you: i === 2})), steps = [move(0), {...move(12), net: true, rows}, {...move(1), net: true, rows}], q = retries(steps);
  assert.equal(q.length, 1); assert.equal(q[0].i, 1); assert.equal(q[0].options.length, 4); assert.equal(q[0].options.filter(o => o.loss === 0).length, 1); assert.equal(q[0].options.find(o => o.you).loss, 12);
  const first = new Set(Array.from({length: 24}, (_, i) => retries([...Array(i).fill(move(0)), {...move(12), net: true, rows}])[0].options[0].label)); assert.ok(first.size > 1);
});


test('review verdict, plan grid and retry use the same resampled comparison set', () => {
  const options = [
    {command: 'a', p: .4, sure: true},
    {command: 'b', p: .3, sure: true},
    {command: 'c', p: .2, sure: true},
    {command: 'd', p: .1, sure: false},
  ], replies = [{p: .6}, {p: .4}], grid = [[.60, .60], [.54, .54], [.52, .52], [.66, .66]];
  const ranked = rankedReviewRows(options, grid, replies);
  assert.deepEqual(ranked.map(r => r.command), ['a', 'b', 'c']);
  const pct = v => Math.round(v * 1000) / 10;
  const step = {...move(6, 60), net: true, yours: {label: 'b', chance: 54}, bot: {label: 'a', chance: 60},
    rows: ranked.map(x => ({label: x.command, chance: pct(x.win), share: pct(x.p), you: x.command === 'b', grid: x.grid.map(pct)})),
    replies: [{label: 'r1', share: 60}, {label: 'r2', share: 40}]};
  assert.equal(grade(step).id, 'inaccuracy');
  assert.deepEqual(planGrid(step).plans.map(p => p.label), ['a', 'b']);
  const q = retries([step])[0];
  assert.equal(q.options.find(o => o.label === 'a').loss, 0);
  assert.equal(q.options.find(o => o.you).loss, step.loss);
  assert.ok(!q.options.some(o => o.label === 'd'));
  // No resampling occurred (e.g. only one legal option or again=0).
  assert.deepEqual(rankedReviewRows(options.map(x => ({...x, sure: false})), grid, replies).map(r => r.command), ['d', 'a', 'b', 'c']);
});
