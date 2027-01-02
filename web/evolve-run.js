// The Evolve search, one generation at a time. The bot's quick guess picks the challengers, practice games decide.
// `helpers` answer check / guess / play (evolve.worker.js in the page, plain functions in the tests).
import {engineTeam, proposals, schedule, margin} from './evolve-logic.js';
import {randomFrom} from './evolve-games.js';

export const CHALLENGERS = 4, PATIENCE = 3;              // stop after this many generations in a row without a change
// Games per team in one generation. "best" starts quick, and each time it runs dry it looks again with more games, which
// find smaller gains. In simulated runs that gained about 19 points of win rate, where 60 games throughout gained 11.
export const STAGES = {best: [[60, 2], [120, 2], [240, PATIENCE]], quick: [[60, 2]]};
const LOOKS = [[2, 16], [7, 12], [14, 12]];             // opponents guessed so far, changes kept
const GAMES = 8;                                         // games per message, so results come in often
// What one-step changes are usually worth: a bit worse than the team, give or take five points. It tempers lucky streaks.
const USUAL = -0.02, SPREAD = 0.05;

/** Every job goes to whichever helper is free. */
export function pool(helpers) {
  const free = [...helpers], queue = [];
  const next = () => { while (free.length && queue.length) { const h = free.pop(), {kind, msg, resolve, reject} = queue.shift(); h(kind, msg).then(resolve, reject).finally(() => { free.push(h); next(); }); } };
  return {size: helpers.length, ask: (kind, msg) => new Promise((resolve, reject) => { queue.push({kind, msg, resolve, reject}); next(); })};
}

/** The gain to expect from `s` = {n, sum, squares} (game-by-game differences), pulled towards what changes usually do. */
export function likely({n, sum, squares}) {
  if (!n) return USUAL; const mean = sum / n, noise = Math.max(0.1, squares / n - mean * mean) / n;
  return (USUAL * noise + mean * SPREAD ** 2) / (noise + SPREAD ** 2);
}

/** Plays `games` against the field with every team on the same opponents and seeds. Calls back after each batch; `teams()` may shrink. */
async function paired({ask, size, foes, plan, seeds, teams, tag, stopped, onBatch}) {
  let at = 0, failed = 0, done = 0;
  const lane = async () => {
    while (at < plan.length && !stopped()) {
      const open = teams(), mine = []; while (mine.length < GAMES && at < plan.length) mine.push(at++);
      const used = [...new Set(mine.map(g => plan[g]))];
      const results = await Promise.all(open.map(t => ask('play', {tag: tag(t), foes: used, teams: [t.team, ...used.map(i => foes[i])], jobs: mine.map(g => [0, used.indexOf(plan[g]) + 1, seeds[g]])})));
      mine.forEach((g, k) => { const row = results.map(r => r[k]); if (row.includes(null)) { failed++; return; } done++; open.forEach((t, j) => { t.wins += row[j]; t.games++; if (j) { const d = row[j] - row[0]; t.s.n++; t.s.sum += d; t.s.squares += d * d; } else t.foes?.[plan[g]] && (t.foes[plan[g]][0] += row[0], t.foes[plan[g]][1]++); }); });
      if (failed > 40 && failed > done) throw Error('The practice games keep failing.');
      onBatch(done);
    }
  };
  await Promise.all(Array.from({length: size}, lane));
}
const fresh = () => ({wins: 0, games: 0, s: {n: 0, sum: 0, squares: 0}});

/**
 * Evolves `sets` until stopped, `generations` are done, or nothing it tries beats the team any more.
 * `stages` is a list of [games per team, generations in a row without a change before it moves on].
 * onUpdate gets the live state; `gens` holds plain data that can be saved and passed back in as `from` to carry on.
 * A generation: {n, sets, wins, games, foes, guess, tried: [{text, kind, slot, sets, wins, games, gain, out}], kept: index in tried or -1}.
 * `sets` is the team the generation started with, and its wins are from games played after it was picked, so they aren't flattered by the picking.
 */
export async function evolve({L, sets, meta, helpers, seed = 1, options = () => ({}), games = 120, stages = [[games, PATIENCE]], generations = 10, from = null, onUpdate = () => {}, stopped = () => false}) {
  const {size, ask} = pool(helpers), rng = randomFrom(seed), foes = meta.map(t => engineTeam(L, t.sets)), order = meta.map((_, i) => i).sort((a, b) => meta[b].weight - meta[a].weight);
  const gens = from ? from.slice() : [], state = {phase: 'guess', gens, now: null, done: 0, total: 0, leading: [], stage: 0, stages: stages.length}, tell = () => onUpdate(state);
  let team = sets, line = null, tested = new Set(gens.flatMap(g => [g.sets, ...g.tried.map(t => t.sets)]).map(s => JSON.stringify(s))), idle = 0;
  const end = why => { state.phase = why; state.now = null; tell(); return state; };
  const problem = await ask('check', {teams: [engineTeam(L, team)]}); if (problem) throw Error(problem);

  // On to more games. What was tried against this team and wasn't clearly worse gets another chance.
  const harder = () => {
    if (state.stage + 1 >= stages.length) return false; state.stage++; idle = 0; line = null;
    for (const g of gens) if (JSON.stringify(g.sets) === JSON.stringify(team)) for (const t of g.tried) if (t.gain > -0.02) tested.delete(JSON.stringify(t.sets));
    return true;
  };
  for (let left = generations; left > 0; left--) {
    games = stages[state.stage][0];
    const me = {team: engineTeam(L, team), foes: meta.map(() => [0, 0]), ...fresh()}, now = state.now = {n: gens.length + 1, sets: team, me, rows: [], guess: null, ideas: 0};
    // 1. The bot's guess from team preview, on more opponents for fewer changes. Kept between generations while the team stays the same.
    if (!line) {
      Object.assign(state, {phase: 'guess', done: 0, total: 0, leading: []}); tell();
      const all = proposals(L, team, options(team)).filter(c => !tested.has(JSON.stringify(c.sets))).map(change => ({change, team: engineTeam(L, change.sets), sum: 0, seen: 0}));
      let list = (await Promise.all(all.map(async c => await ask('check', {teams: [c.team]}) ? null : c))).filter(Boolean); now.ideas = list.length;
      let kept = list.length, a = 0; for (const [n, keep] of LOOKS) { const to = Math.min(n, foes.length); state.total += kept * (to - a); kept = Math.min(kept, keep); a = to; } a = 0;
      for (const [n, keep] of LOOKS) {
        const see = order.slice(a, n); a = Math.min(n, foes.length);
        if (see.length) await Promise.all(list.map(async c => {
          if (stopped()) return;
          for (const x of await ask('guess', {teams: [c.team, ...see.map(i => foes[i])], jobs: see.map((_, k) => [0, k + 1])})) { c.sum += x; c.seen++; } state.done += see.length;
          state.leading = list.filter(c => c.seen).sort((x, y) => y.sum / y.seen - x.sum / x.seen).slice(0, 4).map(c => ({change: c.change, guess: c.sum / c.seen})); tell();
        }));
        if (stopped()) return end('stopped');
        list = list.sort((x, y) => y.sum / y.seen - x.sum / x.seen).slice(0, keep);
      }
      line = list;
    }
    const at = line.splice(0, CHALLENGERS); if (!at.length) { if (!harder()) return end(gens.length ? 'settled' : 'done'); left++; continue; }
    const g = await ask('guess', {teams: [me.team, ...foes], jobs: foes.map((_, k) => [0, k + 1])}); now.guess = g;

    // 2. Practice games. Halfway, the two weakest challengers drop out and the rest get the games.
    const rows = now.rows = at.map(c => ({...c, ...fresh(), out: false}));
    Object.assign(state, {phase: 'play', done: 0, total: games}); tell();
    const plan = schedule(meta, games, rng), seeds = plan.map(() => Math.floor(rng() * 2 ** 31)); let halved = false;
    await paired({ask, size, foes, plan, seeds, stopped, tag: t => rows.indexOf(t), teams: () => [me, ...rows.filter(r => !r.out)], onBatch: done => {
      if (!halved && done >= games / 2) { halved = true; rows.filter(r => !r.out).sort((a, b) => likely(a.s) - likely(b.s)).slice(0, Math.max(0, rows.length - 2)).forEach(r => { r.out = true; }); }
      state.done = done; tell();
    }});
    if (stopped()) return end('stopped');

    // 3. The best challenger takes over if it is likely to be better, not only if it had the luckier games.
    const open = rows.map((r, i) => ({i, gain: likely(r.s), out: r.out})).filter(r => !r.out).sort((a, b) => b.gain - a.gain)[0], kept = open && open.gain > 0 ? open.i : -1;
    gens.push({n: now.n, sets: team, wins: me.wins, games: me.games, foes: me.foes, guess: g.map(x => Math.round(x * 1000) / 1000), ideas: now.ideas, kept,
      tried: rows.map(r => ({text: r.change.text, kind: r.change.kind, slot: r.change.slot, sets: r.change.sets, wins: r.wins, games: r.games, gain: likely(r.s), diff: r.s.n ? r.s.sum / r.s.n : 0, out: r.out}))});
    for (const r of rows) tested.add(JSON.stringify(r.change.sets));
    if (kept >= 0) { team = rows[kept].change.sets; line = null; idle = 0; } else if (++idle >= stages[state.stage][1] && !harder()) return end('settled');
  }
  return end('done');
}

// ---- the five-minute version ----
// The bot's estimate from team preview, averaged over every opponent, follows real results closely (see the README), and a
// change can be scored on the few ways to bring four that matter. So every idea is scored that way, and the practice games
// are saved for checking the final team.
export const SPRINT = {search: 190e3, all: 290e3, games: 400, least: 0.003};
const SIEVE = [[6, 14], [16, 6], [Infinity, 3]]; // opponents seen so far, changes kept
/** Evolves for `ms`, or until no change helps. Same shape as evolve(); a generation has `est` and each tried change `est` and `gain`. */
export async function sprint({L, sets, meta, helpers, options = () => ({}), ms = SPRINT.search, from = null, onUpdate = () => {}, stopped = () => false, now: time = () => performance.now()}) {
  const {size, ask} = pool(helpers), foes = meta.map(t => engineTeam(L, t.sets)), order = meta.map((_, i) => i).sort((a, b) => meta[b].weight - meta[a].weight), mean = a => a.reduce((s, x) => s + x, 0) / a.length, until = time() + ms;
  const gens = from ? from.slice() : [], state = {phase: 'score', gens, now: null, done: 0, total: 0, leading: []}, tell = () => onUpdate(state), dull = new Map(), id = c => c.slot + JSON.stringify(c.sets[c.slot]);
  const end = why => { state.phase = why; state.now = null; tell(); return state; };
  let wide = false, team = sets, seen = null, been = new Set(gens.map(g => JSON.stringify(g.sets)));
  const problem = await ask('check', {teams: [engineTeam(L, team)]}); if (problem) throw Error(problem);
  const scout = async t => { const parts = Array.from({length: size}, (_, k) => order.filter((_, i) => i % size === k)), out = []; await Promise.all(parts.map(async p => { (await ask('scout', {teams: [t, ...p.map(i => foes[i])]})).forEach((x, k) => { out[p[k]] = x; }); })); return out; };
  for (;;) {
    const mine = engineTeam(L, team), now = state.now = {n: gens.length + 1, sets: team, est: null, me: {wins: 0, games: 0}, rows: [], ideas: 0}; Object.assign(state, {done: 0, total: 1, leading: []}); tell();
    seen ||= await scout(mine); if (stopped()) return end('stopped'); const est = now.est = mean(seen.map(s => s.win)); been.add(JSON.stringify(team));
    // Ideas that looked poor in the last two generations sit out.
    const fresh = proposals(L, team, options(team, wide)).filter(c => !been.has(JSON.stringify(c.sets)) && !(dull.get(id(c)) > now.n - 2));
    let list = (await Promise.all(fresh.map(async change => { const t = engineTeam(L, change.sets); return await ask('check', {teams: [t]}) ? null : {change, team: t, sum: 0, n: 0, base: 0}; }))).filter(Boolean); now.ideas = list.length;
    let a = 0, kept = list.length; state.total = 0; for (const [n, keep] of SIEVE) { const to = Math.min(n, foes.length); state.total += kept * (to - a); kept = Math.min(kept, keep); a = to; } a = 0;
    for (const [n, keep] of SIEVE) {
      const see = order.slice(a, n); a = Math.min(n, foes.length); if (!see.length) continue;
      await Promise.all(list.map(async c => {
        if (stopped() || time() > until) return; const r = await ask('quick', {teams: [c.team, ...see.map(i => foes[i])], jobs: see.map(i => seen[i])}); r.forEach((x, k) => { c.sum += x; c.base += seen[see[k]].quick; c.n++; }); state.done += see.length;
        state.leading = list.filter(x => x.n).sort((x, y) => gain(y) - gain(x)).slice(0, 5).map(x => ({change: x.change, gain: gain(x), n: x.n})); tell();
      }));
      if (stopped()) return end('stopped'); if (time() > until && a < foes.length) return end('time');
      list = list.filter(c => c.n).sort((x, y) => gain(y) - gain(x)); if (a < foes.length) for (const c of list.slice(Math.ceil(list.length / 2))) dull.set(id(c.change), now.n); list = list.slice(0, keep);
    }
    // The favourite gets the full estimate before it takes over. If that disagrees, the next one is asked.
    let took = -1, next = null, tried = list.map(c => ({text: c.change.text, kind: c.change.kind, slot: c.change.slot, sets: c.change.sets, wins: 0, games: 0, gain: gain(c), diff: gain(c), est: est + gain(c), out: false}));
    for (let i = 0; i < list.length && took < 0; i++) {
      if (tried[i].gain < SPRINT.least / 2) break; const s = await scout(list[i].team); if (stopped()) return end('stopped');
      const e = mean(s.map(x => x.win)); Object.assign(tried[i], {est: e, gain: e - est, diff: e - est}); if (e - est >= SPRINT.least) { took = i; next = s; }
    }
    gens.push({n: now.n, sets: team, wins: 0, games: 0, est, foes: meta.map(() => [0, 0]), guess: seen.map(s => Math.round(s.win * 1000) / 1000), ideas: now.ideas, kept: took, tried});
    // Nothing helps: look once more at everything, rarer Pokemon included, before calling it the best.
    if (took < 0) { if (wide) return end('settled'); wide = true; dull.clear(); continue; }
    wide = false; team = tried[took].sets; seen = next; if (time() > until) return end('time');
  }
}
const gain = c => c.n ? (c.sum - c.base) / c.n : -1;

/** What a generation that was cut short had found: {n, sets, wins, games, rows, leading}, or null. Plain data. */
export function partial(state) {
  const now = state?.now; if (!now || now.est !== undefined) return null; const plain = c => ({text: c.text, kind: c.kind, slot: c.slot, sets: c.sets});
  const rows = now.rows.filter(r => r.games).map(r => ({...plain(r.change), wins: r.wins, games: r.games, gain: likely(r.s), out: r.out})).sort((a, b) => a.out - b.out || b.gain - a.gain);
  const leading = rows.length ? [] : now.rows.length ? now.rows.map(r => ({...plain(r.change), guess: r.seen ? r.sum / r.seen : null})) : (state.leading || []).map(x => ({...plain(x.change), guess: x.guess}));
  return rows.length || leading.length ? {n: now.n, sets: now.sets, wins: now.me.wins, games: now.me.games, rows, leading} : null;
}

/** The team a saved run ended with. */
export const latest = gens => { const g = gens.at(-1); return !g ? null : g.kept >= 0 ? g.tried[g.kept].sets : g.sets; };

/**
 * The win-rate line: one point per generation, 0 is the team you started with. A team's games are the ones it played after it was
 * picked, pooled over the generations it survived, and from the final check. `wins`/`games` are 0 until it has played.
 * A point: {n, sets, wins, games, kept (the change that made it, or null), same (nothing changed in this generation)}.
 */
export function timeline(gens, check = null, now = null) {
  if (!gens.length && !now) return [];
  const points = [{n: 0, sets: gens[0]?.sets ?? now.sets, kept: null, same: false, est: gens[0]?.est ?? now?.est}]; gens.forEach((g, i) => points.push({n: i + 1, est: gens[i + 1]?.est ?? (g.kept >= 0 ? g.tried[g.kept].est : g.est), sets: g.kept >= 0 ? g.tried[g.kept].sets : g.sets, kept: g.kept >= 0 ? g.tried[g.kept] : null, same: g.kept < 0}));
  const tally = new Map(), add = (sets, w, n) => { const k = JSON.stringify(sets), t = tally.get(k) || [0, 0]; t[0] += w; t[1] += n; tally.set(k, t); };
  for (const g of gens) add(g.sets, g.wins, g.games); if (now?.me) add(now.sets, now.me.wins, now.me.games);
  if (check) { add(points[0].sets, ...check.first); add(check.sets ?? points.at(-1).sets, ...check.last); }
  return points.map(p => { const [wins, games] = tally.get(JSON.stringify(p.sets)) || [0, 0]; return {...p, wins, games}; });
}
/** The match-ups of one generation's team, worst first: real games, with the estimate from team preview counting like four. */
export const matchups = g => g.foes.map(([w, n], i) => ({i, wins: w, games: n, rate: (w + 4 * (g.guess?.[i] ?? 0.5)) / (n + 4)})).sort((a, b) => a.rate - b.rate);

/** The final check: the first and the last team on the same fresh opponents and seeds. Resolves to {first, last, mean, half}. */
export async function compare({L, first, last, meta, helpers, seed = 1, games = 200, onUpdate = () => {}, stopped = () => false}) {
  const {size, ask} = pool(helpers), rng = randomFrom(seed), plan = schedule(meta, games, rng), seeds = plan.map(() => Math.floor(rng() * 2 ** 31));
  const a = {team: engineTeam(L, first), ...fresh()}, b = {team: engineTeam(L, last), ...fresh()};
  const out = () => ({first: [a.wins, a.games], last: [b.wins, b.games], ...margin(b.s, 0.05, games), total: games});
  await paired({ask, size, foes: meta.map(t => engineTeam(L, t.sets)), plan, seeds, stopped, tag: t => t === a ? -1 : 0, teams: () => [a, b], onBatch: () => onUpdate(out())});
  return out();
}
