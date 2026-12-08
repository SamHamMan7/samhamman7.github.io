import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {ladderFeedbackEntry, loadLadderDone, markLadderDone, nextLadderPosition, saveFeedback, loadFeedback, searchScore} from '../web/puzzle-feedback.js';
import {parsePuzzleChoice} from '../web/puzzle-choice.js';

const data = JSON.parse(fs.readFileSync(new URL('../web/ladder-puzzles.json', import.meta.url), 'utf8'));
const memory = () => { const m = new Map(); return {getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v)}; };

test('every ladder position is a Reg M-D decision with a replayable record and graded options', () => {
  assert.equal(data.schema, 'ladder-puzzles-v1');
  assert.ok(data.puzzles.length >= 20, 'at least 20 positions');
  assert.equal(new Set(data.puzzles.map(p => p.id)).size, data.puzzles.length);
  for (const p of data.puzzles) {
    assert.match(p.ladder, /^gen9championsvgc2026regmd/);
    assert.match(p.room, /^battle-gen9championsvgc2026regmd[a-z]*-\d+$/);
    assert.ok(['p1', 'p2'].includes(p.side) && p.request.side.id === p.side);
    assert.ok(Number.isInteger(p.turn) && p.turn >= 1);
    assert.ok(p.record.run && p.record.file.endsWith('.json') && Number.isInteger(p.record.decision));
    assert.match(p.record.prefixSha256, /^[0-9a-f]{64}$/);
    const legal = new Set(p.legal.map(x => x.command));
    assert.ok(legal.has(p.played.command), `${p.id} played option is legal`);
    assert.ok(p.search.rows.length >= 2 && p.search.rows.every(r => legal.has(r.command) && Number.isFinite(r.value)));
    assert.equal(p.search.best.command, p.search.rows[0].command);
    assert.ok(p.log.some(l => l.startsWith('|turn|')) && !p.log.some(l => /^\|(request|t:|init|title)\|/.test(l)));
    assert.ok(p.tags.every(t => ['endgame', 'protect', 'no-ko', 'disagree'].includes(t)) && p.tags.length);
    assert.ok(['loss', 'close loss', 'close win'].includes(p.result));
  }
});

test('the choice parser accepts each position\'s legal commands as BattleRoom sends them', () => {
  for (const p of data.puzzles.slice(0, 10)) {
    const legal = p.legal.map(x => x.command);
    assert.equal(parsePuzzleChoice(`/choose ${p.played.command}|7`, 7, legal), p.played.command);
  }
});

test('ladder feedback keeps room, turn, side and the record, and saves beside puzzle feedback', () => {
  const p = data.puzzles[0], storage = memory();
  const entry = ladderFeedbackEntry(p, p.search.best.command);
  assert.equal(entry.source, 'ladder');
  assert.deepEqual([entry.room, entry.turn, entry.side], [p.room, p.turn, p.side]);
  assert.deepEqual(entry.record, p.record);
  assert.notEqual(entry.record, p.record);
  assert.equal(entry.you.value, p.search.best.value);
  assert.equal(entry.played.command, p.played.command);
  assert.equal(ladderFeedbackEntry(p, 'move 9 9, move 9 9'), null);
  assert.ok(saveFeedback(storage, entry, 'mine', 'switch out'));
  assert.equal(loadFeedback(storage)[0].record.prefixSha256, p.record.prefixSha256);
});

test('the ladder feed serves unanswered positions first, then the one answered longest ago', () => {
  const list = [{id: 'a'}, {id: 'b'}, {id: 'c'}], storage = memory();
  assert.equal(nextLadderPosition(list, loadLadderDone(storage)).id, 'a');
  markLadderDone(storage, 'a');
  markLadderDone(storage, 'c');
  assert.equal(nextLadderPosition(list, loadLadderDone(storage)).id, 'b');
  markLadderDone(storage, 'b');
  assert.equal(nextLadderPosition(list, loadLadderDone(storage)).id, 'a');
  markLadderDone(storage, 'a');
  assert.deepEqual(loadLadderDone(storage), ['c', 'b', 'a']);
  assert.equal(searchScore(0.2), 60);
  assert.equal(searchScore(null), null);
});
