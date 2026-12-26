// Downloads public open team lists from Limitless (play.limitlesstcg.com/api, no account needed) for
// build-team-data.mjs. Keeps only what was on each team sheet: no player names, placings or records.
//
//   node fetch-team-sheets.mjs OUT.json --since 2026-12-10 [--min-players 30]
//
// One request every 3 seconds, and it waits when Limitless asks it to slow down (HTTP 429). Limitless does
// not publish stat points.
import fs from 'node:fs';
const out = process.argv[2], arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
if (!out || out.startsWith('--')) throw Error('usage: node fetch-team-sheets.mjs OUT.json --since YYYY-MM-DD');
const since = arg('since', '2026-12-10'), minPlayers = +arg('min-players', 30), API = 'https://play.limitlesstcg.com/api';
const get = async url => {
  let r;
  for (let attempt = 0; attempt < 3; attempt++) {
    await new Promise(done => setTimeout(done, 3000));
    r = await fetch(url, {headers: {'User-Agent': 'team-builder-data/1.0'}});
    if (r.status !== 429) break;
    await new Promise(done => setTimeout(done, 1000 * Math.min(300, +r.headers.get('retry-after') || 60)));
  }
  if (!r.ok) throw Error(`${url}: HTTP ${r.status}`);
  return r.json();
};
const list = await get(`${API}/tournaments?game=VGC&limit=300`);
// Reg M-D events: named so, or not named after an older regulation.
const events = list.filter(t => t.date.slice(0, 10) >= since && t.players >= minPlayers && !/m-?c\b|reg ?mc/i.test(t.name));
const sheets = [], kept = [];
for (const t of events) {
  let standings;
  try { standings = await get(`${API}/tournaments/${t.id}/standings`); } catch (e) { console.error(String(e)); continue; }
  const before = sheets.length;
  for (const p of standings) {
    if (!Array.isArray(p.decklist) || p.decklist.length !== 6) continue;
    sheets.push({event: t.id, sets: p.decklist.map(m => ({id: m.id, item: m.item || '', ability: m.ability || '', moves: (m.attacks || []).slice(0, 4), nature: m.nature || ''}))});
  }
  kept.push({id: t.id, name: t.name, date: t.date.slice(0, 10), players: t.players});
  console.error(`${t.date.slice(0, 10)} ${t.name}: ${sheets.length - before} team sheets`);
}
fs.writeFileSync(out, JSON.stringify({since, events: kept, sheets}));
console.log(`${kept.length} events, ${sheets.length} team sheets, oldest event listed ${list.at(-1)?.date.slice(0, 10)}`);
