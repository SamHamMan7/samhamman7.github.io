// Set guesses for OU opponents. Team preview shows the six; this fills in moves, item, ability, Tera type and spread from
// Smogon's recommended sets and usage statistics (ou-sets.js), always keeping what the battle has shown.
import {Dex} from '@pkmn/sim';
import OU from './ou-sets.js';
const id = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''), ST = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
const draw = (list, random, weight = x => x[1]) => { let sum = 0; for (const x of list) sum += Math.max(0, weight(x)); let r = random() * sum; for (const x of list) { r -= Math.max(0, weight(x)); if (r <= 0) return x; } return list.at(-1) ?? null; };
function entry(species) { const s = Dex.species.get(String(species).replace(/-\*$/, '')); return OU[s.id] || OU[id(s.baseSpecies)] || Object.entries(OU).find(([k]) => id(Dex.species.get(k).baseSpecies) === id(s.baseSpecies))?.[1] || null; }
/** Stats at level 100 from "nature:hp/atk/def/spa/spd/spe". */
export function statsOf(species, spread) {
  const [nature, evs] = spread.split(':'), ev = evs.split('/').map(Number), n = Dex.natures.get(nature), base = Dex.species.get(species).baseStats, out = {};
  ST.forEach((k, i) => { const x = 2 * base[k] + 31 + Math.floor(ev[i] / 4); out[k] = k === 'hp' ? (id(species) === 'shedinja' ? 1 : x + 110) : Math.floor((x + 5) * (n.plus === k ? 1.1 : n.minus === k ? .9 : 1)); });
  return out;
}
/** Does this spread suit attacking with these moves? Keeps, say, a special set from getting an Adamant spread. */
function suits(spread, moves) {
  const [nature, evs] = spread.split(':'), n = Dex.natures.get(nature), ev = evs.split('/').map(Number), cats = moves.map(m => Dex.moves.get(m)).filter(m => m.category !== 'Status' && m.id !== 'foulplay' && m.id !== 'bodypress');
  const phys = cats.filter(m => m.category === 'Physical').length, spec = cats.length - phys;
  return !(phys > spec && (n.minus === 'atk' || ev[3] > ev[1] + 100) || spec > phys && (n.minus === 'spa' || ev[1] > ev[3] + 100));
}
/** seen: {moves, item (null unknown, '' gone), ability, tera}. One plausible set. */
export function guessOU(mon, seen, random) {
  const d = entry(mon.species), sp = Dex.species.get(String(mon.species).replace(/-\*$/, ''));
  if (!d) return {level: 100, item: '', ability: id(Object.values(sp.abilities)[0]), moves: [], tera: id(sp.types[0]), stats: statsOf(sp.id, 'serious:84/84/84/84/84/84')};
  const fits = d.sets.filter(([, m, i, a]) => { const list = m.split('/'); return seen.moves.every(x => list.includes(x)) && (!seen.item || i === seen.item) && (!seen.ability || a === seen.ability); });
  let moves, item, ability, spread;
  if (fits.length && random() < .7) { const s = draw(fits, random, x => x[0]); moves = s[1].split('/'); item = s[2]; ability = s[3]; spread = random() < .5 ? s[4] : null; }
  else {
    moves = [...seen.moves]; const left = d.moves.filter(([m]) => !moves.includes(m)); while (moves.length < 4 && left.length) { const m = draw(left, random, x => x[1] ** 1.5); left.splice(left.indexOf(m), 1); moves.push(m[0]); }
    const status = moves.some(m => Dex.moves.get(m).category === 'Status' && m !== 'trick' && m !== 'switcheroo');
    item = seen.item || draw(d.items.filter(([i]) => !(status && (/^choice/.test(i) || i === 'assaultvest'))), random)?.[0] || d.items[0]?.[0] || ''; ability = seen.ability || draw(d.abilities, random)?.[0] || id(Object.values(sp.abilities)[0]);
  }
  spread ??= draw(d.spreads.filter(([s]) => suits(s, moves)), random)?.[0] || d.spreads[0]?.[0] || 'serious:84/84/84/84/84/84';
  return {level: 100, item, ability, moves, tera: seen.tera || draw(d.tera, random)?.[0] || id(sp.types[0]), stats: statsOf(sp.id, spread)};
}
