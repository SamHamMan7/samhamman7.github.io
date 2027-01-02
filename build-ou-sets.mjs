// Writes the set guesses for the OU bot (foulplay/ou-sets.js): for each Pokemon, Smogon's recommended sets weighted by how
// often players use their parts, and the usage numbers themselves for everything the recommended sets don't cover.
//   node build-ou-sets.mjs SETS.json STATS.json OUT.js
// Inputs: https://pkmn.github.io/smogon/data/{sets,stats}/gen9ou.json (@pkmn/smogon, MIT; data from Smogon University).
import fs from 'node:fs';
const [,, setsFile, statsFile, out] = process.argv, sets = JSON.parse(fs.readFileSync(setsFile)), stats = JSON.parse(fs.readFileSync(statsFile));
const id = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''), all = x => Array.isArray(x) ? x : [x], ST = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
const top = (o, n, least = 0) => Object.entries(o || {}).map(([k, v]) => [id(k), +v.toFixed(4)]).filter(([k, v]) => k && k !== 'nothing' && v >= least).sort((a, b) => b[1] - a[1]).slice(0, n);
const spread = s => { const [nature, evs] = s.split(':'); return `${id(nature)}:${evs.split('/').map(Number).join('/')}`; };
const dex = {};
for (const [name, p] of Object.entries(stats.pokemon)) {
  if (p.usage.weighted < 0.0008) continue;
  dex[id(name)] = {u: +p.usage.weighted.toFixed(5), moves: top(p.moves, 16, .01), items: top(p.items, 9, .01), abilities: top(p.abilities, 3, .01), tera: top(p.teraTypes, 8, .02),
    spreads: Object.entries(p.spreads || {}).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => [spread(k), +v.toFixed(4)]), mates: top(p.teammates, 14), sets: []};
}
for (const [name, list] of Object.entries(sets)) {
  const d = dex[id(name)]; if (!d) continue; const share = (k, x) => (d[k].find(y => y[0] === x)?.[1] ?? .004) + .002;
  for (const s of Object.values(list)) {
    let teams = [[]]; for (const slot of s.moves) teams = teams.flatMap(t => all(slot).map(m => [...t, id(m)])).filter(t => new Set(t).size === t.length).slice(0, 64);
    for (const moves of teams) for (const item of all(s.item ?? '')) for (const ability of all(s.ability ?? d.abilities[0]?.[0])) for (const nature of all(s.nature ?? 'Serious').slice(0, 1)) for (const ev of all(s.evs ?? {}).slice(0, 1))
      d.sets.push({w: moves.reduce((a, m) => a * share('moves', m), 1) * share('items', id(item)), m: moves.join('/'), i: id(item), a: id(ability), s: `${id(nature)}:${ST.map(k => ev[k] || 0).join('/')}`});
  }
  const sum = d.sets.reduce((a, x) => a + x.w, 0); d.sets = d.sets.sort((a, b) => b.w - a.w).slice(0, 40).map(x => [+(x.w / sum).toFixed(4), x.m, x.i, x.a, x.s]).filter(x => x[0] > .001);
}
fs.writeFileSync(out, '// Made by build-ou-sets.mjs from Smogon usage statistics and recommended sets (@pkmn/smogon, MIT).\nexport default ' + JSON.stringify(dex) + ';\n'); console.log(Object.keys(dex).length, 'Pokemon,', fs.statSync(out).size, 'bytes');
