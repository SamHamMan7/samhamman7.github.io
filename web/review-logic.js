// Game review: grades, totals and the win-chance line. No page access, so the tests can run it in Node.
import {observedReplies} from './search-analysis.js';

// Points of win chance given up against the best option found. The limits are wider than in a chess
// review because the analysis plays out one turn and then relies on an estimate: a gap under 3 points means little.
export const GRADES = [
  {id: 'best', name: 'Best', mark: '★', below: 1},
  {id: 'good', name: 'Good', mark: '✓', below: 3},
  {id: 'inaccuracy', name: 'Inaccuracy', mark: '?!', below: 7},
  {id: 'mistake', name: 'Mistake', mark: '?', below: 15},
  {id: 'blunder', name: 'Blunder', mark: '??', below: Infinity},
];

// The network's analysis also plays out replacements after a faint or a pivot.
const scored = step => step?.kind === 'move' || (!!step?.net && step.kind === 'replace');

/** The grade of one decision, or null where the search gave no comparison (preview, replacements, errors). */
export function grade(step) {
  if (!scored(step) || !Number.isFinite(step.yours?.chance)) return null;
  if (step.net && (step.rows?.length ?? 0) < 2) return null; // nothing to choose between
  const loss = step.same ? 0 : Math.max(0, step.loss ?? 0);
  return GRADES.find(g => loss < g.below);
}

/** Your chance before the decision: the network's view of the position, or in older reviews what the best option is worth. */
export const chanceAt = step => !scored(step) ? null : Number.isFinite(step.chance) ? step.chance : Number.isFinite(step.bot?.chance) ? step.bot.chance : null;

/** One point per decision, plus the result. Decisions without an estimate have value null. */
export function series(steps, result) {
  const points = steps.map((s, i) => ({i, value: chanceAt(s), grade: grade(s)}));
  if (result === 'win' || result === 'loss') points.push({i: steps.length, value: result === 'win' ? 100 : 0, grade: null, end: true});
  return points;
}

/** The last known chance at decision i, for the bar beside the board. */
export function chanceNear(steps, i) {
  for (let k = Math.min(i, steps.length - 1); k >= 0; k--) { const v = chanceAt(steps[k]); if (v !== null) return v; }
  return null;
}

/** The decisions that cost the most, worst first. */
export const worst = (steps, limit = 4) => steps.map((s, i) => ({s, i})).filter(o => grade(o.s) && o.s.loss >= 3).sort((a, b) => b.s.loss - a.s.loss).slice(0, limit);

/** Totals over the graded decisions. Accuracy uses the formula lichess publishes, on points of win chance. */
export function totals(steps) {
  const graded = steps.filter(grade), count = Object.fromEntries(GRADES.map(g => [g.id, 0]));
  let lost = 0, accuracy = 0;
  for (const s of graded) {
    const loss = s.same ? 0 : Math.max(0, s.loss ?? 0);
    count[grade(s).id]++; lost += loss;
    accuracy += Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));
  }
  const n = graded.length;
  return {n, count, lost: n ? lost / n : 0, accuracy: n ? accuracy / n : 0};
}

/**
 * Luck, in points of win chance: how the position after each turn compares with what the two choices lead to on average.
 * Above zero the rolls went your way. `result` counts for the last turn only if the game was played out.
 */
export function luck(steps, result) {
  const turns = []; let total = 0;
  steps.forEach((s, i) => {
    if (!scored(s) || !Number.isFinite(s.even)) return;
    const after = i + 1 < steps.length ? chanceAt(steps[i + 1]) : result === 'win' ? 100 : result === 'loss' ? 0 : null; if (after === null) return;
    const value = after - s.even; total += value; turns.push({i, turn: s.turn, value});
  });
  return {n: turns.length, total, turns, at: new Map(turns.map(t => [t.i, t.value]))};
}

/** The same luck for both sides: how many points of win chance the dice handed to each, and who got the crits and the misses. */
export function bothLuck(steps, tail, result) {
  const l = luck(steps, result), lines = [...steps.flatMap(s => s.lines ?? []), ...(tail ?? [])], side = () => ({points: 0, crits: 0, misses: 0}), out = {n: l.n, p1: side(), p2: side()}; let mover = '';
  for (const t of l.turns) out[t.value > 0 ? 'p1' : 'p2'].points += Math.abs(t.value);
  for (const line of lines) {
    const [, kind, who = ''] = line.split('|'), at = who.slice(0, 2);
    if (kind === 'move') mover = at; else if (kind === '-crit' && at !== mover && out[mover]) out[mover].crits++; else if (kind === '-miss' && out[at]) out[at].misses++;
  }
  return out;
}

const named = ident => { const m = /^(p[12])[abc]?: (.+)$/.exec(ident || ''); return m && {side: m[1], name: m[2], text: (m[1] === 'p1' ? 'your ' : 'the opposing ') + m[2]}; };
const upper = t => t.charAt(0).toUpperCase() + t.slice(1);
/** What mattered in these lines: {kind: 'ko'|'crit'|'miss'|'stuck', text}, KOs first. */
export function events(lines) {
  const out = []; let move = null, crits = new Set(), cause = new Map();
  const STUCK = {flinch: 'flinched', par: 'was fully paralyzed', slp: 'slept', frz: 'was frozen solid', recharge: 'had to recharge', 'move: Taunt': 'was taunted'};
  for (const line of lines ?? []) {
    const [, kind, who, detail, ...rest] = line.split('|'), mon = named(who);
    if (kind === 'move' && mon) { move = {...mon, move: detail}; crits = new Set(); cause = new Map(); }
    else if (kind === '-crit' && mon) { crits.add(who); if (move) out.push({kind: 'crit', on: who, text: upper(`${move.text}’s ${move.move} was a critical hit on ${mon.text}.`)}); }
    else if (kind === '-miss' && mon) { const on = named(detail); out.push({kind: 'miss', text: upper(`${mon.text}’s ${move?.move || 'move'} missed${on ? ' ' + on.text : ''}.`)}); }
    else if (kind === 'cant' && mon && STUCK[detail]) out.push({kind: 'stuck', text: upper(`${mon.text} ${STUCK[detail]}.`)});
    else if (kind === '-damage' && mon) { const from = rest.find(t => t.startsWith('[from]')); cause.set(who, from ? from.slice(7).replace(/^(item|ability|move): /, '') : ''); }
    else if (kind === 'faint' && mon) {
      const from = cause.get(who), NAMES = {brn: 'its burn', psn: 'poison', tox: 'poison', sandstorm: 'Sandstorm', Recoil: 'recoil'};
      const crit = out.findIndex(e => e.kind === 'crit' && e.on === who && crits.has(who)); if (crit >= 0 && !from) out.splice(crit, 1);
      out.push({kind: 'ko', side: mon.side, crit: crit >= 0 && !from, text: upper(from ? `${mon.text} fainted from ${NAMES[from] || from}.` : move && move.text !== mon.text ? `${move.text}’s ${move.move} KO’d ${mon.text}${crit >= 0 ? ' with a critical hit' : ''}.` : `${mon.text} fainted.`)});
    }
  }
  const order = {ko: 0, crit: 1, miss: 2, stuck: 3}; return out.sort((a, b) => order[a.kind] - order[b.kind]);
}
/** Every turn with the win chance before and after it and what happened. Replacements in the middle belong to their turn. */
export function turns(steps, tail, result) {
  const at = steps.map((s, i) => s.kind === 'move' && chanceAt(s) !== null ? i : -1).filter(i => i >= 0), luckAt = luck(steps, result).at;
  return at.map((i, k) => {
    const next = at[k + 1] ?? steps.length, after = next < steps.length ? chanceAt(steps[next]) : result === 'win' ? 100 : result === 'loss' ? 0 : null;
    const lines = [...steps.slice(i + 1, next + 1).flatMap(s => s.lines ?? []), ...(next >= steps.length ? tail ?? [] : [])];
    return {i, turn: steps[i].turn, before: chanceAt(steps[i]), after, end: next >= steps.length, loss: grade(steps[i]) && !steps[i].same ? Math.max(0, steps[i].loss ?? 0) : 0, luck: luckAt.get(i) ?? 0, events: events(lines)};
  });
}
/** The turns that decided the game, in order: big changes in win chance, and your mistakes. */
export function moments(steps, tail, result, limit = 5) {
  return turns(steps, tail, result).filter(t => t.after !== null).map(t => ({...t, change: t.after - t.before})).filter(t => Math.abs(t.change) >= 10 || t.loss >= 7)
    .sort((a, b) => Math.max(Math.abs(b.change), b.loss) - Math.max(Math.abs(a.change), a.loss)).slice(0, limit).sort((a, b) => a.i - b.i).map(t => ({...t, title: titleOf(t)}));
}
export function titleOf(t) {
  const kos = t.events.filter(e => e.kind === 'ko').length, change = (t.after ?? t.before) - t.before;
  if (t.loss >= 7 && t.loss >= -t.luck) return 'Your mistake';
  if (Math.abs(t.luck) >= 10 && Math.abs(t.luck) >= Math.abs(change) * .5) return t.luck > 0 ? 'Lucky for you' : 'Unlucky for you';
  return kos > 1 ? kos + ' KOs' : kos ? 'KO' : change >= 0 ? 'Good turn' : 'Bad turn';
}

/** Your mistakes as puzzles: the same position, every option the review looked at in a fixed shuffled order, worst mistakes first. */
export function retries(steps, limit = 6) {
  return worst(steps, limit).filter(({s}) => (s.rows?.length ?? 0) > 2).map(({s, i}) => {
    const key = t => { let h = 7 + i; for (const c of t) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; };
    return {i, options: [...s.rows].sort((a, b) => key(a.label) - key(b.label)).map(r => ({label: r.label, chance: r.chance, loss: Math.max(0, Math.max(...s.rows.map(x => x.chance)) - r.chance), you: !!r.you}))};
  });
}

/** What both sides were seen doing between decision i and the next one. */
export function happened(steps, tail, i) {
  const lines = i + 1 < steps.length ? steps[i + 1].lines : tail, turn = steps[i]?.turn ?? 0;
  return {you: observedReplies(lines, 'p1', turn), foe: observedReplies(lines, 'p2', turn)};
}

/** The public log up to decision i, or the whole game for i = steps.length. */
export const linesTo = (steps, tail, i) => i >= steps.length
  ? [...steps.flatMap(s => s.lines ?? []), ...(tail ?? [])] : steps.slice(0, i + 1).flatMap(s => s.lines ?? []);
