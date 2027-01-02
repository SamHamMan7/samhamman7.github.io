// The team builder's Evolve tab: the controls and results. The search is in evolve-run.js, the games in evolve.worker.js.
import {evolve, sprint, SPRINT, compare, latest, timeline, matchups, likely, partial, STAGES, CHALLENGERS} from './evolve-run.js';
import {metaTeams, differences} from './evolve-logic.js';

export const BOT_BYTES = 114e6; // roughly; only for the loading bar
const DEEP = 200, KEY = 'team-evolve-last', percent = x => Math.round(x * 100) + '%';
const signed = x => { const n = Math.round(x * 100); return n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0'; }, tenth = x => (x >= 0 ? '+' : '−') + Math.abs(x * 100).toFixed(1), error = (w, n) => { const p = w / n; return 1.96 * Math.sqrt(Math.max(p * (1 - p), 0.02) / n); };
const store = {get: () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } }, set: v => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch {} }};
// How many games run side by side. Each helper needs a processor core and about 120 MB of memory, so a phone uses one unless "Faster" is picked.
export const phone = () => matchMedia('(pointer: coarse)').matches;
export const helperCount = (fast = !phone()) => { const n = navigator.hardwareConcurrency || 2; return !fast ? 1 : phone() ? n >= 6 ? 2 : 1 : n < 4 ? 1 : n < 8 ? 2 : n < 12 ? 3 : 4; };
/** The first helper downloads the bot; the others read it from the browser's cache. onStart gets each one at once, so it can be stopped while loading. */
export async function startHelpers(news, {count = helperCount(), alive = () => true, onStart = () => {}} = {}) {
  const list = [], add = async i => { const h = startHelper(news(i)); onStart(h); await h.ready; list.push(h); };
  await add(0); for (let i = 1; alive() && i < count; i++) try { await add(i); } catch { break; } // one at a time: loading is when each needs the most memory
  return list;
}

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
export function createEvolve(L, {el, button, sprite, samples, team, legal, checking, use, started = () => {}}) {
  const locked = new Map() /* Pokemon id -> 'mon' (its set may change) or 'all' */, open = new Set() /* generations unfolded */; const kept = (() => { try { return JSON.parse(localStorage.getItem('team-evolve-settings')) || {}; } catch { return {}; } })(), one = (v, list, other) => list.includes(v) ? v : other;
  for (const [mon, how] of Array.isArray(kept.locks) ? kept.locks : []) if (L.mons.has(mon) && (how === 'mon' || how === 'all')) locked.set(mon, how);
  let run = null, mode = one(kept.mode, ['all', 'swaps', 'tweaks'], 'all'), size = one(kept.size, ['fast', 'deep'], 'fast'), speed = one(kept.speed, ['light', 'fast'], phone() ? 'light' : 'fast'), meta = null, drawn = '';
  const svg = (tag, attrs = {}, text) => { const x = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) x.setAttribute(k, v); if (text !== undefined) x.textContent = text; return x; };
  const nameOf = id => L.mons.get(id).n, pic = (mon, cls = 's32') => { const i = sprite(mon, cls); i.alt = nameOf(mon); i.title = i.alt; return i; }, same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const group = (label, entries, get, set) => { const box = el('div', 'seg tb-mode'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', label); for (const [k, text] of entries) { const b = button('', () => { set(k); remember(); refresh(); }, text); b.dataset.k = k; box.append(b); } box.show = () => { for (const b of box.children) b.setAttribute('aria-pressed', String(b.dataset.k === get())); }; return box; };
  const remember = () => { try { localStorage.setItem('team-evolve-settings', JSON.stringify({mode, size, speed, locks: [...locked]})); } catch {} };
  const intro = el('p', '', 'Your team evolves in generations until nothing the bot tries makes it better. Then the final team plays your first one’s games, to see if it really is.');
  const keepBox = el('div', 'tb-keep'), modeBox = group('What to change', [['all', 'Anything'], ['swaps', 'Pokémon'], ['tweaks', 'Sets and moves']], () => mode, k => { mode = k; }), sizeBox = group('How long', [['fast', '5 minutes'], ['deep', 'Deep search']], () => size, k => { size = k; }), sizeNote = el('p', 'small muted'), speedBox = group('Speed', [['light', 'Light'], ['fast', 'Faster']], () => speed, k => { speed = k; }), speedNote = el('p', 'small muted'), chosen = el('p', 'small muted tb-chosen');
  const start = button('primary', () => begin(false), 'Evolve'), more = button('primary', () => begin(true), 'Keep evolving'), stop = button('', halt, 'Stop'), check = button('', () => verify(), 'Run the final check');
  const setup = el('details', 'tb-evset', el('summary', '', 'Settings'), el('h4', '', 'What to change'), modeBox, el('h4', '', 'How long'), sizeBox, sizeNote, el('h4', '', 'Speed'), speedBox, speedNote, el('h4', '', 'Lock'), el('p', 'small muted', 'Tap once to keep a Pokémon but let its set change. Tap again to lock the set too.'), keepBox); setup.open = true;
  const live = el('div', 'tb-live'), dots = el('div', 'tb-dots'), pulse = el('p', 'tb-pulse small muted'), line = el('p', 'tb-evline'), bar = el('progress'), nowBox = el('div', 'tb-now'), cutBox = el('section', 'tb-cut'), bestBox = el('section', 'tb-best'), chart = el('figure', 'tb-evchart'), verdict = el('div', 'tb-check'), list = el('ol', 'tb-gens');
  line.setAttribute('role', 'status'); bar.setAttribute('aria-label', 'Progress'); bar.max = 1;
  const foot = el('p', 'small muted', 'The site’s bot judges and plays both sides, with open team sheets, best of one, so treat the numbers as a hint. In tests, its estimates of what a change adds were close to what real games showed. Teams that look like more tournament line-ups come up more often. A win rate only counts games played after a team was picked. It all runs on your device, works offline once the site is saved, and is kept here if you close the page.');
  const box = el('div', '', el('h3', '', 'Evolve'), intro, setup, chosen, el('div', 'tb-actions tb-evgo', start, more, stop, check), line, bar, pulse, verdict, bestBox, cutBox, chart, nowBox, live, dots, list, el('details', 'tb-evset tb-how', el('summary', '', 'How this works'), foot));

  // The last run is kept in this browser, so a phone that drops the page doesn't lose it.
  const old = store.get(); if (old?.v === 1 && Array.isArray(old.gens) && (old.gens.length || old.cut) && (!old.cut || [old.cut.sets, ...[...old.cut.rows, ...old.cut.leading].map(r => r.sets)].every(x => x.every(s => L.mons.has(s.mon)))) && old.gens.every(g => g.sets?.length === 6 && g.sets.every(s => L.mons.has(s.mon)) && g.tried.every(t => t.sets.every(s => L.mons.has(s.mon)))) && old.field === field()) run = {live: false, gens: old.gens, check: old.check, cut: old.cut || null, state: null, error: '', helpers: [], played: 0, results: [], why: old.why || 'stopped', restored: true}; setup.open = !run; setup.addEventListener('toggle', () => refresh());
  function field() { meta ||= metaTeams(L, samples()); return meta.map(t => t.id).join(); }
  const save = () => { if (run?.gens.length || run?.cut) store.set({v: 1, field: field(), gens: run.gens, check: run.check, why: run.why, cut: run.cut}); };

  const end = r => { r.live = false; for (const h of r.helpers) h.stop(); r.helpers = []; clearInterval(r.clock); r.awake?.release().catch(() => {}); };
  function halt() { if (!run?.live) return; run.why = 'stopped'; if (!run.checking) run.cut = partial(run.state); else if (run.checking.last[1] >= 24) run.check = {...run.checking, done: false}; run.checking = null; end(run); save(); refresh(); }
  /** Starts the helpers for `me`. False when it was stopped meanwhile. */
  async function ready(me) {
    const news = who => data => {
      me.news = performance.now(); me.dirty = true;
      if (data.loading) me.loaded.set(who, data.loading);
      if (data.board && me === run && (who === 0 || !me.board)) me.board = data.board;
      if (data.played) { me.played++; if (data.tag >= -1) { me.results.push(data); if (me.results.length > 48) me.results.shift(); } }
    };
    me.clock = setInterval(() => { if (me !== run) return; if (me.dirty) { me.dirty = false; refresh(); } else beat(); }, 250);
    me.helpers = await startHelpers(news, {count: helperCount(speed === 'fast'), alive: () => me.live, onStart: h => { if (me.live) me.helpers.push(h); else h.stop(); }}); if (!me.live) { for (const h of me.helpers) h.stop(); return false; }
    await stayAwake(me);
    if (!me.live) { me.awake?.release().catch(() => {}); return false; } return true;
  }
  const stayAwake = async me => { me.awake = await navigator.wakeLock?.request('screen').catch(() => null); // a phone that sleeps stops the games
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && run?.live) { run.news = performance.now(); stayAwake(run); } }); // the browser drops it when you switch apps
  const fresh = (gens, check) => ({live: true, gens, check, cut: null, state: null, error: '', why: '', helpers: [], played: 0, at: performance.now(), from: performance.now(), news: performance.now(), loaded: new Map(), results: [], checking: null});
  const slots = (sets, how) => new Set(sets.flatMap((s, i) => locked.get(s.mon) === how ? [i] : []));
  const seed = () => Math.floor(Math.random() * 2 ** 31);
  async function begin(carry) {
    halt(); started(); const from = carry && run?.gens.length ? run.gens : [], sets = from.length ? latest(from) : structuredClone(team()), me = run = fresh(from.slice(), null); me.sets = sets; setup.open = false; open.clear(); drawn = ''; live.replaceChildren(); refresh();
    try {
      field(); if (!await ready(me)) return;
      me.fast = size === 'fast'; me.end = performance.now() + SPRINT.all;
      const out = await (me.fast ? sprint : evolve)({L, sets, meta, helpers: me.helpers.map(h => h.ask), seed: seed(), stages: STAGES.best, generations: DEEP, from: me.gens, stopped: () => !me.live,
        options: (now, wide) => ({locked: slots(now, 'all'), kept: slots(now, 'mon'), swaps: mode !== 'tweaks', tweaks: mode !== 'swaps', perSlot: wide ? 16 : me.fast || speed === 'fast' ? 8 : 5}),
        onUpdate: s => { if (me.state?.phase !== s.phase || me.state?.now !== s.now) me.from = performance.now(); if (s.gens.length > me.gens.length) { me.gens = s.gens.slice(); me.results = []; if (me === run) save(); } me.state = {...s}; me.dirty = true; me.news = performance.now(); }});
      if (!me.live) return; me.gens = out.gens.slice(); me.why = out.phase; me.state = null;
      me.state = null; if (timeline(me.gens).some(p => p.kept)) await finalCheck(me);
    } catch (e) { if (me.live) me.error = e.message; }
    if (me.live) { end(me); if (me === run) save(); }
    if (me === run) refresh();
  }
  /** First team against last team on fresh games: the number to trust. */
  async function finalCheck(me) {
    me.from = performance.now(); me.results = []; me.board = null; const first = me.gens[0].sets, last = latest(me.gens), games = me.fast ? SPRINT.games : 480, late = () => me.fast && performance.now() > me.end && me.checking?.last[1] >= 48;
    const put = out => { me.checking = {...out, sets: last}; me.dirty = true; me.news = performance.now(); };
    put({first: [0, 0], last: [0, 0], mean: 0, half: 1, total: games}); const out = await compare({L, first, last, meta, helpers: me.helpers.map(h => h.ask), seed: seed(), games, stopped: () => !me.live || late(), onUpdate: put});
    if (out.last[1]) me.check = {...out, sets: last, done: me.fast || out.last[1] >= games * 0.9}; me.checking = null;
  }
  async function verify() {
    if (run?.live || !run?.gens.length) return; const {why, cut} = run, me = run = fresh(run.gens, run.check); Object.assign(me, {why, cut, fast: size === 'fast', end: performance.now() + 240e3}); refresh();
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
    live.replaceChildren(el('p', 'small muted', `One of the games, live. Turn ${Math.max(1, b.turn)}`), side(titleNow(b.tag), own, b.mine, 'a'), side(foe.name, foe.sets, b.theirs, 'b'),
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
    if (run.fast && run.end) { const left = Math.ceil((run.end - now) / 6e4); parts.push(left > 0 ? `done in ${left} min at most` : 'almost done'); }
    else if (done >= 16) { const left = Math.max(1, Math.round((now - run.from) / done * (total - done) / 6e4)); parts.push(`about ${left} min left in this ${c ? 'check' : 'generation'}`); }
    parts.push(quiet < 3 ? 'working' : quiet < 45 ? `last news ${Math.round(quiet)} s ago, still working` : `nothing for ${clock(quiet * 1000)}. If this device is asleep or low on memory, press Stop and then Keep evolving`);
    pulse.textContent = parts.join(' · ') + '.'; pulse.classList.toggle('is-live', quiet < 3);
  }

  // ---- the generation being played ----
  function drawNow() {
    const n = run?.live && !run.checking && run.state?.now, racing = run?.state?.phase === 'score'; nowBox.hidden = !n || !racing && run.state.phase !== 'play'; if (nowBox.hidden) return;
    if (racing) { // the ideas in front right now, with how much each seems to add
      const top = run.state.leading, most = Math.max(0.03, ...top.map(x => Math.abs(x.gain)));
      nowBox.replaceChildren(el('div', 'tb-evonow', lineup(n.sets), n.est === null ? '' : el('span', 'tb-rate', el('b', '', percent(n.est)), el('span', 'small muted', 'estimate'))), el('h4', '', `Generation ${n.n}: ${n.ideas ? `${n.ideas} ideas, the best so far` : 'sizing up the meta'}`),
        el('ul', 'tb-race tb-ideas', ...top.map(x => { const li = el('li', x.gain > 0 ? 'lead' : 'out', pic(x.change.sets[x.change.slot].mon), el('span', 'grow', x.change.text), el('b', '', (x.gain > 0 ? '+' : '−') + Math.abs(x.gain * 100).toFixed(1))); li.style.setProperty('--w', Math.max(0, x.gain) / most * 100 + '%'); return li; }))); return;
    }
    const rate = t => t.games ? percent(t.wins / t.games) : '–', row = (image, name, t, note, cls, more) => el('li', cls, image, el('span', 'grow', name, note ? el('span', 'small muted', note) : ''), el('b', '', rate(t)), el('span', 'small muted tb-n', `${t.games} games`), more || '');
    const lead = n.rows.filter(r => !r.out && r.s.n >= 16).sort((a, b) => likely(b.s) - likely(a.s))[0];
    nowBox.replaceChildren(el('h4', '', `Generation ${n.n}: who beats the meta more?`), el('ul', 'tb-race', row(el('span', 'tb-crest', run.gens.length ? `${run.gens.length}` : '0'), run.gens.length ? 'The team so far' : 'Your team', n.me, '', 'me'),
      ...n.rows.map(r => row(pic(r.change.sets[r.change.slot].mon), r.change.text, r, r.out ? 'Dropped out halfway' : r === lead && likely(r.s) > 0 ? 'In front' : '', r.out ? 'out' : r === lead && likely(r.s) > 0 ? 'lead' : '', changes(n.sets, r.change.sets, false)))));
  }

  // ---- the best team so far, up front whenever nothing is running ----
  let bestShown = '';
  function drawBest(pts) {
    const p = pts.at(-1), show = !run?.live && p && pts.some(x => x.kept); bestBox.hidden = !show; if (!show) { bestShown = ''; return; }
    const sign = JSON.stringify([p.n, p.games, team()]); if (sign === bestShown) return; bestShown = sign;
    bestBox.replaceChildren(el('h4', '', run.why === 'settled' ? 'Final team' : 'Best team so far'), lineup(p.sets, differences(L, pts[0].sets, p.sets).map(d => d.slot)), el('div', 'tb-actions', applied(p.sets, `Generation ${p.n}`)), el('details', 'tb-genmore', el('summary', '', 'Everything that changed from your first team'), changes(pts[0].sets, p.sets)));
  }

  // ---- what an unfinished generation had found when you stopped ----
  let cutShown = '';
  function drawCut() {
    const c = !run?.live && run?.cut; cutBox.hidden = !c; if (!c) { cutShown = ''; return; } const sign = JSON.stringify([c.n, c.games, team()]); if (sign === cutShown) return; cutShown = sign;
    const head = c.rows[0], few = c.games < 30, item = r => el('li', r.out ? 'out' : r === head && r.gain > 0 ? 'lead' : '', el('div', 'tb-cuthead', pic(r.sets[r.slot].mon), el('span', 'grow', el('strong', '', r.text), el('span', 'small muted', r.games ? r.out ? 'Dropped out halfway' : r.games < 30 ? 'Too early to tell' : `Likely gain so far: ${signed(r.gain)}` : 'The bot’s guess from team preview')), el('span', 'tb-rate', el('b', '', r.games ? percent(r.wins / r.games) : r.guess === null ? '–' : '~' + percent(r.guess)), r.games ? el('span', 'small muted', `${r.games} games`) : '')), changes(c.sets, r.sets, false), applied(r.sets, r.text));
    cutBox.replaceChildren(el('h4', '', `Generation ${c.n}, not finished`), el('p', 'small', c.rows.length ? `${c.n > 1 ? 'The team so far' : 'Your team'} won ${percent(c.wins / c.games)} of ${c.games} games when you stopped. ${few ? 'That is too few to trust, so treat this as a first look.' : head.gain > 0 ? `“${head.text}” was in front.` : 'Nothing was clearly ahead of it yet.'}` : 'No round of games had finished yet. These are early favourites from team preview only, so they can still change.'), el('ul', 'tb-cutlist', ...(c.rows.length ? c.rows : c.leading.slice(0, 3)).map(item)));
  }

  // ---- win rate by generation ----
  function drawChart(pts) {
    const guess = pts.some(p => p.est !== undefined), value = p => guess ? p.est : p.wins / p.games, have = pts.filter(p => guess ? Number.isFinite(p.est) : p.games >= 16); chart.hidden = have.length < 1 || pts.length < 2; if (chart.hidden) return;
    const W = Math.max(280, Math.min(640, box.clientWidth || 340)), H = 190, l = 38, r = 14, t = 16, b = 26, ends = have.flatMap(p => { const m = value(p), e = guess ? 0 : error(p.wins, p.games); return [m - e, m + e]; });
    const lo = Math.max(0, Math.floor(Math.min(0.45, ...ends) * 10) / 10), hi = Math.min(1, Math.ceil(Math.max(0.55, ...ends) * 10) / 10), x = n => l + (W - l - r) * (pts.length < 2 ? 0.5 : n / (pts.length - 1)), y = v => t + (H - t - b) * (1 - (v - lo) / (hi - lo));
    const root = svg('svg', {viewBox: `0 0 ${W} ${H}`, width: '100%', role: 'img', 'aria-label': 'Win rate against the meta by generation: ' + have.map(p => `generation ${p.n} ${percent(value(p))}`).join(', ')});
    for (let v = lo; v <= hi + 1e-9; v += hi - lo > 0.5 ? 0.2 : 0.1) root.append(svg('line', {class: Math.abs(v - 0.5) < 1e-6 ? 'half' : 'grid', x1: l, x2: W - r, y1: y(v), y2: y(v)}), svg('text', {class: 'ax', x: l - 7, y: y(v) + 4, 'text-anchor': 'end'}, percent(v)));
    root.append(svg('path', {class: 'ln', d: have.map((p, i) => `${i ? 'L' : 'M'}${x(p.n).toFixed(1)} ${y(value(p)).toFixed(1)}`).join(' ')}));
    const named = new Set([have[0], have.at(-1)]);
    const every = Math.ceil((pts.length - 1) / 8);
    for (const p of pts) {
      if (!p.n || p.n === pts.length - 1 || p.n % every === 0 && p.n > every / 2 && pts.length - 1 - p.n >= every * .8) root.append(svg('text', {class: 'ax', x: x(p.n), y: H - 7, 'text-anchor': p.n ? p.n === pts.length - 1 ? 'end' : 'middle' : 'start'}, p.n ? pts.length > 1 && p.n === pts.length - 1 && pts.length < 8 ? `Gen ${p.n}` : String(p.n) : 'Start')); if (!have.includes(p)) continue;
      const m = value(p), e = guess ? 0 : error(p.wins, p.games), g = svg('g', {class: 'pt' + (p.same ? ' same' : '')}), tip = svg('title', {}, `${p.n ? `Generation ${p.n}` : 'Your team'}: ${percent(m)}${guess ? ', the bot’s estimate' : ` of ${p.games} games, give or take ${Math.round(e * 100)} points`}`);
      g.append(tip, svg('line', {class: 'err', x1: x(p.n), x2: x(p.n), y1: y(Math.min(hi, m + e)), y2: y(Math.max(lo, m - e))}), svg('circle', {cx: x(p.n), cy: y(m), r: pts.length > 16 ? 3.5 : 5}), svg('rect', {x: x(p.n) - 16, y: t, width: 32, height: H - t - b, fill: 'transparent'}));
      if (named.has(p)) g.append(svg('text', {class: 'val', x: x(p.n) + (p.n === pts.length - 1 ? -9 : 9), y: y(m) + (p.n ? -9 : 20), 'text-anchor': p.n === pts.length - 1 ? 'end' : 'start'}, percent(m)));
      g.addEventListener('click', () => { open.add(p.n); drawn = ''; refresh(); list.querySelector(`[data-n="${p.n}"]`)?.scrollIntoView({block: 'nearest', behavior: 'smooth'}); }); root.append(g);
    }
    chart.replaceChildren(el('figcaption', '', 'Win rate against the meta', el('span', 'small muted', guess ? 'by generation, as the bot sees it before any game. Real results run lower; the final check shows them.' : 'by generation; the thin lines show how far luck could move it')), root);
  }

  // ---- the generations ----
  const applied = (sets, text) => { const b = button('', () => use({sets, slot: 0, text}), 'Use this team'); if (same(team(), sets)) { b.textContent = 'On your team now'; b.disabled = true; } return b; };
  const lineup = (sets, slots = []) => el('span', 'tb-line tb-lineup', ...sets.map((s, i) => { const p = pic(s.mon, 's40'); if (slots.includes(i)) p.classList.add('new'); return p; }));
  function changes(before, after, names = true) {
    return el('ul', 'tb-diff' + (names ? '' : ' plain'), ...differences(L, before, after).map(d => el('li', '', !names ? '' : d.was ? el('span', 'tb-swap', pic(d.was), el('span', '', '→'), pic(d.mon)) : pic(d.mon), el('div', 'grow', names ? el('strong', '', d.was ? `${nameOf(d.was)} → ${nameOf(d.mon)}` : nameOf(d.mon)) : '', el('dl', 'tb-dl', ...d.lines.flatMap(([k, t]) => [el('dt', '', k), el('dd', '', t)]))))));
  }
  /** The whole story, first team to last. Generations that changed nothing share one line. */
  function history(pts) {
    const out = []; for (let i = 0; i < pts.length; i++) {
      if (!pts[i].same) { out.push(card(pts[i], pts)); continue; }
      let j = i; while (pts[j + 1]?.same) j++; const some = pts.slice(i, j + 1), tried = some.flatMap(p => run.gens[p.n - 1].tried), more = el('details', 'tb-genmore', el('summary', '', `${i === j ? `Generation ${i}` : `Generations ${i} to ${j}`}: nothing better`));
      more.open = open.has(i); more.addEventListener('toggle', () => { more.open ? open.add(i) : open.delete(i); });
      more.append(el('ul', 'tb-race', ...tried.map(t => el('li', t.out ? 'out' : '', pic(t.sets[t.slot].mon), el('span', 'grow', t.text, el('span', 'small muted', t.out ? 'Dropped out halfway' : t.est !== undefined ? '' : `Likely gain: ${signed(t.gain)}`)), el('b', '', t.est !== undefined ? tenth(t.gain) : t.games ? percent(t.wins / t.games) : '–'), t.est !== undefined ? '' : el('span', 'small muted tb-n', `${t.games} games`)))));
      const li = el('li', 'tb-gen same', more); li.dataset.n = i; out.push(li); i = j;
    }
    return out;
  }
  function card(p, pts) {
    const g = p.n ? run.gens[p.n - 1] : null, before = p.n ? pts[p.n - 1] : null, last = p.n > 0 && !pts.slice(p.n + 1).some(x => x.kept), final = last && !run.live && run.why === 'settled', li = el('li', 'tb-gen' + (p.same ? ' same' : '') + (last ? ' last' : '')); li.dataset.n = p.n; let gainLine = '', full = '';
    const rate = p.est !== undefined ? el('span', 'tb-rate', el('b', '', percent(p.est)), el('span', 'small muted', p.kept ? `+${(p.kept.gain * 100).toFixed(1)}` : 'estimate')) : p.games ? el('span', 'tb-rate', el('b', '', percent(p.wins / p.games)), el('span', 'small muted', `vs meta, ${p.games} games`)) : el('span', 'tb-rate', el('span', 'small muted', run.live ? 'playing next' : 'not played yet'));
    li.append(el('div', 'tb-genhead', el('span', 'tb-crest', String(p.n)), el('h4', '', final ? `Final team (generation ${p.n})` : p.n ? `Generation ${p.n}` : 'Your team'), rate));
    if (!p.n) { li.append(lineup(p.sets)); }
    else { const slots = differences(L, before.sets, p.sets).map(d => d.slot); li.append(el('p', 'tb-what', p.kept.text), lineup(p.sets, slots)); full = changes(before.sets, p.sets); gainLine = p.est !== undefined ? '' : el('p', 'small muted', `Likely gain: ${signed(p.kept.gain)} ${Math.abs(Math.round(p.kept.gain * 100)) === 1 ? 'point' : 'points'}, after allowing for luck. It won ${percent(p.kept.wins / p.kept.games)} in its trial, and ${g.games ? `the team before it ${percent(g.wins / g.games)}` : 'the team before it was not played'} on the same opponents.`); }
    const row = el('div', 'tb-actions'); if (!p.same) row.append(applied(p.sets, p.n ? `Generation ${p.n}` : 'Your first team'));
    const next = run.gens[p.n], facts = el('details', 'tb-genmore'); facts.open = open.has(p.n); facts.addEventListener('toggle', () => { facts.open ? open.add(p.n) : open.delete(p.n); }); facts.append(el('summary', '', 'Details'));
    if (full) facts.append(full, row, gainLine); else facts.append(row);
    if (g) facts.append(el('h5', '', `Tried in generation ${p.n}`), el('ul', 'tb-race', g.est !== undefined ? '' : el('li', 'me', el('span', 'tb-crest', String(p.n - 1)), el('span', 'grow', p.n > 1 ? 'The team before' : 'Your team'), el('b', '', g.games ? percent(g.wins / g.games) : '–'), el('span', 'small muted tb-n', `${g.games} games`)),
      ...g.tried.map((t, i) => el('li', i === g.kept ? 'lead' : t.out ? 'out' : '', pic(t.sets[t.slot].mon), el('span', 'grow', t.text, el('span', 'small muted', i === g.kept ? 'Kept' : t.out ? 'Dropped out halfway' : g.est !== undefined ? '' : `Likely gain: ${signed(t.gain)}`)), el('b', '', g.est !== undefined ? tenth(t.gain) : t.games ? percent(t.wins / t.games) : '–'), g.est !== undefined ? '' : el('span', 'small muted tb-n', `${t.games} games`), i === g.kept || t.out ? '' : changes(g.sets, t.sets, false)))));
    if (next?.guess) {
      const m = matchups(next), side = (title, some) => [el('h5', '', title), el('ul', 'tb-race', ...some.map(x => el('li', '', el('span', 'tb-line', ...meta[x.i].sets.map(s => pic(s.mon, 's24'))), el('span', 'grow', meta[x.i].name), el('b', x.rate < 0.42 ? 'bad' : x.rate > 0.58 ? 'good' : '', percent(x.rate)))))];
      facts.append(...side('Hardest opponents', m.slice(0, 4)), ...side('Easiest opponents', m.slice(-3).reverse()), el('p', 'small muted', next.est !== undefined ? 'The bot’s estimates from team preview.' : 'A few games each plus the bot’s guess from team preview, so only a rough sign.'));
    }
    li.append(facts);
    return li;
  }
  function drawVerdict(pts) {
    const c = run?.checking || run?.check; verdict.hidden = !c || !c.last[1]; if (verdict.hidden) return;
    const a = c.first[0] / c.first[1], b = c.last[0] / c.last[1], short = !run.checking && !c.done, sure = short ? 'Stopped early, so it is too soon to tell.' : c.mean - c.half > 0 ? 'The evolved team is clearly better.' : c.mean + c.half < 0 ? 'The evolved team is clearly worse. Keep your first one.' : c.mean > 0.02 ? 'The evolved team looks better, but this many games can’t rule out luck.' : c.mean < -0.02 ? 'The evolved team did a little worse, but this many games can’t rule out luck. Your first team is the safer pick.' : 'No real difference in this many games.';
    verdict.replaceChildren(el('h4', '', run.checking ? 'Final check, running' : short ? `Final check, stopped at ${c.last[1]} of ${c.total}` : 'Final check'), el('div', 'tb-vs', el('span', '', el('b', '', percent(a)), 'Your first team'), el('span', 'tb-arrow', '→'), el('span', '', el('b', '', percent(b)), 'Evolved team')), el('p', 'small', `${run.checking ? '' : sure + ' '}${c.last[1]} new games each against the meta, same opponents and same luck. Difference ${signed(c.mean)}, give or take ${Math.round(c.half * 100)}.`));
  }
  function refresh() {
    const sets = team(), ok = sets.length === 6 && legal(), s = run?.state, on = !!run?.live, c = run?.checking, gens = run?.gens || [], pts = run ? timeline(gens, c || run.check, s?.now) : [], changed = pts.some(p => p.kept);
    setup.hidden = on; start.hidden = on; stop.hidden = !on; const stuck = list => list.length > 0 && list.every(s => locked.get(s.mon) === 'all' || mode === 'swaps' && locked.has(s.mon)); start.disabled = !ok || stuck(sets); more.disabled = stuck(latest(gens) || []); more.hidden = on || !gens.length; check.hidden = on || !changed || !!(run.check?.done && same(run.check.sets, latest(gens)));
    start.textContent = gens.length ? 'Start over' : 'Evolve'; start.classList.toggle('primary', !gens.length); modeBox.show(); sizeBox.show(); speedBox.show(); speedNote.textContent = speed === 'fast' ? `Runs ${helperCount(true)} ${helperCount(true) === 1 ? 'game helper, all this device has room for' : 'game helpers at once'}. Each one uses about 120 MB more memory while it runs.` : 'One game helper. Uses the least memory and battery.';
    chosen.hidden = on || setup.open; chosen.textContent = [{all: 'Anything can change', swaps: 'Pokémon only', tweaks: 'Sets and moves only'}[mode], {fast: '5 minutes', deep: 'Deep search'}[size], ...(locked.size ? [`${sets.filter(s => locked.has(s.mon)).length} locked`] : []), ...(start.disabled && ok ? ['unlock a Pokémon to start'] : [])].join(' · '); sizeNote.textContent = size === 'fast' ? 'The bot estimates every idea from team preview against every ready-made team, then real games check the final one.' : 'Real games decide every step. It can take hours on a phone, so plug it in. Every generation is saved, and you can stop and carry on.';
    if (!on) keepBox.replaceChildren(...sets.map((set, i) => { const b = button('tb-keepmon', () => { const how = locked.get(set.mon); how === 'all' ? locked.delete(set.mon) : locked.set(set.mon, how ? 'all' : 'mon'); remember(); refresh(); keepBox.children[i].focus(); }, sprite(set.mon, 's40'), el('span', '', {mon: 'Set can change', all: 'Locked'}[locked.get(set.mon)] || 'Free')), n = nameOf(set.mon); b.setAttribute('aria-label', `${n}: ${{mon: 'kept, its set can change', all: 'locked with its set'}[locked.get(set.mon)] || 'free to change'}`); b.title = n; b.dataset.lock = locked.get(set.mon) || ''; return b; }));
    bar.hidden = !on; drawBoard(); drawDots(); beat(); drawNow(); drawBest(pts); drawCut(); drawVerdict(pts); drawChart(pts);
    const wins = gens.filter(g => g.kept >= 0).length, tally = `${gens.length} ${gens.length === 1 ? 'generation' : 'generations'}, ${wins} ${wins === 1 ? 'change' : 'changes'} kept`;
    line.className = 'tb-evline' + (run?.error ? ' bad' : run ? '' : ' small muted');
    if (!run) line.textContent = ok ? 'The first start loads the practice bot, about 115 MB. Stop any time and carry on later.' : checking() ? 'Checking the rules…' : 'Needs six Pokémon that pass the rules check.';
    else if (run.error) line.textContent = `Evolve stopped: ${run.error}`;
    else if (c) { line.textContent = `Final check: your first team and the evolved one on new games. ${c.last[1]} of ${c.total} played.`; bar.value = c.last[1] / c.total; }
    else if (on && !s) { const got = Math.max(0, ...run.loaded.values()); line.textContent = got ? got < BOT_BYTES * 0.98 ? `Loading the practice bot: ${Math.round(got / 1e6)} of about ${Math.round(BOT_BYTES / 1e6)} MB…` : 'Starting the practice bot…' : 'Loading the practice bot…'; if (got && got < BOT_BYTES * 0.98) bar.value = got / BOT_BYTES; else bar.removeAttribute('value'); }
    else if (on && s.phase === 'score') { line.textContent = `Generation ${gens.length + 1}${s.now?.est ? `. Estimated win rate so far: ${percent(s.now.est)}` : ''}.`; bar.value = s.total ? s.done / s.total : 0; }
    else if (on && s.phase === 'guess') { line.textContent = `Generation ${gens.length + 1}: picking ${CHALLENGERS} changes out of ${s.now?.ideas || 'many'}.${s.leading?.length ? ` Best so far: ${s.leading.slice(0, 3).map(x => x.change.text).join('; ')}.` : ''}`; bar.value = s.total ? s.done / s.total : 0; }
    else if (on) { line.textContent = `Generation ${gens.length + 1}: playing the changes. ${s.done} of ${s.total} games each.${s.stages > 1 ? ` Round ${s.stage + 1} of ${s.stages}${s.stage ? ', looking for smaller gains' : ''}.` : ''}`; bar.value = s.total ? s.done / s.total : 0; }
    else if (!gens.length && run.cut) line.textContent = 'Stopped during the first generation. Here is what it had so far.';
    else if (!gens.length) line.textContent = run.why === 'done' ? 'There was nothing to try. Unlock a Pokémon or pick “Anything”.' : 'Stopped before the first generation finished.';
    else line.textContent = `${run.restored ? 'Your last run: ' : run.why === 'stopped' ? 'Stopped. ' : 'Finished. '}${tally}.${run.why === 'settled' ? ' Nothing it tried beats this team any more.' : run.why === 'time' ? ' Time was up. Keep evolving to go on.' : ''}`;
    // First team to last; redrawn only when something in it changed, so open details and focus stay put.
    const sign = JSON.stringify([pts.map(p => [p.wins, p.games]), gens.length, on, sets]); if (sign !== drawn) { drawn = sign; list.hidden = !gens.length; list.replaceChildren(...(gens.length ? history(pts) : [])); }
  }
  return {view: () => { refresh(); return [box]; }, refresh, status: () => run && {live: run.live, played: run.played, generations: run.gens.length, kept: run.gens.filter(g => g.kept >= 0).map(g => g.tried[g.kept].text), phase: run.checking ? 'check' : run.state?.phase, error: run.error, why: run.why}};
}
