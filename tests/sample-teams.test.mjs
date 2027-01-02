import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Worker} from 'node:worker_threads';
import vm from 'node:vm';

const FORMAT = 'gen9championsvgc2026regmd';
const loadSamples = async () => {
  const context = {window: {}};
  vm.runInNewContext(await readFile(new URL('../web/sample-teams.js', import.meta.url), 'utf8'), context);
  return context.window;
};
// Packed set -> Showdown export text, as the battle page sends it to the worker.
const STATS = ['HP', 'Atk', 'Def', 'SpA', 'SpD', 'Spe'];
const exportTeam = packed => packed.split(']').map(set => {
  const [name, species, item, ability, moves, nature, evs, gender, ivs, shiny, level] = set.split('|');
  const head = (species && species !== name.toLowerCase().replace(/[^a-z0-9]/g, '') ? `${name} (${species})` : name) +
    (gender ? ` (${gender})` : '') + (item ? ` @ ${item}` : '');
  const spread = (text, skip) => text.split(',').map((v, i) => v && v !== skip && `${v} ${STATS[i]}`).filter(Boolean).join(' / ');
  return [head, `Ability: ${ability}`, `Level: ${level || 100}`, shiny ? 'Shiny: Yes' : '',
    evs ? `EVs: ${spread(evs)}` : '', nature ? `${nature} Nature` : '', ivs ? `IVs: ${spread(ivs, '31')}` : '',
    ...moves.split(',').map(move => '- ' + move)].filter(Boolean).join('\n');
}).join('\n\n');

test('sample teams: the sun team first, then credited tournament finishes', async () => {
  const {BATTLE_SAMPLE_TEAMS: teams, BATTLE_SAMPLE_CREDIT: credit} = await loadSamples();
  assert.equal(teams[0].id, 'regmd-discharge-sun');
  assert.match(credit.name, /VGCPastes/);
  assert.ok(teams.length > 20 && teams.length <= 40); assert.equal(new Set(teams.map(t => t.name)).size, teams.length);
  assert.equal(new Set(teams.map(team => team.id)).size, teams.length);
  for (const team of teams) {
    assert.equal(team.format, FORMAT, team.id);
    // Showdown keeps teams as "format]folder/name|packed".
    assert.doesNotMatch(team.name, /[|[\]\/\n]/, team.id);
    assert.equal(team.packed.split(']').length, 6, team.id);
  }
  for (const team of teams.slice(1)) {
    assert.match(team.id, /^MD\d+$/); assert.equal(team.reg, 'M-D'); assert.ok(team.name.length <= 28 && !/\d/.test(team.name), team.name);
    assert.match(team.source, /^https:\/\/pokepast\.es\/[0-9a-f]+$/);
    assert.ok(team.credit?.owner, team.id);
  }
});

test('sample teams pass the Champions validator, and Discharge plays a chosen team', {timeout: 120000}, async t => {
  const {BATTLE_SAMPLE_TEAMS: teams} = await loadSamples();
  const workerURL = new URL('../web/champions.worker.js', import.meta.url).href;
  const worker = new Worker(`
    const {parentPort} = require('node:worker_threads');
    globalThis.self = globalThis;
    globalThis.postMessage = data => parentPort.postMessage(data);
    import(${JSON.stringify(workerURL)}).then(() => parentPort.on('message', data => onmessage({data})));
  `, {eval: true});
  t.after(() => worker.terminate());
  const received = [];
  let wake = () => {}, failure = null;
  worker.on('message', data => { received.push(data); wake(); });
  worker.on('error', error => { failure = error; wake(); });
  const waitFor = async (match, from = 0) => {
    for (;;) {
      if (failure) throw failure;
      const found = received.slice(from).find(match);
      if (found) return found;
      await new Promise(resolve => { wake = resolve; });
    }
  };
  await waitFor(m => m.type === 'ready');
  for (const team of teams) {
    const from = received.length;
    worker.postMessage({type: 'validate', paste: exportTeam(team.packed)});
    const {validation} = await waitFor(m => m.type === 'validation' || m.type === 'error', from);
    assert.deepEqual(validation?.errors, [], `${team.id}: ${JSON.stringify(validation)}`);
  }
  const [mine, theirs] = [teams[1], teams[2]];
  const from = received.length;
  worker.postMessage({type: 'start', options: {format: FORMAT, teamPaste: exportTeam(mine.packed),
    opponentTeamPaste: exportTeam(theirs.packed), seed: [3, 5, 7, 11], informationMode: 'bo3'}});
  const sheet = await waitFor(m => m.type === 'error' || (m.type === 'update' && m.lines.some(l => l.startsWith('|showteam|p2|'))), from);
  assert.notEqual(sheet.type, 'error', sheet.message);
  const shown = sheet.lines.find(l => l.startsWith('|showteam|p2|')).slice('|showteam|p2|'.length);
  const species = packed => packed.split(']').map(set => { const [name, species] = set.split('|'); return (species || name).toLowerCase().replace(/[^a-z0-9]/g, ''); }).sort();
  assert.deepEqual(species(shown), species(theirs.packed));
  const request = await waitFor(m => m.type === 'request' && m.side === 'p1', from);
  assert.ok(request.view.request.teamPreview);
  worker.postMessage({type: 'close'});
  // A bad opponent team is refused with a named error, not silently replaced.
  const bad = received.length;
  worker.postMessage({type: 'start', options: {format: FORMAT, teamPaste: exportTeam(mine.packed), opponentTeamPaste: 'Pikachu @ Light Ball\n- Thunderbolt', seed: [1, 2, 3, 4]}});
  const refused = await waitFor(m => m.type === 'error', bad);
  assert.match(refused.message, /^Opponent team:/);

  // The postgame record includes held items, moves and stat points omitted
  // from the open team sheet. Check a complete shuffled cycle in the real worker.
  const originals = new Set(JSON.parse(await readFile(new URL('../bot-updates/practice/champions-practice-teams.json', import.meta.url), 'utf8')).map(team => team.packed));
  const seen = new Set();
  const draw = async (game, seed) => {
    const start = received.length;
    worker.postMessage({type: 'start', options: {format: FORMAT, teamPaste: exportTeam(mine.packed),
      rotation: {seed: 71, game}, seed, informationMode: 'bo1'}});
    const request = await waitFor(m => m.type === 'request' || m.type === 'error', start);
    assert.equal(request.type, 'request', request.message);
    worker.postMessage({type: 'forfeit'});
    const saved = await waitFor(m => m.type === 'record' || m.type === 'error', start);
    assert.equal(saved.type, 'record', saved.message);
    return saved.record.p2;
  };
  for (let i = 0; i < 126; i++) {
    const team = await draw(i, [3, 5, 7, i]);
    assert.ok(originals.has(team), 'each team must match all six published builds');
    assert.ok(!seen.has(team), 'no repeat before the cycle completes');
    seen.add(team);
  }
  assert.equal(await draw(0, [4, 3, 2, 1]), seen.values().next().value);
});

test('hardly any two teams look alike', async () => {
  const {BATTLE_SAMPLE_TEAMS: teams} = await loadSamples(), mons = t => t.packed.split(']').map(s => (s.split('|')[1] || s.split('|')[0]).split('-')[0]);
  for (const a of teams.slice(1)) for (const b of teams.slice(1)) if (a !== b) assert.ok(mons(a).filter(m => mons(b).includes(m)).length <= 4, `${a.name} and ${b.name}`);
});

test('the OU teams are whole, credited and clearly named', async () => {
  const {BATTLE_OU_TEAMS: teams} = await loadSamples(); assert.ok(teams.length >= 12 && teams.length <= 25);
  assert.equal(new Set(teams.map(t => t.name)).size, teams.length);
  for (const t of teams) { assert.equal(t.format, 'gen9ou'); assert.equal(t.packed.split(']').length, 6, t.name); assert.doesNotMatch(t.name, /[|[\]\/\n\d]/); assert.ok(t.credit.owner && /^https:/.test(t.source), t.name); }
});
