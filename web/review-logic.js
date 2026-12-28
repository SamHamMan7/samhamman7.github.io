// Game review: grades, totals and the win-chance line. No page access, so the tests can run it in Node.
import {observedReplies} from './search-analysis.js';

// Points of win chance given up against Discharge's best option. The limits are wider than in a chess
// review because the search behind them only looks a short way ahead: a gap under 3 points means little.
export const GRADES = [
  {id: 'best', name: 'Best', mark: '★', below: 1},
  {id: 'good', name: 'Good', mark: '✓', below: 3},
  {id: 'inaccuracy', name: 'Inaccuracy', mark: '?!', below: 7},
  {id: 'mistake', name: 'Mistake', mark: '?', below: 15},
  {id: 'blunder', name: 'Blunder', mark: '??', below: Infinity},
];

/** The grade of one decision, or null where the search gave no comparison (preview, replacements, errors). */
export function grade(step) {
  if (step?.kind !== 'move' || !Number.isFinite(step.yours?.chance)) return null;
  const loss = step.same ? 0 : Math.max(0, step.loss ?? 0);
  return GRADES.find(g => loss < g.below);
}

/** Your chance before the decision: what the best option Discharge found is worth. */
export const chanceAt = step => step?.kind === 'move' && Number.isFinite(step.bot?.chance) ? step.bot.chance : null;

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

/** What both sides were seen doing between decision i and the next one. */
export function happened(steps, tail, i) {
  const lines = i + 1 < steps.length ? steps[i + 1].lines : tail, turn = steps[i]?.turn ?? 0;
  return {you: observedReplies(lines, 'p1', turn), foe: observedReplies(lines, 'p2', turn)};
}

/** The public log up to decision i, or the whole game for i = steps.length. */
export const linesTo = (steps, tail, i) => i >= steps.length
  ? [...steps.flatMap(s => s.lines ?? []), ...(tail ?? [])] : steps.slice(0, i + 1).flatMap(s => s.lines ?? []);
