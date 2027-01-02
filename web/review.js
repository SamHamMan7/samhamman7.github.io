// Game review: step through a finished Champions game and compare every choice with what
// the practice network makes of it (web/openvgc/analysis.js). Runs on this device.
import {bothLuck, chanceAt, chanceNear, grade, happened, linesTo, moments, retries, series, titleOf, totals, turns} from './review-logic.js';
(() => {
  const KEY = 'offline-showdown-games';
  const REVIEW_VERSION = 7;
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text !== undefined) x.textContent = text; return x; };
  const svg = (tag, attrs = {}) => { const x = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) x.setAttribute(k, v); return x; };
  const one = v => v.toFixed(1) + '%';
  const load = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v.filter(g => g && g.id && g.record) : []; } catch { return []; } };
  const save = games => { try { localStorage.setItem(KEY, JSON.stringify(games)); } catch {} };
  const species = packed => String(packed || '').split(']').map(set => { const f = set.split('|'); return f[1] || f[0]; }).filter(Boolean);
  const dot = g => { const d = el('span', 'dot ' + g.id, g.mark); d.title = g.name; d.setAttribute('role', 'img'); d.setAttribute('aria-label', g.name); return d; };

  let games = load(), worker = null, current = null, steps = [], tail = [], battle = null, at = 0, done = false, playing = 0, quiz = null;

  function listGames() {
    const list = $('rv-games'); list.replaceChildren(); $('rv-empty').hidden = games.length > 0;
    for (const g of games) {
      const b = el('button'); b.type = 'button'; b.setAttribute('aria-current', String(current?.id === g.id));
      b.append(el('strong', '', (g.result === 'win' ? 'Win' : g.result === 'loss' ? 'Loss' : 'Game') + ' · ' + new Date(g.at).toLocaleString([], {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})), el('br'), document.createTextNode(species(g.record.p1).slice(0, 3).join(', ') + '…'));
      b.addEventListener('click', () => open(g)); list.append(b);
    }
  }

  // ---- The board (the Showdown client's renderer), drawn from the log up to this decision ----
  function drawBoard() {
    if (!window.ShowdownScene) return;
    try { battle?.destroy?.(); } catch {}
    battle = window.ShowdownScene.show($('rv-frame'), $('rv-log'), linesTo(steps, tail, at), {maxScale: 2});
  }
  function stop() { playing++; $('nv-play').textContent = 'Play'; $('nv-play').setAttribute('aria-pressed', 'false'); }
  // Plays the turn that followed this decision, then goes on with the next one.
  function play() {
    if (at >= steps.length) go(0);
    const run = ++playing; $('nv-play').textContent = 'Pause'; $('nv-play').setAttribute('aria-pressed', 'true');
    const next = () => {
      if (run !== playing) return;
      if (at >= steps.length || (at === steps.length - 1 && !done)) return stop();
      const lines = at + 1 < steps.length ? steps[at + 1].lines ?? [] : tail;
      window.ShowdownScene.play(battle, lines, () => { if (run !== playing) return; go(at + 1, {keepBoard: true, keepPlaying: true}); setTimeout(next, 900); });
    };
    next();
  }

  // ---- Win-chance line ----
  const W = 1000, H = 100, PAD = 4;
  const last = () => steps.length - 1 + (done ? 1 : 0);
  const x = i => PAD + (W - 2 * PAD) * (last() > 0 ? i / last() : 0), y = v => PAD + (H - 2 * PAD) * (1 - v / 100);
  function chart() {
    const host = $('rv-chart'), pts = series(steps, done ? current.result : '').filter(p => p.value !== null); if (pts[0]?.i) pts.unshift({...pts[0], i: 0, grade: null}); // team preview has no number of its own
    host.replaceChildren();
    host.parentElement.querySelectorAll('.mk').forEach(m => m.remove());
    host.parentElement.hidden = pts.length < 2; if (pts.length < 2) return;
    const line = pts.map((p, k) => `${k ? 'L' : 'M'}${x(p.i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ');
    const root = svg('svg', {viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `Your win chance through the game, from ${Math.round(pts[0].value)}% to ${Math.round(pts.at(-1).value)}%`});
    root.append(svg('path', {class: 'area', d: `${line} L${x(pts.at(-1).i)} ${H} L${x(pts[0].i)} ${H}Z`}), svg('line', {class: 'mid', x1: 0, x2: W, y1: y(50), y2: y(50)}), svg('path', {class: 'ln', d: line}), svg('line', {class: 'cur', y1: 0, y2: H}));
    let held = false;
    const pick = e => { const r = root.getBoundingClientRect(); go(Math.round(((e.clientX - r.left) / r.width * W - PAD) / (W - 2 * PAD) * last())); };
    root.addEventListener('pointerdown', e => { held = true; try { root.setPointerCapture(e.pointerId); } catch {} pick(e); });
    root.addEventListener('pointermove', e => { if (held) pick(e); });
    for (const end of ['pointerup', 'pointercancel']) root.addEventListener(end, () => { held = false; });
    host.append(root);
    // A dot where somebody fainted: green for theirs, red for yours.
    for (const t of turns(steps, tail, finished())) { const ko = side => t.events.filter(e => e.kind === 'ko' && e.side === side).length, i = Math.min(last(), steps.findIndex((s, k) => k > t.i && s.turn > t.turn)), x = i < 0 ? last() : i; if (ko('p1') || ko('p2')) host.parentElement.append(marker(x, valueAt(x) ?? 50, 'ko' + (ko('p1') > ko('p2') ? ' bad' : ''))); }
    markChart();
  }
  function marker(i, v, cls) { const m = el('i', 'mk ' + cls); m.style.left = x(i) / W * 100 + '%'; m.style.top = y(v) / H * 100 + '%'; return m; }
  function valueAt(i) { return i >= steps.length ? (current.result === 'win' ? 100 : current.result === 'loss' ? 0 : chanceNear(steps, i)) : chanceNear(steps, i); }
  function markChart() {
    const cur = $('rv-chart').querySelector('.cur'); if (!cur) return;
    cur.setAttribute('x1', x(at)); cur.setAttribute('x2', x(at));
    const box = $('rv-chart').parentElement; box.querySelector('.mk.now')?.remove();
    const v = valueAt(at); if (v !== null) box.append(marker(at, v, 'now'));
  }

  // ---- The three numbers and the key turns ----
  const finished = () => done && !current.record.choices.some(c => c[0] === 'end') ? current.result : ''; // not for a game that was given up
  const count = (n, one, many) => n ? `${n} ${n === 1 ? one : many}` : '';
  function summary() {
    const t = totals(steps), box = $('rv-score'); box.replaceChildren(); if (!t.n) return;
    const item = (name, value, note) => { const d = el('div'); d.append(el('span', '', name), el('b', '', value)); if (note) d.append(el('span', '', note)); box.append(d); };
    item('Your accuracy', Math.round(t.accuracy) + '%', count(t.count.mistake + t.count.blunder, 'mistake', 'mistakes') || 'no mistakes');
    const l = bothLuck(steps, tail, finished()), notes = x => [count(x.crits, 'crit', 'crits'), count(x.misses, 'miss', 'misses')].filter(Boolean).join(', ');
    item('Your luck', done && l.n ? '+' + Math.round(l.p1.points) : '…', notes(l.p1)); item('Discharge’s luck', done && l.n ? '+' + Math.round(l.p2.points) : '…', notes(l.p2));
  }
  const pct = v => Math.round(v) + '%', whole = t => t.end ? (current.result === 'win' ? 'won' : 'lost') : pct(t.after);
  // One turn in a few words, like "KO 61% → 74%".
  function card(t, tag = 'div') {
    const wrong = tag === 'button' && t.title === 'Your mistake', c = el(tag, 'moment' + (wrong || t.after !== null && t.after < t.before ? ' down' : '')), h = el('span', 'mh'); h.append(el('span', '', wrong ? t.title : titleOf({...t, loss: 0})), el('small', '', 'Turn ' + t.turn)); if (wrong) h.append(el('b', '', `cost ${pct(t.loss)}`)); else if (t.after !== null) h.append(el('b', '', `${pct(t.before)} → ${whole(t)}`)); c.append(h);
    if (wrong) { c.append(el('span', '', 'You played: ' + steps[t.i].yours.label)); return c; }
    for (const e of t.events.slice(0, 2)) c.append(el('span', '', e.text));
    if (!t.events.length) { const s = happened(steps, tail, t.i); if (s.foe.length) c.append(el('span', '', 'Opponent: ' + s.foe.join(', ') + '.')); }
    return c;
  }
  function keys() {
    const list = done ? moments(steps, tail, finished()) : []; $('rv-key').hidden = !list.length; $('rv-retry').hidden = !(done && retries(steps).length);
    $('rv-keylist').replaceChildren(...list.map(t => { const c = card(t, 'button'); c.type = 'button'; if (t.title === 'Your mistake' && steps[t.i].bot?.label) c.append(el('span', 'soft', 'Better: ' + steps[t.i].bot.label)); c.addEventListener('click', () => { go(t.i); document.querySelector('.main').scrollIntoView({block: 'start', behavior: 'smooth'}); }); return c; }));
  }
  $('rv-retry').addEventListener('click', () => startQuiz());
  // ---- your mistakes as puzzles: the position again, without the answer ----
  function startQuiz() { quiz = {list: retries(steps), k: 0, picked: null, right: 0}; if (!quiz.list.length) { quiz = null; return; } document.body.classList.add('quiz'); go(quiz.list[0].i, {keepBoard: null}); scrollTo({top: 0, behavior: 'smooth'}); }
  function endQuiz() { const i = at; quiz = null; document.body.classList.remove('quiz'); go(i); }
  function quizPanel(box) {
    const q = quiz.list[quiz.k], s = steps[q.i], best = Math.min(...q.options.map(o => o.loss)), head = el('div'); head.append(el('p', 'soft', `Puzzle ${quiz.k + 1} of ${quiz.list.length}`), el('h3', '', s.kind === 'replace' ? `Turn ${s.turn}, replacement` : `Turn ${s.turn}`), el('p', 'pick', quiz.picked === null ? 'What is your best play here?' : q.options[quiz.picked].loss < 1 ? 'Yes, that is the one.' : q.options[quiz.picked].loss < 3 ? 'Good. Nearly as strong as the best.' : q.options[quiz.picked].you ? 'The same mistake again.' : 'Not this one.')); box.append(head);
    const list = el('div', 'quizlist');
    q.options.forEach((o, k) => {
      const b = el('button', quiz.picked === null ? '' : o.loss === best ? 'right' : k === quiz.picked ? 'wrongpick' : ''); b.type = 'button'; b.append(el('span', '', o.label)); b.disabled = quiz.picked !== null;
      if (quiz.picked !== null) { b.append(el('b', '', one(o.chance))); if (o.you) b.append(el('small', '', 'what you played')); }
      b.addEventListener('click', () => { quiz.picked = k; if (o.loss < 3) quiz.right++; panel(); $('rv-panel').querySelector('.next')?.focus({preventScroll: true}); }); list.append(b);
    });
    box.append(list); const row = el('div', 'ctl'), end = quiz.k + 1 >= quiz.list.length;
    if (quiz.picked !== null && !end) { const n = el('button', 'next', 'Next'); n.type = 'button'; n.addEventListener('click', () => { quiz.k++; quiz.picked = null; go(quiz.list[quiz.k].i, {keepBoard: null}); scrollTo({top: 0, behavior: 'smooth'}); }); row.append(n); }
    if (quiz.picked !== null && end) box.append(el('p', 'pick', `Done: ${quiz.right} of ${quiz.list.length} solved.`));
    const x = el('button', quiz.picked !== null && end ? 'next' : '', 'Back to the review'); x.type = 'button'; x.addEventListener('click', endQuiz); row.append(x); if (quiz.picked !== null) row.append(sandboxLink(q.i)); box.append(row);
  }
  function sandboxLink(i) { const a = el('a', 'tosand', 'Play on from here'); a.href = `./sandbox.html?game=${encodeURIComponent(current.id)}&decision=${i}`; return a; }
  // ---- The decision ----
  function verdictOf(s) {
    if (s.error) return s.midTurn ? 'A switch in the middle of a turn: no comparison here.' : 'Discharge could not analyse this decision.';
    if (s.net && s.kind !== 'preview' && (s.rows?.length ?? 0) < 2) return 'Only one sensible choice here, so it isn’t graded.';
    if (s.kind === 'preview') return s.same ? 'Same four and leads as Discharge.' : s.sameFour ? 'Same four as Discharge, with other leads. The first two listed lead.' : 'Discharge would bring a different four. The first two listed lead.';
    if (s.kind === 'replace' && !s.net) return s.same ? 'Same replacement as Discharge.' : 'Discharge would send in something else.';
    return '';
  }
  function say(label, text, share) { const d = el('div', 'say'), p = el('p', '', text); if (Number.isFinite(share)) p.append(el('b', '', pct(share))); d.append(el('small', '', label), p); return d; }
  function panel() {
    const box = $('rv-panel'); box.replaceChildren(); if (quiz) return quizPanel(box);
    if (at >= steps.length) { box.append(el('h3', '', current.result === 'win' ? 'You won' : current.result === 'loss' ? 'Discharge won' : 'End of the game')); return; }
    const s = steps[at], g = grade(s), v = chanceAt(s), head = el('div');
    head.append(el('h3', '', s.kind === 'preview' ? 'Team preview' : s.kind === 'replace' ? `Turn ${s.turn}, replacement` : `Turn ${s.turn}`));
    if (v !== null) { const c = el('p', 'chance'); c.append(el('b', '', pct(v)), document.createTextNode('chance to win')); head.append(c); } box.append(head);
    const yours = say('You played', s.yours.label || '–'); if (g) { const p = el('p', 'verdict v-' + g.id); p.append(dot(g), el('span', '', g.name)); yours.append(p); } box.append(yours);
    const words = verdictOf(s); if (words) yours.append(el('small', '', words));
    if (s.bot?.label && !s.same && (!s.net || s.kind === 'preview' || s.loss >= 3)) box.append(say('Better', s.bot.label, s.kind === 'preview' ? NaN : s.bot.chance));
    if (s.net && s.replies?.length) { const r = s.replies[0], d = say('Expected from Discharge', r.label, r.share); if (s.reply && s.reply.listed !== 0) { const t = el('p', 'no', 'Actually: ' + s.reply.label); d.append(t); } else if (s.reply) d.append(el('p', 'yes', 'That is what it played')); box.append(d); }
    const t = turns(steps, tail, finished()).find(x => x.i === at); if (t && (done || t.after !== null)) box.append(card(t));
    if (s.rows?.length > 1 || (s.net && done)) {
      const more = el('details', 'more'), graded = s.net || s.kind === 'move'; more.append(el('summary', '', 'Other options'));
      if (s.rows?.length > 1) { const tb = el('tbody'), table = el('table'); for (const r of s.rows) { const tr = el('tr', r.you ? 'you' : ''); tr.append(el('td', '', r.label)); if (graded) tr.append(el('td', '', pct(r.chance))); tb.append(tr); } table.append(tb); more.append(table); }
      if (s.net && done) more.append(sandboxLink(at)); box.append(more);
    }
  }
  function go(i, {keepBoard = false, keepPlaying = false} = {}) {
    if (!steps.length) return;
    if (!keepPlaying) stop();
    const n = Math.max(0, Math.min(last(), i)), moved = n !== at; at = n;
    if (!keepBoard && (moved || !battle || keepBoard === null)) drawBoard();
    controls(); panel(); markChart();
  }
  function controls() {
    $('nv-prev').disabled = at <= 0; $('nv-next').disabled = at >= last();
    $('rv-count').textContent = at >= steps.length ? 'End of the game' : `Decision ${at + 1} of ${steps.length}`;
  }
  $('nv-prev').addEventListener('click', () => go(at - 1)); $('nv-next').addEventListener('click', () => go(at + 1));
  $('nv-play').addEventListener('click', () => { if ($('nv-play').getAttribute('aria-pressed') === 'true') { stop(); drawBoard(); } else play(); });
  addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || !steps.length || quiz || e.target.closest?.('input,textarea,select')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(at - 1); } else if (e.key === 'ArrowRight') { e.preventDefault(); go(at + 1); }
  });

  // A new step arrived, or the review is complete.
  function render() {
    $('rv-body').hidden = !steps.length; if (!steps.length) return;
    summary(); keys(); chart();
    if (!battle) go(at); else go(at, {keepBoard: true, keepPlaying: true});
  }

  function open(g) {
    worker?.terminate(); worker = null; stop(); current = g; quiz = null; document.body.classList.remove('quiz'); steps = []; tail = []; at = 0; done = false;
    try { battle?.destroy?.(); } catch {} battle = null; $('rv-body').hidden = true; listGames();
    $('rv-title').textContent = 'You vs Discharge';
    $('rv-sub').textContent = (g.result === 'win' ? 'You won' : g.result === 'loss' ? 'Discharge won' : 'Finished') + ' · ' + new Date(g.at).toLocaleString([], {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
    try { history.replaceState(null, '', '?game=' + encodeURIComponent(g.id)); } catch {}
    if (g.review?.version === REVIEW_VERSION && g.review.steps?.length) { steps = g.review.steps; tail = g.review.tail || []; done = true; $('rv-status').hidden = true; render(); return; }
    const status = $('rv-status'), text = $('rv-status-text'), progress = $('rv-progress'); status.hidden = false; progress.value = 0; text.textContent = 'Loading Discharge…';
    const fail = m => { text.textContent = m; worker?.terminate(); worker = null; };
    worker = new Worker(new URL('./champions.worker.js', location.href), {type: 'module'});
    worker.onerror = e => fail('The review could not run: ' + (e.message || 'the bot failed to load') + '.');
    worker.onmessage = ({data}) => {
      if (data.type === 'ready') { text.textContent = 'Replaying the game…'; worker.postMessage({type: 'review', record: g.record}); }
      else if (data.type === 'review-step') { steps.push(data.step); progress.value = 100 * data.step.n / Math.max(1, data.step.of); text.textContent = `Discharge is looking at decision ${data.step.n} of ${data.step.of}. You can already step through the ones it has finished.`; render(); }
      else if (data.type === 'review-done') { status.hidden = true; tail = data.lines || []; done = true; worker.terminate(); worker = null; g.review = {version: REVIEW_VERSION, steps, tail, at: Date.now()}; save(games); render(); }
      else if (data.type === 'review-error' || data.type === 'error') fail('The review stopped: ' + data.message);
    };
  }

  listGames();
  const wanted = new URLSearchParams(location.search).get('game'), first = games.find(g => g.id === wanted) || games[0];
  if (first) open(first);
  Object.defineProperty(window, 'gameReview', {value: {state: () => ({games: games.length, current: current?.id || null, steps: steps.length, running: !!worker, player: !!battle, at, turn: battle?.turn})}});
})();
