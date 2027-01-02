// Team builder page. The rules, suggestions and text formats are in team-logic.js; legality comes from
// the Showdown validator inside the Champions worker the battle page already uses.
import {createTeamLogic, FORMAT, STAT, MAX_POINTS, MAX_STAT, toID} from './team-logic.js';
import {createEvolve} from './team-evolve.js';
import {createTest} from './team-test.js';

const $ = id => document.getElementById(id);
const el = (tag, cls, ...kids) => { const x = document.createElement(tag); if (cls) x.className = cls; x.append(...kids.filter(k => k !== null && k !== undefined && k !== '')); return x; };
const button = (cls, onClick, ...kids) => { const b = el('button', cls, ...kids); b.type = 'button'; b.addEventListener('click', onClick); return b; };
const pct = x => x >= 0.1 ? Math.round(x * 100) + '%' : x >= 0.001 ? (x * 100).toFixed(1) + '%' : x > 0 ? '<0.1%' : '0%';
const DRAFT = 'team-builder-draft', SAVED = 'showdown_teams';
const store = {get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } }};

let L, state = {name: '', savedAs: '', sets: []}, slot = 0, tab = 'set', view = 'partners', before = null, verdict = null;
const samples = () => window.BATTLE_SAMPLE_TEAMS || [];
const nameOf = mon => L.mons.get(mon).n;
const say = (text, undo) => { $('tb-msg').replaceChildren(text); if (undo && before) $('tb-msg').append(' ', button('linkish', () => { state = before; before = null; slot = 0; changed(); say('Undone.'); }, 'Undo')); };
const keep = () => { before = structuredClone(state); };

// ---- small pieces ----
function sprite(mon, cls = '', form) {
  const m = L.mons.get(mon), img = el('img', 'tb-sprite ' + cls), base = `/sprites/gen5/${m.sp || m.id}.png`;
  img.alt = ''; if (cls === 's40' || cls === 's32') img.loading = 'lazy';
  // A few new Megas have no sprite in this site's set; they show the base Pokemon.
  img.addEventListener('error', () => { if (!img.src.endsWith(base)) img.src = base; }, {once: true});
  img.src = form ? `/sprites/gen5/${form}.png` : base;
  return img;
}
function itemIcon(id) { const i = el('span', 'tb-icon'), n = L.items[id]?.s || 0; i.style.backgroundPosition = `-${n % 16 * 24}px -${Math.floor(n / 16) * 24}px`; i.setAttribute('aria-hidden', 'true'); return i; }
const type = t => el('span', 'tb-type t-' + t, t);
const typeRow = list => el('span', 'tb-types', ...list.map(type));
const natureText = n => { const [p, m] = L.natures[n]; return p === undefined ? `${n} (no change)` : `${n} (+${STAT[p]}, −${STAT[m]})`; };
const moveInfo = m => ({P: 'Physical', S: 'Special', N: 'Status'})[m.c] + (m.p ? ` · ${m.p} power` : '');

// ---- the picker (Pokemon, items, moves) ----
let options = [], choose = null;
function pick({title, placeholder, list, note = '', onPick}) {
  options = list; choose = onPick;
  $('tb-pick-title').textContent = title; $('tb-search').value = ''; $('tb-search').placeholder = placeholder; $('tb-pick-note').textContent = note;
  $('tb-pick').showModal(); draw(); $('tb-list').scrollTop = 0;
  if (matchMedia('(pointer: fine)').matches) $('tb-search').focus();
}
function matches() {
  const words = $('tb-search').value.toLowerCase().split(/\s+/).map(toID).filter(Boolean);
  if (!words.length) return options;
  const first = words.join('');
  return options.filter(o => words.every(w => o.find.includes(w))).sort((a, b) => toID(b.name).startsWith(first) - toID(a.name).startsWith(first));
}
function draw() {
  const found = matches();
  $('tb-list').replaceChildren(...found.slice(0, 120).map(o => {
    const b = button('tb-opt', () => { $('tb-pick').close(); choose(o.value); }, ...o.draw());
    if (o.current) b.setAttribute('aria-current', 'true');
    return b;
  }), ...(found.length > 120 ? [el('p', 'small muted', `${found.length - 120} more. Type to narrow the list.`)] : []), ...(found.length ? [] : [el('p', 'muted', 'Nothing in Reg M-D matches that.')]));
}
$('tb-search').addEventListener('input', () => { draw(); $('tb-list').scrollTop = 0; });
$('tb-pick').addEventListener('keydown', e => {
  const rows = [...$('tb-list').querySelectorAll('button')], at = rows.indexOf(document.activeElement);
  if (e.key === 'Enter' && e.target === $('tb-search')) { e.preventDefault(); rows[0]?.click(); }
  if (e.key === 'ArrowDown') { e.preventDefault(); rows[Math.min(rows.length - 1, at + 1)]?.focus(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); at <= 0 ? $('tb-search').focus() : rows[at - 1].focus(); }
});
for (const d of document.querySelectorAll('.tb-dialog')) d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });

function pickMon(at) {
  const others = state.sets.filter((_, i) => i !== at), nums = new Set(others.map(s => L.mons.get(s.mon).num));
  pick({title: at < state.sets.length ? 'Change Pokémon' : 'Add a Pokémon', placeholder: 'Name, type, or ability',
    note: 'Each one comes with its most used tournament set when there is one. Percent: how many tournament teams use it.',
    list: L.data.mons.filter(m => !nums.has(m.num)).map(m => ({name: m.n, value: m.id, current: state.sets[at]?.mon === m.id,
      find: toID(m.n) + ' ' + m.t.map(toID).join(' ') + ' ' + m.a.join(' '),
      draw: () => [sprite(m.id, 's40'), el('span', 'grow', m.n, el('span', 'small', m.t.join(' / '))), el('span', 'side-n', m.c ? pct(L.usage(m.id)) : 'not seen')]})),
    onPick: mon => put(at, mon)});
}
function put(at, mon) {
  keep();
  const others = state.sets.filter((_, i) => i !== at);
  state.sets[at] = L.suggestSet(mon, others); slot = at; tab = 'set'; changed();
  say(L.mons.get(mon).u ? '' : `No tournament set for ${nameOf(mon)} in this data, so pick its moves and item yourself.`);
}
const shareOf = (list, id, n) => { const x = list?.find(([k]) => k === id); return x ? x[1] / n : 0; };
function pickItem() {
  const set = state.sets[slot], u = L.mons.get(set.mon).u, used = new Map(state.sets.filter((_, i) => i !== slot).map(s => [s.item, nameOf(s.mon)]));
  const list = Object.entries(L.items).filter(([, i]) => !i.mega || i.mega.some(m => (L.data.alias[m.from] || m.from) === set.mon)).map(([id, i]) => ({id, i, share: shareOf(u?.items, id, u?.n)}))
    .sort((a, b) => b.share - a.share || !!b.i.mega - !!a.i.mega || a.i.n.localeCompare(b.i.n));
  pick({title: `Item for ${nameOf(set.mon)}`, placeholder: 'Item name or effect', note: 'Item Clause: no two Pokémon can hold the same item. Percent: how often this Pokémon holds it on tournament teams.',
    list: list.map(({id, i, share}) => ({name: i.n, value: id, current: set.item === id, find: toID(i.n) + ' ' + toID(i.d),
      draw: () => [itemIcon(id), el('span', 'grow', i.n, el('span', 'small', used.has(id) ? `${used.get(id)} already holds this.` : i.d)), el('span', 'side-n', share ? pct(share) : '')]})),
    onPick: id => { set.item = id; changed(); }});
}
function pickMove(at) {
  const set = state.sets[slot], m = L.mons.get(set.mon), u = m.u;
  const list = m.m.map(i => L.data.moves[i]).filter(v => !set.moves.includes(v.id) || set.moves[at] === v.id).map(v => ({v, share: shareOf(u?.moves, v.id, u?.n)})).sort((a, b) => b.share - a.share || a.v.n.localeCompare(b.v.n));
  pick({title: `Move ${at + 1} for ${m.n}`, placeholder: 'Move, type, or effect', note: 'Percent: how often this Pokémon has the move on tournament teams.',
    list: list.map(({v, share}) => ({name: v.n, value: v.id, current: set.moves[at] === v.id, find: toID(v.n) + ' ' + toID(v.t) + ' ' + toID(moveInfo(v)) + ' ' + toID(v.d),
      draw: () => [type(v.t), el('span', 'grow', v.n, el('span', 'small', `${moveInfo(v)}. ${v.d}`)), el('span', 'side-n', share ? pct(share) : '')]})),
    onPick: id => { set.moves[at] = id; changed(); }});
}

// ---- the six slots ----
function renderSlots() {
  $('tb-slots').replaceChildren(...[0, 1, 2, 3, 4, 5].map(i => {
    const set = state.sets[i];
    if (!set) {
      const add = button('tb-mon tb-add', () => pickMon(state.sets.length), el('b', '', '+'), 'Add');
      add.setAttribute('aria-label', 'Add a Pokémon'); add.disabled = i > state.sets.length;
      return el('div', 'tb-slot', add);
    }
    const mega = L.megaOf(set), n = nameOf(set.mon);
    const b = button('tb-mon', () => { slot = i; tab = 'set'; render(); }, sprite(set.mon, '', mega?.sp), el('span', '', set.name || n),
      el('span', 'tb-it', set.item ? itemIcon(set.item) : '', el('span', '', set.item ? L.items[set.item].n : 'No item')));
    b.setAttribute('aria-pressed', String(i === slot && !!state.sets.length));
    if (verdict?.errors?.some(e => e.includes(set.name || n))) b.classList.add('is-bad');
    const x = button('tb-x', () => { keep(); state.sets.splice(i, 1); slot = Math.max(0, Math.min(slot, state.sets.length - 1)); changed(); say(`${n} removed.`, true); }, '×');
    x.setAttribute('aria-label', `Remove ${n}`);
    return el('div', 'tb-slot', b, x);
  }));
}

// ---- the set editor ----
const field = (label, ...kids) => el('div', 'tb-field', el('span', 'tb-label', label), ...kids);
function renderSet() {
  const box = $('tb-set'), set = state.sets[slot];
  if (!set) { box.replaceChildren(el('h3', '', 'Start with a Pokémon'), el('p', '', 'Pick one you want to build around. The builder then suggests partners from real tournament teams, each with a full set you can change.'), el('div', 'tb-actions', button('primary', () => pickMon(0), 'Pick a Pokémon'), button('', () => openText('paste'), 'Paste a team'))); return; }
  const m = L.mons.get(set.mon), mega = L.megaOf(set), u = m.u;
  const head = el('div', 'tb-head', sprite(set.mon, '', mega?.sp), el('div', '', el('h2', '', m.n), typeRow(mega ? mega.t : m.t),
    mega ? el('p', 'small muted', `Shown as ${mega.n}. Ability after it Mega Evolves: ${L.abilities[mega.a].n}. ${L.abilities[mega.a].d}`) : ''));
  const acts = el('div', 'tb-actions', button('', () => pickMon(slot), 'Change Pokémon'));
  if (u?.sets.length) acts.append(button('', () => { keep(); const next = L.suggestSet(set.mon, state.sets.filter((_, i) => i !== slot)); Object.assign(next, {form: set.form, name: set.name, gender: set.gender, shiny: set.shiny}); state.sets[slot] = next; changed(); say(`${m.n} has its most used free set again.`, true); }, 'Use the most used set'));

  const item = button('tb-pickbtn' + (set.item ? '' : ' empty'), pickItem, set.item ? itemIcon(set.item) : '', el('span', 'grow', set.item ? L.items[set.item].n : 'Choose an item'), el('span', 'side-n', set.item && u ? pct(shareOf(u.items, set.item, u.n)) : ''));
  item.setAttribute('aria-label', `Item: ${set.item ? L.items[set.item].n : 'none'}. Change`);
  const ability = el('select', ''); ability.setAttribute('aria-label', 'Ability');
  for (const a of m.a) { const s = shareOf(u?.abilities, a, u?.n), o = new Option(L.abilities[a].n + (s ? ` · ${pct(s)}` : ''), a); o.selected = a === set.ability; ability.add(o); }
  ability.addEventListener('change', () => { set.ability = ability.value; changed(); });
  const nature = el('select', ''); nature.setAttribute('aria-label', 'Nature');
  for (const n of Object.keys(L.natures).sort((a, b) => shareOf(u?.natures, b, u?.n) - shareOf(u?.natures, a, u?.n) || a.localeCompare(b))) { const s = shareOf(u?.natures, n, u?.n), o = new Option(natureText(n) + (s ? ` · ${pct(s)}` : ''), n); o.selected = n === set.nature; nature.add(o); }
  nature.addEventListener('change', () => { set.nature = nature.value; changed(); });
  const moves = el('div', 'tb-moves', ...set.moves.map((id, i) => {
    const v = L.moves.get(id), b = button('tb-pickbtn' + (v ? '' : ' empty'), () => pickMove(i), v ? type(v.t) : '', el('span', 'grow', v ? v.n : 'Choose a move'), el('span', 'side-n', v ? moveInfo(v) : ''));
    b.setAttribute('aria-label', `Move ${i + 1}: ${v ? v.n : 'none'}. Change`); return b;
  }));
  const seen = u ? `${m.n}: ${m.c.toLocaleString('en-US')} of ${L.total.toLocaleString('en-US')} tournament teams (${pct(L.usage(set.mon))}).${u.n < 20 ? ` Only ${u.n} set${u.n === 1 ? '' : 's'} to go by, so treat its percentages as a rough guide.` : ''}` : `${m.n} is legal but isn’t on any tournament team in this data.`;
  box.replaceChildren(head, acts, el('div', 'tb-two', field('Item', item, el('p', 'small muted', set.item ? L.items[set.item].d : '')), field('Ability', ability, el('p', 'small muted', L.abilities[set.ability].d))), field('Moves', moves), field('Nature', nature), pointsField(set, m, mega), el('p', 'small muted', seen));
}
function pointsField(set, m, mega) {
  const grid = el('div', 'tb-stats' + (mega ? ' mega' : '')), left = el('p', 'small', ''), speed = el('p', 'small muted', ''), source = el('p', 'small muted', ''), cells = [];
  const h = (t, c = '') => el('span', 'h ' + c, t);
  grid.append(h(''), h('Base', 'num'), h('Points, up to 32'), h(''), h(mega ? 'Before' : 'Lv 50', 'num')); if (mega) grid.append(h('Mega', 'num'));
  const refresh = () => {
    const used = set.sp.reduce((a, b) => a + b, 0), now = L.stats(set), after = mega && L.stats(set, mega.b), [plus, minus] = L.natures[set.nature];
    cells.forEach((c, i) => { c.range.value = set.sp[i]; if (document.activeElement !== c.num) c.num.value = set.sp[i]; c.range.setAttribute('aria-valuetext', `${set.sp[i]} points, ${now[i]} ${STAT[i]}`);
      c.now.textContent = now[i]; c.now.className = 'num total' + (i === plus ? ' good' : i === minus ? ' bad' : ''); if (after) c.after.textContent = after[i]; });
    left.textContent = `${used} of ${MAX_POINTS} points used${used < MAX_POINTS ? `, ${MAX_POINTS - used} left` : ''}.`;
    const s = (after || now)[5], fast = set.item === 'choicescarf' ? Math.floor(s * 1.5) : s, n = L.topSpeeds.length;
    speed.textContent = `Speed ${s}${fast !== s ? ` (${fast} with Choice Scarf)` : ''}: faster than ${L.outspeeds(fast)} of the ${n} most used Pokémon even if they put everything into Speed.`;
    const match = (m.sv || []).find(x => x[2].every((v, i) => v === set.sp[i]) && x[0] === set.nature), std = L.standardPoints(set);
    source.textContent = match ? `Spread from published team ${match[3]} (VGCPastes).` : std.every((v, i) => v === set.sp[i]) ? 'A standard spread, filled in as an estimate: tournament sheets don’t show stat points.' : '';
  };
  const change = (i, v) => { const free = MAX_POINTS - set.sp.reduce((a, b, k) => k === i ? a : a + b, 0); set.sp[i] = Math.max(0, Math.min(MAX_STAT, free, Math.round(+v) || 0)); refresh(); changed(true); };
  STAT.forEach((name, i) => {
    const range = el('input'), num = el('input'), now = el('span', 'num total'), after = el('span', 'num total');
    Object.assign(range, {type: 'range', min: 0, max: MAX_STAT, step: 1}); Object.assign(num, {type: 'number', min: 0, max: MAX_STAT, step: 1, inputMode: 'numeric'});
    range.setAttribute('aria-label', `${name} points`); num.setAttribute('aria-label', `${name} points, typed`);
    range.addEventListener('input', () => change(i, range.value)); num.addEventListener('input', () => change(i, num.value)); num.addEventListener('blur', refresh);
    cells.push({range, num, now, after}); grid.append(el('span', '', name), el('span', 'num base', String(m.b[i])), range, num, now); if (mega) grid.append(after);
  });
  refresh();
  const list = m.sv || [], wrap = field('Stat points', grid, left, speed);
  if (list.length) {
    const sel = el('select'); sel.setAttribute('aria-label', 'Published spreads'); sel.add(new Option(`Published spreads for ${m.n} (${list.length})`, ''));
    list.slice(0, 40).forEach((s, i) => sel.add(new Option(`${s[2].map((v, k) => v ? `${v} ${STAT[k]}` : '').filter(Boolean).join(' / ')} ${s[0]} · ${L.items[s[1]]?.n || 'no item'} · ${s[3]}`, i)));
    sel.addEventListener('change', () => { const s = list[sel.value]; if (!s) return; set.sp = [...s[2]]; set.nature = s[0]; changed(); });
    wrap.append(sel);
  }
  wrap.append(source);
  return wrap;
}

// ---- the help side ----
const VIEWS = {partners: 'Partners', matchups: 'Matchups', teams: 'Similar teams', test: 'Test', evolve: 'Evolve'};
function reasonText(r) {
  if (r.kind === 'use') return `On ${pct(r.share)} of tournament teams.`;
  if (r.kind === 'with') return `On ${pct(r.share)} of teams with ${r.names.length > 1 ? r.names.slice(0, -1).join(', ') + ' and ' + r.names.at(-1) : r.names[0]} (${r.both} of ${r.n}).`;
  if (r.kind === 'near') return `${r.n} ${r.n === 1 ? 'team shares' : 'teams share'} ${r.shared} of your Pokémon and ${r.n === 1 ? 'uses' : 'use'} it.`;
  if (r.kind === 'cover') return `Resists ${r.types.join(' and ')}, which your team is weak to.`;
  return `Brings ${r.move} for speed control.`;
}
function renderPartners() {
  const n = state.sets.length, full = n >= 6, out = full ? state.sets[slot] : null;
  const list = full ? L.partners(state.sets.filter(s => s !== out), 7).filter(p => p.mon.id !== out.mon).slice(0, 6) : L.partners(state.sets, 10);
  const add = p => {
    const back = view, name = p.mon.n;
    put(full ? slot : n, p.mon.id);
    if (matchMedia('(max-width: 900px)').matches) { tab = back; render(); }
    say(full ? `${name} took ${nameOf(out.mon)}’s place.` : `${name} added.`, true);
  };
  return [el('h3', '', full ? `Who could replace ${nameOf(out.mon)}` : n ? 'Pokémon that fit your team' : 'Most used Pokémon'), full ? el('p', 'small muted', 'Select another Pokémon above to see replacements for it.') : '',
    el('ul', 'tb-rows', ...list.map(p => { const b = button('', () => add(p), full ? 'Swap in' : 'Add'); b.setAttribute('aria-label', `${full ? 'Swap in' : 'Add'} ${p.mon.n}`);
      return el('li', 'tb-row', sprite(p.mon.id, 's40'), el('div', 'grow', el('strong', '', p.mon.n), el('span', 'small', p.reasons.map(reasonText).join(' '))), b); })),
    el('p', 'small muted', 'An estimate from who appears together on tournament teams and from type matchups. No battles were played to make it.'), ...(n ? renderRoles() : [])];
}
function renderRoles() {
  return [el('h3', '', 'What the team brings'), el('dl', 'tb-roles', ...L.roles(state.sets).flatMap(r => [el('dt', '', r.name), el('dd', '', r.who.length ? [...new Set(r.who.map(w => nameOf(w.mon) + (w.move === r.name ? '' : ` (${w.move})`)))].join(', ') : 'None')]))];
}
const times = x => ({0: '0', 0.25: '¼', 0.5: '½', 1: '·', 2: '2', 4: '4'}[x] ?? String(x));
function renderMatchups() {
  if (!state.sets.length) return [el('h3', '', 'Matchups'), el('p', '', 'Add a Pokémon to see what hurts your team.')];
  const rows = L.weaknesses(state.sets), hot = L.sharedWeak(rows), hotNames = new Set(hot.map(r => r.type)), gaps = L.uncovered(state.sets), bad = L.threats(state.sets);
  const head = el('tr', '', el('td'), ...state.sets.map(s => { const th = el('th', '', sprite(s.mon, 's32', L.megaOf(s)?.sp)); th.scope = 'col'; th.querySelector('img').alt = nameOf(s.mon); return th; }));
  const table = el('table', 'tb-grid', el('thead', '', head), el('tbody', '', ...rows.map(r => {
    const th = el('th', '', type(r.type)); th.scope = 'row';
    return el('tr', hotNames.has(r.type) ? 'hot' : '', th, ...r.x.map(x => el('td', x > 1 ? 'w' : x < 1 ? 'r' : 'n', times(x))));
  })));
  return [el('h3', '', 'Weaknesses'), el('p', '', hot.length ? `Watch for ${hot.slice(0, 4).map(r => `${r.type} (${r.weak} weak, ${r.resist} resist)`).join(', ')}.` : 'No attack type hits more of your team than resists it.'),
    el('div', 'tb-scroll', table), el('p', 'small muted', 'How much damage each attack type does, times normal. Abilities count, resist berries don’t, and Mega Stone holders are shown Mega Evolved.'),
    el('h3', '', 'Your attacks'), el('p', '', gaps.length === L.types.length ? 'No attacking moves yet.' : gaps.length ? 'Nothing hits these types super effectively:' : 'You hit every type super effectively.'), gaps.length && gaps.length < 18 ? typeRow(gaps) : '',
    el('h3', '', 'Common Pokémon to plan for'), bad.length ? el('ul', 'tb-rows', ...bad.slice(0, 8).map(t => {
      const names = t.hits.map((h, i) => h && `${nameOf(state.sets[i].mon)} (${h.move.n}${h.x >= 4 ? ', ×4' : ''})`).filter(Boolean);
      const back = t.answers.map((a, i) => a.length && nameOf(state.sets[i].mon)).filter(Boolean);
      return el('li', 'tb-row', sprite(t.mon.id, 's40'), el('div', 'grow', el('strong', '', t.name), el('span', 'small', `Hits ${names.join(', ')} super effectively. ${back.length ? `${back.join(', ')} can hit back, but ${back.length > 1 ? 'are' : 'is'} also weak to it.` : 'None of yours hits it super effectively.'}`)));
    })) : el('p', '', 'None of the 50 most used Pokémon beats your team on types alone.'),
    el('p', 'small muted', 'An estimate from types and usual moves only. It doesn’t know damage, speed, items or how you play.')];
}
function renderTeams() {
  const list = L.similar(state.sets, samples());
  return [el('h3', '', 'Published teams like yours'), state.sets.length ? list.length ? el('ul', 'tb-rows', ...list.map(({team, line, shared}) => {
    const c = team.credit, a = el('a', '', 'Paste'); a.href = team.source; a.target = '_blank'; a.rel = 'noopener noreferrer';
    return el('li', 'tb-row', el('div', 'grow', el('strong', '', `${team.id} · ${c.owner}`), el('span', 'tb-line', ...line.map(m => { const s = sprite(m, 's32'); s.alt = nameOf(m); if (!shared.includes(m)) s.style.opacity = '.55'; return s; })), el('span', 'small', `Shares ${shared.length}. `, [c.event, c.rank, c.date].filter(Boolean).join(', ') + '. ', a)),
      (() => { const b = button('', () => load(L.unpack(team.packed), team.name, `${team.name} loaded.`), 'Load'); b.setAttribute('aria-label', `Load ${team.name}`); return b; })());
  })) : el('p', '', 'No published team on this site shares two of your Pokémon.') : el('p', '', 'Add a Pokémon to find teams that use it.'),
  el('p', 'small muted', 'From the VGCPastes Repository, credited to the players who shared them.')];
}
// Made on first use and kept, so a run and its results survive switching tabs.
let evolver = null;
function renderEvolve() {
  evolver ||= createEvolve(L, {el, button, sprite, samples, team: () => state.sets, legal: () => !!verdict?.errors && !verdict.errors.length, checking: () => state.sets.length === 6 && !verdict,
    started: () => tester?.release(),
    use: change => { keep(); state.sets = structuredClone(change.sets); slot = change.slot; changed(); say(`Now using: ${change.text}.`, true); }});
  return evolver.view();
}
let tester = null;
function renderTest() {
  tester ||= createTest(L, {play: id => { if (save()) location.href = `./battle.html?saved=${encodeURIComponent(state.savedAs)}&foe=${encodeURIComponent(id)}`; }, el, button, sprite, samples, team: () => state.sets, legal: () => !!verdict?.errors && !verdict.errors.length, checking: () => state.sets.length === 6 && !verdict,
    pickFoe: done => pickTeam('Plan against', t => done({id: t.id || '', name: t.name, credit: t.credit, sets: L.unpack(t.packed).sets}), t => L.unpack(t.packed).sets.length === 6)});
  return tester.view();
}
// Built once, then only the pressed state changes, so glass.js can slide its highlight.
function seg(box, entries, current, onPick) {
  if (!box.querySelector('button')) box.append(...entries.map(([k, label]) => { const b = button('', () => onPick(k), label); b.dataset.k = k; return b; }));
  for (const b of box.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.k === current));
}
function renderSide() {
  seg($('tb-seg'), Object.entries(VIEWS), view, k => { view = k; if (tab !== 'set') tab = k; render(); });
  seg($('tb-tabs'), [['set', 'Set'], ['partners', 'Partners'], ['matchups', 'Matchups'], ['teams', 'Teams'], ['test', 'Test'], ['evolve', 'Evolve']], tab, k => {
    tab = k; if (k !== 'set') view = k; render();
    const top = scrollY + document.querySelector('.tb-main').getBoundingClientRect().top - $('tb-tabs').offsetHeight - 16; // start each tab at its top
    if (scrollY > top) scrollTo({top});
  });
  $('tb').dataset.tab = tab;
  $('tb-view').replaceChildren(...{partners: renderPartners, matchups: renderMatchups, teams: renderTeams, test: renderTest, evolve: renderEvolve}[view]().filter(Boolean));
}

// ---- legality: one question at a time to the validator, always about the newest team ----
let worker = null, ready = false, asking = null, want = null, timer = 0;
function ask() {
  clearTimeout(timer);
  if (!state.sets.length) { verdict = null; want = null; return renderStatus(); }
  want = L.exportTeam(state.sets); verdict = null;
  timer = setTimeout(send, 150);
}
function send() {
  if (!worker) {
    try { worker = new Worker('./champions.worker.js', {type: 'module'}); } catch { return broken(); }
    worker.onmessage = ({data}) => {
      if (data.type === 'ready') { ready = true; return send(); }
      if (data.type !== 'validation' && data.type !== 'error') return;
      const text = asking; asking = null;
      if (text === want) { want = null; verdict = data.type === 'error' ? {failed: true} : {errors: joinNotes(data.validation.errors || []).filter(e => state.sets.length === 6 || !/full team of six|at least \d+ Pok/i.test(e))}; renderStatus(); renderSlots(); }
      else if (want) send();
    };
    worker.onerror = broken;
  }
  if (ready && !asking && want) { asking = want; worker.postMessage({type: 'validate', paste: asking}); }
}
function broken() { verdict = {failed: true}; want = null; asking = null; renderStatus(); }
function renderStatus() {
  const n = state.sets.length, p = $('tb-legal'), todo = L.gaps(state.sets), errors = verdict?.errors || [];
  p.className = '';
  if (!n) p.textContent = '0 of 6 Pokémon. Pick one to start.';
  else if (verdict?.failed) p.textContent = `${n} of 6 Pokémon. The legality check couldn’t load; reload the page to try again.`;
  else if (!verdict) p.textContent = `${n} of 6 Pokémon. Checking the rules…`;
  else if (errors.length) { p.className = 'bad'; p.textContent = `Not legal yet: ${errors.length} ${errors.length === 1 ? 'problem' : 'problems'}.`; }
  else if (n < 6) p.textContent = `${n} of 6 Pokémon. No rule problems so far.`;
  else { p.className = 'ok'; p.textContent = 'Legal in Reg M-D, checked with the Pokémon Showdown validator.'; }
  // The validator's own list already names empty sets; show unfinished business only when it doesn't.
  const lines = [...errors.map(t => ['bad', t]), ...todo.filter(t => !/no moves/.test(t.text) || !errors.length).map(t => ['todo', t.text])];
  $('tb-errors').hidden = !lines.length; $('tb-errors').replaceChildren(...lines.map(([c, t]) => el('li', c, t)));
  $('tb-fill').hidden = !n || n === 6; $('tb-copy').disabled = !n; $('tb-save').disabled = !n; $('tb-play').disabled = n < 6 || !verdict || errors.length > 0;
  if (view === 'evolve') evolver?.refresh();
  if (view === 'test') tester?.refresh();
}

function render() { renderSlots(); renderSet(); renderSide(); renderStatus(); }
function changed(pointsOnly) {
  store.set(DRAFT, JSON.stringify(state)); ask();
  if (pointsOnly === true) return renderStatus();
  if ($('tb-name').value !== state.name) $('tb-name').value = state.name;
  render();
}
function load({sets, notes}, name, message) {
  if (!sets.length) return false;
  keep(); state = {name: name || '', savedAs: '', sets}; slot = 0; changed();
  say([message, ...notes].join('\n'), true); scrollTo({top: 0}); return true;
}

// ---- text in and out ----
let textMode = 'paste';
function openText(mode, note = '') {
  textMode = mode; const box = $('tb-textarea');
  $('tb-text-title').textContent = mode === 'paste' ? 'Paste a team' : 'Showdown text';
  box.value = mode === 'paste' ? '' : L.exportTeam(state.sets); box.readOnly = mode !== 'paste';
  box.placeholder = 'Paste the text from Showdown’s Import/Export or from a PokePaste page';
  $('tb-text-note').textContent = note || (mode === 'paste' ? 'This replaces the team on the page. You can undo it.' : '');
  $('tb-text-go').textContent = mode === 'paste' ? 'Load team' : 'Copy text';
  $('tb-text').showModal(); box.focus(); if (mode !== 'paste') box.select();
}
async function copy() {
  const text = L.exportTeam(state.sets); let done = false;
  try { await navigator.clipboard.writeText(text); done = true; } catch {}
  if (!done && $('tb-text').open) { $('tb-textarea').select(); try { done = document.execCommand('copy'); } catch {} }
  if (done) say(verdict?.errors?.length ? 'Copied, but the team isn’t legal yet.' : state.sets.length < 6 ? `Copied ${state.sets.length} of 6 Pokémon.` : 'Copied. Paste it into Showdown’s Import/Export box.');
  return done;
}
$('tb-copy').addEventListener('click', async () => { if (!await copy()) openText('copy', 'Press “Copy text”, or select the text and copy it yourself.'); });
$('tb-paste').addEventListener('click', () => openText('paste'));
$('tb-text-go').addEventListener('click', async () => {
  if (textMode !== 'paste') { if (await copy()) $('tb-text').close(); return; }
  if (load(L.importTeam($('tb-textarea').value), '', 'Team loaded.')) $('tb-text').close();
  else $('tb-text-note').textContent = 'No Reg M-D Pokémon found in that text. Copy the whole team, from the first name to the last move.';
});
document.addEventListener('paste', e => {
  if (!L || e.target.closest?.('input, textarea, dialog')) return;
  const text = e.clipboardData?.getData('text') || '';
  if (/^\s*Ability:/m.test(text) && load(L.importTeam(text), '', 'Pasted team loaded.')) e.preventDefault();
});

// ---- saved teams: the same list the battle page and "My teams" use ----
const savedLines = () => (store.get(SAVED) || '').split('\n').filter(Boolean);
const parseLine = line => { const bar = line.indexOf('|'), head = line.slice(0, bar), b = head.indexOf(']'), full = b >= 0 ? head.slice(b + 1) : head; return {format: b >= 0 ? head.slice(0, b) : '', full, name: full.slice(full.lastIndexOf('/') + 1), packed: line.slice(bar + 1)}; };
const mine = () => savedLines().map(parseLine).filter(t => t.format === FORMAT);
$('tb-name').addEventListener('input', () => { state.name = $('tb-name').value; store.set(DRAFT, JSON.stringify(state)); });
function save() {
  const base = state.name.replace(/[|\]\s/]+/g, ' ').trim() || state.sets.slice(0, 2).map(s => nameOf(s.mon)).join(' and ');
  const lines = savedLines(), at = state.savedAs ? lines.findIndex(l => { const t = parseLine(l); return t.format === FORMAT && t.full === state.savedAs; }) : -1;
  const folder = at >= 0 ? state.savedAs.slice(0, state.savedAs.lastIndexOf('/') + 1) : '', taken = new Set(lines.filter((_, i) => i !== at).map(l => parseLine(l).full));
  let full = folder + base; for (let i = 2; taken.has(full); i++) full = `${folder}${base} ${i}`;
  const line = `${FORMAT}]${full}|${L.pack(state.sets)}`;
  if (at >= 0) lines[at] = line; else lines.push(line);
  if (!store.set(SAVED, lines.join('\n'))) { say('This browser wouldn’t save it. Copy the text instead.'); return false; }
  state.savedAs = full; state.name = full.slice(folder.length); $('tb-name').value = state.name; store.set(DRAFT, JSON.stringify(state));
  const a = el('a', '', 'battle page'); a.href = './battle.html';
  const where = el('span', ''), S = window.SiteSync;
  $('tb-msg').replaceChildren(`${at >= 0 ? 'Updated' : 'Saved'} “${state.name}” in this browser. It’s in the team list on the `, a, '. ', where);
  if (S?.active()) { where.textContent = 'Saving to your server…'; S.syncNow({quiet: true, reload: false}).then(() => { where.textContent = /failed/i.test(S.state.note) ? S.state.note : S.state.conflict ? '' : 'Saved to your server too.'; }); }
  return true;
}
$('tb-save').addEventListener('click', save);
$('tb-play').addEventListener('click', () => { if (save()) location.href = './battle.html?saved=' + encodeURIComponent(state.savedAs); });
// The validator puts details such as "(You have more than 1 Focus Sash)" on a line of their own.
function joinNotes(errors) { const out = []; for (const e of errors) { if (out.length && /^\s*\(/.test(e)) out[out.length - 1] += ' ' + e.trim(); else out.push(e); } return out; }
function openSaved(t) { if (load(L.unpack(t.packed), t.name, `“${t.name}” opened.`)) { state.savedAs = t.full; store.set(DRAFT, JSON.stringify(state)); } else say('That team has no Reg M-D Pokémon in it.'); }
$('tb-open').addEventListener('click', () => pickTeam('Open a team', t => t.credit ? load(L.unpack(t.packed), t.name, `${t.name} loaded.`) : openSaved(t)));
function pickTeam(title, done, fits = () => true) {
  const list = [...mine().filter(fits).map(t => ({name: t.name || 'Untitled', packed: t.packed, sub: 'Saved in this browser', go: () => done(t)})),
    ...samples().filter(t => t.format === FORMAT && t.credit && fits(t)).map(t => ({name: t.name, packed: t.packed, sub: t.credit.owner, go: () => done(t)}))];
  pick({title, placeholder: 'Team name or Pokémon', note: 'Published teams are from the VGCPastes Repository.', onPick: go => go(),
    list: list.map(t => { const line = t.packed.split(']').map(p => { const f = p.split('|'); return L.find(f[1] || f[0]); }).filter(Boolean); return {name: t.name, value: t.go, find: toID(t.name) + ' ' + line.map(m => toID(nameOf(m.mon))).join(' '), draw: () => [el('span', 'grow', t.name, el('span', 'small', t.sub), el('span', 'tb-line', ...line.map(m => sprite(m.mon, 's32'))))]}; })});
}
$('tb-new').addEventListener('click', () => { if (!state.sets.length && !state.name) return pickMon(0); keep(); state = {name: '', savedAs: '', sets: []}; slot = 0; tab = 'set'; changed(); say('Started a new team.', true); });
$('tb-fill').addEventListener('click', () => { keep(); const had = state.sets.length; state.sets = L.fill(state.sets); changed(); say(`Added ${state.sets.slice(had).map(s => nameOf(s.mon)).join(', ')}. These are suggestions from tournament teams, so check that the plan suits you.`, true); });

// ---- start ----
window.SiteSync?.boot();
try {
  const response = await fetch('./team-data.json'); if (!response.ok) throw Error(response.status);
  const data = await response.json(); if (data.format !== FORMAT) throw Error('other format');
  L = createTeamLogic(data);
  const day = d => new Date(d + 'T12:00').toLocaleDateString('en-US', {month: 'short', day: 'numeric'}), s = data.source;
  const link = el('a', '', 'Limitless'); link.href = 'https://play.limitlesstcg.com/tournaments?game=VGC'; link.target = '_blank'; link.rel = 'noopener noreferrer';
  const credits = el('a', '', 'Sources and credits'); credits.href = './credits.html';
  $('tb-foot').replaceChildren(`Percentages count ${s.teams.toLocaleString('en-US')} public team sheets from ${s.events} online tournaments on `, link, `, ${day(s.from)} to ${day(s.to)}. They don’t update by themselves. Drafted with AI help. `, credits, '.');
  const params = new URLSearchParams(location.search), sample = samples().find(t => t.id === params.get('sample')), saved = params.has('saved') && mine().find(t => t.full === params.get('saved'));
  try { const d = JSON.parse(store.get(DRAFT)); if (d?.sets?.every(x => L.mons.has(x.mon) && x.moves?.length === 4 && x.sp?.length === 6 && L.natures[x.nature] && L.abilities[x.ability] && (!x.item || L.items[x.item]) && x.moves.every(m => !m || L.moves.has(m)))) state = {name: d.name || '', savedAs: d.savedAs || '', sets: d.sets.slice(0, 6)}; } catch {}
  if (params.size) history.replaceState(null, '', location.pathname);
  if (sample) load(L.unpack(sample.packed), sample.name, `${sample.name} loaded.`); else if (saved) openSaved(saved); else changed();
} catch (error) {
  console.error(error);
  $('tb-legal').textContent = 'The format data didn’t load. Reload the page to try again.';
}
