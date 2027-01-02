import test from 'node:test';
import assert from 'node:assert/strict';
import {RULES, TurnClock, sinceTick} from '../bot-updates/practice/ps-timer.js';
const make = rules => { const said = [], out = []; return {said, out, clock: new TurnClock(rules, {say: t => said.push(t), timeout: h => out.push(h)})}; };

test('VGC: 90 seconds for preview, then 55 a turn out of 7 minutes, and a late turn is chosen for you', () => {
  const {said, out, clock} = make(RULES.vgc); clock.set(true); clock.request(); assert.equal(said.at(-1), 'Time left: 90 sec this turn | 420 sec total | 90 sec grace');
  clock.tick(20); clock.sent(); clock.tick(50); clock.request(); assert.equal(said.at(-1), 'Time left: 55 sec this turn | 420 sec total');
  clock.tick(30); clock.sent(); clock.back(); assert.equal(said.at(-1), 'Time left: 25 sec this turn | 390 sec total'); clock.tick(25); assert.deepEqual(out, ['auto']); clock.tick(5); assert.equal(out.length, 1);
  for (let i = 0; i < 20 && out.at(-1) === 'auto'; i++) { clock.request(); clock.tick(55); } assert.equal(out.at(-1), 'lose'); assert.equal(clock.total, 0);
});
test('singles: time comes back each turn, and running out loses', () => {
  const {said, out, clock} = make(RULES.singles); clock.set(true); clock.request(); clock.tick(100); clock.sent(); clock.request(); assert.match(said.at(-1), /\| 120 sec total$/);
  clock.tick(20); clock.sent(); clock.request({mid: true}); assert.equal(clock.total, 105); clock.tick(200); assert.deepEqual(out, ['lose']);
});
test('a second on the clock is a real second, and none pass while the page is hidden', () => {
  let last = 1000, total = 0; for (let now = 1000; now <= 61000; now += 250 + (now % 7)) { const r = sinceTick(now, last, false); last = r.last; total += r.seconds; } assert.ok(total >= 59 && total <= 60, String(total));
  assert.deepEqual(sinceTick(9000, 5000, true), {seconds: 0, last: 9000}); assert.deepEqual(sinceTick(90000, 5000, false), {seconds: 0, last: 90000});
});
test('off means off, and it can start in the middle of a turn', () => {
  const {said, out, clock} = make(RULES.vgc); clock.request(); clock.tick(500); assert.deepEqual([said.length, out.length], [0, 0]); clock.set(true); assert.match(said[0], /^Time left: 90/); clock.tick(10); clock.set(false); clock.tick(500); assert.equal(out.length, 0); assert.equal(clock.turn, 80);
});
