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

/** Your two best plans against the two likeliest replies, or null where there is nothing to compare. */
export function planGrid(step) {
  if (!step?.net || !scored(step) || (step.replies?.length ?? 0) < 2) return null;
  const rows = [...(step.rows ?? [])].sort((a, b) => b.chance - a.chance).filter(r => Number.isFinite(r.grid?.[0]) && Number.isFinite(r.grid?.[1])).slice(0, 2);
  return rows.length < 2 ? null : {plans: rows.map(r => ({label: r.label, share: r.share, you: !!r.you})), replies: step.replies.slice(0, 2).map(r => ({label: r.label, share: r.share})), cells: rows.map(r => r.grid.slice(0, 2))};
}

/** Your mistakes as puzzles: the same position, every option the review looked at in a fixed shuffled order, worst mistakes first. */
export function retries(steps, limit = 6) {
  return worst(steps, limit).filter(({s}) => (s.rows?.length ?? 0) > 1).map(({s, i}) => {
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
