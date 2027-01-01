// Plays the published meta teams against each other with the site's practice bot on both sides and writes
// web/meta-ranks.json for the Meta page (web/meta.html).
//
//   node build-meta-ranks.mjs ORT_DIR [games per pair = 20] [minutes = 60]
//
// ORT_DIR has node_modules/onnxruntime-node. Progress is kept in /tmp/meta-ranks-partial.json, so it can be stopped and run again.
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import path from 'node:path';
import {createTeamLogic} from './web/team-logic.js';
import {engineTeam, metaTeams} from './web/evolve-logic.js';
import {createArena} from './web/evolve-games.js';
import {loadModels, checkpoint} from './web/openvgc/practice.js';
const [dir, per = '20', minutes = '60'] = process.argv.slice(2), root = new URL('./web/', import.meta.url), keep = '/tmp/meta-ranks-partial.json';
const L = createTeamLogic(JSON.parse(fs.readFileSync(new URL('team-data.json', root)))), box = {window: {}}; vm.runInNewContext(fs.readFileSync(new URL('sample-teams.js', root), 'utf8'), box);
const meta = metaTeams(L, box.window.BATTLE_SAMPLE_TEAMS), teams = meta.map(t => engineTeam(L, t.sets)), n = teams.length;
const arena = createArena(await loadModels(createRequire(path.resolve(dir, 'x.js'))('onnxruntime-node')), {side: 64});
const key = meta.map(t => t.id).join(), old = fs.existsSync(keep) ? JSON.parse(fs.readFileSync(keep)) : null, state = old?.key === key ? old : {key, wins: teams.map(() => teams.map(() => 0)), games: teams.map(() => teams.map(() => 0)), round: 0};
const end = Date.now() + minutes * 6e4, pairs = []; for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) pairs.push([i, j]);
let played = 0; const t0 = Date.now(); state.at ??= 0; // pairs done in this round
while (state.round < +per / 2 && Date.now() < end) {
  const now = pairs.slice(state.at, state.at + 130), jobs = now.flatMap(([i, j]) => [0, 1].map(k => ({a: teams[i], b: teams[j], seed: ((state.round * 7919 + i * 131 + j) * 2 + k) >>> 0})));
  (await arena.play(jobs)).forEach((w, k) => { if (w === null) return; const [i, j] = now[k >> 1]; state.wins[i][j] += w; state.wins[j][i] += 1 - w; state.games[i][j]++; state.games[j][i]++; played++; });
  state.at += now.length; if (state.at >= pairs.length) { state.at = 0; state.round++; }
  fs.writeFileSync(keep, JSON.stringify(state)); console.log('round', state.round, state.at, 'games', played, Math.round(played / (Date.now() - t0) * 6e4) + '/min');
}
fs.writeFileSync(new URL('meta-ranks.json', root), JSON.stringify({v: 1, made: new Date().toISOString().slice(0, 10), bot: 'openVGCengine 0.3.1 ' + checkpoint.slice(0, 8), per: state.round * 2, teams: meta.map(t => t.id), weights: meta.map(t => t.weight), wins: state.wins.map(r => r.map(x => Math.round(x * 2) / 2)), games: state.games}) + '\n');
