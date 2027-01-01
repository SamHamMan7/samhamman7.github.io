import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Worker} from 'node:worker_threads';
import vm from 'node:vm';
import {createPredictor, readReveals} from '../web/predict-sets.js';
import {planGrid, retries} from '../web/review-logic.js';

const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
const P = createPredictor(JSON.parse(read('../web/team-data.json')));

test('set predictions follow usage and narrow with what is shown', () => {
  const cold = P.predict('Incineroar');
  assert.equal(cold.items[0][0], 'sitrusberry'); assert.ok(cold.moves.slice(0, 4).some(([m]) => m === 'fakeout'));
  assert.ok(Math.abs(cold.items.reduce((s, x) => s + x[1], 0) - 1) < 1e-9);
  const seen = P.predict('Incineroar', {moves: ['Close Combat']});
  const vest = p => p.items.find(([i]) => i === 'assaultvest')[1];
  assert.ok(vest(seen) > vest(cold)); assert.deepEqual(seen.moves[0], ['closecombat', 1]);
  assert.ok(!P.predict('Incineroar', {}, new Set(['sitrusberry'])).items.some(([i]) => i === 'sitrusberry'), 'Item Clause');
  assert.equal(P.predict('Salamence-Mega').items[0][0], 'salamencite');
  assert.equal(P.predict('Not A Pokemon'), null);
  const items = P.team(['Incineroar', 'Rillaboom', 'Sneasler', 'Kingambit'].map(species => ({species, seen: {}}))).map(p => p.items[0][0]);
  assert.equal(new Set(items).size, 4);
});

test('reveals come only from public lines of the right side', () => {
  const {roster, megaUsed} = readReveals(['|poke|p2|Arcanine-Hisui, L50, M|', '|poke|p2|Tyranitar, L50, F|', '|poke|p1|Rillaboom, L50, M|', '|switch|p2a: Arcanine|Arcanine-Hisui, L50, M|100/100', '|switch|p2b: Tyranitar|Tyranitar, L50, F|100/100', '|switch|p1a: Rillaboom|Rillaboom, L50, M|100/100',
    '|-weather|Sandstorm|[from] ability: Sand Stream|[of] p2b: Tyranitar', '|move|p2a: Arcanine|Flare Blitz|p1a: Rillaboom', '|move|p1a: Rillaboom|Fake Out|p2a: Arcanine', '|-heal|p2b: Tyranitar|100/100|[from] item: Leftovers', '|-enditem|p2a: Arcanine|Focus Sash'], 'p2');
  assert.equal(roster.length, 2); assert.equal(megaUsed, false);
  assert.deepEqual(roster[0].seen, {item: 'Focus Sash', noItem: true, ability: '', moves: ['Flare Blitz']});
  assert.deepEqual(roster[1].seen, {item: 'Leftovers', noItem: false, ability: 'Sand Stream', moves: []});
});

function start(t) {
  const worker = new Worker(`const {parentPort} = require('node:worker_threads'); globalThis.self = globalThis; globalThis.postMessage = data => parentPort.postMessage(data);
    import(${JSON.stringify(new URL('../dist/champions.worker.js', import.meta.url).href)}).then(() => parentPort.on('message', data => onmessage({data})));`, {eval: true});
  t.after(() => worker.terminate()); const got = [], waiting = [];
  worker.on('message', m => { got.push(m); for (const w of [...waiting]) w(); });
  return {worker, got, until: (match, from = 0, ms = 60000) => new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('timed out')), ms);
    const look = () => { const bad = got.find(m => m.type === 'error' || m.type === 'review-error'), hit = got.slice(from).find(match); if (hit || bad) { clearTimeout(timer); waiting.splice(waiting.indexOf(look), 1); hit ? resolve(hit) : reject(Error(bad.message)); } }; waiting.push(look); look(); })};
}

test('Back takes a choice off the table while the bot is still choosing', {timeout: 90000}, async t => {
  const {worker, got, until} = start(t), {record} = JSON.parse(read('./fixtures/closed-sheet-game.json')); await until(m => m.type === 'ready');
  const samples = {window: {}}; vm.runInNewContext(read('../web/sample-teams.js'), samples);
  const {Teams} = await import('../.snapshot/node_modules/@pkmn/sim/build/cjs/sim/index.js');
  worker.postMessage({type: 'start', options: {format: record.format, teamPaste: Teams.export(Teams.unpack(record.p1)), seed: record.seed, informationMode: 'bo1'}});
  const {token} = await until(m => m.type === 'request'); // the bot is still loading its network here
  worker.postMessage({type: 'choose', side: 'p1', token, choice: 'team 1234'}); worker.postMessage({type: 'undo', token});
  await new Promise(done => setTimeout(done, 6000));
  assert.ok(!got.some(m => m.type === 'sent') && !got.some(m => m.type === 'update' && m.lines.some(l => l.startsWith('|turn|'))), 'the withdrawn choice was not played');
  worker.postMessage({type: 'choose', side: 'p1', token, choice: 'team 4321'});
  const first = await until(m => m.type === 'update' && m.lines.some(l => l.startsWith('|turn|1'))), leads = first.lines.filter(l => l.startsWith('|switch|p1')).length;
  assert.ok(leads >= 2); assert.ok(got.some(m => m.type === 'sent'));
  assert.ok(!got.some(m => m.type === 'update' && m.lines.some(l => l.startsWith('|showteam|'))), 'closed sheets stay closed');
});

test('the review uses the practice network: move chances for both sides, and every option played out', {timeout: 240000}, async t => {
  const {worker, got, until} = start(t), {record, winner} = JSON.parse(read('./fixtures/closed-sheet-game.json')); await until(m => m.type === 'ready');
  worker.postMessage({type: 'review', record}); const done = await until(m => m.type === 'review-done', 0, 230000), steps = got.filter(m => m.type === 'review-step').map(m => m.step);
  assert.equal(done.winner, winner); assert.ok(steps.length && steps.every(s => s.net && !s.error));
  const moves = steps.filter(s => s.kind === 'move'); assert.ok(moves.length);
  for (const s of moves) {
    assert.ok(s.rows.some(r => r.you) && s.rows.every(r => r.chance >= 0 && r.chance <= 100 && r.grid.length === s.replies.length)); assert.ok(s.chance >= 0 && s.chance <= 100);
    assert.ok(s.replies.reduce((x, r) => x + r.share, 0) <= 100.5 && s.reply.label); assert.ok(s.loss >= 0);
    assert.equal(s.bot.chance, Math.max(...s.rows.map(r => r.chance)), 'only comparable options are displayed');
    const grid = planGrid(s); if (grid && s.rows[0].grid.slice(0, 2).every(Number.isFinite)) assert.equal(grid.plans[0].label, s.bot.label);
    for (const q of retries([s])) {
      assert.ok(q.options.some(o => o.label === s.bot.label && o.loss === 0));
      assert.ok(Math.abs(q.options.find(o => o.you).loss - s.loss) < .11);
    }
  }
  assert.ok(moves.reduce((x, s) => x + s.reply.share, 0) / moves.length > 25, 'the predicted replies are the bot’s real tendencies');
});
