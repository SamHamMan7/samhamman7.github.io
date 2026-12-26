// Builds web/team-data.json for the team builder (web/team.html).
//
//   node fetch-team-sheets.mjs RECENT.json --since 2026-12-10
//   node build-team-data.mjs SIMULATOR_DIR RECENT.json [OLDER.json ...]
//
// SIMULATOR_DIR is a built Pokemon Showdown checkout with the Champions mod (dist/sim). It gives the
// legal Pokemon, items, abilities and moves, and every (Pokemon, move) pair is run through its Reg M-D
// validator. The sheets files hold public open team lists from Limitless tournaments (species, item,
// ability, moves, nature; Limitless does not publish stat points); lists that are not legal in Reg M-D
// are skipped. Only counts and bare line-ups are
// written: no player names, placings or records. Stat point spreads come from the credited VGCPastes
// teams in web/sample-teams.js. RECENT gives the usage and the line-ups; OLDER only adds sets for
// Pokemon that are rare in RECENT.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const [simDir, recentFile, ...olderFiles] = process.argv.slice(2);
if (!simDir || !recentFile) throw Error('usage: node build-team-data.mjs SIMULATOR_DIR RECENT.json [OLDER.json ...]');
const root = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const {Dex, TeamValidator} = require(path.resolve(simDir, 'dist/sim'));
const text = kind => Object.values(require(path.resolve(simDir, `dist/data/text/${kind}.js`)))[0];
const FORMAT = 'gen9championsvgc2026regmd';
const dex = Dex.mod(Dex.formats.get(FORMAT).mod), validator = TeamValidator.get(FORMAT);
const id = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const TEXT = {abilities: text('abilities'), items: text('items'), moves: text('moves')};
// Some entries carry the Champions wording in a "champions" sub-entry.
const describe = (kind, key) => { const e = TEXT[kind][key] || {}; return e.champions?.shortDesc || e.shortDesc || e.desc || ''; };

// Events with their own team rules would skew the usage.
const HOUSE_RULES = /monotype|banlist|off ?meta|underdog|themed cup/i;
// Limitless names these differently from Showdown. Only the Eternal Floette can hold Floettite.
const FIX = {floette: 'Floette-Eternal', skarmoryite: 'Skarmorite'};
const legalTeam = sets => !validator.validateTeam(structuredClone(sets));
// Either a file from fetch-team-sheets.mjs or an older file with one packed team per sheet.
function load(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8')), names = new Map(data.events.map(e => [e.id, e]));
  const rows = data.sheets.map(s => ({event: names.get(s.event || s.id), sets: s.sets ? s.sets.map(m => ({
    species: dex.species.get(FIX[m.id] || m.id).name, item: dex.items.get(FIX[id(m.item)] || m.item).name, ability: m.ability, moves: m.moves, nature: m.nature}))
    : s.packed.split(']').map(p => { const f = p.split('|'); return {species: dex.species.get(f[1] || f[0]).name, item: dex.items.get(f[2]).name, ability: f[3], moves: f[4].split(','), nature: f[5]}; })}))
    .filter(r => !HOUSE_RULES.test(r.event.name));
  const good = rows.filter(r => r.sets.length === 6 && legalTeam(r.sets.map(m => ({...m, name: '', gender: '', nature: m.nature || 'Serious', level: 50, evs: {hp: 2, atk: 0, def: 0, spa: 0, spd: 0, spe: 0}}))));
  return {rows: good, skipped: rows.length - good.length};
}
const recent = load(recentFile), older = olderFiles.map(load).flatMap(l => l.rows);

// ---- legal Pokemon ----
const legal = dex.species.all().filter(s => s.exists && !s.isNonstandard && s.tier !== 'Illegal');
const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
const stats = s => STATS.map(k => s.baseStats[k]);
const same = (a, b) => JSON.stringify([a.types, stats(a), Object.values(a.abilities)]) === JSON.stringify([b.types, stats(b), Object.values(b.abilities)]);
const pickable = [], alias = {};
for (const s of legal) {
  if (s.isMega || s.battleOnly) continue;
  const base = dex.species.get(s.baseSpecies);
  if (s !== base && base.exists && legal.includes(base) && s.forme && same(s, base) && !['Meowstic-F'].includes(s.name)) { alias[s.id] = base.id; continue; }
  pickable.push(s);
}
for (const s of pickable) for (const f of s.cosmeticFormes || []) alias[id(f)] = s.id;
// Some team texts name the Mega or in-battle form; the builder keeps the form you pick.
for (const s of legal) if (s.isMega || s.battleOnly) alias[s.id] = id(s.isMega ? (pickable.find(p => id(p.name) === id([].concat(s.battleOnly || s.baseSpecies)[0])) || dex.species.get(s.baseSpecies)).name : [].concat(s.battleOnly)[0]);

const moveIds = new Set(), pools = new Map();
const problems = (s, moves) => validator.validateSet({name: s.baseSpecies, species: s.name, item: s.requiredItem || '', ability: s.abilities[0], moves,
  nature: 'Serious', gender: s.gender || '', evs: {hp: 2, atk: 0, def: 0, spa: 0, spd: 0, spe: 0}, level: 50}, {});
let dropped = 0;
for (const s of pickable) {
  const pool = [...dex.species.getMovePool(s.id)].map(m => dex.moves.get(m)).filter(m => m.exists && !m.isNonstandard).map(m => m.id);
  const good = [];
  for (let i = 0; i < pool.length; i += 4) {
    const part = pool.slice(i, i + 4);
    if (!problems(s, part)) { good.push(...part); continue; }
    for (const m of part) if (!problems(s, [m])) good.push(m); else dropped++;
  }
  if (!good.length) throw Error('No legal moves for ' + s.name + ': ' + problems(s, pool.slice(0, 1)));
  pools.set(s.id, good.sort());
  for (const m of good) moveIds.add(m);
}

// ---- the sheets ----
const parse = m => {
  const s = dex.species.get(m.species);
  return {mon: alias[s.id] || s.id, item: id(m.item), ability: id(m.ability), moves: m.moves.map(id).filter(Boolean), nature: dex.natures.get(m.nature).name || 'Serious'};
};
// ---- published spreads (VGCPastes teams already credited on the site) ----
const ctx = {window: {}};
vm.runInNewContext(fs.readFileSync(path.join(root, 'web/sample-teams.js'), 'utf8'), ctx);
const spreads = new Map(), pasteSets = [];
for (const team of ctx.window.BATTLE_SAMPLE_TEAMS) {
  if (!/^MD\d+$/.test(team.id)) continue;
  for (const p of team.packed.split(']')) {
    const f = p.split('|'), s = dex.species.get(f[1] || f[0]), mon = alias[s.id] || s.id;
    pasteSets.push(parse({species: s.name, item: f[2], ability: f[3], moves: f[4].split(','), nature: f[5]}));
    const evs = Array.from({length: 6}, (_, i) => +(f[6].split(',')[i] || 0));
    if (evs.reduce((a, b) => a + b, 0) < 60) continue;
    if (!spreads.has(mon)) spreads.set(mon, []);
    spreads.get(mon).push([f[5], id(f[2]), evs, team.id]);
  }
}

const known = new Set(pickable.map(s => s.id));
const teamsRecent = recent.rows.map(r => r.sets.map(parse)), teamsOlder = older.map(r => r.sets.map(parse));
for (const set of [...teamsRecent, ...teamsOlder].flat()) if (!known.has(set.mon)) throw Error('Unknown Pokemon in the sheets: ' + set.mon);
const setsOf = new Map(pickable.map(s => [s.id, []])), used = new Map();
for (const team of teamsRecent) for (const set of team) { setsOf.get(set.mon).push(set); used.set(set.mon, (used.get(set.mon) || 0) + 1); }
const extra = new Map(pickable.map(s => [s.id, []]));
for (const set of [...teamsOlder.flat(), ...pasteSets]) { if (!extra.has(set.mon)) throw Error('Unknown Pokemon: ' + JSON.stringify(set)); extra.get(set.mon).push(set); }
for (const [mon, sets] of setsOf) if (sets.length < 10) sets.push(...extra.get(mon));

const tally = list => { const c = new Map(); for (const x of list) c.set(x, (c.get(x) || 0) + 1); return [...c].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)); };
const usageOf = sets => {
  if (!sets.length) return null;
  const items = tally(sets.map(s => s.item));
  // One whole published set per held item, never a mix of different players' moves.
  const byItem = items.filter(([i]) => i).slice(0, 8).map(([item, n]) => {
    const [key] = tally(sets.filter(s => s.item === item && s.moves.length === 4).map(s => JSON.stringify([s.ability, s.nature, [...s.moves].sort()])))[0] || [];
    if (!key) return null;
    const [ability, nature, sorted] = JSON.parse(key);
    const first = sets.find(s => s.item === item && s.ability === ability && s.nature === nature && JSON.stringify([...s.moves].sort()) === JSON.stringify(sorted));
    return [item, n, ability, nature, first.moves];
  }).filter(Boolean);
  return {n: sets.length, sets: byItem, items: items.filter(([i]) => i).slice(0, 14), moves: tally(sets.flatMap(s => s.moves)).slice(0, 16),
    abilities: tally(sets.map(s => s.ability).filter(Boolean)), natures: tally(sets.map(s => s.nature)).slice(0, 6)};
};

// ---- output ----
const order = [...pickable].sort((a, b) => (used.get(b.id) || 0) - (used.get(a.id) || 0) || a.name.localeCompare(b.name));
const index = new Map(order.map((s, i) => [s.id, i]));
const moveList = [...moveIds].sort(), moveIndex = new Map(moveList.map((m, i) => [m, i]));
const abilityIds = new Set();
const abilitiesOf = s => [...new Set(Object.values(s.abilities).map(id))].map(a => (abilityIds.add(a), a));
const mons = order.map(s => {
  const u = usageOf(setsOf.get(s.id));
  return {id: s.id, n: s.name, num: s.num, ...(s.spriteid !== s.id ? {sp: s.spriteid} : {}), t: s.types, b: stats(s), a: abilitiesOf(s), ...(s.gender ? {g: s.gender} : {}),
    ...(s.requiredItem ? {req: id(s.requiredItem)} : {}), m: pools.get(s.id).map(m => moveIndex.get(m)), c: used.get(s.id) || 0, ...(u ? {u} : {}), ...(spreads.has(s.id) ? {sv: spreads.get(s.id)} : {})};
});
const items = {};
for (const i of dex.items.all()) {
  if (!i.exists || i.isNonstandard) continue;
  items[i.id] = {n: i.name, s: i.spritenum || 0, d: describe('items', i.id)};
  if (i.megaStone) {
    items[i.id].mega = Object.entries(i.megaStone).map(([from, to]) => {
      const m = dex.species.get(to), a = id(m.abilities[0]); abilityIds.add(a);
      return {from: id(from), n: m.name, sp: m.spriteid, t: m.types, b: stats(m), a};
    });
    if (!items[i.id].d) items[i.id].d = `Mega Stone for ${Object.keys(i.megaStone).join(', ')}.`;
  }
}
const moves = moveList.map(m => {
  const v = dex.moves.get(m);
  return {id: m, n: v.name, t: v.type, c: {Physical: 'P', Special: 'S', Status: 'N'}[v.category], p: v.basePower, ac: v.accuracy === true ? 0 : v.accuracy, ...(v.priority ? {pr: v.priority} : {}),
    ...(['allAdjacent', 'allAdjacentFoes'].includes(v.target) && v.category !== 'Status' ? {sp: 1} : {}), ...(v.flags.sound ? {so: 1} : {}), ...(v.multihit ? {mh: 1} : {}), d: describe('moves', m)};
});
const abilities = Object.fromEntries([...abilityIds].sort().map(a => [a, {n: dex.abilities.get(a).name, d: describe('abilities', a)}]));
const TYPES = ['Normal', 'Fire', 'Water', 'Electric', 'Grass', 'Ice', 'Fighting', 'Poison', 'Ground', 'Flying', 'Psychic', 'Bug', 'Rock', 'Ghost', 'Dragon', 'Dark', 'Steel', 'Fairy'];
// chart[attacking][defending]: 0, 0.5, 1 or 2
const chart = TYPES.map(a => TYPES.map(d => dex.getImmunity(a, d) ? 2 ** dex.getEffectiveness(a, d) : 0));
const natures = Object.fromEntries(dex.natures.all().map(n => [n.name, n.plus ? [STATS.indexOf(n.plus), STATS.indexOf(n.minus)] : []]));
const dates = recent.rows.map(r => r.event.date.slice(0, 10)).sort();
const out = {
  v: 1, format: FORMAT, source: {teams: recent.rows.length, events: new Set(recent.rows.map(r => r.event.id)).size, from: dates[0], to: dates.at(-1), older: older.length},
  types: TYPES, chart, natures, mons, alias, moves, items, abilities, rosters: teamsRecent.flatMap(t => t.map(s => index.get(s.mon))),
};
fs.writeFileSync(path.join(root, 'web/team-data.json'), JSON.stringify(out) + '\n');
console.log(JSON.stringify({...out.source, skipped: recent.skipped, mons: mons.length, withSets: mons.filter(m => m.u).length, withSpreads: mons.filter(m => m.sv).length, moves: moves.length,
  items: Object.keys(items).length, aliases: Object.keys(alias).length, droppedMoves: dropped, KB: Math.round(fs.statSync(path.join(root, 'web/team-data.json')).size / 1024)}));
