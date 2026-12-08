// "What would you do?" ladder feed: real Reg M-D positions from the openVGC bots' vgc.bot games.
// Reads the bot checkout's ladder game records (read-only), picks positions from recent losses and close
// games, grades every option there with the Discharge v2 search (Node, offline), and writes
// web/ladder-puzzles.json for puzzle.html?set=ladder. The page shows the bot's actual choice after the
// player answers and plays the real turn that followed.
//
//   node build-ladder-puzzles.mjs C:\path\to\PokemonShowdownOfflineBot [--since 2026-12-06] [--count 60]
//        [--procs 6] [--candidates 240] [--out web/ladder-puzzles.json] [--work <dir>]
//   node build-ladder-puzzles.mjs C:\path\to\PokemonShowdownOfflineBot --regrade puzzle-feedback.json
//        (deeper search of the ladder items marked "My move is better": the player's play, the bot's, the search's)
//
// Priorities: endgames (at most 2 Pokemon left per side), turns where the bot Protected or failed to KO,
// and turns where the bot's choice and the search disagree. Each position keeps its record (run, file,
// decision index and the SHA-256 of the public log prefix) so feedback can be replayed from the bot checkout.
import fs from 'node:fs';
import path from 'node:path';
import {fork} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';

process.env.DISCHARGE_CHAMPIONS_ENGINE = 'regmd';
const SELF = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i < 0 ? d : args[i + 1]; };
const bot = path.resolve(args.find(a => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--')) || '');
const FORMAT = 'gen9championsvgc2026regmd';
const ROOT = path.join(bot, 'artifacts/champions/vgc-arena');
const PROTECTS = new Set(['protect', 'detect', 'spikyshield', 'kingsshield', 'banefulbunker', 'silktrap', 'burningbulwark', 'obstruct']);
const SEARCH = {seeds: [17, 101], timeMs: +opt('time-ms', 120000), maxExchanges: +opt('max-exchanges', 24000), mixWindow: 0, trace: true, exposeMatrix: true};
const INSPECT_ALL = +opt('inspect-all', 120);
const DEEP = {seeds: [17, 101, 211, 307], ownCandidates: 16, responses: 12, worlds: 4, timeMs: 240000, maxExchanges: 40000, mixWindow: 0, trace: true, exposeMatrix: true};
const sha = s => createHash('sha256').update(s).digest('hex');
const DRAWABLE = l => l.startsWith('|') && !/^\|(t:|init\||title\||c\||chat|raw|html|uhtml|inactive|inactiveoff|j\||l\||n\||request|debug|seed|timestamp)/.test(l);

// ---- position facts from the public log -------------------------------------------------
function faintedBy(lines) {
  const out = {p1: new Set(), p2: new Set()};
  for (const l of lines) { const m = /^\|faint\|(p[12])[ab]: (.+)$/.exec(l); if (m) out[m[1]].add(m[2]); }
  return out;
}
const opposite = side => side === 'p1' ? 'p2' : 'p1';
function turnLines(log, start) {
  let k = start;
  while (k < log.length && !log[k].startsWith('|turn|') && !log[k].startsWith('|win|') && log[k] !== '|tie') k++;
  return log.slice(start, Math.min(k + 1, log.length));
}
function hpPercent(condition) {
  const m = /^(\d+)\/(\d+)/.exec(condition || '');
  return m ? +m[1] / +m[2] : (/ fnt$|^0 fnt/.test(condition || '') ? 0 : 1);
}
// Did one of our attacks fail to KO: aimed at a foe that missed, hit Protect, or left it at <= 1/3 HP?
function failedKO(lines, side) {
  const foe = opposite(side), fainted = new Set(), low = new Map(), aimed = [];
  let blocked = false, missed = false;
  for (let i = 0; i < lines.length; i++) {
    const p = lines[i].split('|');
    if (p[1] === 'move' && p[2]?.startsWith(side) && p[4]?.startsWith(foe) && !lines[i].includes('[still]')) aimed.push(p[4].slice(0, 3));
    if (p[1] === '-activate' && p[2]?.startsWith(foe) && /Protect|Detect|Shield|Bunker|Silk Trap|Bulwark|Obstruct/.test(p[3] || '')) blocked = true;
    if (p[1] === '-miss' && p[2]?.startsWith(side)) missed = true;
    if (p[1] === 'faint' && p[2]?.startsWith(foe)) fainted.add(p[2].slice(0, 3));
    if (p[1] === '-damage' && p[2]?.startsWith(foe)) low.set(p[2].slice(0, 3), hpPercent(p[3]));
  }
  if (!aimed.length) return false;
  return blocked || missed || aimed.some(slot => !fainted.has(slot) && low.has(slot) && low.get(slot) <= 1 / 3);
}

// ---- stage 1: candidates ----------------------------------------------------------------
function collect(since) {
  const runs = fs.readdirSync(ROOT).filter(d => {
    const m = /^ladder4-discharge-v2[a-z]?-(\d{4}-\d{2}-\d{2})\d{4}$/.exec(d);
    return m && m[1] >= since;
  });
  const games = [];
  for (const run of runs) {
    const dir = path.join(ROOT, run);
    for (const file of fs.readdirSync(dir).filter(f => /^game-battle-gen9championsvgc2026regmd[a-z]*-\d+\.json$/.test(f))) {
      let g;
      try { g = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).game; } catch { continue; }
      if (!g?.ended || !g.ladder?.startsWith(FORMAT) || !g.winner || !Array.isArray(g.publicLog)) continue;
      const turns = g.decisions.filter(d => d.phase === 'turn');
      if (!turns.length || turns.some(d => d.source !== 'openvgc')) continue;
      const side = turns[0].side, end = faintedBy(g.publicLog);
      const lost = g.winner !== g.botName, ownLeft = 4 - end[side].size, foeLeft = 4 - end[opposite(side)].size;
      const close = !lost && ownLeft <= 1;
      if (!lost && !close) continue;
      games.push({run, file, g, side, result: lost ? (foeLeft <= 1 ? 'close loss' : 'loss') : 'close win'});
    }
  }
  const out = [];
  for (const {run, file, g, side, result} of games) {
    g.decisions.forEach((d, decision) => {
      if (d.phase !== 'turn' || d.rejected || !d.ownRequest?.active?.length || d.ownRequest.forceSwitch || d.turn < 1) return;
      const prefix = g.publicLog.slice(0, d.publicPrefixLength);
      if (sha(prefix.join('\n')) !== d.publicPrefixSha256 && d.publicPrefixSha256) return;
      const f = faintedBy(prefix), own = 4 - f[side].size, foe = 4 - f[opposite(side)].size;
      const parts = d.command.split(', '), protect = parts.some((part, slot) => {
        const m = /^move (\d+)/.exec(part); const id = m && d.ownRequest.active[slot]?.moves?.[m[1] - 1]?.id;
        return id && PROTECTS.has(id);
      });
      const tags = [];
      if (own <= 2 && foe <= 2) tags.push('endgame');
      if (protect) tags.push('protect');
      if (failedKO(turnLines(g.publicLog, d.publicPrefixLength), side)) tags.push('no-ko');
      const prior = (tags.includes('endgame') ? 3 : 0) + (protect ? 1 : 0) + (tags.includes('no-ko') ? 1 : 0) + (result === 'close win' ? 0 : 1);
      out.push({key: `${g.room}#${decision}`, run, file, decision, room: g.room, ladder: g.ladder, botName: g.botName,
        opponent: g.players[opposite(side)], side, turn: d.turn, result, tags, prior, endedAt: g.endedAt, alive: {own, foe}});
    });
  }
  return out;
}

// ---- stage 2: search worker -------------------------------------------------------------
async function worker() {
  const imp = p => import(pathToFileURL(path.join(bot, p)).href);
  const [{loadChampionsEngine}, {createNeuralTracker, observeNeuralTracker}, {enumerateChampionsActions}, {chooseArenaRollout}, {ARENA_PROFILES}, {seededChampionsRandom}] = await Promise.all([
    imp('scripts/lib/champions-reconstruction.mjs'), imp('src/ai/champions-neural.mjs'), imp('src/ai/champions-actions.mjs'),
    imp('scripts/lib/vgc-arena-rollout.mjs'), imp('scripts/lib/vgc-arena-agent.mjs'), imp('src/ai/champions-search.mjs')]);
  const engine = await loadChampionsEngine(), dex = engine.dex, Teams = engine.simulator.Teams;
  const base = ARENA_PROFILES['discharge-v2'].settings;
  process.on('message', job => {
    if (job === 'exit') process.exit(0);
    try {
      const g = JSON.parse(fs.readFileSync(path.join(ROOT, job.run, job.file), 'utf8')).game, d = g.decisions[job.decision];
      const prefix = g.publicLog.slice(0, d.publicPrefixLength), tracker = createNeuralTracker(d.side, dex, Teams);
      for (const l of prefix) observeNeuralTracker(tracker, l);
      const request = d.ownRequest, legal = enumerateChampionsActions(request), O = opposite(d.side), st = tracker.state;
      const played = legal.find(j => j.command === d.command)?.command;
      if (!played) throw Error('played command is not in the legal list');
      const inspect = job.inspect ? [...new Set([played, ...job.inspect])].filter(c => legal.some(j => j.command === c))
        : legal.length <= INSPECT_ALL ? legal.map(j => j.command) : [played];
      const started = performance.now();
      const x = chooseArenaRollout(tracker, request, {random: seededChampionsRandom(7), settings: {...base, ...(job.inspect ? DEEP : SEARCH), inspectRows: inspect}});
      const values = new Map();
      x.policy.forEach((p, i) => { const v = x.diagnostics.rowValues?.[i]; if (Number.isFinite(v)) values.set(p.command, v); });
      const activeOwn = request.side.pokemon.filter(p => p.active).map(p => p.details.split(',')[0]);
      const foeName = i => st.active[O]?.[i]?.species || 'the foe';
      const label = cmd => {
        const j = legal.find(y => y.command === cmd);
        if (!j) return cmd;
        return j.actions.map(a => {
          const who = activeOwn[a.slot] || '?';
          if (a.type === 'pass') return null;
          if (a.type === 'switch') return `${who} switches to ${request.side.pokemon[a.choice - 1].details.split(',')[0]}`;
          const m = dex.moves.get(a.move.id).name;
          const t = a.target > 0 ? ` → ${foeName(a.target - 1)}` : a.target < 0 ? (-a.target - 1 === a.slot ? '' : ` → ally ${activeOwn[-a.target - 1]}`) : '';
          return `${who}${a.mega ? ' (Mega)' : ''}: ${m}${t}`;
        }).filter(Boolean).join(' · ');
      };
      const rows = [...values].map(([command, value]) => ({command, label: label(command), value: +value.toFixed(3)})).sort((a, b) => b.value - a.value);
      process.send({key: job.key, ms: Math.round(performance.now() - started), legal: legal.map(j => ({command: j.command, label: label(j.command)})),
        rows, chosen: x.chosen.command, played: {command: played, label: label(played), value: values.has(played) ? +values.get(played).toFixed(3) : null},
        log: prefix.filter(DRAWABLE), next: turnLines(g.publicLog, d.publicPrefixLength).filter(DRAWABLE), request,
        prefixSha256: d.publicPrefixSha256 || sha(prefix.join('\n')), prefixLength: d.publicPrefixLength,
        openvgcValue: d.diagnostics?.openvgc?.value ?? null, inspected: inspect.length});
    } catch (error) {
      process.send({key: job.key, error: String(error?.message || error).slice(0, 300)});
    }
  });
  process.send({ready: true});
}

function pool(jobs, procs, onResult) {
  return new Promise(resolve => {
    let live = Math.min(procs, jobs.length);
    if (!live) return resolve();
    for (let i = 0; i < live; i++) {
      const child = fork(SELF, [bot, '--worker'], {stdio: ['ignore', 'inherit', 'inherit', 'ipc'], cwd: bot, env: {...process.env, DISCHARGE_CHAMPIONS_ENGINE: 'regmd'}});
      const next = () => { if (jobs.length) child.send(jobs.shift()); else { child.send('exit'); if (--live === 0) resolve(); } };
      child.on('message', m => { if (!m.ready) onResult(m); next(); });
      child.on('exit', code => { if (code) console.error('[ladder-puzzles] worker exited ' + code); });
    }
  });
}

// ---- regrade exported feedback ----------------------------------------------------------
async function regrade(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.kind !== 'puzzle-feedback' || !Array.isArray(data.items)) throw Error('Expected a puzzle feedback export');
  const items = data.items.map((item, index) => ({item, index})).filter(({item}) => item.source === 'ladder' && item.verdict === 'mine');
  const results = [];
  await pool(items.map(({item, index}) => ({key: String(index), run: item.record.run, file: item.record.file, decision: item.record.decision,
    inspect: [item.you.command, item.search?.command].filter(Boolean)})), +opt('procs', 4), m => {
    const {item, index} = items.find(x => String(x.index) === m.key);
    if (m.error) { results.push({index, room: item.room, turn: item.turn, status: 'unreplayable', reason: m.error}); return; }
    const value = c => m.rows.find(r => r.command === c)?.value ?? null, best = m.rows[0];
    const you = value(item.you.command), bot = value(item.played.command);
    const status = you != null && you >= best.value - .01 ? 'player-play-is-best' : you != null && bot != null && you > bot ? 'beats-bot-not-search' : 'still-disagrees';
    results.push({index, room: item.room, turn: item.turn, side: item.side, status, player: {...item.you, value: you}, bot: {...item.played, value: bot}, search: best, comment: item.comment});
  });
  console.log(JSON.stringify({markedDisagreements: items.length, settings: DEEP, results: results.sort((a, b) => a.index - b.index)}, null, 2));
}

// ---- driver -----------------------------------------------------------------------------
async function driver() {
  if (!fs.existsSync(ROOT)) throw Error('Usage: node build-ladder-puzzles.mjs C:\\path\\to\\PokemonShowdownOfflineBot');
  const since = opt('since', '2026-12-06'), count = +opt('count', 60), procs = +opt('procs', 6), limit = +opt('candidates', 240);
  const work = path.resolve(opt('work', path.join(bot, 'artifacts/puzzles/ladder-work')));
  const out = path.resolve(opt('out', path.join(path.dirname(SELF), 'web/ladder-puzzles.json')));
  fs.mkdirSync(work, {recursive: true});
  const all = collect(since);
  // Most informative first, newest first among equals; at most 3 candidates per game before the search.
  const perGame = new Map();
  const candidates = all.sort((a, b) => b.prior - a.prior || (b.endedAt || '').localeCompare(a.endedAt || ''))
    .filter(c => { const n = perGame.get(c.room) || 0; perGame.set(c.room, n + 1); return n < 3; }).slice(0, limit);
  console.error(`[ladder-puzzles] ${all.length} decisions in ${new Set(all.map(c => c.room)).size} losses/close games; searching ${candidates.length}`);
  const cache = path.join(work, 'search.jsonl');
  const done = new Map(fs.existsSync(cache) ? fs.readFileSync(cache, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).map(x => [x.key, x]) : []);
  let k = 0;
  await pool(candidates.filter(c => !done.has(c.key)).map(c => ({key: c.key, run: c.run, file: c.file, decision: c.decision})), procs, m => {
    fs.appendFileSync(cache, JSON.stringify(m) + '\n'); done.set(m.key, m);
    if (++k % 10 === 0) console.error(`[ladder-puzzles] searched ${k}`);
  });
  const picked = [], gameCount = new Map();
  const scored = candidates.map(c => ({c, s: done.get(c.key)})).filter(({s}) => s && !s.error && s.rows.length >= 2).map(({c, s}) => {
    const best = s.rows[0], spread = best.value - s.rows.at(-1).value;
    const gap = s.played.value == null ? null : best.value - s.played.value;
    const tags = [...c.tags];
    if (best.command !== s.played.command && (gap == null || gap >= .05)) tags.push('disagree');
    const score = c.prior + (tags.includes('disagree') ? 2 + Math.min(3, (gap ?? .1) * 10) : 0);
    return {c, s, tags, score, spread};
  }).filter(x => x.spread >= .05 && Math.abs(x.s.rows[0].value) < .97);
  for (const x of scored.sort((a, b) => b.score - a.score)) {
    const n = gameCount.get(x.c.room) || 0;
    if (n >= 2) continue;
    gameCount.set(x.c.room, n + 1);
    picked.push(x);
    if (picked.length >= count) break;
  }
  const puzzles = picked.map(({c, s, tags}, i) => ({
    id: `ladder-md-${String(i + 1).padStart(3, '0')}`, room: c.room, ladder: c.ladder, turn: c.turn, side: c.side,
    bot: c.botName, opponent: c.opponent, result: c.result, tags, alive: c.alive,
    log: s.log.filter(DRAWABLE), request: s.request, legal: s.legal, next: s.next.filter(DRAWABLE),
    played: s.played, search: {best: s.rows[0], rows: s.rows, inspected: s.inspected, legal: s.legal.length},
    record: {run: c.run, file: c.file, decision: c.decision, prefixLength: s.prefixLength, prefixSha256: s.prefixSha256},
  }));
  const data = {schema: 'ladder-puzzles-v1', format: FORMAT, generated: new Date().toISOString(), since,
    source: 'vgc.bot ladder games of the openVGC bots (Discharge v2, v2a, v2b, v2c), losses and close games',
    search: {profile: 'discharge-v2', ...SEARCH, inspectAllUpTo: INSPECT_ALL, scale: 'value -1..1; score = 50 x (value + 1)'},
    count: puzzles.length, puzzles};
  fs.writeFileSync(out, JSON.stringify(data));
  const tally = t => puzzles.filter(p => p.tags.includes(t)).length;
  console.error(`[ladder-puzzles] wrote ${puzzles.length} positions to ${out} (endgame ${tally('endgame')}, protect ${tally('protect')}, no-ko ${tally('no-ko')}, disagree ${tally('disagree')}; ${(fs.statSync(out).size / 1024).toFixed(0)} KB)`);
}

if (args.includes('--worker')) await worker();
else if (opt('regrade')) { await regrade(path.resolve(opt('regrade'))); process.exit(0); }
else { await driver(); process.exit(0); }
