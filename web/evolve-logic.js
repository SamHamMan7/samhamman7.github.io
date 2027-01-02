// What the Evolve tab tries and how it decides: no page code here, so tests can run it in Node.
// `L` is createTeamLogic(data) from team-logic.js.
const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
const clone = set => ({...set, moves: [...set.moves], sp: [...set.sp]});

/** A team as the practice games read it. Teams with the same sets share a key, so their preview scores are reused. */
export function engineTeam(L, sets) {
  const list = sets.map(s => { const m = L.mons.get(s.mon); return {name: m.n, species: s.form || m.n, item: s.item ? L.items[s.item].n : '', ability: L.abilities[s.ability].n, moves: s.moves.filter(Boolean).map(x => L.moves.get(x).n), nature: s.nature, evs: Object.fromEntries(STATS.map((k, i) => [k, s.sp[i]])), level: 50}; });
  return {key: JSON.stringify(list), sets: list};
}

/** Published teams to play against, weighted by how many tournament line-ups look like them (4 or more shared Pokemon). */
export function metaTeams(L, samples, limit = 40) {
  const list = [];
  for (const t of samples) {
    if (!t.credit) continue;
    const {sets} = L.unpack(t.packed); if (sets.length !== 6) continue;
    const have = new Set(sets.map(s => L.mons.get(s.mon).i)); let weight = 0;
    for (const r of L.rosters) { let o = 0; for (const x of r) if (have.has(x)) o++; if (o >= 4) weight += o - 3; }
    list.push({id: t.id, name: t.name, credit: t.credit, sets, weight: weight + 1});
  }
  return list.sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id)).slice(0, limit);
}

/** One-step changes worth trying: other Pokemon, other usual sets, single moves. locked: slots to leave alone. kept: slots whose Pokemon stays but whose set may change. */
export function proposals(L, sets, {locked = new Set(), kept = new Set(), swaps = true, tweaks = true, perSlot = 8} = {}) {
  const out = [], name = s => L.mons.get(s.mon).n;
  const add = (slot, set, kind, text) => out.push({slot, kind, text, sets: sets.map((s, i) => i === slot ? set : clone(s))});
  sets.forEach((cur, slot) => {
    if (locked.has(slot)) return;
    const rest = sets.filter((_, i) => i !== slot), m = L.mons.get(cur.mon), taken = new Set(rest.map(s => s.item).filter(Boolean)), stones = rest.filter(L.megaOf).length;
    if (swaps && !kept.has(slot)) for (const p of L.partners(rest, perSlot + 1).filter(p => p.mon.id !== cur.mon).slice(0, perSlot)) add(slot, L.suggestSet(p.mon.id, rest), 'swap', `${name(cur)} → ${p.mon.n}`);
    if (!tweaks || !m.u) return;
    const usual = m.u.sets.filter(([item, n]) => !taken.has(item) && item !== cur.item && n >= Math.max(4, m.u.n * 0.04) && !(stones >= 2 && L.items[item]?.mega)).slice(0, 2);
    for (const [item, , ability, nature, list] of usual) {
      const set = {...clone(cur), item, ability: ability || cur.ability, nature, moves: [0, 1, 2, 3].map(i => list[i] || '')};
      set.sp = L.pointsFor(set).sp; add(slot, set, 'set', `${name(cur)}: ${L.items[item].n} set`);
    }
    // Spreads other players published for the same item.
    for (const [nature, , sp] of (m.sv || []).filter(([nature, item, sp]) => item === cur.item && (nature !== cur.nature || sp.some((v, i) => v !== cur.sp[i]))).slice(0, 2))
      add(slot, {...clone(cur), nature, sp: [...sp]}, 'spread', `${name(cur)}: ${sp.map((v, i) => v ? `${v} ${['HP', 'Atk', 'Def', 'SpA', 'SpD', 'Spe'][i]}` : '').filter(Boolean).join(' / ')}, ${nature}`);
    const share = new Map(m.u.moves), weakest = cur.moves.map((x, i) => [share.get(x) || 0, i]).filter(([, i]) => cur.moves[i] !== 'protect').sort((a, b) => a[0] - b[0])[0];
    if (!weakest) return;
    const vest = cur.item === 'assaultvest', choice = /^choice/.test(cur.item);
    for (const [move] of m.u.moves.filter(([x, n]) => n >= m.u.n * 0.08 && !cur.moves.includes(x) && !((vest || choice) && L.moves.get(x).c === 'N')).slice(0, 2)) {
      const set = clone(cur), old = set.moves[weakest[1]]; set.moves[weakest[1]] = move;
      add(slot, set, 'move', `${name(cur)}: ${old ? L.moves.get(old).n + ' → ' : ''}${L.moves.get(move).n}`);
    }
  });
  return out;
}

/** Weighted draw without favouring the same few teams: every opponent once per round, in a shuffled order, heavier ones more often. */
export function schedule(meta, games, rng) {
  const total = meta.reduce((a, t) => a + Math.sqrt(t.weight), 0), out = []; const due = meta.map(() => rng());
  while (out.length < games) { let best = 0; for (let i = 0; i < meta.length; i++) { due[i] += Math.sqrt(meta[i].weight) / total; if (due[i] > due[best]) best = i; } due[best] -= 1; out.push(best); }
  return out;
}

/**
 * Running average of `n` numbers in [-1, 1] with a margin that stays honest however often you look at it
 * (a normal-mixture confidence sequence). alpha is the chance of ever being wrong; prior tunes it for ~`plan` numbers.
 */
export function margin({n, sum, squares}, alpha = 0.05, plan = 400) {
  if (n < 20) return {mean: n ? sum / n : 0, half: 1};
  const mean = sum / n, variance = Math.max(0.02, squares / n - mean * mean), a = Math.log(1 / alpha), rho = plan / (2 * a + Math.log(1 + 2 * a));
  return {mean, half: Math.min(1, Math.sqrt(variance * (n + rho) / n ** 2 * (2 * a + Math.log((n + rho) / rho))))};
}

const LABEL = ['HP', 'Atk', 'Def', 'SpA', 'SpD', 'Spe'];
/** What changed between two versions of a team, slot by slot: [{slot, mon, was, lines: [[what, text]]}]. `was` is set when the
 *  Pokemon itself changed, and then the lines are its whole new set. */
export function differences(L, before, after) {
  const item = s => s.item ? L.items[s.item].n : 'none', move = id => L.moves.get(id).n, short = [null, 'Atk', 'Def', 'SpA', 'SpD', 'Spe'];
  const nature = n => { const [up, down] = L.natures[n] || []; return up === undefined ? n : `${n} (+${short[up]} −${short[down]})`; };
  return after.flatMap((b, slot) => {
    const a = before[slot]; if (!a || JSON.stringify(a) === JSON.stringify(b)) return [];
    if (a.mon !== b.mon) return [{slot, mon: b.mon, was: a.mon, lines: [['Item', item(b)], ['Ability', L.abilities[b.ability].n], ['Moves', b.moves.filter(Boolean).map(move).join(', ')], ['Nature', nature(b.nature)], ['EVs', b.sp.map((v, i) => v ? `${v} ${LABEL[i]}` : '').filter(Boolean).join(' / ') || 'none']]}];
    const out = a.moves.filter(m => m && !b.moves.includes(m)), into = b.moves.filter(m => m && !a.moves.includes(m)), lines = [];
    if (a.item !== b.item) lines.push(['Item', `${item(a)} → ${item(b)}`]);
    if (a.ability !== b.ability) lines.push(['Ability', `${L.abilities[a.ability].n} → ${L.abilities[b.ability].n}`]);
    if (out.length || into.length) lines.push(['Moves', `${out.map(move).join(', ') || 'empty'} → ${into.map(move).join(', ') || 'empty'}`]);
    if (a.nature !== b.nature) lines.push(['Nature', `${nature(a.nature)} → ${nature(b.nature)}`]);
    if (String(a.sp) !== String(b.sp)) lines.push(['EVs', b.sp.map((v, i) => v === a.sp[i] ? '' : `${LABEL[i]} ${a.sp[i]} → ${v}`).filter(Boolean).join(', ')]);
    return lines.length ? [{slot, mon: b.mon, was: null, lines}] : [];
  });
}
