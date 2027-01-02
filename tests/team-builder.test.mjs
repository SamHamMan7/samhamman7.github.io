// The team builder's data and logic, checked against the Showdown validator inside the site's
// Champions worker: suggestions, filled teams, and text in and out.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Worker} from 'node:worker_threads';
import vm from 'node:vm';
import {createTeamLogic, FORMAT} from '../web/team-logic.js';

const data = JSON.parse(readFileSync(new URL('../web/team-data.json', import.meta.url), 'utf8'));
const L = createTeamLogic(data);
const context = {window: {}};
vm.runInNewContext(readFileSync(new URL('../web/sample-teams.js', import.meta.url), 'utf8'), context);
const samples = context.window.BATTLE_SAMPLE_TEAMS.filter(t => t.credit);

let worker, waiting;
const validate = paste => new Promise((resolve, reject) => { waiting = {resolve, reject}; worker.postMessage({type: 'validate', paste}); });
test.before(async () => {
  worker = new Worker(`
    const {parentPort} = require('node:worker_threads');
    globalThis.self = globalThis;
    globalThis.postMessage = data => parentPort.postMessage(data);
    import(${JSON.stringify(new URL('../web/champions.worker.js', import.meta.url).href)}).then(() => parentPort.on('message', data => onmessage({data})));
  `, {eval: true});
  await new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.on('message', m => { if (m.type === 'ready') return resolve(); if (m.type === 'validation') waiting.resolve(m.validation.errors); if (m.type === 'error') waiting.reject(Error(m.message)); });
  });
});
test.after(() => worker?.terminate());

test('the data is for Reg M-D and holds no player details', () => {
  assert.equal(data.format, FORMAT);
  assert.ok(data.source.teams > 1000);
  assert.equal(data.rosters.length, data.source.teams * 6);
  const raw = JSON.stringify(data);
  assert.doesNotMatch(raw, /placing|record|"player|https?:|[A-Z]:[\\/]/);
  for (const mon of data.mons) assert.ok(mon.m.length && mon.a.length && mon.t.length, mon.id);
});

test('stats follow the Champions rules at level 50', () => {
  const s = L.newSet('salamence');
  Object.assign(s, {nature: 'Adamant', sp: [2, 32, 0, 0, 0, 32]});
  assert.deepEqual(L.stats(s), [172, 205, 100, 117, 100, 152]);
});

test('types: abilities, Megas and changed move types count', () => {
  const zard = L.suggestSet('charizard'); zard.item = 'charizarditex';
  assert.equal(L.battleForm(zard).n, 'Charizard-Mega-X');
  const row = (sets, type) => L.weaknesses(sets).find(r => r.type === type).x[0];
  assert.equal(row([zard], 'Dragon'), 2);
  zard.item = '';
  assert.equal(row([zard], 'Rock'), 4);
  const eel = L.newSet('eelektross'); eel.ability = 'levitate';
  assert.equal(row([eel], 'Ground'), 0);
  const mence = L.suggestSet('salamence'); mence.item = 'salamencite'; mence.moves = ['doubleedge', '', '', ''];
  assert.ok(!L.uncovered([mence]).includes('Grass'), 'Aerilate Double-Edge is Flying');
  const prim = L.newSet('primarina'); prim.moves = ['moonblast', 'protect', '', ''];
  assert.ok(!L.uncovered([prim]).includes('Dragon'), 'special attacks count');
  assert.ok(L.uncovered([prim]).includes('Ghost'), 'status moves do not');
});

test('every suggested set is legal', {timeout: 120000}, async () => {
  const picks = data.mons.filter(m => m.u?.sets.length);
  assert.ok(picks.length > 200);
  const filler = ['whimsicott', 'incineroar', 'garchomp', 'sinistcha', 'kingambit', 'gholdengo', 'rillaboom'].map(id => id);
  for (const mon of picks) {
    const team = [L.suggestSet(mon.id)];
    for (const id of filler) if (team.length < 6 && !team.some(s => L.mons.get(s.mon).num === L.mons.get(id).num)) team.push(L.suggestSet(id, team));
    assert.ok(team[0].sp.reduce((a, b) => a + b) <= 66, mon.id);
    assert.deepEqual(await validate(L.exportTeam(team)), [], L.exportSet(team[0]));
  }
});

test('from one Pokemon to a full legal team, and back through both text forms', {timeout: 120000}, async () => {
  for (const start of ['charizard', 'dondozo', 'torkoal', 'gardevoir', 'ninetalesalola', 'tyranitar', 'floetteeternal', 'golurk']) {
    const team = L.fill([L.suggestSet(start)]);
    assert.equal(team.length, 6);
    assert.equal(new Set(team.map(s => s.item)).size, 6, 'Item Clause');
    assert.ok(team.filter(L.megaOf).length <= 2);
    const text = L.exportTeam(team);
    assert.deepEqual(await validate(text), [], text);
    const again = L.importTeam(text);
    assert.deepEqual(again.notes, []);
    assert.equal(L.exportTeam(again.sets), text);
    assert.equal(L.exportTeam(L.unpack(L.pack(team)).sets), text);
  }
});

test('published teams load unchanged and stay legal', {timeout: 120000}, async () => {
  for (const team of samples) {
    const {sets} = L.unpack(team.packed);
    assert.equal(sets.length, 6, team.id);
    assert.deepEqual(await validate(L.exportTeam(sets)), [], team.id);
  }
});

test('import explains what it changes', () => {
  const {sets, notes} = L.importTeam(`Burny (Charizard-Mega-Y) (M) @ Charizardite Y\nAbility: Drought\nLevel: 50\nTera Type: Fire\nEVs: 252 SpA / 4 SpD / 252 Spe\nTimid Nature\nIVs: 0 Atk\n- Heat Wave\n- Solar Beam\n- Tera Blast\n- Protect\n\nMiraidon @ Choice Specs\nAbility: Hadron Engine\n- Draco Meteor`);
  assert.equal(sets.length, 1);
  assert.equal(sets[0].mon, 'charizard');
  assert.equal(sets[0].name, 'Burny');
  assert.equal(sets[0].ability, 'blaze');
  assert.deepEqual(sets[0].sp, [0, 0, 0, 32, 1, 32]);
  assert.match(notes.join('\n'), /Drought before it Mega Evolves[^]*Tera Blast[^]*stat points[^]*Miraidon isn’t in Reg M-D/);
  assert.deepEqual(L.importTeam('hello there\nnothing here').sets, []);
});

test('suggestions beat plain popularity on line-ups they have not seen', () => {
  // Leave out every fifth line-up (and its exact copies), hide one Pokemon, and look for it in the top 10.
  const all = []; for (let i = 0; i < data.rosters.length; i += 6) all.push(data.rosters.slice(i, i + 6));
  const key = r => [...r].sort((a, b) => a - b).join(), held = new Set(all.filter((_, i) => i % 5 === 0).map(key));
  const train = all.filter(r => !held.has(key(r)));
  const own = JSON.parse(JSON.stringify(data)); own.rosters = train.flat(); own.source.teams = train.length;
  const count = new Map(); for (const x of own.rosters) count.set(x, (count.get(x) || 0) + 1);
  own.mons.forEach((m, i) => { m.c = count.get(i) || 0; });
  const T = createTeamLogic(own), tests = [...held].slice(0, 120).map(k => k.split(',').map(Number));
  let hit = 0, popular = 0;
  tests.forEach((r, t) => {
    const hidden = r[t % 6], rest = r.filter(x => x !== hidden), sets = [];
    for (const x of rest) sets.push(T.suggestSet(own.mons[x].id, sets));
    if (T.partners(sets).some(p => p.mon.i === hidden)) hit++;
    if ([...count].filter(([x]) => !rest.includes(x)).sort((a, b) => b[1] - a[1]).slice(0, 10).some(([x]) => x === hidden)) popular++;
  });
  console.log(`hidden Pokemon in the top 10: ${hit}/${tests.length} suggested, ${popular}/${tests.length} by popularity`);
  assert.ok(hit > popular);
});

test('the changes Evolve tries are legal', async () => {
  const {proposals} = await import('../web/evolve-logic.js'), wrong = [];
  for (const sets of [L.fill([L.suggestSet('gholdengo', [])]), L.unpack(samples[3].packed).sets, L.unpack(samples[20].packed).sets])
    for (const p of proposals(L, sets)) { const errors = await validate(L.exportTeam(p.sets)); if (errors.length) wrong.push(p.text + ': ' + errors[0]); }
  assert.deepEqual(wrong, []);
});
