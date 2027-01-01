// The Meta page's numbers, from meta-ranks.json (build-meta-ranks.mjs). No page code, so tests can run it.
/** Teams by win rate against the field, where popular opponents count for more. `half` is how far luck could move it (95%). */
export function ranking({teams, weights, wins, games}) {
  const w = weights.map(Math.sqrt);
  return teams.map((id, i) => {
    let sum = 0, total = 0, noise = 0, played = 0; const foes = [];
    teams.forEach((foe, j) => { const n = games[i][j]; if (i === j || !n) return; const p = wins[i][j] / n, soft = (wins[i][j] + 1) / (n + 2); sum += w[j] * p; total += w[j]; noise += w[j] ** 2 * soft * (1 - soft) / n; played += n; foes.push({id: foe, at: j, rate: p, wins: wins[i][j], games: n}); });
    return {id, at: i, rate: total ? sum / total : 0, half: total ? 1.96 * Math.sqrt(noise) / total : 1, games: played, foes: foes.sort((a, b) => b.rate - a.rate)};
  }).sort((a, b) => b.rate - a.rate);
}
/** Average win rate of the ranked teams that use each Pokemon. mons: team id -> list of Pokemon ids. */
export function byPokemon(ranked, mons, least = 3) {
  const seen = new Map(); for (const t of ranked) for (const m of mons(t.id)) { if (!seen.has(m)) seen.set(m, []); seen.get(m).push(t); }
  return [...seen].filter(([, l]) => l.length >= least).map(([mon, l]) => ({mon, teams: l, rate: l.reduce((a, t) => a + t.rate, 0) / l.length})).sort((a, b) => b.rate - a.rate);
}
