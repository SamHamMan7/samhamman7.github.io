// Game review: step through a finished Champions game and compare every choice with what
// the practice network makes of it (web/openvgc/analysis.js). Runs on this device.
import {likelyReplies, searchAnalysis} from './search-analysis.js';
import {GRADES, chanceAt, chanceNear, grade, happened, linesTo, luck, planGrid, retries, series, totals, worst} from './review-logic.js';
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
      $('rv-tag').hidden = true;
      window.ShowdownScene.play(battle, lines, () => { if (run !== playing) return; go(at + 1, {keepBoard: true, keepPlaying: true}); setTimeout(next, 900); });
    };
    next();
  }

  // ---- Win-chance line ----
  const W = 1000, H = 100, PAD = 4;
  const last = () => steps.length - 1 + (done ? 1 : 0);
  const x = i => PAD + (W - 2 * PAD) * (last() > 0 ? i / last() : 0), y = v => PAD + (H - 2 * PAD) * (1 - v / 100);
  function chart() {
    const host = $('rv-chart'), pts = series(steps, done ? current.result : '').filter(p => p.value !== null); host.replaceChildren();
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
    for (const p of pts) if (p.grade && ['inaccuracy', 'mistake', 'blunder'].includes(p.grade.id)) host.parentElement.append(marker(p.i, p.value, p.grade.id));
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

  // ---- Totals and the list of decisions ----
  function summary() {
    const t = totals(steps), box = $('rv-totals'); box.replaceChildren(); if (!t.n) return;
    const item = (name, value, g) => { const d = el('span', 'g'); if (g) d.append(dot(g)); d.append(document.createTextNode(name), el('b', '', value)); box.append(d); };
    item('Accuracy', t.accuracy.toFixed(1)); item('Average loss', t.lost.toFixed(1)); item('Graded', `${t.n} of ${steps.length}`);
    const l = luckNow(); if (done && l.n) item('Luck', signed(l.total));
    const plural = {best: 'Best', good: 'Good', inaccuracy: 'Inaccuracies', mistake: 'Mistakes', blunder: 'Blunders'};
    for (const g of GRADES) item(plural[g.id], String(t.count[g.id]), g);
  }
  const signed = v => { const n = Math.round(v); return n > 0 ? '+' + n : n < 0 ? '−' + -n : '0'; };
  const finished = () => done && !current.record.choices.some(c => c[0] === 'end') ? current.result : ''; // not for a game that was given up
  const luckNow = () => luck(steps, finished());
  // The turns that cost the most, up front.
  function wrongs() {
    const box = $('rv-wrong'); box.replaceChildren(); const list = worst(steps); box.hidden = !list.length; if (!list.length) return;
    const headline = el('div', 'wronghead'); headline.append(el('h2', '', 'Where it went wrong')); box.append(headline);
    if (done && retries(steps).length) { const b = el('button', 'retry', 'Retry your mistakes'); b.type = 'button'; b.addEventListener('click', () => startQuiz()); headline.append(b); }
    for (const {s, i} of list) {
      const b = el('button'), head = el('span', 'wh'); b.type = 'button'; head.append(dot(grade(s)), el('strong', '', s.kind === 'replace' ? `Turn ${s.turn}, replacement` : `Turn ${s.turn}`), el('b', '', `−${s.loss.toFixed(1)}%`));
      b.append(head, el('span', '', s.yours.label)); if (s.bot?.label) b.append(el('span', 'soft', 'Better: ' + s.bot.label));
      b.addEventListener('click', () => { go(i); $('rv-panel').scrollIntoView({block: 'nearest', behavior: 'smooth'}); }); box.append(b);
    }
  }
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
  /** Your two best plans against their two likeliest replies. */
  function planTable(s) {
    const g = planGrid(s); if (!g) return null; const box = el('div', 'plans'), t = el('table'), hr = el('tr'), th = el('thead'), tb = el('tbody'); box.append(el('h2', '', 'Best plans against their likeliest plays')); hr.append(el('td'));
    for (const r of g.replies) { const c = el('th', '', r.label); c.scope = 'col'; c.append(el('small', '', `${one(r.share)} likely`)); hr.append(c); } th.append(hr);
    g.plans.forEach((p, i) => { const tr = el('tr', p.you ? 'you' : ''), c = el('th', '', p.label); c.scope = 'row'; c.append(el('small', '', p.you ? 'you played this' : `bot plays ${one(p.share)}`)); tr.append(c); for (const v of g.cells[i]) { const d = el('td', 'cell', Math.round(v) + '%'); d.style.setProperty('--w', Math.min(60, Math.abs(v - 50) * 1.2) + '%'); d.dataset.side = v >= 50 ? 'up' : 'down'; tr.append(d); } tb.append(tr); });
    t.append(th, tb); box.append(t); return box;
  }
  const when = s => s.kind === 'preview' ? 'Preview' : String(s.turn);
  function moves() {
    const table = el('table'), head = el('tr'), body = el('tbody');
    head.append(el('th', '', 'Turn'), el('th'), el('th', 'l', 'Your choice'), el('th', '', 'Your chance'));
    const thead = el('thead'); thead.append(head);
    steps.forEach((s, i) => {
      const tr = el('tr'), g = grade(s), mark = el('td'), v = chanceAt(s); if (g) mark.append(dot(g));
      tr.append(el('td', '', when(s)), mark, el('td', 'l', s.yours.label || '–'), el('td', '', v === null ? '' : Math.round(v) + '%'));
      tr.addEventListener('click', () => go(i)); body.append(tr);
    });
    table.append(thead, body); $('rv-moves').replaceChildren(table);
  }

  // ---- The decision ----
  function verdictOf(s) {
    if (s.error) return s.midTurn ? 'A switch in the middle of a turn: no comparison here.' : 'Discharge could not analyse this decision.';
    if (s.net && s.kind !== 'preview' && (s.rows?.length ?? 0) < 2) return 'Only one sensible choice here, so it isn’t graded.';
    if (s.kind === 'preview') return s.same ? 'Same four and leads as Discharge.' : s.sameFour ? 'Same four as Discharge, with other leads. The first two listed lead.' : 'Discharge would bring a different four. The first two listed lead.';
    if (s.kind === 'replace' && !s.net) return s.same ? 'Same replacement as Discharge.' : 'Discharge would send in something else.';
    return '';
  }
  function panel() {
    const box = $('rv-panel'); box.replaceChildren(); if (quiz) return quizPanel(box);
    if (at >= steps.length) {
      const d = el('div'); d.append(el('h3', '', current.result === 'win' ? 'You won' : current.result === 'loss' ? 'Discharge won' : 'End of the game'));
      const costly = worst(steps, 3), l = luckNow();
      if (l.n) { const most = [...l.turns].sort((a, b) => b.value - a.value), p = el('p', 'soft', `Luck: ${signed(l.total)} points. ${Math.abs(l.total) < 10 ? 'It about evened out.' : l.total > 0 ? 'The rolls went your way.' : 'The rolls went against you.'}`); d.append(p);
        for (const [text, x] of [['Luckiest', most[0]], ['Unluckiest', most.at(-1)]]) if (Math.abs(x.value) >= 5 && (x.value > 0) === (text === 'Luckiest')) { const b = el('button', 'linkish', `${text}: turn ${x.turn}, ${signed(x.value)}`); b.type = 'button'; b.addEventListener('click', () => go(x.i)); d.append(b); } }
      box.append(d); if (!costly.length) { d.append(el('p', 'soft', 'No choice cost you 3 points or more by Discharge’s estimate.')); return; }
      const t = el('table'), tb = el('tbody'); d.append(el('p', 'soft', 'Your costliest choices:'));
      for (const {s, i} of costly) { const tr = el('tr'), c = el('td'), b = el('button', '', 'Turn ' + s.turn); b.type = 'button'; b.className = 'linkish'; Object.assign(b.style, {background: 'none', border: 0, padding: 0, color: 'var(--link)', font: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap'}); b.addEventListener('click', () => go(i)); c.append(b); tr.append(c, el('td', 'l', s.yours.label), el('td', '', '−' + s.loss.toFixed(1))); tb.append(tr); }
      t.append(tb); box.append(t); return;
    }
    const s = steps[at], g = grade(s), v = chanceAt(s), head = el('div');
    head.append(el('h3', '', s.kind === 'preview' ? 'Team preview' : s.kind === 'replace' ? `Turn ${s.turn}, replacement` : `Turn ${s.turn}`));
    if (v !== null) { const c = el('p', 'chance'); c.append(el('b', '', one(v)), document.createTextNode(s.net ? 'your chance to win before this turn' : 'your chance to win, by Discharge’s estimate')); head.append(c); }
    box.append(head);
    const yours = el('div'); yours.append(el('h2', '', 'Your choice'), el('p', 'pick', s.yours.label || '–'));
    if (g) { const p = el('p', 'verdict v-' + g.id); p.append(dot(g), el('span', '', g.name)); if (!s.same && s.loss >= 1) p.append(el('span', '', `−${s.loss.toFixed(1)} points`)); yours.append(p); }
    const words = verdictOf(s); if (words) yours.append(el('p', 'soft', words));
    if (s.bot?.label && !s.same && (!s.net || s.kind === 'preview' || s.loss >= 1)) { const p = el('p', 'soft'); p.append(document.createTextNode(s.net ? 'Better: ' : 'Discharge: '), el('span', '', s.bot.label)); yours.append(p); }
    box.append(yours);
    if (s.rows?.length) {
      const t = el('table'), th = el('thead'), hr = el('tr'), tb = el('tbody'), graded = s.net || s.kind === 'move';
      const shares = s.rows.some(r => Number.isFinite(r.share));
      hr.append(el('th', '', s.kind === 'preview' ? 'Bring (first two lead)' : s.net ? 'Compared options' : 'Your options')); if (graded) hr.append(el('th', '', s.net && s.kind !== 'preview' ? 'Chance after it' : 'Your chance')); if (shares) hr.append(el('th', '', 'Bot plays')); th.append(hr);
      for (const r of s.rows) {
        const tr = el('tr', r.you ? 'you' : ''), name = el('td', '', r.label);
        if (graded && r.label === s.bot?.label) name.append(el('small', '', ' · best found'));
        tr.append(name); if (graded) tr.append(el('td', '', one(r.chance))); if (shares) tr.append(el('td', '', one(r.share))); tb.append(tr);
      }
      t.append(th, tb); box.append(t);
    }
    const plans = planTable(s); if (plans) box.append(plans);
    if (done || at + 1 < steps.length) {
      const seen = happened(steps, tail, at);
      if (seen.you.length || seen.foe.length) {
        const d = el('div', 'seen'); d.append(el('h2', '', 'What happened'));
        if (seen.you.length) d.append(el('p', '', 'You: ' + seen.you.join(', '))); if (seen.foe.length) d.append(el('p', '', 'Opponent: ' + seen.foe.join(', ')));
        const v = luckNow().at.get(at); if (v !== undefined) d.append(el('p', 'soft', `Luck: ${signed(v)} points${Math.abs(v) < 3 ? ', about average.' : v > 0 ? ', better than these two plays usually give you.' : ', worse than these two plays usually give you.'}`)); box.append(d);
      }
    }
    if (s.net && done) { const p = el('p'); p.style.margin = 0; p.append(sandboxLink(at)); box.append(p); }
    if (s.replies?.length) box.append(s.net ? likelyReplies(s) : searchAnalysis(s));
  }
  function bar() {
    const v = valueAt(at), b = $('rv-bar'); b.style.visibility = v === null ? 'hidden' : ''; if (v === null) return;
    const me = Math.round(v); b.querySelector('i').style.height = v + '%'; b.querySelector('.me').textContent = me; b.querySelector('.foe').textContent = 100 - me;
    b.setAttribute('aria-label', `Your win chance ${me}%`);
  }
  function tag() {
    const s = steps[at], g = s && grade(s), t = $('rv-tag'); t.hidden = !g || !!quiz; if (t.hidden) return;
    t.replaceChildren(dot(g), el('span', '', s.same || s.loss < 1 ? g.name : `${g.name}  −${s.loss.toFixed(1)}`));
  }

  function go(i, {keepBoard = false, keepPlaying = false} = {}) {
    if (!steps.length) return;
    if (!keepPlaying) stop();
    const n = Math.max(0, Math.min(last(), i)), moved = n !== at; at = n;
    if (!keepBoard && (moved || !battle || keepBoard === null)) drawBoard();
    controls(); panel(); bar(); tag(); markChart();
    $('rv-moves').querySelectorAll('tbody tr').forEach((tr, k) => { tr.setAttribute('aria-current', String(k === at)); if (k === at) { const box = $('rv-moves'), top = tr.offsetTop, low = top + tr.offsetHeight; if (top < box.scrollTop + 36) box.scrollTop = top - 36; else if (low > box.scrollTop + box.clientHeight) box.scrollTop = low - box.clientHeight; } });
  }
  function controls() {
    $('nv-first').disabled = $('nv-prev').disabled = at <= 0; $('nv-next').disabled = $('nv-last').disabled = at >= last();
    $('rv-count').textContent = at >= steps.length ? 'End of the game' : `Decision ${at + 1} of ${steps.length}`;
  }
  $('nv-first').addEventListener('click', () => go(0)); $('nv-last').addEventListener('click', () => go(last()));
  $('nv-prev').addEventListener('click', () => go(at - 1)); $('nv-next').addEventListener('click', () => go(at + 1));
  $('nv-play').addEventListener('click', () => { if ($('nv-play').getAttribute('aria-pressed') === 'true') { stop(); drawBoard(); tag(); } else play(); });
  addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || !steps.length || quiz || e.target.closest?.('input,textarea,select')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(at - 1); } else if (e.key === 'ArrowRight') { e.preventDefault(); go(at + 1); }
  });

  // A new step arrived, or the review is complete.
  function render() {
    $('rv-body').hidden = !steps.length; if (!steps.length) return;
    summary(); wrongs(); chart(); moves();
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
