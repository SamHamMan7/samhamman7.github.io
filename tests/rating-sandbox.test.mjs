import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Worker} from 'node:worker_threads';
import {BOT, current, entry, glicko, level, nextElo, pair, play, TOP} from '../bot-updates/practice/ps-rating.js';

test('ratings move the way the Showdown ladder moves them', () => {
  assert.equal(nextElo(1000, 1000, 1), 1040); assert.equal(nextElo(1000, 1000, 0), 1000, 'the floor is 1000');
  assert.equal(nextElo(1200, 1200, 1), 1225); assert.equal(nextElo(1500, 1500, 0), 1480);
  // Glickman's worked example (glicko.pdf), with Showdown's one day of added deviation and its cap of 130.
  const g = glicko({r: 1500, rd: 130}, [{r: 1400, rd: 30, score: 1}, {r: 1550, rd: 100, score: 0}]); assert.ok(g.rd < 130 && g.r > 1450 && g.r < 1550);
  const old = entry({rating: 930, wins: 3, losses: 5, ties: 0, peak: 1010}); assert.deepEqual([old.elo, old.w, old.l], [1000, 3, 5], 'earlier records carry over');
  let e = null; for (let i = 0; i < 12; i++) e = play(e, 1100, 1, 1e9 + i * 600); const now = current(e); assert.ok(e.elo > 1200 && now.gxe > 60 && now.rd < 110 && e.w === 12);
});
test('the bot is paired near you, and is weaker below its full strength', () => {
  for (let i = 0; i < 200; i++) assert.ok(Math.abs(pair(1300) - 1300) <= 60);
  assert.equal(pair(2100), TOP); assert.deepEqual(level(TOP), {slips: 0, loose: 0, look: 1});
  let last = Infinity; for (let r = 1050; r <= TOP; r += 50) { const l = level(r), weak = l.slips + l.loose - l.look; assert.ok(weak <= last); last = weak; }
});

test('sandbox: rigged luck, HP reports, the bot’s move chances, and going back', {timeout: 120000}, async t => {
  const worker = new Worker(`const {parentPort} = require('node:worker_threads'); globalThis.self = globalThis; globalThis.postMessage = data => parentPort.postMessage(data);
    import(${JSON.stringify(new URL('../dist/champions.worker.js', import.meta.url).href)}).then(() => parentPort.on('message', data => onmessage({data})));`, {eval: true});
  t.after(() => worker.terminate()); let hear; worker.on('message', m => { if (m.type === 'sandbox' || m.type === 'ready') hear?.(m); });
  await new Promise(done => { hear = done; });
  const ask = message => new Promise(done => { hear = done; worker.postMessage({type: 'sandbox', ...message}); });
  const {record} = JSON.parse(readFileSync(new URL('./fixtures/closed-sheet-game.json', import.meta.url)));
  let {view} = await ask({op: 'start', bot: record.p1, foe: record.p2, open: false});
  assert.equal(view.phase, 'preview'); assert.ok(view.bot.options.length > 3 && view.bot.options[0].names.length === 4);
  ({view} = await ask({op: 'step', you: 'team 1234'})); assert.equal(view.phase, 'move'); assert.ok(Math.abs(view.bot.options.reduce((s, o) => s + o.p, 0) - 1) < .1 && view.bot.options[0].label);
  assert.ok(view.bot.mons.every(m => m.percent === 100 && m.hp === m.max));
  // A pair of plays that does damage: the bot does nothing defensive, and your side attacks.
  const stay = view.bot.every.find(x => !/Protect|Detect|Endure|Guard|Shield|Switch|Mega|Sub|Recover|Roost/.test(x.label)).command, left = {}; let attack = '';
  for (const c of view.you.commands.filter(c => /^move \d 1, move \d 1$/.test(c))) { const r = await ask({op: 'step', you: c, bot: stay, luck: {p1a: {damage: 'high', crit: 'yes', hit: 'yes'}, p1b: {damage: 'high', crit: 'yes', hit: 'yes'}}}); const hurt = r.view.bot.mons.some(m => m.percent < 90); await ask({op: 'back'}); if (hurt) { attack = c; break; } }
  assert.ok(attack, 'an attack that does damage');
  for (const [name, set] of [['low', {damage: 'low', crit: 'no', hit: 'yes'}], ['high', {damage: 'high', crit: 'no', hit: 'yes'}], ['crit', {damage: 'high', crit: 'yes', hit: 'yes'}], ['miss', {hit: 'no'}]]) {
    const r = await ask({op: 'step', you: attack, bot: stay, luck: {p1a: set, p1b: set}}); assert.ok(!r.error, r.error); left[name] = r.view.bot.mons.reduce((s, m) => s + m.hp, 0);
    ({view} = await ask({op: 'back'})); assert.ok(view.turn === 1 && view.bot.mons.every(m => m.hp === m.max), 'back restores the turn');
  }
  assert.ok(left.crit <= left.high && left.high <= left.low && left.low <= left.miss && left.crit < left.miss, JSON.stringify(left));
  // Typed HP reaches the simulator, the report and the network, and can be taken back.
  const was = view.bot.win; ({view} = await ask({op: 'hp', side: 'p2', index: 0, hp: 1})); assert.equal(view.bot.mons[0].hp, 1); assert.notEqual(view.bot.win, was); assert.ok(view.lines.some(l => l.startsWith('|-sethp|p2a')));
  ({view} = await ask({op: 'hp', side: 'p1', index: 3, hp: 50})); assert.equal(view.you.mons[3].hp, 50); assert.match((await ask({op: 'hp', side: 'p2', index: 0, hp: 'x'})).error, /HP number/);
  await ask({op: 'back'}); ({view} = await ask({op: 'back'})); assert.ok(view.bot.mons[0].percent === 100 && view.bot.win === was);
  assert.match((await ask({op: 'step', you: 'move 9, move 9'})).error, /isn’t allowed/);
});

test('the bot has its own rating in each format, and Random Battle runs higher', () => {
  assert.ok(BOT.gen9randombattle.elo > BOT.gen9ou.elo && BOT.gen9ou.elo > BOT.vgc.elo); const after = (b, score, old) => play(old, b.elo, score, 1e9, b.r);
  for (const b of Object.values(BOT)) { const win = after(b, 1), loss = after(b, 0); assert.ok(win.elo > 1000 && win.elo <= 1080); assert.equal(loss.elo, 1000); assert.ok(current(win).gxe > current(loss).gxe && current(win).gxe < 90); }
  // Even results against a bot settle near the bot's own rating.
  let me = entry(null); for (let i = 0; i < 300; i++) me = play(me, BOT.gen9randombattle.elo, i % 2, 1e9 + i * 86400, BOT.gen9randombattle.r); assert.ok(Math.abs(me.elo - 2100) < 60, String(me.elo)); assert.ok(Math.abs(current(me).r - 1850) < 60, String(current(me).r));
});
