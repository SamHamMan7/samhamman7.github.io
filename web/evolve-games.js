// Practice games for the team builder's Evolve tab: the site's openVGCengine build and policy (web/openvgc, MIT,
// HibikiDev) play both teams. No page code here, so tests can run it in Node. Open team sheets, best of one.
import {selectActions} from './openvgc/policy-glue.js';
import {valueProbs, valueDraw, VALUE_BRING_TEMP, OUTCOME_SEQ} from './openvgc/preview.js';
import {sheetTokens} from './openvgc/sheets.js';
import {D_STATE} from './openvgc/onnx-net.js';

// The practice bot's own settings (web/openvgc/player.js).
const PLAY = {temperature: 1, minP: 0.05, closer: 0.9}, MAX_TURNS = 60;
export function randomFrom(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export const hash = text => { let h = 2166136261; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0; return h; };
const sigmoid = x => 1 / (1 + Math.exp(-x));

// Positions of games that run side by side go through the network together.
function batched(run) {
  let queue = [];
  const flush = async () => {
    const jobs = queue; queue = [];
    try { const out = await run(jobs.map(j => j.args)); jobs.forEach((j, i) => j.resolve(out[i])); } catch (error) { jobs.forEach(j => j.reject(error)); }
    if (!queue.length) channel.port1.unref?.(); // lets Node exit
  };
  const channel = new MessageChannel(); channel.port1.onmessage = flush; channel.port1.unref?.();
  return (...args) => new Promise((resolve, reject) => { if (queue.push({args, resolve, reject}) === 1) { channel.port1.ref?.(); channel.port2.postMessage(0); } });
}
export function batchNet(ort, sessions) {
  const tensor = (type, make, rows, dims) => { const one = dims.reduce((a, b) => a * b, 1), data = new make(rows.length * one); rows.forEach((r, i) => data.set(r, i * one)); return new ort.Tensor(type, data, [rows.length, ...dims]); };
  const encode = batched(async jobs => {
    const obs = jobs.map(j => j[0]), r = await sessions.encode.run({
      field: tensor('float32', Float32Array, obs.map(o => o.field), [46]), mon_ids: tensor('int32', Int32Array, obs.map(o => o.monIds), [12, 10]),
      mon_features: tensor('float32', Float32Array, obs.map(o => o.monFeatures), [12, 56]), history: tensor('int32', Int32Array, obs.map(o => o.history), [16, 5]),
      bring: tensor('int64', BigInt64Array, obs.map(o => o.bring.map(BigInt)), [4])});
    const row = (t, i) => { const n = t.data.length / obs.length; return t.data.subarray(i * n, (i + 1) * n); };
    return obs.map((_, i) => ({logits0: Array.from(row(r.logits0, i)), gimmick0: Array.from(row(r.gimmick0, i)), value: Number(r.value.data[i]), flipOwn: Number(r.flip_own.data[i]) !== 0, flipFoe: Number(r.flip_foe.data[i]) !== 0,
      state: Object.fromEntries(D_STATE.map(k => [k, {data: row(r[k], i), dims: r[k].dims.slice(1)}]))}));
  });
  const slot1 = batched(async jobs => {
    const r = await sessions.slot1.run({...Object.fromEntries(D_STATE.map(k => [k, tensor('float32', Float32Array, jobs.map(j => j[0][k].data), jobs[0][0][k].dims)])),
      a0: new ort.Tensor('int64', BigInt64Array.from(jobs, j => BigInt(j[1])), [jobs.length]), mega0: new ort.Tensor('int64', BigInt64Array.from(jobs, j => BigInt(j[2] ? 1 : 0)), [jobs.length])});
    const row = (t, i) => { const n = t.data.length / jobs.length; return Array.from(t.data.subarray(i * n, (i + 1) * n)); };
    return jobs.map((_, i) => ({logits1: row(r.logits1, i), gimmick1: row(r.gimmick1, i)}));
  });
  return {encode, slot1};
}

/** models: {ve, net, bringNet, ort} from web/openvgc/practice.js loadModels. A team is a list of six engine sets with a `key`. */
export function createArena({ve, net, bringNet, ort}, {side = 16} = {}) {
  const policy = batchNet(ort, net.sessions), tokens = new Map(), previews = new Map();
  const tokensOf = team => { let t = tokens.get(team.key); if (!t) tokens.set(team.key, t = sheetTokens(ve, team.sets)); return t; };
  /** The bot's preview scores for its 90 ways to bring four of `mine` against `foe`. */
  async function preview(mine, foe) {
    const key = mine.key + '>' + foe.key; let p = previews.get(key);
    if (!p) {
      const x = new Int32Array(12 * ve.MON_IDS); x.set(tokensOf(mine), 0); x.set(tokensOf(foe), 6 * ve.MON_IDS);
      const logits = await bringNet.allOptions(x), share = valueProbs(logits, VALUE_BRING_TEMP);
      p = {logits, win: share.reduce((s, q, i) => s + q * sigmoid(logits[i]), 0), share};
      if (previews.size > 20000) previews.clear(); previews.set(key, p);
    }
    return p;
  }
  /** The bot's guess, before any game, of how often `mine` beats `foe`. */
  async function guess(mine, foe) { return (await preview(mine, foe)).win; }

  const weigh = (v, sd) => { const top = Math.max(...v), w = v.map(l => Math.exp((l - top) / (Math.max(sd, 1e-6) * VALUE_BRING_TEMP))), sum = w.reduce((a, b) => a + b); return v.reduce((s, l, k) => s + w[k] * sigmoid(l), 0) / sum; };
  /** A full estimate that also says which ways to bring four matter in each match-up, for `quick`. */
  async function scout(mine, foes, few = 12) {
    const out = []; for (const foe of foes) {
      const p = await preview(mine, foe), m = p.logits.reduce((s, x) => s + x, 0) / 90, sd = Math.sqrt(p.logits.reduce((s, x) => s + (x - m) ** 2, 0) / 89), picks = p.share.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0]).slice(0, few).map(x => x[1]);
      out.push({win: p.win, quick: weigh(picks.map(i => p.logits[i]), sd), sd, picks});
    } return out;
  }
  /** The same estimate on those few ways only, about nine times faster. Good for comparing teams that differ in one place. */
  async function quick(mine, foes, seen) {
    const out = []; for (let i = 0; i < foes.length; i += 9) {
      const rows = foes.slice(i, i + 9).map((foe, k) => { const x = new Int32Array(12 * ve.MON_IDS); x.set(tokensOf(mine), 0); x.set(tokensOf(foe), 6 * ve.MON_IDS); return {x, picks: seen[i + k].picks}; });
      for (const v of await bringNet.someOptions(rows)) out.push(weigh(v, seen[out.length].sd));
    }
    return out;
  }

  /** What the bot would bring against `foe`, and what it expects from them. Numbers are sheet positions (0-5). */
  async function plan(mine, foe) {
    const [a, b] = [await preview(mine, foe), await preview(foe, mine)], pair = (x, y) => [Math.min(x, y), Math.max(x, y)], best = [], leads = new Map(), brought = new Array(6).fill(0);
    for (const o of a.logits.map((_, i) => i).sort((x, y) => a.logits[y] - a.logits[x])) {
      const s = OUTCOME_SEQ[o], lead = pair(s[0], s[1]); if (best.some(x => String(x.lead) === String(lead))) continue;
      best.push({lead, back: pair(s[2], s[3]), win: sigmoid(a.logits[o])}); if (best.length === 3) break;
    }
    b.share.forEach((p, o) => { const s = OUTCOME_SEQ[o], k = String(pair(s[0], s[1])); leads.set(k, (leads.get(k) || 0) + p); for (const i of s) brought[i] += p; });
    return {win: a.win, best, brought, leads: [...leads].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([k, p]) => ({lead: k.split(',').map(Number), p}))};
  }

  /** jobs: [{a, b, seed}]. Resolves to one result per job, for team a: 1 win, 0 loss, 0.5 draw, null when the engine failed. */
  // onBoard gets one of the games after every turn, so the page can show it being played.
  async function play(jobs, {onResult = () => {}, onBoard = null, stopped = () => false} = {}) {
    const results = new Array(jobs.length).fill(null), n = Math.min(side, jobs.length); let next = 0;
    let pool, ids, games, shown = null;
    function board() {
      let i = games.indexOf(shown); if (i < 0) { i = games.findIndex(Boolean); if (i < 0) return; shown = games[i]; shown.cursor = 0; }
      const s = pool.inspect(i), mine = shown.flip, fresh = s.cursor - (shown.cursor || 0), events = fresh > 0 ? s.events.slice(-fresh) : []; shown.cursor = s.cursor; // the engine keeps only the latest events
      const side = k => ({mons: s.sides[k].mons.map((m, at) => ({slot: shown.bring[k][at], hp: m.max_hp ? m.hp / m.max_hp : 0, on: s.sides[k].active.slice(0, 2).includes(at), mega: m.species.includes('-Mega')}))});
      onBoard({at: shown.at, turn: s.turn, over: s.winner !== null, mine: side(mine), theirs: side(1 - mine), moves: events.filter(e => e[0] === 1 && e[5]).map(e => ({mine: (e[1] >> 2) === mine, slot: shown.bring[e[1] >> 2][e[1] & 3], move: e[5]}))});
    }
    const open = () => { pool = new ve.BattlePool(n); ids = new Map(); games = new Array(n).fill(null); };
    const register = team => { let id = ids.get(team.key); if (id === undefined) ids.set(team.key, id = pool.register_team(team.sets)); return id; };
    async function deal(slot) {
      games[slot] = null; if (next >= jobs.length || stopped()) return;
      const at = next++, job = jobs[at], rng = randomFrom(job.seed), flip = job.seed & 1, sides = flip ? [job.b, job.a] : [job.a, job.b];
      const bring = [0, 1].map(() => null);
      for (const s of [0, 1]) bring[s] = valueDraw((await preview(sides[s], sides[1 - s])).logits, VALUE_BRING_TEMP, rng)[0];
      pool.reset([slot], [sides.map(register)], [bring], [Math.floor(rng() * 2 ** 31)]);
      games[slot] = {at, flip, rng, bring, sides};
    }
    const buffers = () => [new Float32Array(n * ve.FIELD_FEATURES), new Int32Array(n * ve.MON_TOKENS * ve.MON_IDS), new Float32Array(n * ve.MON_TOKENS * ve.MON_FEATURES), new Int32Array(n * ve.HISTORY_LEN * ve.EVENT_FIELDS)];
    const obs = [buffers(), buffers()], actions = new Uint32Array(n * 4), mega = new Uint8Array(n * 4), toMove = new Uint8Array(n * 2), least = new Uint8Array(n * 2), status = new Int8Array(n);
    open(); for (let i = 0; i < n; i++) await deal(i);
    while (games.some(Boolean)) {
      try {
        pool.masks(actions, mega, toMove, least); pool.observe(0, ...obs[0]); pool.observe(1, ...obs[1]);
        const turns = pool.turns(), out = new Int32Array(n * 8).fill(ve.PASS_ACTION); for (let i = 1; i < out.length; i += 2) out[i] = 0;
        await Promise.all(games.flatMap((g, i) => !g ? [] : [0, 1].filter(s => toMove[i * 2 + s]).map(async s => {
          const cut = (a, k) => { const m = a.length / n; return a.slice(k * m, (k + 1) * m); }, [field, monIds, monFeatures, history] = obs[s].map(a => cut(a, i));
          const r = await selectActions(policy, {field, monIds, monFeatures, history, bring: g.bring[s]}, [actions[i * 4 + s * 2], actions[i * 4 + s * 2 + 1]], [!!mega[i * 4 + s * 2], !!mega[i * 4 + s * 2 + 1]], least[i * 2 + s], {turn: turns[i]}, {...PLAY, rng: g.rng});
          r.actions.forEach(([a, m], k) => { out[i * 8 + s * 4 + k * 2] = a; out[i * 8 + s * 4 + k * 2 + 1] = m ? 1 : 0; });
        })));
        pool.step(out, games.flatMap((g, i) => g ? [i] : []));
        pool.status(status); const after = pool.turns(); if (onBoard) try { board(); } catch {}
        for (let i = 0; i < n; i++) {
          const g = games[i]; if (!g || (status[i] === -1 && after[i] <= MAX_TURNS)) continue;
          const w = status[i]; results[g.at] = w === 0 || w === 1 ? (w === g.flip ? 1 : 0) : 0.5; onResult(g.at, results[g.at]); await deal(i);
        }
      } catch (error) {
        // An engine failure ends every game in this pool; count none of them and carry on with fresh ones.
        console.warn('Practice games restarted: ' + error.message); for (const g of games) if (g) onResult(g.at, null);
        try { pool.free(); } catch {} open(); for (let i = 0; i < n; i++) await deal(i);
      }
    }
    try { pool.free(); } catch {}
    return results;
  }
  return {preview, guess, scout, quick, plan, play, supports(team) { const p = new ve.BattlePool(1); try { p.register_team(team.sets); return ''; } catch (e) { return e.message; } finally { p.free(); } }};
}
