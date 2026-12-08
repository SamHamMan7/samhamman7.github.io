// Rematch variety: the same matchup, played again with a fresh per-game seed, must not be answered
// with the same choices every time, while every mixed choice stays among the bot's near-best options.
// OU and Random Battle run the bundled bot source (.snapshot, built by apply-bot-update.py); Champions
// runs the prebuilt worker the site serves.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Worker} from 'node:worker_threads';
import vm from 'node:vm';

const src = new URL('../.snapshot/src/', import.meta.url);
const {BattleSession} = await import(new URL('core/session.js', src));
const {chooseAction, DIFFICULTIES} = await import(new URL('ai/policy.js', src));
const {newGameSalt, policySeed} = await import(new URL('core/policy-seed.js', src));
const {COMPETITIVE_TEAMS} = await import(new URL('data/competitive-teams.js', src));
const distinct = list => new Set(list.map(x => JSON.stringify(x))).size;

// One game with a fixed battle seed and a deterministic player; only the bot's per-game salt changes.
async function playSingles({format, teamPaste, salt, choose, turns}) {
  const choices = [];
  let session;
  await new Promise((resolve, reject) => {
    session = new BattleSession({
      onUpdate: ({view}) => { if (view.ended) resolve(); },
      onRequest: async ({side, token, view}) => {
        try {
          if (view.ended || (view.turn || 0) > turns) return resolve();
          const result = side === 'p2' ? await choose(view, policySeed(salt, token, side))
            : chooseAction(view, {difficulty: 'Medium', seed: 1000 + token});
          if (side === 'p2') choices.push({choice: result.choice, scores: result.scores, rank: result.diagnostics?.selectedRank});
          await session.choose(side, token, result.choice);
        } catch (error) { reject(error); }
      },
      onError: reject,
    });
    session.start({format, teamPaste, seed: [1, 2, 3, 4]}).catch(reject);
  });
  await session.close();
  return choices;
}

test('per-game salts give different policy seeds for the same request; a salt is reproducible', () => {
  const salts = Array.from({length: 8}, () => newGameSalt());
  assert.equal(new Set(salts.map(s => policySeed(s, 3, 'p2'))).size, 8);
  assert.equal(policySeed(12345, 3, 'p2'), policySeed(12345, 3, 'p2'));
  assert.notEqual(policySeed(12345, 3, 'p2'), policySeed(12345, 3, 'p1'));
  assert.notEqual(policySeed(12345, 3, 'p2'), policySeed(12345, 4, 'p2'));
});

test('OU bot: rematches with fresh seeds vary, only among near-best options', {timeout: 240000}, async () => {
  assert.ok(COMPETITIVE_TEAMS.length >= 25, 'the OU bot draws from the curated pool');
  const choose = (view, seed) => chooseAction(view, {difficulty: 'Very Strong', seed});
  const games = [];
  for (let i = 0; i < 4; i++) games.push(await playSingles({format: 'gen9ou', teamPaste: COMPETITIVE_TEAMS[1].paste, salt: newGameSalt(), choose, turns: 20}));
  assert.ok(distinct(games.map(g => g.map(x => x.choice))) >= 2, 'at least two different choice sequences in four rematches');
  const window = DIFFICULTIES['Very Strong'].mixWindow;
  for (const g of games) for (const x of g) {
    if (!x.scores?.length || x.scores[0].score === undefined || x.rank === undefined) continue;
    const best = Math.max(...x.scores.map(s => s.score)), chosen = x.scores.find(s => s.choice === x.choice);
    assert.ok(chosen.score >= best - window - 1e-9, `${x.choice} is within ${window} of the best`);
  }
  // The same salt replays the same game: variety comes from the per-game seed, not from noise.
  const salt = newGameSalt();
  const again = [0, 1].map(() => playSingles({format: 'gen9ou', teamPaste: COMPETITIVE_TEAMS[1].paste, salt, choose, turns: 6}));
  const [a, b] = await Promise.all(again);
  assert.deepEqual(a.map(x => x.choice), b.map(x => x.choice));
});

test('Random Battle bot (Foul Play port): rematches with fresh seeds vary', {timeout: 240000}, async () => {
  const {chooseFoulPlayAction, loadEngine} = await import(new URL('ai/foulplay/randbats.mjs', src));
  await loadEngine(await readFile(new URL('../web/poke-engine.wasm', import.meta.url)));
  const choose = (view, seed) => chooseFoulPlayAction(view, {seed, timeMs: 240});
  const games = [];
  for (let i = 0; i < 3; i++) games.push(await playSingles({format: 'gen9randombattle', salt: newGameSalt(), choose, turns: 8}));
  assert.ok(games.every(g => g.length >= 4));
  assert.ok(distinct(games.map(g => g.map(x => x.choice))) >= 2, 'at least two different choice sequences in three rematches');
});

test('Champions bot: the same team against the same bot team varies with each game\'s seed', {timeout: 300000}, async () => {
  const samples = {window: {}};
  vm.runInNewContext(await readFile(new URL('../web/sample-teams.js', import.meta.url), 'utf8'), samples);
  const sun = samples.window.BATTLE_SAMPLE_TEAMS.find(team => team.id === 'regmd-discharge-sun');
  const stats = ['HP', 'Atk', 'Def', 'SpA', 'SpD', 'Spe'];
  const paste = sun.packed.split(']').map(set => {
    const [name,, item, ability, moves, nature, evs] = set.split('|');
    return [`${name} @ ${item}`, `Ability: ${ability}`, 'Level: 50', `EVs: ${evs.split(',').map((v, i) => v && `${v} ${stats[i]}`).filter(Boolean).join(' / ')}`,
      `${nature} Nature`, ...moves.split(',').map(move => '- ' + move)].join('\n');
  }).join('\n\n');
  const workerURL = new URL('../dist/champions.worker.js', import.meta.url).href;
  async function game() {
    const worker = new Worker(`
      const {parentPort} = require('node:worker_threads');
      globalThis.self = globalThis;
      globalThis.postMessage = data => parentPort.postMessage(data);
      import(${JSON.stringify(workerURL)}).then(() => parentPort.on('message', data => onmessage({data})));
    `, {eval: true});
    const lines = [];
    try {
      return await new Promise((resolve, reject) => {
        worker.on('error', reject);
        worker.on('message', m => {
          if (m.type === 'error') return reject(Error(m.message));
          if (m.type === 'ready') worker.postMessage({type: 'start', options: {format: sun.format, teamPaste: paste, informationMode: 'bo3',
            rotation: {seed: 7, game: 0}, seed: Array.from({length: 4}, () => 1 + Math.floor(Math.random() * 65000))}});
          if (m.type === 'update') {
            lines.push(...m.lines);
            if (m.lines.some(l => l === '|turn|2' || l.startsWith('|win|'))) {
              const bot = lines.filter(l => /^\|(switch|move|detailschange)\|p2[ab]: /.test(l)).map(l => l.split('|').slice(1, 4).join('|'));
              resolve({team: lines.filter(l => l.startsWith('|poke|p2|')).map(l => l.split('|')[3].split(',')[0]).join(), bot});
            }
          }
          if (m.type === 'request' && m.view.request?.teamPreview) worker.postMessage({type: 'choose', side: 'p1', token: m.token, choice: 'team 1234'});
          else if (m.type === 'request' && !m.view.request?.wait) worker.postMessage({type: 'choose', side: 'p1', token: m.token, choice: m.view.request?.forceSwitch ? 'default' : 'move 1, move 1'});
        });
      });
    } finally { await worker.terminate(); }
  }
  const games = [];
  for (let i = 0; i < 3; i++) games.push(await game());
  assert.equal(new Set(games.map(g => g.team)).size, 1, 'the same bot team each time');
  assert.ok(distinct(games.map(g => g.bot)) >= 2, 'the bot\'s leads and first moves differ across three games');
});
