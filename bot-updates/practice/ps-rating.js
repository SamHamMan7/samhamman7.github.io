// The rating shown after each game, worked out the way Pokemon Showdown's ladder does it: an Elo that starts at 1000 and
// never drops below it, a Glicko-1 rating with its deviation, and GXE. Follows the published formulas of
// smogon/pokemon-showdown-loginserver (src/ladder.ts, MIT). Left out on purpose: Showdown's Elo decay for inactivity.
const Q = 0.00575646273, PI2 = Math.PI ** 2, RD_MAX = 130, RD_MIN = 25, PERIOD = 86400, OFFSET = 9 * 3600;
const C2 = (RD_MAX ** 2 - RD_MIN ** 2) / 365; // what a day adds back to the squared deviation
const g = rd => 1 / Math.sqrt(1 + 3 * Q * Q * rd * rd / PI2);
const nextPeriod = seconds => (Math.trunc((seconds - OFFSET) / PERIOD) + 1) * PERIOD + OFFSET;

export function glicko({r, rd}, matches) {
  let RD = Math.min(RD_MAX, Math.sqrt(rd * rd + C2)); if (!matches.length) return {r, rd: RD};
  let a = 0, d = 0;
  for (const m of matches) { const w = g(m.rd), e = 1 / (1 + 10 ** (-w * (r - m.r) / 400)); d += w * w * e * (1 - e); a += w * (m.score - e); }
  RD = 1 / Math.sqrt(1 / (RD * RD) + Q * Q * d);
  return {r: r + Q * RD * RD * a, rd: Math.max(RD_MIN, Math.min(RD_MAX, RD))};
}
/** Your chance against a random ladder player, in percent. */
export const gxe = (r, rd) => Number((100 / (1 + 10 ** ((1500 - r) / 400 / Math.sqrt(1 + 0.0000100724 * (rd * rd + RD_MAX * RD_MAX))))).toFixed(1));
export function eloK(elo, score) {
  if (elo < 1100) return score < .5 ? 20 + (elo - 1000) * .3 : score > .5 ? 80 - (elo - 1000) * .3 : 50;
  return elo > 1300 ? 40 : 50;
}
export const nextElo = (elo, foe, score) => Math.max(1000, elo + eloK(elo, score) * (score - 1 / (1 + 10 ** ((foe - elo) / 400))));

/** A stored rating, or a new one. Ratings from before this version keep their number (floored at 1000) and record. */
export function entry(old) {
  const n = (v, d) => Number.isFinite(v) ? v : d, elo = Math.max(1000, n(old?.elo, n(old?.rating, 1000)));
  return {elo, w: n(old?.w, n(old?.wins, 0)), l: n(old?.l, n(old?.losses, 0)), t: n(old?.t, n(old?.ties, 0)), peak: Math.max(elo, n(old?.peak, 1000)), r: n(old?.r, 1500), rd: n(old?.rd, RD_MAX), until: n(old?.until, 0),
    games: Array.isArray(old?.games) ? old.games : [], history: Array.isArray(old?.history) ? old.history : [Math.round(elo)]};
}
/** The Glicko rating as Showdown shows it: today's games already counted. */
export function current(e) { const now = glicko(e, e.games); return {...now, gxe: gxe(now.r, now.rd)}; }
// The bot has no Glicko of its own: it is placed so that both scales expect the same result from an even match-up.
const foeGlicko = (elo, e) => ({r: current(e).r + (elo - e.elo), rd: 50});
/** foeR: the bot's own Glicko rating, when it is known (BOT below). */
export function play(old, foeElo, score, now = Date.now() / 1000, foeR = null) {
  const e = entry(old);
  if (e.until && now > e.until) { let days = Math.min(1000, Math.ceil((now - e.until) / PERIOD)), next = glicko(e, e.games); while (--days > 0) next = glicko(next, []); Object.assign(e, next, {games: []}); }
  if (!e.until || now > e.until) e.until = nextPeriod(now);
  const elo = nextElo(e.elo, foeElo, score);
  e.games = [...e.games, {...(foeR === null ? foeGlicko(foeElo, e) : {r: foeR, rd: 50}), score}]; e.elo = elo; e.peak = Math.max(e.peak, elo); e[score > .5 ? 'w' : score < .5 ? 'l' : 't']++; e.history = [...e.history, Math.round(elo)].slice(-60);
  return e;
}

// ---- who you are paired with ----
// Bot levels: the share of its choices that are what a player of that rating tends to click (web/openvgc/skill.js), and
// the Elo that costs, measured in games against the full bot. TOP is this site's guess of the full bot's ladder rating.
// Full strength looks one turn ahead (316 wins in 536 games against the network alone, about 60 Elo).
export const TOP = 1650;
const LOOK = 60, COST = [[0, 0], [.15, 75], [.3, 135], [.5, 245], [.7, 300], [1, 445], [1.5, 480], [2, 540]];
export function level(rating) {
  const under = Math.max(0, TOP - rating), look = Math.max(0, 1 - under / LOOK), cost = Math.max(0, under - LOOK), i = COST.findIndex(c => c[1] >= cost);
  if (i <= 0) return i ? {slips: 1, loose: 1, look: 0} : {slips: 0, loose: 0, look};
  const a = COST[i - 1], b = COST[i], x = a[0] + (b[0] - a[0]) * (cost - a[1]) / (b[1] - a[1]);
  return {slips: Math.min(1, x), loose: Math.max(0, x - 1), look: 0};
}
/**
 * What the full-strength bot counts as in each format. Estimates: every Showdown ladder has its own scale, and Random Battle
 * runs far higher than the others. Foul Play, which the Random Battle bot is ported from, was at 2351 Elo and 1911 Glicko
 * there (Aug 2026); this port has a phone's few cores and about four seconds, so it is placed lower. In OU a player
 * reported 1930 with Foul Play on a strong computer.
 */
export const BOT = {vgc: {elo: TOP, r: 1750}, gen9ou: {elo: 1750, r: 1800}, gen9randombattle: {elo: 2100, r: 1850}};
/** Someone near your rating, as the ladder finds. */
export const pair = (elo, rng = Math.random) => Math.round(Math.max(TOP - LOOK - 540, Math.min(TOP, elo + (rng() - .5) * 120)));
