// The team builder's Evolve tab: the controls and results. The search is in evolve-run.js, the games in evolve.worker.js.
import {evolve, compare, latest, timeline, matchups, likely, SIZES, CHALLENGERS} from './evolve-run.js';
import {metaTeams, differences} from './evolve-logic.js';

export const BOT_BYTES = 114e6; // roughly; only for the loading bar
const GENERATIONS = 10, KEY = 'team-evolve-last', percent = x => Math.round(x * 100) + '%';
const signed = x => { const n = Math.round(x * 100); return n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0'; }, error = (w, n) => { const p = w / n; return 1.96 * Math.sqrt(Math.max(p * (1 - p), 0.02) / n); };
const store = {get: () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } }, set: v => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch {} }};
export const helperCount = () => { const n = navigator.hardwareConcurrency || 2; return matchMedia('(pointer: coarse)').matches || n < 8 ? 1 : n < 12 ? 2 : 3; };

const clock = ms => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export function startHelper(onNews) {
  const w = new Worker(new URL('./evolve.worker.js', import.meta.url), {type: 'module'}), waiting = new Map(); let id = 0, dead = null;
  const fail = message => { dead = Error(message); for (const p of waiting.values()) p.reject(dead); waiting.clear(); };
  let up; const ready = new Promise((resolve, reject) => { up = {resolve, reject}; }); ready.catch(() => {});
  w.onmessage = ({data}) => {
    if (data.played || data.board || data.loading) return onNews(data);
    if (data.ready) return up.resolve();
    if (data.failed) { up.reject(Error(data.failed)); return fail(data.failed); }
    const p = waiting.get(data.id); if (!p) return; waiting.delete(data.id); data.error ? p.reject(Error(data.error)) : p.resolve(data.out);
  };
  w.onerror = e => { const m = e.message || 'The practice bot could not start.'; up.reject(Error(m)); fail(m); };
  return {ready, stop: () => { w.terminate(); fail('stopped'); }, ask: (kind, msg) => dead ? Promise.reject(dead) : new Promise((resolve, reject) => { waiting.set(++id, {resolve, reject}); w.postMessage({id, kind, ...msg}); })};
}

/** page: {el, button, sprite, samples, team() -> sets, legal() -> bool, checking() -> bool, use(change)}. */
export function createEvolve(L, {el, button, sprite, samples, team, legal, checking, use}) {
  const locked = new Set() /* Pokemon ids */, open = new Set() /* generations unfolded */; let run = null, mode = 'all', size = helperCount() > 1 ? 'normal' : 'quick', meta = null, drawn = '';
  const svg = (tag, attrs = {}, text) => { const x = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) x.setAttribute(k, v); if (text !== undefined) x.textContent = text; return x; };
  const nameOf = id => L.mons.get(id).n, pic = (mon, cls = 's32') => { const i = sprite(mon, cls); i.alt = nameOf(mon); i.title = i.alt; return i; }, same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const group = (label, entries, get, set) => { const box = el('div', 'seg tb-mode'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', label); for (const [k, text] of entries) { const b = button('', () => { set(k); refresh(); }, text); b.dataset.k = k; box.append(b); } box.show = () => { for (const b of box.children) b.setAttribute('aria-pressed', String(b.dataset.k === get())); }; return box; };
  const intro = el('p', '', `Your team evolves in generations. Each one tries ${CHALLENGERS} small changes, plays them against the meta (40 published tournament teams), and keeps the best if it looks like a real gain.`);
  const keepBox = el('div', 'tb-keep'), modeBox = group('What to change', [['all', 'Anything'], ['swaps', 'Pokémon'], ['tweaks', 'Sets and moves']], () => mode, k => { mode = k; }), sizeBox = group('Games per generation', [['quick', 'Quick'], ['normal', 'Normal'], ['long', 'Long']], () => size, k => { size = k; }), sizeNote = el('p', 'small muted');
  const start = button('primary', () => begin(false), 'Evolve'), more = button('primary', () => begin(true), 'Keep evolving'), stop = button('', halt, 'Stop'), check = button('', () => verify(), 'Run the final check');
  const setup = el('details', 'tb-evset', el('summary', '', 'Settings'), el('h4', '', 'What to change'), modeBox, el('h4', '', 'Games per generation'), sizeBox, sizeNote, el('h4', '', 'Keep these'), el('p', 'small muted', 'Evolve won’t touch the Pokémon you select.'), keepBox); setup.open = true;
  const live = el('div', 'tb-live'), dots = el('div', 'tb-dots'), pulse = el('p', 'tb-pulse small muted'), line = el('p', 'tb-evline'), bar = el('progress'), nowBox = el('div', 'tb-now'), chart = el('figure', 'tb-evchart'), verdict = el('div', 'tb-check'), list = el('ol', 'tb-gens');
  line.setAttribute('role', 'status'); bar.setAttribute('aria-label', 'Progress'); bar.max = 1;
  const foot = el('p', 'small muted', 'The site’s bot plays both sides, with open team sheets, best of one, so treat the numbers as a hint. Teams that look like more tournament line-ups come up more often. A win rate only counts games played after a team was picked. It all runs on your device, works offline once the site is saved, and is kept here if you close the page.');
  const box = el('div', '', el('h3', '', 'Evolve'), intro, setup, el('div', 'tb-actions tb-evgo', start, more, stop, check), line, bar, pulse, verdict, chart, nowBox, live, dots, list, foot);

  // The last run is kept in this browser, so a phone that drops the page doesn't lose it.
  const old = store.get(); if (old?.v === 1 && old.gens?.length && old.gens.every(g => g.sets?.length === 6 && g.sets.every(s => L.mons.has(s.mon)) && g.tried.every(t => t.sets.every(s => L.mons.has(s.mon)))) && old.field === field()) run = {live: false, gens: old.gens, check: old.check, state: null, error: '', helpers: [], played: 0, results: [], why: old.why || 'stopped', restored: true}; setup.open = !run;
  function field() { meta ||= metaTeams(L, samples()); return meta.map(t => t.id).join(); }
  const save = () => { if (run?.gens.length) store.set({v: 1, field: field(), gens: run.gens, check: run.check, why: run.why}); };

  const end = r => { r.live = false; for (const h of r.helpers) h.stop(); r.helpers = []; clearInterval(r.clock); r.awake?.release().catch(() => {}); };
  function halt() { if (!run?.live) return; run.why = 'stopped'; end(run); save(); refresh(); }
  /** Starts the helpers for `me`. False when it was stopped meanwhile. */
  async function ready(me) {
    const news = who => data => {
      me.news = performance.now(); me.dirty = true;
      if (data.loading) me.loaded.set(who, data.loading);
      if (data.board && me === run && (who === 0 || !me.board)) me.board = data.board;
      if (data.played) { me.played++; if (data.tag >= -1) { me.results.push(data); if (me.results.length > 48) me.results.shift(); } }
    };
    me.clock = setInterval(() => { if (me !== run) return; if (me.dirty) { me.dirty = false; refresh(); } else beat(); }, 250);
    me.helpers = [startHelper(news(0))]; await me.helpers[0].ready; if (!me.live) return false;
    // The first helper downloads the bot; the others then read it from the browser's cache.
    while (me.helpers.length < helperCount()) me.helpers.push(startHelper(news(me.helpers.length)));
    me.awake = await navigator.wakeLock?.request('screen').catch(() => null); // a phone that sleeps stops the games
    if (!me.live) { me.awake?.release().catch(() => {}); return false; } return true;
  }
  const fresh = (gens, check) => ({live: true, gens, check, state: null, error: '', why: '', helpers: [], played: 0, at: performance.now(), from: performance.now(), news: performance.now(), loaded: new Map(), results: [], checking: null});
  const seed = () => Math.floor(Math.random() * 2 ** 31);
  async function begin(carry) {
    halt(); const from = carry && run?.gens.length ? run.gens : [], sets = from.length ? latest(from) : structuredClone(team()), me = run = fresh(from.slice(), null); me.sets = sets; setup.open = false; open.clear(); drawn = ''; live.replaceChildren(); refresh();
    try {
      field(); if (!await ready(me)) return;
      const out = await evolve({L, sets, meta, helpers: me.helpers.map(h => h.ask), seed: seed(), games: SIZES[size], generations: GENERATIONS, from: me.gens, stopped: () => !me.live,
        options: now => ({locked: new Set(now.flatMap((s, i) => locked.has(s.mon) ? [i] : [])), swaps: mode !== 'tweaks', tweaks: mode !== 'swaps', perSlot: helperCount() > 1 ? 8 : 5}),
        onUpdate: s => { if (me.state?.phase !== s.phase || me.state?.now !== s.now) me.from = performance.now(); if (s.gens.length > me.gens.length) { me.gens = s.gens.slice(); me.results = []; if (me === run) save(); } me.state = {...s}; me.dirty = true; me.news = performance.now(); }});
      if (!me.live) return; me.gens = out.gens.slice(); me.why = out.phase; me.state = null;
      if (timeline(me.gens).some(p => p.kept)) await finalCheck(me);
    } catch (e) { if (me.live) me.error = e.message; }
    if (me.live) { end(me); if (me === run) save(); }
    if (me === run) refresh();
  }
  /** First team against last team on fresh games: the number to trust. */
  async function finalCheck(me) {
    me.from = performance.now(); me.results = []; me.board = null; const first = me.gens[0].sets, last = latest(me.gens), games = Math.max(120, SIZES[size] * 2);
    const put = out => { me.checking = {...out, sets: last}; me.dirty = true; me.news = performance.now(); };
    put({first: [0, 0], last: [0, 0], mean: 0, half: 1, total: games}); const out = await compare({L, first, last, meta, helpers: me.helpers.map(h => h.ask), seed: seed(), games, stopped: () => !me.live, onUpdate: put});
    if (out.last[1]) me.check = {...out, sets: last, done: out.last[1] >= games * 0.9}; me.checking = null;
  }
  async function verify() {
    if (run?.live || !run?.gens.length) return; const why = run.why, me = run = fresh(run.gens, run.check); me.why = why; refresh();
    try { if (await ready(me)) await finalCheck(me); } catch (e) { if (me.live) me.error = e.message; }
    if (me.live) end(me); me.checking = null; me.why = why; if (me === run) { save(); refresh(); }
  }

  // ---- what is happening right now ----
  const bars = new Map(); // one node per Pokemon on the board, so HP bars slide instead of jumping
  function monNode(key, set, m) {
    let n = bars.get(key);
    if (!n) { const hp = el('span', 'hp', el('i')), pic = sprite(set.mon, 's40', m.mega ? L.megaOf(set)?.sp : undefined); pic.alt = L.mons.get(set.mon).n; n = {node: el('span', 'tb-lmon', pic, hp), fill: hp.firstChild, pic, mega: m.mega}; bars.set(key, n); }
    if (m.mega && !n.mega) { n.mega = true; const next = sprite(set.mon, 's40', L.megaOf(set)?.sp); next.alt = n.pic.alt; n.pic.replaceWith(next); n.pic = next; }
    n.node.className = 'tb-lmon' + (m.on ? ' on' : '') + (m.hp <= 0 ? ' out' : ''); n.fill.style.width = Math.max(0, m.hp * 100) + '%'; n.fill.className = m.hp > 0.5 ? '' : m.hp > 0.2 ? 'mid' : 'low';
    return n.node;
  }
  const sidesNow = tag => run.checking ? (tag < 0 ? run.gens[0].sets : run.checking.sets) : tag < 0 ? run.state?.now?.sets : run.state?.now?.rows[tag]?.change.sets;
  const titleNow = tag => run.checking ? (tag < 0 ? 'Your first team' : 'The evolved team') : tag < 0 ? (run.gens.length ? `Generation ${run.gens.length}` : 'Your team') : run.state.now.rows[tag].change.text;
  function drawBoard() {
    const b = run?.board; live.hidden = !(run?.live && b && (run.checking || run.state?.phase === 'play')); if (live.hidden) return;
    const own = sidesNow(b.tag), foe = meta[b.foe]; if (!own || !foe) { live.hidden = true; return; }
    const game = `${run.gens.length}/${!!run.checking}/${b.tag}/${b.foe}/${b.at}`; if (run.game !== game || b.turn < run.turn) { bars.clear(); run.game = game; } run.turn = b.turn;
    const side = (name, sets, team, k) => el('div', 'tb-lside', el('strong', '', name), el('div', 'tb-lmons', ...team.mons.map(m => ({m, o: m.on ? 0 : 1})).sort((x, y) => x.o - y.o).map(({m}) => monNode(k + m.slot, sets[m.slot], m))));
    const who = m => L.mons.get((m.mine ? own : foe.sets)[m.slot]?.mon)?.n;
    live.replaceChildren(el('p', 'small muted', `One of the games, live. Turn ${Math.max(1, b.turn)}`), side(titleNow(b.tag), own, b.mine, 'a'), side(foe.credit.owner, foe.sets, b.theirs, 'b'),
      el('p', 'tb-lmoves small', b.moves.length ? b.moves.slice(-4).map(m => `${who(m)} used ${m.move}`).join(' · ') : 'Choosing moves…'));
  }
  function drawDots() {
    dots.hidden = !run?.live || !run.results.length; if (dots.hidden) return;
    dots.setAttribute('role', 'img'); const w = run.results.filter(r => r.won === 1).length; dots.setAttribute('aria-label', `Last ${run.results.length} games: ${w} won`);
    dots.replaceChildren(...run.results.map(r => el('i', r.won === 1 ? 'w' : r.won === 0 ? 'l' : '')));
  }
  function beat() {
    pulse.hidden = !run?.live; if (pulse.hidden) return;
    const now = performance.now(), quiet = (now - run.news) / 1000, s = run.state, c = run.checking, parts = [`Running ${clock(now - run.at)}`], [done, total] = c ? [c.last[1], c.total] : s?.phase === 'play' ? [s.done, s.total] : [0, 0];
    if (done >= 16) { const left = Math.max(1, Math.round((now - run.from) / done * (total - done) / 6e4)); parts.push(`about ${left} min left in this ${c ? 'check' : 'generation'}`); }
    parts.push(quiet < 3 ? 'working' : quiet < 45 ? `last news ${Math.round(quiet)} s ago, still working` : `nothing for ${clock(quiet * 1000)}. If this device is asleep or low on memory, press Stop and then Keep evolving`);
    pulse.textContent = parts.join(' · ') + '.'; pulse.classList.toggle('is-live', quiet < 3);
  }

  // ---- the generation being played ----
  function drawNow() {
    const n = run?.live && !run.checking && run.state?.now; nowBox.hidden = !n || run.state.phase !== 'play'; if (nowBox.hidden) return;
    const rate = t => t.games ? percent(t.wins / t.games) : '–', row = (image, name, t, note, cls) => el('li', cls, image, el('span', 'grow', name, note ? el('span', 'small muted', note) : ''), el('b', '', rate(t)), el('span', 'small muted tb-n', `${t.games} games`));
    const lead = n.rows.filter(r => !r.out && r.s.n >= 16).sort((a, b) => likely(b.s) - likely(a.s))[0];
    nowBox.replaceChildren(el('h4', '', `Generation ${n.n}: who beats the meta more?`), el('ul', 'tb-race', row(el('span', 'tb-crest', run.gens.length ? `${run.gens.length}` : '0'), run.gens.length ? 'The team so far' : 'Your team', n.me, '', 'me'),
      ...n.rows.map(r => row(pic(r.change.sets[r.change.slot].mon), r.change.text, r, r.out ? 'Dropped out halfway' : r === lead && likely(r.s) > 0 ? 'In front' : '', r.out ? 'out' : r === lead && likely(r.s) > 0 ? 'lead' : ''))));
  }

  // ---- win rate by generation ----
  function drawChart(pts) {
    const have = pts.filter(p => p.games >= 16); chart.hidden = have.length < 1 || pts.length < 2; if (chart.hidden) return;
    const W = Math.max(280, Math.min(640, box.clientWidth || 340)), H = 190, l = 38, r = 14, t = 16, b = 26, ends = have.flatMap(p => { const m = p.wins / p.games, e = error(p.wins, p.games); return [m - e, m + e]; });
    const lo = Math.max(0, Math.floor(Math.min(0.45, ...ends) * 10) / 10), hi = Math.min(1, Math.ceil(Math.max(0.55, ...ends) * 10) / 10), x = n => l + (W - l - r) * (pts.length < 2 ? 0.5 : n / (pts.length - 1)), y = v => t + (H - t - b) * (1 - (v - lo) / (hi - lo));
    const root = svg('svg', {viewBox: `0 0 ${W} ${H}`, width: '100%', role: 'img', 'aria-label': 'Win rate against the meta by generation: ' + have.map(p => `generation ${p.n} ${percent(p.wins / p.games)}`).join(', ')});
    for (let v = lo; v <= hi + 1e-9; v += hi - lo > 0.5 ? 0.2 : 0.1) root.append(svg('line', {class: Math.abs(v - 0.5) < 1e-6 ? 'half' : 'grid', x1: l, x2: W - r, y1: y(v), y2: y(v)}), svg('text', {class: 'ax', x: l - 7, y: y(v) + 4, 'text-anchor': 'end'}, percent(v)));
    root.append(svg('path', {class: 'ln', d: have.map((p, i) => `${i ? 'L' : 'M'}${x(p.n).toFixed(1)} ${y(p.wins / p.games).toFixed(1)}`).join(' ')}));
    const named = new Set([have[0], have.at(-1)]);
    for (const p of pts) {
      root.append(svg('text', {class: 'ax', x: x(p.n), y: H - 7, 'text-anchor': p.n ? p.n === pts.length - 1 ? 'end' : 'middle' : 'start'}, p.n ? pts.length > 1 && p.n === pts.length - 1 && pts.length < 8 ? `Gen ${p.n}` : String(p.n) : 'Start')); if (p.games < 16) continue;
      const m = p.wins / p.games, e = error(p.wins, p.games), g = svg('g', {class: 'pt' + (p.same ? ' same' : '')}), tip = svg('title', {}, `${p.n ? `Generation ${p.n}` : 'Your team'}: ${percent(m)} of ${p.games} games, give or take ${Math.round(e * 100)} points`);
      g.append(tip, svg('line', {class: 'err', x1: x(p.n), x2: x(p.n), y1: y(Math.min(hi, m + e)), y2: y(Math.max(lo, m - e))}), svg('circle', {cx: x(p.n), cy: y(m), r: 5}), svg('rect', {x: x(p.n) - 16, y: t, width: 32, height: H - t - b, fill: 'transparent'}));
      if (named.has(p)) g.append(svg('text', {class: 'val', x: x(p.n) + (p.n === pts.length - 1 ? -9 : 9), y: y(m) - 9, 'text-anchor': p.n === pts.length - 1 ? 'end' : 'start'}, percent(m)));
      g.addEventListener('click', () => { open.add(p.n); drawn = ''; refresh(); list.querySelector(`[data-n="${p.n}"]`)?.scrollIntoView({block: 'nearest', behavior: 'smooth'}); }); root.append(g);
    }
    chart.replaceChildren(el('figcaption', '', 'Win rate against the meta', el('span', 'small muted', 'by generation; the thin lines show how far luck could move it')), root);
  }

  // ---- the generations ----
  const applied = (sets, text) => { const b = button('', () => use({sets, slot: 0, text}), 'Use this team'); if (same(team(), sets)) { b.textContent = 'On your team now'; b.disabled = true; } return b; };
  const lineup = (sets, slots = []) => el('span', 'tb-line tb-lineup', ...sets.map((s, i) => { const p = pic(s.mon, 's40'); if (slots.includes(i)) p.classList.add('new'); return p; }));
  function changes(before, after) {
    return el('ul', 'tb-diff', ...differences(L, before, after).map(d => el('li', '', d.was ? el('span', 'tb-swap', pic(d.was), el('span', '', '→'), pic(d.mon)) : pic(d.mon), el('span', 'grow', el('strong', '', d.was ? `${nameOf(d.was)} → ${nameOf(d.mon)}` : nameOf(d.mon)), ...d.lines.map(t => el('span', 'small', t))))));
  }
  function card(p, pts) {
    const g = p.n ? run.gens[p.n - 1] : null, before = p.n ? pts[p.n - 1] : null, last = p.n === pts.length - 1, li = el('li', 'tb-gen' + (p.same ? ' same' : '') + (last ? ' last' : '')); li.dataset.n = p.n;
    const rate = p.games ? el('span', 'tb-rate', el('b', '', percent(p.wins / p.games)), el('span', 'small muted', `vs meta, ${p.games} games`)) : el('span', 'tb-rate', el('span', 'small muted', run.live ? 'playing next' : 'not played yet'));
    li.append(el('div', 'tb-genhead', el('span', 'tb-crest', String(p.n)), el('h4', '', p.n ? `Generation ${p.n}` : 'Your team'), rate));
    if (!p.n) { li.append(lineup(p.sets)); }
    else if (p.same) li.append(el('p', 'small', `Nothing clearly better. Tried ${g.tried.map(t => t.text).join('; ')}.`));
    else { const slots = differences(L, before.sets, p.sets).map(d => d.slot); li.append(changes(before.sets, p.sets), el('p', 'small muted', `Likely gain: ${signed(p.kept.gain)} ${Math.abs(Math.round(p.kept.gain * 100)) === 1 ? 'point' : 'points'}. It won ${percent(p.kept.wins / p.kept.games)} in its trial, and ${g.games ? `the team before it ${percent(g.wins / g.games)}` : 'the team before it was not played'} on the same opponents.`), lineup(p.sets, slots)); }
    const row = el('div', 'tb-actions'); if (!p.same) row.append(applied(p.sets, p.n ? `Generation ${p.n}` : 'Your first team'));
    const next = run.gens[p.n], facts = el('details', 'tb-genmore'); facts.open = open.has(p.n); facts.addEventListener('toggle', () => { facts.open ? open.add(p.n) : open.delete(p.n); }); facts.append(el('summary', '', 'Details'));
    if (g) facts.append(el('h5', '', `Tried in generation ${p.n}`), el('ul', 'tb-race', el('li', 'me', el('span', 'tb-crest', String(p.n - 1)), el('span', 'grow', p.n > 1 ? 'The team before' : 'Your team'), el('b', '', g.games ? percent(g.wins / g.games) : '–'), el('span', 'small muted tb-n', `${g.games} games`)),
      ...g.tried.map((t, i) => el('li', i === g.kept ? 'lead' : t.out ? 'out' : '', pic(t.sets[t.slot].mon), el('span', 'grow', t.text, el('span', 'small muted', i === g.kept ? 'Kept' : t.out ? 'Dropped out halfway' : `Likely ${signed(t.gain)}`)), el('b', '', t.games ? percent(t.wins / t.games) : '–'), el('span', 'small muted tb-n', `${t.games} games`)))));
    if (next?.guess) {
      const m = matchups(next), side = (title, some) => [el('h5', '', title), el('ul', 'tb-race', ...some.map(x => el('li', '', el('span', 'tb-line', ...meta[x.i].sets.map(s => pic(s.mon, 's24'))), el('span', 'grow', meta[x.i].credit.owner), el('b', x.rate < 0.42 ? 'bad' : x.rate > 0.58 ? 'good' : '', percent(x.rate)))))];
      facts.append(...side('Hardest opponents', m.slice(0, 4)), ...side('Easiest opponents', m.slice(-3).reverse()), el('p', 'small muted', 'A few games each plus the bot’s guess from team preview, so only a rough sign.'));
    }
    if (facts.childElementCount > 1) li.append(row, facts); else if (row.childElementCount) li.append(row);
    return li;
  }
  function drawVerdict(pts) {
    const c = run?.checking || run?.check; verdict.hidden = !c || !c.last[1]; if (verdict.hidden) return;
    const a = c.first[0] / c.first[1], b = c.last[0] / c.last[1], sure = c.mean - c.half > 0 ? 'The evolved team is clearly better.' : c.mean + c.half < 0 ? 'The evolved team is clearly worse. Keep your first one.' : c.mean > 0.02 ? 'The evolved team looks better, but this many games can’t rule out luck.' : c.mean < -0.02 ? 'The gains did not hold up. Keep your first team, or run longer generations.' : 'No real difference in this many games.';
    verdict.replaceChildren(el('h4', '', run.checking ? 'Final check, running' : 'Final check'), el('div', 'tb-vs', el('span', '', el('b', '', percent(a)), 'Your first team'), el('span', 'tb-arrow', '→'), el('span', '', el('b', '', percent(b)), 'Evolved team')), el('p', 'small', `${run.checking ? '' : sure + ' '}${c.last[1]} new games each against the meta, same opponents and same luck. Difference ${signed(c.mean)}, give or take ${Math.round(c.half * 100)}.`));
  }
  function refresh() {
    const sets = team(), ok = sets.length === 6 && legal(), s = run?.state, on = !!run?.live, c = run?.checking, gens = run?.gens || [], pts = run ? timeline(gens, c || run.check, s?.now) : [], changed = pts.some(p => p.kept);
    setup.hidden = on; start.hidden = on; stop.hidden = !on; start.disabled = !ok || sets.every(s => locked.has(s.mon)); more.hidden = on || !gens.length; check.hidden = on || !changed || !!(run.check?.done && same(run.check.sets, latest(gens)));
    start.textContent = gens.length ? 'Start over' : 'Evolve'; start.classList.toggle('primary', !gens.length); modeBox.show(); sizeBox.show(); sizeNote.textContent = `${SIZES[size]} games for each team in a generation. ${{quick: 'Fast, but luck decides more often.', normal: 'A fair balance.', long: 'Slow and the most reliable. Best on a computer.'}[size]} It runs up to ${GENERATIONS} generations.`;
    if (!on) keepBox.replaceChildren(...sets.map((set, i) => { const b = button('tb-keepmon', () => { locked.has(set.mon) ? locked.delete(set.mon) : locked.add(set.mon); refresh(); keepBox.children[i].focus(); }, sprite(set.mon, 's40')), n = nameOf(set.mon); b.setAttribute('aria-label', `Keep ${n}`); b.title = n; b.setAttribute('aria-pressed', String(locked.has(set.mon))); return b; }));
    bar.hidden = !on; drawBoard(); drawDots(); beat(); drawNow(); drawVerdict(pts); drawChart(pts);
    const wins = gens.filter(g => g.kept >= 0).length, tally = `${gens.length} ${gens.length === 1 ? 'generation' : 'generations'}, ${wins} ${wins === 1 ? 'change' : 'changes'} kept`;
    line.className = 'tb-evline' + (run?.error ? ' bad' : run ? '' : ' small muted');
    if (!run) line.textContent = ok ? 'The first start loads the practice bot, about 115 MB. A phone needs a few minutes per generation; stop any time and carry on later.' : checking() ? 'Checking the rules…' : 'Needs six Pokémon that pass the rules check.';
    else if (run.error) line.textContent = `Evolve stopped: ${run.error}`;
    else if (c) { line.textContent = `Final check: your first team and the evolved one on new games. ${c.last[1]} of ${c.total} played.`; bar.value = c.last[1] / c.total; }
    else if (on && !s) { const got = Math.max(0, ...run.loaded.values()); line.textContent = got ? got < BOT_BYTES * 0.98 ? `Loading the practice bot: ${Math.round(got / 1e6)} of about ${Math.round(BOT_BYTES / 1e6)} MB…` : 'Starting the practice bot…' : 'Loading the practice bot…'; if (got && got < BOT_BYTES * 0.98) bar.value = got / BOT_BYTES; else bar.removeAttribute('value'); }
    else if (on && s.phase === 'guess') { line.textContent = `Generation ${gens.length + 1}: picking ${CHALLENGERS} changes out of ${s.now?.ideas || 'many'}.${s.leading?.length ? ` Best so far: ${s.leading.join('; ')}.` : ''}`; bar.value = s.total ? s.done / s.total : 0; }
    else if (on) { line.textContent = `Generation ${gens.length + 1}: playing the changes against the meta. ${s.done} of ${s.total} games each.`; bar.value = s.total ? s.done / s.total : 0; }
    else if (!gens.length) line.textContent = run.why === 'done' ? 'There was nothing to try. Unselect a Pokémon or pick “Anything”.' : 'Stopped before the first generation finished.';
    else line.textContent = `${run.restored ? 'Your last run: ' : run.why === 'stopped' ? 'Stopped. ' : 'Finished. '}${tally}.${run.why === 'settled' ? ' Three in a row found nothing better, so it stopped.' : ''}`;
    // Newest first; redrawn only when something in it changed, so open details and focus stay put.
    const sign = JSON.stringify([pts.map(p => [p.wins, p.games]), gens.length, on, sets]); if (sign !== drawn) { drawn = sign; list.hidden = !gens.length; list.replaceChildren(...(gens.length ? pts.map(p => card(p, pts)).reverse() : [])); }
  }
  return {view: () => { refresh(); return [box]; }, refresh, status: () => run && {live: run.live, played: run.played, generations: run.gens.length, kept: run.gens.filter(g => g.kept >= 0).map(g => g.tried[g.kept].text), phase: run.checking ? 'check' : run.state?.phase, error: run.error, why: run.why}};
}
