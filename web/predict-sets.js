// Guesses what an opponent's Pokemon carry on closed team sheets, from how often each item, ability, move, nature and
// spread shows up on public Reg M-D tournament sheets (web/team-data.json), narrowed by what the battle has shown.
// It never reads the real team. No page code here: the battle page, the practice bot and the tests share it.
const id = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];

export function createPredictor(data) {
  const mons = new Map(data.mons.map(m => [m.id, m])), moves = new Map(data.moves.map(m => [m.id, m]));
  const megas = new Map(); // Mega forme -> its stone
  for (const [key, item] of Object.entries(data.items)) for (const m of item.mega || []) megas.set(id(m.n), {item: key, from: m.from});
  function find(species) {
    let key = id(species); const mega = megas.get(key); if (mega) key = mega.from;
    return mons.get(key) || mons.get(data.alias[key]) || mons.get(id(String(species).split('-')[0])) || null;
  }

  /** seen: {item, noItem, ability, moves: []} (names or ids). taken: items other teammates hold (Item Clause). */
  function predict(species, seen = {}, taken = new Set()) {
    const mon = find(species); if (!mon) return null;
    const u = mon.u, shown = (seen.moves || []).map(id).filter(Boolean), marginal = new Map((u?.moves || []).map(([m, n]) => [m, n / u.n]));
    const known = id(seen.item) || (megas.has(id(species)) ? megas.get(id(species)).item : '');
    let kinds = (u?.sets || []).map(([item, n, ability, nature, list]) => ({item, n, ability, nature, list}));
    for (const [item, n] of u?.items || []) if (!kinds.some(k => k.item === item)) kinds.push({item, n, ability: u.abilities[0]?.[0], nature: u.natures[0]?.[0], list: null});
    if (known) { const hit = kinds.filter(k => k.item === known); kinds = hit.length ? hit : [{item: known, n: 1, ability: u?.abilities[0]?.[0], nature: u?.natures[0]?.[0], list: null}]; }
    else { const free = kinds.filter(k => !taken.has(k.item)); if (free.length) kinds = free; }
    if (!kinds.length) kinds = [{item: mon.req || '', n: 1, ability: mon.a[0], nature: 'Serious', list: null}];
    // How likely a move is next to an item: near certain when it is on that item's usual set.
    const chance = (kind, m) => { const p = marginal.get(m) || 0; return kind.list ? kind.list.includes(m) ? Math.max(.5, .4 + p / 2) : Math.min(.45, p * .7) : p * .9; };
    // Raw counts run too sure of the favourite when checked against other tournament teams, so they are flattened a little.
    for (const k of kinds) { k.w = k.n ** .6; for (const m of shown) k.w *= Math.max(.03, chance(k, m)); }
    const total = kinds.reduce((s, k) => s + k.w, 0) || 1; for (const k of kinds) k.p = k.w / total; kinds.sort((a, b) => b.p - a.p);
    const pool = new Set([...marginal.keys(), ...kinds.flatMap(k => k.list || [])]), odds = new Map();
    for (const m of pool) odds.set(m, kinds.reduce((s, k) => s + k.p * chance(k, m), 0));
    const rest = [...odds].filter(([m]) => !shown.includes(m)).sort((a, b) => b[1] - a[1]), left = Math.max(0, 4 - shown.length), mass = rest.reduce((s, x) => s + x[1], 0);
    const scale = mass > left && mass ? left / mass : 1;
    const abilities = seen.ability ? [[id(seen.ability), 1]] : (u?.abilities?.length ? u.abilities.map(([a, n]) => [a, n / u.n]) : mon.a.map((a, i) => [a, i ? 0 : 1]));
    return {mon, sheets: u?.n || 0, kinds, moves: [...shown.map(m => [m, 1]), ...rest.map(([m, p]) => [m, left ? Math.min(.99, p * (scale < 1 ? Math.max(scale, .9) : 1)) : 0])], abilities, items: seen.noItem ? [] : kinds.map(k => [k.item, k.p]), shown, chance};
  }
  function points(mon, nature, item, list) {
    const all = mon.sv || [], pick = all.find(s => s[0] === nature && s[1] === item) || all.find(s => s[1] === item) || all.find(s => s[0] === nature);
    if (pick) return {nature: pick[0], sp: pick[2]};
    const real = list.map(m => moves.get(m)).filter(m => m && m.c !== 'N'), phys = real.filter(m => m.c === 'P').length;
    return {nature, sp: real.length <= 1 ? [32, 0, 17, 0, 17, 0] : phys * 2 >= real.length ? [2, 32, 0, 0, 0, 32] : [2, 0, 0, 32, 0, 32]};
  }
  /** One full set in Showdown's names. With rng it is drawn by its odds, without it is the likeliest one. */
  function set(species, seen = {}, taken = new Set(), rng = null, nature = '') {
    const p = predict(species, seen, taken); if (!p) return null;
    let kind = p.kinds[0]; if (rng) { let r = rng(); for (const k of p.kinds) { r -= k.p; if (r <= 0) { kind = k; break; } } }
    const list = [...p.shown], odds = p.moves.filter(([m]) => !list.includes(m)).map(([m]) => [m, p.chance(kind, m)]).sort((a, b) => b[1] - a[1]);
    for (const [m, q] of odds) if (list.length < 4 && (!rng || rng() < q)) list.push(m);
    for (const [m] of odds) if (list.length < 4 && !list.includes(m)) list.push(m);
    for (const i of p.mon.m) { if (list.length >= 1) break; list.push(data.moves[i].id); }
    const spread = points(p.mon, nature || kind.nature || 'Serious', kind.item, list), ability = p.abilities[0][0];
    return {species: p.mon.n, name: '', item: seen.noItem ? '' : data.items[kind.item]?.n || '', ability: data.abilities[ability]?.n || ability, moves: list.slice(0, 4).map(m => moves.get(m)?.n || m),
      nature: nature || spread.nature, evs: Object.fromEntries(STATS.map((k, i) => [k, spread.sp[i]])), level: 50};
  }
  /** Six Pokemon at once, surest items first, so that no item is guessed twice. list: [{species, seen}] */
  function team(list) {
    const out = new Array(list.length).fill(null), taken = new Set(list.map(x => id(x.seen?.item)).filter(Boolean)), left = new Set(list.keys());
    while (left.size) {
      let best = null; for (const i of left) { const p = predict(list[i].species, list[i].seen, list[i].seen?.item ? new Set() : taken), top = p?.items[0]?.[1] ?? 1; if (!best || top > best.top) best = {i, p, top}; }
      out[best.i] = best.p; left.delete(best.i); if (best.p?.items[0] && best.top > .5) taken.add(best.p.items[0][0]);
    }
    return out;
  }
  return {find, predict, set, team, name: {item: i => data.items[i]?.n || i, move: m => moves.get(m)?.n || m, ability: a => data.abilities[a]?.n || a, moveType: m => moves.get(m)?.t || ''}};
}

/** What a battle's public lines have shown about `side`'s team: Map(species as previewed -> seen). */
export function readReveals(lines, side) {
  const roster = [], active = {}, mega = {used: false};
  const base = d => d.split(',')[0], same = (a, b) => id(a) === id(b) || id(a).startsWith(id(b).replace(/mega.*$/, '')) || id(b).startsWith(id(a));
  const own = who => who && who.startsWith(side), at = who => active[who?.slice(0, 3)];
  const find = species => roster.find(r => id(r.species) === id(species)) || roster.find(r => same(r.species, species)) || null;
  for (const line of lines) {
    const p = line.split('|'), kind = p[1];
    if (kind === 'poke' && p[2] === side) { roster.push({species: base(p[3]).replace(/-\*$/, ''), brought: false, seen: {item: '', noItem: false, ability: '', moves: []}}); continue; }
    if (['switch', 'drag', 'replace'].includes(kind) && own(p[2])) { const r = find(base(p[3])); if (r) { r.brought = true; active[p[2].slice(0, 3)] = r; } continue; }
    // Tags name the holder's item or ability; [of] names the holder when it is not the Pokemon on the line.
    const from = p.find(x => x.startsWith('[from] ')), of = p.find(x => x.startsWith('[of] '))?.slice(5), holder = of || p[2];
    if (from && own(holder) && at(holder)) {
      const item = /item: (.+)$/.exec(from), ability = /ability: (.+)$/.exec(from), r = at(holder);
      if (item && !r.seen.noItem && !['-enditem', '-item'].includes(kind)) r.seen.item = item[1]; if (ability) r.seen.ability ||= ability[1];
    }
    const r = own(p[2]) ? at(p[2]) : null; if (!r) continue;
    if (kind === 'move' && !from && p[3] !== 'Struggle' && !r.seen.moves.some(m => id(m) === id(p[3])) && r.seen.moves.length < 4) r.seen.moves.push(p[3]);
    if (kind === '-item') { r.seen.item = p[3]; r.seen.noItem = false; }
    if (kind === '-enditem') { r.seen.item = p[3]; r.seen.noItem = true; }
    if (kind === '-ability' && !mega[p[2]]) r.seen.ability ||= p[3];
    if (kind === '-mega') { mega.used = true; r.seen.item = p[4] || r.seen.item; r.mega = true; }
  }
  return {roster, megaUsed: mega.used};
}
