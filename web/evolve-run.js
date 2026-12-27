// The Evolve search: the bot's quick guess narrows many small changes down to a few, then practice games decide.
// `helpers` answer check / guess / play (evolve.worker.js in the page, plain functions in the tests).
import {engineTeam, proposals, schedule, margin} from './evolve-logic.js';
import {randomFrom} from './evolve-games.js';

export const FINALISTS = 5, WRONG = 0.05;
const LOOKS = [[4, 24], [12, 10], [24, FINALISTS]]; // opponents guessed so far, changes kept
const GAMES = 8;                                      // games per message, so results come in often
const CUTS = [120, 240, 360];                         // after this many games the weakest undecided change is set aside, down to two

/** Every job goes to whichever helper is free. */
export function pool(helpers) {
  const free = [...helpers], queue = [];
  const next = () => { while (free.length && queue.length) { const h = free.pop(), {kind, msg, resolve, reject} = queue.shift(); h(kind, msg).then(resolve, reject).finally(() => { free.push(h); next(); }); } };
  return {size: helpers.length, ask: (kind, msg) => new Promise((resolve, reject) => { queue.push({kind, msg, resolve, reject}); next(); })};
}

/**
 * Runs until stopped, until every finalist is decided, or until maxGames games per team.
 * onUpdate gets {phase, done, total, base, rows}; a row is {change, wins, games, diff, half, verdict}.
 * verdict: 'better' | 'worse' | 'aside' | '' (not sure yet). Setting one aside can't make a wrong 'better' likelier.
 */
export async function evolve({L, sets, meta, helpers, seed = 1, options = {}, maxGames = 1200, onUpdate = () => {}, stopped = () => false}) {
  const {size, ask} = pool(helpers), rng = randomFrom(seed), foes = meta.map(t => engineTeam(L, t.sets)), me = engineTeam(L, sets);
  const problem = await ask('check', {teams: [me]}); if (problem) throw Error(problem);
  const state = {phase: 'guess', done: 0, total: 0, tried: 0, base: {wins: 0, games: 0}, rows: [], foes: meta.map(() => [0, 0])}, tell = () => onUpdate(state);

  // 1. The bot's guess: what it expects from team preview alone, on more and more opponents for fewer and fewer changes.
  let list = proposals(L, sets, options).map(change => ({change, team: engineTeam(L, change.sets), sum: 0, seen: 0}));
  list = (await Promise.all(list.map(async c => await ask('check', {teams: [c.team]}) ? null : c))).filter(Boolean);
  state.tried = list.length; if (!list.length) return Object.assign(state, {phase: 'done'});
  const order = foes.map((_, i) => i).sort((a, b) => meta[b].weight - meta[a].weight), looks = LOOKS.map(([n, keep]) => [Math.min(n, foes.length), keep]);
  let kept = list.length, from = 0; for (const [n, keep] of looks) { state.total += kept * (n - from); kept = Math.min(kept, keep); from = n; } from = 0;
  tell();
  for (const [n, keep] of looks) {
    const see = order.slice(from, n); from = n;
    if (see.length) await Promise.all(list.map(async c => {
      if (stopped()) return;
      const out = await ask('guess', {teams: [c.team, ...see.map(i => foes[i])], jobs: see.map((_, k) => [0, k + 1])});
      for (const x of out) { c.sum += x; c.seen++; } state.done += out.length; tell();
    }));
    if (stopped()) return Object.assign(state, {phase: 'stopped'});
    list = list.sort((a, b) => b.sum / b.seen - a.sum / a.seen).slice(0, keep);
  }

  // 2. Practice games: your team and each finalist meet the same opponents with the same seeds, and only these games count.
  const alpha = WRONG / FINALISTS;
  state.rows = list.map(c => ({change: c.change, wins: 0, games: 0, diff: 0, half: 1, verdict: '', team: c.team, s: {n: 0, sum: 0, squares: 0}}));
  Object.assign(state, {phase: 'play', done: 0, total: maxGames}); tell();
  const plan = schedule(meta, maxGames, rng), seeds = plan.map(() => Math.floor(rng() * 2 ** 31));
  let at = 0, failed = 0, cut = 0;
  const lane = async () => {
    while (at < maxGames && !stopped()) {
      const open = state.rows.filter(r => !r.verdict); if (!open.length) break;
      const mine = []; while (mine.length < GAMES && at < maxGames) mine.push(at++);
      const used = [...new Set(mine.map(g => plan[g]))];
      const results = await Promise.all([me, ...open.map(r => r.team)].map(t => ask('play', {teams: [t, ...used.map(i => foes[i])], jobs: mine.map(g => [0, used.indexOf(plan[g]) + 1, seeds[g]])})));
      mine.forEach((g, k) => {
        const b = results[0][k]; if (b === null) { failed++; return; }
        state.base.wins += b; state.base.games++; state.foes[plan[g]][0] += b; state.foes[plan[g]][1]++;
        open.forEach((r, j) => { const x = results[j + 1][k]; if (x === null) { failed++; return; } r.wins += x; r.games++; const d = x - b; r.s.n++; r.s.sum += d; r.s.squares += d * d; });
      });
      if (failed > 40 && failed > state.base.games) throw Error('The practice games keep failing.');
      for (const r of open) { const {mean, half} = margin(r.s, alpha); r.diff = mean; r.half = half; if (!r.verdict) r.verdict = mean - half > 0 ? 'better' : mean + half < 0 ? 'worse' : ''; }
      const left = state.rows.filter(r => !r.verdict);
      if (state.base.games >= CUTS[cut]) { cut++; if (left.length > 2) left.sort((a, b) => a.diff - b.diff)[0].verdict = 'aside'; }
      state.done = state.base.games; tell();
    }
  };
  await Promise.all(Array.from({length: size}, lane));
  state.phase = stopped() ? 'stopped' : 'done'; tell(); return state;
}
