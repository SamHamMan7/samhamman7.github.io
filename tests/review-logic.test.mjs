import test from 'node:test';
import assert from 'node:assert/strict';
import {bothLuck, chanceAt, chanceNear, events, grade, happened, linesTo, luck, moments, retries, series, totals} from '../web/review-logic.js';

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
test('mistakes come back as puzzles with one best answer and no order that gives it away', () => {
  const rows = ['a', 'b', 'c', 'd'].map((label, i) => ({label, chance: 60 - i * 6, you: i === 2})), steps = [move(0), {...move(12), net: true, rows}, {...move(1), net: true, rows}], q = retries(steps);
  assert.equal(q.length, 1); assert.equal(q[0].i, 1); assert.equal(q[0].options.length, 4); assert.equal(q[0].options.filter(o => o.loss === 0).length, 1); assert.equal(q[0].options.find(o => o.you).loss, 12);
  const first = new Set(Array.from({length: 24}, (_, i) => retries([...Array(i).fill(move(0)), {...move(12), net: true, rows}])[0].options[0].label)); assert.ok(first.size > 1);
});

test('key turns say who was knocked out, by what, and what it changed', () => {
  const lines = ['|move|p1a: Porygon2|Tera Blast|p2a: Crawdaunt', '|-crit|p2a: Crawdaunt', '|-damage|p2a: Crawdaunt|0 fnt', '|faint|p2a: Crawdaunt', '|move|p2b: Luvdisc|Surf|p1a: Porygon2', '|-miss|p2b: Luvdisc|p1a: Porygon2', '|-damage|p1b: Grafaiai|0 fnt|[from] psn', '|faint|p1b: Grafaiai'];
  assert.deepEqual(events(lines).map(e => e.text), ['Your Porygon2’s Tera Blast KO’d the opposing Crawdaunt with a critical hit.', 'Your Grafaiai fainted from poison.', 'The opposing Luvdisc’s Surf missed your Porygon2.']);
  const move = (turn, chance, loss, lines = []) => ({kind: 'move', net: true, turn, chance, loss, even: chance, yours: {chance}, rows: [{}, {}], lines}), steps = [move(1, 61, 0), move(2, 74, 9, lines), move(3, 70, 0)];
  assert.deepEqual(moments(steps, [], 'win').map(m => [m.turn, m.title, Math.round(m.change)]), [[1, 'Lucky for you', 13], [2, 'Your mistake', -4], [3, 'Lucky for you', 30]]);
  const l = bothLuck(steps, [], 'win'); assert.deepEqual([l.p1.points, l.p2.points, l.p1.crits, l.p2.misses], [43, 4, 1, 1]);
});
