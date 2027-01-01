// Weaker, more human versions of the practice bot. At full strength it is the network alone. Below that, some of its
// choices are swapped for what a player at that rating tends to click: the attack that looks strongest, a status move,
// a Protect or a switch, at the rates seen in public Reg M-D ladder replays of that rating (1,417 rated games, Dec 2026; only
// totals were kept). It is not trained on people, so it copies their habits, not their thinking.
import {TYPE_ORDER} from './tracker.js';
import {SWITCH_BASE, PASS_ACTION, SLOT_ACTIONS} from './requests.js';

// rating: share of choices that are a Protect move, a switch, a status move; pull: how surely the best-looking attack is picked.
const HABITS = [[1050, .116, .092, .192, 1.2], [1250, .132, .116, .147, 1.8], [1475, .154, .101, .097, 2.6]];
export function habits(rating) {
  const at = HABITS.findIndex(h => h[0] >= rating); if (at < 0) return HABITS.at(-1).slice(1); if (!at) return HABITS[0].slice(1);
  const a = HABITS[at - 1], b = HABITS[at], w = (rating - a[0]) / (b[0] - a[0]); return a.slice(1).map((x, i) => x + (b[i + 1] - x) * w);
}

/** For each of the two slots, how likely such a player is to pick each action (engine order), or null. */
export function clicks({request, masks, tracker, dex, rating, loose = 0}) {
  // loose: 0 picks attacks by how strong they look, 1 picks them at random.
  const [protect, swap, status, surely] = habits(rating), pull = surely * (1 - loose), foes = [0, 1].map(k => tracker?.mons[tracker.foe].find(m => m.slot === k && !m.fainted));
  return [0, 1].map(slot => {
    const out = new Array(SLOT_ACTIONS).fill(0), legal = a => (masks.actions[slot] >>> a) & 1, active = request.active?.[slot];
    const benches = [0, 1, 2, 3].map(k => SWITCH_BASE + k).filter(legal);
    if (!active || request.forceSwitch) { benches.forEach(a => { out[a] = 1 / benches.length; }); if (!benches.length && legal(PASS_ACTION)) out[PASS_ACTION] = 1; return out; }
    const me = tracker?.mons[tracker.me].find(m => m.slot === slot), mine = (me?.types || []).map(t => TYPE_ORDER[t - 1]), groups = {hit: [], guard: [], other: []};
    (active.moves || []).forEach((mv, k) => {
      const move = dex.moves.get(mv.id);
      for (let t = 0; t < 4; t++) {
        const a = k * 4 + t; if (!legal(a)) continue;
        if (move.stallingMove) { groups.guard.push([a, 1]); continue; }
        if (move.category === 'Status') { groups.other.push([a, 1]); continue; }
        if (t === 2) continue; // nobody aims at their partner by habit
        const look = foe => { if (!foe) return .1; const types = foe.types.map(x => TYPE_ORDER[x - 1]).filter(Boolean); return dex.getImmunity(move.type, types) ? 2 ** dex.getEffectiveness(move.type, types) : .05; };
        const seen = t < 2 ? look(foes[t]) : Math.max(...foes.map(look)) * (['allAdjacentFoes', 'allAdjacent'].includes(move.target) ? 1.3 : 1);
        groups.hit.push([a, Math.log(Math.max(5, (move.basePower || 60) * (mine.includes(move.type) ? 1.5 : 1) * seen))]);
      }
    });
    const share = {guard: groups.guard.length ? protect * 1.6 : 0, other: groups.other.length ? status * 1.6 : 0, swap: benches.length ? swap : 0}; share.hit = groups.hit.length ? Math.max(.05, 1 - share.guard - share.other - share.swap) : 0;
    const top = Math.max(...groups.hit.map(x => x[1])), hits = groups.hit.map(([a, s]) => [a, Math.exp((s - top) * pull)]), total = hits.reduce((s, x) => s + x[1], 0);
    for (const [a, w] of hits) out[a] += share.hit * w / total;
    for (const k of ['guard', 'other']) for (const [a] of groups[k]) out[a] += share[k] / groups[k].length;
    for (const a of benches) out[a] += share.swap / benches.length;
    const sum = out.reduce((s, x) => s + x, 0); return sum ? out.map(x => x / sum) : null;
  });
}
