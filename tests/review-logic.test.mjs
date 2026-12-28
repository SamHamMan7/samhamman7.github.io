import test from 'node:test';
import assert from 'node:assert/strict';
import {chanceAt, chanceNear, grade, happened, linesTo, series, totals} from '../web/review-logic.js';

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
