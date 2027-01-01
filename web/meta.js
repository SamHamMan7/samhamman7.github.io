// The Meta page: the published teams ranked by how often the practice bot wins with them against each other.
import {createTeamLogic} from './team-logic.js';
import {ranking, byPokemon} from './meta-logic.js';
const $ = id => document.getElementById(id), percent = x => Math.round(x * 100) + '%';
const el = (tag, cls, ...kids) => { const x = document.createElement(tag); if (cls) x.className = cls; x.append(...kids.filter(k => k !== null && k !== undefined && k !== '')); return x; };
const json = async url => { const r = await fetch(url); if (!r.ok) throw Error('missing'); return r.json(); };
try {
  const [data, team] = await Promise.all([json('./meta-ranks.json'), json('./team-data.json')]), L = createTeamLogic(team), all = new Map((window.BATTLE_SAMPLE_TEAMS || []).map(t => [t.id, {...t, sets: L.unpack(t.packed).sets}]));
  const ranked = ranking(data).filter(t => all.has(t.id)), place = new Map(ranked.map((t, i) => [t.id, i + 1]));
  const sprite = (mon, cls) => { const m = L.mons.get(mon), i = el('img', 'tb-sprite ' + cls); i.loading = 'lazy'; i.alt = m.n; i.title = m.n; i.src = `/sprites/gen5/${m.sp || m.id}.png`; return i; };
  const line = (t, cls) => el('span', 'tb-line', ...t.sets.map(s => sprite(s.mon, cls))), who = t => t.credit?.owner || t.name, tone = r => r > 0.53 ? 'good' : r < 0.47 ? 'bad' : '';
  let view = 'teams', find = ''; const open = new Set();
  const bar = r => { const b = el('i', 'mt-bar'); b.style.setProperty('--w', Math.max(2, r * 100) + '%'); return b; };
  function matchups(title, list) { return el('div', '', el('h4', '', title), el('ul', 'mt-foes', ...list.map(f => { const t = all.get(f.id); return el('li', '', line(t, 's24'), el('span', 'grow', `${who(t)} (#${place.get(f.id)})`), el('b', tone(f.rate), `${+f.wins.toFixed(1)} of ${f.games}`)); }))); }
  function row(r) {
    const t = all.get(r.id), c = t.credit || {}, d = el('details', 'mt-row'); d.open = open.has(r.id);
    d.append(el('summary', '', el('span', 'mt-place', String(place.get(r.id))), el('span', 'mt-who', line(t, 's32'), el('span', 'small', [who(t), c.event, c.rank].filter(Boolean).join(' · '))), el('span', 'mt-rate', el('b', '', percent(r.rate)), el('span', 'small muted', `±${Math.round(r.half * 100)}`)), bar(r.rate)));
    const fill = () => { if (d.childElementCount > 1) return; const a = el('a', 'button primary', 'Open in the team builder'); a.href = `./team.html?sample=${encodeURIComponent(r.id)}`; const foes = r.foes.filter(f => all.has(f.id)); d.append(el('div', 'mt-more', el('div', 'mt-two', matchups('Beats', foes.slice(0, 5)), matchups('Loses to', foes.slice(-5).reverse())), el('div', 'tb-actions', a))); };
    if (d.open) fill(); d.addEventListener('toggle', () => { d.open ? open.add(r.id) : open.delete(r.id); fill(); }); return d;
  }
  const mons = byPokemon(ranked, id => new Set(all.get(id)?.sets.map(s => s.mon) || []));
  function draw() {
    for (const b of $('mt-view').children) b.setAttribute('aria-pressed', String(b.dataset.k === view)); const words = find.toLowerCase().split(/[\s,]+/).filter(Boolean), hit = text => words.every(w => text.toLowerCase().replace(/[^a-z0-9]/g, '').includes(w.replace(/[^a-z0-9]/g, '')));
    const list = view === 'teams' ? ranked.filter(r => { const t = all.get(r.id); return hit([who(t), t.credit?.event, t.id, ...t.sets.map(s => L.mons.get(s.mon).n)].join('')); }).map(row)
      : mons.filter(m => hit(L.mons.get(m.mon).n)).map(m => { const b = el('button', 'mt-mon', sprite(m.mon, 's40'), el('span', 'grow', el('strong', '', L.mons.get(m.mon).n), el('span', 'small muted', `on ${m.teams.length} of ${ranked.length} teams, best at #${Math.min(...m.teams.map(t => place.get(t.id)))}`)), el('b', '', percent(m.rate)), bar(m.rate)); b.type = 'button'; b.addEventListener('click', () => { view = 'teams'; find = $('mt-find').value = L.mons.get(m.mon).n; draw(); }); return b; });
    $('mt-list').replaceChildren(...(list.length ? list : [el('p', 'muted', 'Nothing matches that.')]));
    $('mt-hint').textContent = view === 'teams' ? 'Tap a team for its best and worst match-ups.' : 'The average win rate of the teams that use it. Tap one to see those teams. Good players’ teams share the same Pokémon, so this says more about teams than about one Pokémon.';
  }
  for (const [k, text] of [['teams', 'Teams'], ['mons', 'Pokémon']]) { const b = el('button', '', text); b.type = 'button'; b.dataset.k = k; b.addEventListener('click', () => { view = k; find = $('mt-find').value = ''; draw(); }); $('mt-view').append(b); }
  $('mt-find').addEventListener('input', () => { find = $('mt-find').value; draw(); });
  const games = Math.round(ranked.reduce((a, t) => a + t.games, 0) / 2); $('mt-about').textContent = `${ranked.length} published Reg M-D teams played each other ${games.toLocaleString('en-US')} times with the site’s bot in both seats.`;
  $('mt-note').textContent = `Best of one with open team sheets, played on ${new Date(data.made + 'T12:00').toLocaleDateString([], {month: 'long', day: 'numeric', year: 'numeric'})}. Opponents that look like more tournament line-ups count for more. The ± is how far luck could move a number, so teams a few points apart are level. A team that needs a clever pilot can rank lower here than it does at tournaments, because the bot plays it. Teams from the VGCPastes Repository, credited to the players who shared them.`;
  draw();
} catch (e) { console.warn(e); $('mt-about').textContent = 'The rankings could not load. Reload the page to try again.'; }
