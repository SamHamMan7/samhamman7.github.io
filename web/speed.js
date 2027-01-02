import {createTeamLogic} from './team-logic.js';
import {effects, question, runners, working} from './speed-logic.js';
const $ = id => document.getElementById(id), KEY = 'speed-check', el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text !== undefined) x.textContent = text; return x; };
const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } })(), score = {best: saved.best || 0, played: saved.played || 0, right: saved.right || 0, streak: 0};
let list = [], q = null, answered = false;
const pic = (sp, name) => { const i = el('img'); i.src = `/sprites/gen5/${sp}.png`; i.alt = ''; i.onerror = () => { i.onerror = null; i.src = `/sprites/gen5/${sp.replace(/-mega.*$/, '')}.png`; }; i.title = name; return i; };
function stats() { $('sp-streak').textContent = score.streak; $('sp-best').textContent = score.best; $('sp-right').textContent = score.played ? Math.round(score.right / score.played * 100) + '%' : '–'; }
function ask() {
  q = question(list, score.streak); answered = false; $('sp-next').hidden = true; $('sp-say').textContent = ''; $('sp-say').className = 'say'; $('sp-room').hidden = !q.room;
  $('sp-pair').replaceChildren(...q.sides.map((s, i) => {
    const b = el('button', 'runner'); b.type = 'button'; const more = effects(s); b.append(pic(s.sp, s.name), el('strong', '', s.name), el('small', '', `${s.item}`), el('small', '', `${s.nature}, ${s.points} Spe`), ...(more.length ? [el('span', 'fx', more.join(', '))] : []), el('b', 'num', ' '), el('small', 'work', ' ')); b.addEventListener('click', () => pick(i)); return b;
  }));
}
function pick(i) {
  if (answered) return ask(); answered = true; const good = i === q.first; score.played++; if (good) { score.right++; score.streak++; score.best = Math.max(score.best, score.streak); } else score.streak = 0;
  try { localStorage.setItem(KEY, JSON.stringify({best: score.best, played: score.played, right: score.right})); } catch {} stats();
  [...$('sp-pair').children].forEach((b, k) => { b.classList.add(k === q.first ? 'first' : 'second'); if (k === i && !good) b.classList.add('wrong'); b.querySelector('.num').textContent = q.sides[k].speed; b.querySelector('.work').textContent = q.sides[k].speed === q.sides[k].base ? '' : working(q.sides[k]); });
  $('sp-say').textContent = good ? 'Right.' : `No, ${q.sides[q.first].name} moves first${q.room ? ' in Trick Room' : ''}.`; $('sp-say').className = 'say ' + (good ? 'good' : 'bad'); $('sp-next').hidden = false; $('sp-next').focus({preventScroll: true});
}
$('sp-next').addEventListener('click', ask);
addEventListener('keydown', e => { if (e.target.closest?.('summary,a')) return; if (e.key === 'ArrowLeft' && !answered) pick(0); if (e.key === 'ArrowRight' && !answered) pick(1); });
try {
  const r = await fetch('./team-data.json'); if (!r.ok) throw Error(r.status); const L = createTeamLogic(await r.json()); list = runners(L, window.BATTLE_SAMPLE_TEAMS); stats(); ask();
  // One row per Pokemon: the spreads people use give a range.
  const by = new Map(); for (const s of list) { const v = Math.floor(s.base * (s.scarf ? 1.5 : 1)), k = s.name + s.scarf, r = by.get(k) || {...s, low: v, high: v}; r.low = Math.min(r.low, v); r.high = Math.max(r.high, v); by.set(k, r); }
  const rows = [...by.values()].sort((a, b) => b.high - a.high || b.low - a.low), body = el('tbody'), span = (r, x) => r.low === r.high ? String(r.high * x) : `${r.low * x}–${r.high * x}`;
  for (const s of rows) { const tr = el('tr'), name = el('td', 'who'); name.append(pic(s.sp, s.name), el('span', '', s.name + (s.scarf ? ', Scarf' : ''))); tr.append(name, el('td', 'n', span(s, 1)), el('td', 'n', span(s, 2))); body.append(tr); } $('sp-table').append(body);
} catch { $('sp-say').textContent = 'The sets couldn’t load. Open the site once with internet, then it works offline.'; }
