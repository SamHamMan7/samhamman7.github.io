// Speed check: who moves first? Sets come from the site's ready-made teams. No page code, so tests can run it.
/** Speed in battle. Order and rounding follow Showdown: boosts, then items, Tailwind and paralysis. */
export function speedOf(base, {stage = 0, scarf = false, tailwind = false, paralyzed = false} = {}) {
  let s = stage >= 0 ? Math.floor(base * (2 + stage) / 2) : Math.floor(base * 2 / (2 - stage));
  if (scarf) s = Math.floor(s * 1.5); if (tailwind) s *= 2; if (paralyzed) s = Math.floor(s / 2); return s;
}
/** Every set on the teams: {mon, name, sp, item, nature, base, scarf, points}. */
export function runners(L, teams) {
  const seen = new Map(); for (const t of teams) for (const s of L.unpack(t.packed).sets) {
    const f = L.battleForm(s), base = L.stats(s, f.b)[5], m = L.mons.get(s.mon); seen.set(s.mon + base + s.item, {mon: s.mon, name: f.n, sp: L.megaOf(s)?.sp || m.sp || m.id, item: s.item ? L.items[s.item].n : 'No item', nature: s.nature, base, points: s.sp[5], scarf: s.item === 'choicescarf'});
  } return [...seen.values()];
}
/** One question. `streak` makes it harder: closer speeds, then field effects. Never a tie, and the effects never do nothing. */
export function question(list, streak, rng = Math.random) {
  const pick = a => a[Math.floor(rng() * a.length)], near = streak < 3 ? 0.45 : streak < 8 ? 0.3 : 0.2;
  for (let tries = 0; ; tries++) {
    const a = pick(list), b = pick(list); if (a.mon === b.mon) continue; const mods = [{}, {}]; let room = false;
    if (streak >= 3) { const k = rng() < 0.5 ? 0 : 1, r = rng(); if (r < 0.45) mods[k].tailwind = true; else if (r < 0.65) mods[k].stage = -1; else if (r < 0.8) mods[k].stage = 1; else mods[k].paralyzed = true; }
    if (streak >= 6 && rng() < 0.35) room = true;
    const speed = [a, b].map((x, i) => speedOf(x.base, {...mods[i], scarf: x.scarf})); if (speed[0] === speed[1]) continue;
    const gap = Math.abs(speed[0] - speed[1]) / Math.max(...speed); if (gap > near + tries / 400) continue;
    return {sides: [a, b].map((x, i) => ({...x, mods: mods[i], speed: speed[i]})), room, first: (speed[0] > speed[1]) !== room ? 0 : 1};
  }
}
/** "142, ×1.5 Choice Scarf, ×2 Tailwind" */
export const working = s => [String(s.base), s.mods.stage === 1 && '×1.5 from +1', s.mods.stage === -1 && '×0.67 from −1', s.scarf && '×1.5 Choice Scarf', s.mods.tailwind && '×2 Tailwind', s.mods.paralyzed && '×0.5 paralysis'].filter(Boolean).join(', ');
export const effects = s => [s.mods.stage === 1 && '+1 Speed', s.mods.stage === -1 && '−1 Speed', s.mods.tailwind && 'Tailwind', s.mods.paralyzed && 'Paralyzed'].filter(Boolean);
