// The team builder's Evolve tab: the controls and results. The search is in evolve-run.js, the games in evolve.worker.js.
import {evolve} from './evolve-run.js';
import {metaTeams} from './evolve-logic.js';

const MAX_GAMES = 1200, percent = x => Math.round(x * 100) + '%', points = x => Math.round(Math.abs(x) * 100);
const helperCount = () => { const n = navigator.hardwareConcurrency || 2; return matchMedia('(pointer: coarse)').matches || n < 8 ? 1 : n < 12 ? 2 : 3; };

function startHelper(onPlayed) {
  const w = new Worker(new URL('./evolve.worker.js', import.meta.url), {type: 'module'}), waiting = new Map(); let id = 0, dead = null;
  const fail = message => { dead = Error(message); for (const p of waiting.values()) p.reject(dead); waiting.clear(); };
  let up; const ready = new Promise((resolve, reject) => { up = {resolve, reject}; }); ready.catch(() => {});
  w.onmessage = ({data}) => {
    if (data.played) return onPlayed();
    if (data.ready) return up.resolve();
    if (data.failed) { up.reject(Error(data.failed)); return fail(data.failed); }
    const p = waiting.get(data.id); if (!p) return; waiting.delete(data.id); data.error ? p.reject(Error(data.error)) : p.resolve(data.out);
  };
  w.onerror = e => { const m = e.message || 'The practice bot could not start.'; up.reject(Error(m)); fail(m); };
  return {ready, stop: () => { w.terminate(); fail('stopped'); }, ask: (kind, msg) => dead ? Promise.reject(dead) : new Promise((resolve, reject) => { waiting.set(++id, {resolve, reject}); w.postMessage({id, kind, ...msg}); })};
}

/** page: {el, button, sprite, samples, team() -> sets, legal() -> bool, checking() -> bool, use(change)}. */
export function createEvolve(L, {el, button, sprite, samples, team, legal, checking, use}) {
  const locked = new Set() /* Pokemon ids */, rowsBy = new Map(); let run = null, mode = 'all', meta = null;
  const intro = el('p', '', 'Tries small changes to your team, then plays practice games to see which ones win more. The site’s bot plays both sides, against 40 published tournament teams.');
  const keepBox = el('div', 'tb-keep'), modeBox = el('div', 'seg tb-mode'), start = button('primary', begin, 'Evolve'), stop = button('', halt, 'Stop');
  modeBox.setAttribute('role', 'group'); modeBox.setAttribute('aria-label', 'What to change');
  for (const [k, label] of [['all', 'Anything'], ['swaps', 'Pokémon'], ['tweaks', 'Sets and moves']]) { const b = button('', () => { mode = k; refresh(); }, label); b.dataset.k = k; modeBox.append(b); }
  const setup = el('div', '', el('h3', '', 'What to change'), modeBox, el('h3', '', 'Keep these'), el('p', 'small muted', 'Evolve won’t touch the Pokémon you select.'), keepBox);
  const line = el('p', 'tb-evline'), bar = el('progress'), base = el('p'), rows = el('ul', 'tb-rows tb-evrows'), hard = el('div'), was = el('p', 'small muted');
  line.setAttribute('role', 'status'); bar.setAttribute('aria-label', 'Progress'); bar.max = 1;
  const foot = el('p', 'small muted', 'These are the bot’s games, not a person’s, so treat them as a hint. It plays with open team sheets, best of one. The opponents are teams from the VGCPastes Repository, and teams that look like more tournament line-ups come up more often. It runs on your device and works best plugged in.');
  const box = el('div', '', el('h3', '', 'Evolve'), intro, setup, el('div', 'tb-actions tb-evgo', start, stop), line, bar, was, base, rows, hard, foot);

  const end = r => { r.live = false; for (const h of r.helpers) h.stop(); clearInterval(r.clock); r.awake?.release().catch(() => {}); };
  function halt() { if (!run?.live) return; end(run); refresh(); }
  async function begin() {
    halt(); rowsBy.clear(); rows.replaceChildren(); hard.replaceChildren();
    const sets = structuredClone(team()), me = run = {live: true, sets, key: JSON.stringify(sets), state: null, error: '', helpers: [], from: 0, played: 0}; refresh();
    try {
      meta ||= metaTeams(L, samples());
      const count = () => { me.played++; me.dirty = true; }; me.helpers = [startHelper(count)]; await me.helpers[0].ready; if (!me.live) return;
      // The first helper downloads the bot; the others then read it from the browser's cache.
      while (me.helpers.length < helperCount()) me.helpers.push(startHelper(count));
      me.clock = setInterval(() => { if (me.dirty && me === run) { me.dirty = false; refresh(); } }, 250);
      me.from = performance.now(); me.awake = await navigator.wakeLock?.request('screen').catch(() => null); // a phone that sleeps stops the games
      if (!me.live) return me.awake?.release().catch(() => {});
      await evolve({L, sets, meta, helpers: me.helpers.map(h => h.ask), seed: Math.floor(Math.random() * 2 ** 31), maxGames: MAX_GAMES, stopped: () => !me.live,
        options: {locked: new Set(sets.flatMap((s, i) => locked.has(s.mon) ? [i] : [])), swaps: mode !== 'tweaks', tweaks: mode !== 'swaps', perSlot: helperCount() > 1 ? 8 : 5}, onUpdate: s => { if (s.phase === 'play' && me.state?.phase !== 'play') me.from = performance.now(); me.state = {...s}; me.dirty = true; }});
    } catch (error) { if (me.live) me.error = error.message; }
    if (me.live) { me.finished = !me.error; end(me); }
    if (me === run) refresh();
  }

  function rowNode(r) {
    let n = rowsBy.get(r.change);
    if (!n) {
      const title = el('strong', '', r.change.text), says = el('span', 'small'), verdict = el('span', 'tb-verdict'), b = button('', () => use(r.change), 'Use it'); b.setAttribute('aria-label', `Use it: ${r.change.text}`);
      n = {node: el('li', 'tb-row', sprite(r.change.sets[r.change.slot].mon, 's40'), el('div', 'grow', title, says), verdict, b), says, verdict, b}; rowsBy.set(r.change, n); rows.append(n.node);
    }
    n.says.textContent = r.games ? `Won ${percent(r.wins / r.games)} of ${r.games} games. ${r.s.n < 20 ? 'Too few games to compare yet.' : `${points(r.diff) ? `${points(r.diff)} ${points(r.diff) === 1 ? 'point' : 'points'} ${r.diff < 0 ? 'below' : 'above'}` : 'Level with'} your team, give or take ${points(r.half)}.`}` : 'No games finished yet.';
    n.verdict.textContent = {better: 'Better', worse: 'Worse', aside: 'Set aside', '': 'Not sure'}[r.verdict]; n.verdict.className = 'tb-verdict ' + ({better: 'good', worse: 'bad'}[r.verdict] || 'muted');
    const on = JSON.stringify(team()) === JSON.stringify(r.change.sets); n.b.textContent = on ? 'In use' : 'Use it'; n.b.disabled = on;
    n.b.hidden = r.verdict === 'worse'; n.b.classList.toggle('primary', r.verdict === 'better');
    return n;
  }
  function refresh() {
    const sets = team(), ok = sets.length === 6 && legal(), s = run?.state, live = !!run?.live;
    setup.hidden = live; start.hidden = live; stop.hidden = !live; start.disabled = !ok || sets.every(s => locked.has(s.mon)); start.textContent = run && !live ? 'Evolve again' : 'Evolve';
    for (const b of modeBox.children) b.setAttribute('aria-pressed', String(b.dataset.k === mode));
    if (!live) keepBox.replaceChildren(...sets.map((set, i) => { const b = button('tb-keepmon', () => { locked.has(set.mon) ? locked.delete(set.mon) : locked.add(set.mon); refresh(); keepBox.children[i].focus(); }, sprite(set.mon, 's40')), n = L.mons.get(set.mon).n; b.setAttribute('aria-label', `Keep ${n}`); b.title = n; b.setAttribute('aria-pressed', String(locked.has(set.mon))); return b; }));
    bar.hidden = !live; was.hidden = !(run && s && run.key !== JSON.stringify(sets));
    const using = s?.rows.find(r => JSON.stringify(sets) === JSON.stringify(r.change.sets));
    was.textContent = using ? `${using.change.text} is on your team now. The results below are for the team before it.` : 'You changed the team after this started. The results are for the team as it was, and “Use it” goes back to that team with the change made.';
    if (!run) { line.textContent = ok ? 'A clear answer can take 10 to 40 minutes on a computer and longer on a phone. You can stop any time. The first start loads the practice bot, about 115 MB.' : checking() ? 'Checking the rules…' : 'Needs six Pokémon that pass the rules check.'; line.className = 'tb-evline small muted'; }
    else {
      line.className = 'tb-evline' + (run.error ? ' bad' : ''); const counted = s ? s.base.games + s.rows.reduce((a, r) => a + r.games, 0) : 0, played = live ? run.played : counted, better = s?.rows.some(r => r.verdict === 'better');
      if (run.error) line.textContent = `Evolve stopped: ${run.error}`;
      else if (live && !s) { line.textContent = 'Loading the practice bot…'; bar.removeAttribute('value'); }
      else if (live && s.phase === 'guess') { line.textContent = `Asking the bot which of ${s.tried || 'the'} changes look best before any game…`; bar.value = s.total ? s.done / s.total : 0; }
      else if (live) { const speed = played / Math.max(1, performance.now() - run.from) * 6e4; line.textContent = `Playing the ${s.rows.length} most promising of ${s.tried} changes; the weakest are set aside along the way. ${played} games so far${played > 60 ? `, about ${Math.round(speed)} a minute` : ''}. Keep this page open. More games make it surer, and you can stop whenever you like.`; bar.value = s.done / s.total; }
      else if (!s?.rows.length) line.textContent = s && run.finished ? 'There was nothing to try. Unselect a Pokémon or pick “Anything”.' : 'Stopped before any games were played.';
      else line.textContent = `${run.finished ? 'Finished' : 'Stopped'} after ${played} games. ${better ? 'At least one change won clearly more.' : 'No change was clearly better. A small gain can still hide in this many games.'}`;
    }
    const games = s?.base.games || 0; base.hidden = !games;
    if (games) base.textContent = `Your team won ${percent(s.base.wins / games)} of ${games} games.`;
    if (s?.rows.length) s.rows.forEach(rowNode);
    const worst = !live && s ? s.foes.map(([w, n], i) => ({t: meta[i], w, n, p: (w + 3 * s.base.wins / Math.max(1, games)) / (n + 3)})).filter(x => x.n >= 6 && x.w / x.n < 0.5).sort((a, b) => a.p - b.p).slice(0, 4) : [];
    hard.replaceChildren(...(worst.length ? [el('h3', '', 'Hardest opponents for your team'), el('ul', 'tb-rows', ...worst.map(({t, w, n}) => el('li', 'tb-row', el('div', 'grow', el('strong', '', `${t.id} · ${t.credit.owner}`), el('span', 'tb-line', ...t.sets.map(x => { const i = sprite(x.mon, 's32'); i.alt = L.mons.get(x.mon).n; return i; })), el('span', 'small', `Won ${w} of ${n}. A few games each, so only a rough sign.`)))))] : []));
  }
  return {view: () => { refresh(); return [box]; }, refresh};
}
