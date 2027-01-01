// The sandbox page. The battle itself runs in the Champions worker (web/openvgc/sandbox.js).
(() => {
  const $id = id => document.getElementById(id);
  const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text !== undefined) x.textContent = text; return x; };
  const percent = p => p >= .9995 ? '100%' : p < .001 ? '<0.1%' : p < .1 ? (p * 100).toFixed(1) + '%' : Math.round(p * 100) + '%';
  const FORMAT = 'gen9championsvgc2026regmd', RANDOM = 'random';
  let worker = null, view = null, busy = false, doing = '', note = '', shownLines = 0, open = false, force = '', picks = [], luck = {}, battle = null; const pasted = {bot: '', foe: ''}, used = {};

  // ---- teams: yours first, then the published ones ----
  const saved = () => { let raw = ''; try { raw = localStorage.getItem('showdown_teams') || ''; } catch {} return raw.split('\n').filter(l => l.startsWith(FORMAT + ']')).map(l => { const bar = l.indexOf('|'); return {name: l.slice(FORMAT.length + 1, bar).replace(/^.*\//, ''), packed: l.slice(bar + 1)}; }); };
  const samples = () => (window.BATTLE_SAMPLE_TEAMS || []).filter(t => t.format === FORMAT);
  const teams = new Map([[RANDOM, null]]);
  function fill(select, first) {
    const was = select.value; select.replaceChildren(); const group = (name, list, key) => { if (!list.length) return; const g = document.createElement('optgroup'); g.label = name; list.forEach((t, i) => { teams.set(key + i, t.packed); g.append(new Option(t.name, key + i)); }); select.append(g); };
    select.append(new Option('A random tournament team', RANDOM)); group('Your teams', saved(), 'mine'); group('Tournament teams', samples(), 'pub'); select.value = was || first; if (!select.value) select.value = RANDOM;
  }
  fill($id('sb-bot'), 'mine0'); fill($id('sb-foe'), RANDOM);
  const any = () => { const s = samples(); return s[Math.floor(Math.random() * s.length)].packed; };
  const teamFor = who => pasted[who] || teams.get($id('sb-' + who).value) || any();
  const say = text => { $id('sb-status').textContent = text; };
  for (const who of ['bot', 'foe']) {
    $id('sb-' + who).addEventListener('change', () => { pasted[who] = ''; });
    $id('sb-paste-' + who).addEventListener('click', () => {
      let packed = '', sets = []; try { sets = window.Storage.importTeam($id('sb-text').value); packed = window.Storage.packTeam(sets); } catch {}
      const real = sets.filter(s => window.Dex.species.get(s.species || s.name).exists && s.moves?.some(Boolean)).length;
      if (!packed || real !== 6) return say(real ? `That text has ${real} Pokémon with moves. A team needs six.` : 'That doesn’t look like a Showdown team.'); pasted[who] = packed; const s = $id('sb-' + who); s.querySelector('[value=paste]')?.remove(); s.prepend(new Option('Pasted team', 'paste')); s.value = 'paste'; say(who === 'bot' ? 'Discharge will use the pasted team.' : 'Your side will use the pasted team.');
    });
  }
  document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => { open = b.dataset.open === '1'; document.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-checked', String(x === b))); }));

  // ---- the worker ----
  const waiting = []; // things asked for while the last one was still running
  // What you had set up for this turn, so that typing an HP doesn't clear it.
  const setup = () => ({force, picks: [...$id('sb-you').querySelectorAll('select')].map(s => s.value), luck: Object.fromEntries(Object.entries(luck).map(([k, v]) => [k, {...v}]))});
  function restore(was) {
    if ((view.bot.every || []).some(x => x.command === was.force)) { force = was.force; options(); }
    if (view.you.commands.includes(was.picks.join(', '))) [...$id('sb-you').querySelectorAll('select')].forEach((s, i) => { s.value = was.picks[i]; });
    luck = was.luck; for (const s of $id('sb-luck').querySelectorAll('select')) s.value = luck[s.dataset.who]?.[s.dataset.what] || ''; lucktext();
  }
  function send(message, text) {
    if (busy) { waiting.push(() => send(message, text)); return; } busy = true; doing = message.op; if (doing !== 'hp') say(text || 'Working…'); buttons();
    if (!worker) {
      worker = new Worker(new URL('./champions.worker.js', location.href), {type: 'module'});
      worker.onerror = e => { busy = false; say('The simulator could not run: ' + (e.message || 'it failed to load') + '.'); buttons(); };
      worker.onmessage = ({data}) => {
        if (data.type === 'ready') return worker.postMessage(worker.first);
        if (data.type !== 'sandbox') return; const op = doing, was = op === 'hp' ? setup() : null, at = document.activeElement, typing = at?.dataset?.hp ? [at.dataset.hp, at.value, at.value !== at.defaultValue] : null; busy = false; doing = '';
        if (data.error) { waiting.length = 0; say(data.error); return buttons(); }
        say(note); note = ''; view = data.view; force = ''; if (op !== 'hp') picks = []; render(op); if (was) restore(was);
        if (typing) { const box = document.querySelector(`[data-hp="${typing[0]}"]`); if (box) { if (typing[2]) box.value = typing[1]; box.focus({preventScroll: true}); } }
        buttons(); waiting.shift()?.();
      };
      worker.first = {type: 'sandbox', ...message}; return;
    }
    worker.postMessage({type: 'sandbox', ...message});
  }
  $id('sb-start').addEventListener('click', () => { used.bot = teamFor('bot'); used.foe = teamFor('foe'); luck = {}; send({op: 'start', bot: used.bot, foe: used.foe, open}, 'Loading Discharge…'); });
  // A turn from a reviewed game (sandbox.html?game=…&decision=…).
  (() => {
    const q = new URLSearchParams(location.search), id = q.get('game'); if (!id) return; let game = null; try { game = JSON.parse(localStorage.getItem('offline-showdown-games') || '[]').find(g => g?.id === id); } catch {}
    if (!game?.record) return say('That game is no longer saved in this browser.'); luck = {}; open = game.record.informationMode === 'bo3'; document.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-checked', String((x.dataset.open === '1') === open)));
    note = 'This is the position from your game. Your side is you; Discharge plays the other one.'; send({op: 'replay', record: game.record, decision: Number(q.get('decision')) || 0}, 'Setting up the position…');
  })();
  $id('sb-new').addEventListener('click', () => { $id('sb-setup').hidden = false; $id('sb-game').hidden = true; });
  $id('sb-back').addEventListener('click', () => send({op: 'back'}));
  const playTurn = () => { if (busy) return void waiting.push(playTurn); const you = command(); if (you === null) return say(view.phase === 'preview' ? 'Pick four of your Pokémon. The first two lead.' : 'Those two moves can’t be used together.'); send({op: 'step', you, bot: force, luck}, 'Playing the turn…'); };
  $id('sb-play').addEventListener('click', playTurn);
  function buttons() { const locked = busy && doing !== 'hp'; $id('sb-play').disabled = locked || !view || view.over || command() === null; $id('sb-back').disabled = locked || !view?.back; $id('sb-start').disabled = busy; }

  /** Your side's choice as the simulator reads it; null while it is incomplete. */
  function command() {
    if (!view || view.over) return null; if (view.phase === 'preview') return picks.length === 4 ? 'team ' + picks.map(i => i + 1).join('') : null;
    if (!view.you.commands.length) return ''; const parts = [...$id('sb-you').querySelectorAll('select')].map(s => s.value); return view.you.commands.includes(parts.join(', ')) ? parts.join(', ') : null;
  }

  // ---- drawing ----
  const icon = name => { const i = el('span', 'picon'); try { i.style.cssText = window.Dex.getPokemonIcon(name); } catch {} return i; };
  function mons(box, list, side) {
    box.replaceChildren(...list.map(m => {
      const row = el('div', 'pkm' + (m.fainted ? ' gone' : m.on || view.phase === 'preview' ? '' : ' out')), title = el('div'), boosts = Object.entries(m.boosts).map(([k, v]) => `${v > 0 ? '+' : ''}${v} ${k}`).join(' ');
      title.append(el('strong', '', m.name), el('small', '', m.fainted ? '' : ` ${m.on ? '· on the field' : ''}${m.status ? ' · ' + m.status : ''}${boosts ? ' · ' + boosts : ''}${m.item ? ' · ' + m.item : ''}`));
      const num = el('div', 'num');
      if (m.fainted) num.append(el('b', '', 'Fainted')); else if (view.phase === 'preview' || view.over) num.append(el('b', '', m.percent + '%'), document.createTextNode(` ${m.hp}/${m.max}`));
      else { // Type an exact HP, or a percentage such as 45%.
        const input = el('input'); input.defaultValue = m.hp; input.value = m.hp; input.dataset.hp = side + list.indexOf(m); input.inputMode = 'text'; input.setAttribute('aria-label', `${m.name}'s HP`); input.enterKeyHint = 'done'; input.addEventListener('focus', () => input.select());
        const put = () => { const t = input.value.trim(), n = parseFloat(t), hp = /%$/.test(t) ? n / 100 * m.max : n; if (!Number.isFinite(hp)) { input.value = m.hp; return say('Type an HP number, or a percentage such as 45%.'); } const kept = Math.max(1, Math.min(m.max, Math.round(hp))); note = kept !== Math.round(hp) ? `${m.name}’s HP goes from 1 to ${m.max}, so it was set to ${kept}.` : ''; if (kept === m.hp) { say(note); note = ''; input.value = m.hp; return; } send({op: 'hp', side, index: list.indexOf(m), hp}); };
        input.addEventListener('change', put); input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); }); num.append(el('b', '', m.percent + '%'), input, document.createTextNode('/' + m.max));
      }
      const bar = el('div', 'hp' + (m.percent <= 20 ? ' low' : m.percent <= 50 ? ' mid' : '')), fill = el('i'); fill.style.width = m.percent + '%'; bar.append(fill); row.append(icon(m.name), title, num, bar); return row;
    }));
  }
  const meter = (label, p, tag = 'div') => { const row = el(tag, 'meter'), bar = el('i'); bar.style.width = Math.max(.6, p * 100) + '%'; row.append(bar, el('span', '', label), el('b', '', percent(p))); return row; };
  function options() {
    const box = $id('sb-options'), list = view.bot.options; box.replaceChildren(); if (!list.length) box.append(el('p', 'small', view.over ? '' : 'Discharge has nothing to choose right now.'));
    const top = list[0]?.command; for (const o of list) {
      const row = meter(o.names ? `${o.names.slice(0, 2).join(' + ')}, then ${o.names.slice(2).join(', ')}` : o.label, o.p, 'button'); row.type = 'button'; row.setAttribute('aria-pressed', String((force || top) === o.command));
      row.title = 'Make Discharge play this'; row.addEventListener('click', () => { force = o.command === top ? '' : o.command; options(); }); box.append(row);
    }
    const pick = $id('sb-force'), every = view.bot.every || []; pick.closest('label').hidden = !every.length; pick.replaceChildren(new Option('its likeliest play', ''), ...every.map(x => new Option(x.label, x.command))); pick.value = force; pick.onchange = () => { force = pick.value; options(); };
    $id('sb-each').replaceChildren(...view.bot.each.map(m => { const d = el('div'); d.append(el('h3', '', m.name), ...m.moves.map(([t, p]) => meter(t, p))); return d; }));
  }
  function yours() {
    const box = $id('sb-you'); box.replaceChildren();
    if (view.over) return void box.append(el('p', '', 'The game is over. Go back a turn to try something else.'));
    if (view.phase === 'preview') {
      box.append(el('p', 'small', 'Tap four. The first two lead.')); const grid = el('div', 'lead'); view.you.mons.forEach((m, i) => { const b = el('button'); b.type = 'button'; b.append(icon(m.name), document.createTextNode(m.name)); const at = picks.indexOf(i); if (at >= 0) b.dataset.n = at < 2 ? 'Lead' : 'Back'; b.setAttribute('aria-pressed', String(at >= 0)); b.addEventListener('click', () => { if (at >= 0) picks.splice(at, 1); else if (picks.length < 4) picks.push(i); yours(); buttons(); }); grid.append(b); }); return void box.append(grid);
    }
    if (!view.you.commands.length) return void box.append(el('p', '', 'Nothing to choose: play on.'));
    const wrap = el('div', 'slots'); view.you.slots.forEach((s, i) => { const l = el('label', '', s.name || 'Slot ' + (i + 1)), pick = el('select'); for (const o of s.options) pick.append(new Option(o.label, o.part)); if (s.options.length === 1 && s.options[0].part === 'pass') l.hidden = true; pick.addEventListener('change', buttons); l.append(pick); wrap.append(l); }); box.append(wrap);
    const first = view.you.commands.find(c => /^move \d+( [12])?, move \d+( [12])?$/.test(c)) || view.you.commands.find(c => /^move/.test(c)) || view.you.commands[0], picksNow = [...wrap.querySelectorAll('select')]; first.split(', ').forEach((p, i) => { picksNow[i].value = p; });
  }
  const LUCK = [['damage', 'Damage', ['Random', 'Lowest', 'Middle', 'Highest'], ['', 'low', 'mid', 'high']], ['crit', 'Crit', ['Random', 'Yes', 'No'], ['', 'yes', 'no']], ['hit', 'Hits', ['Random', 'Yes', 'Misses'], ['', 'yes', 'no']], ['effect', 'Extra effect', ['Random', 'Yes', 'No'], ['', 'yes', 'no']]];
  function lucky() {
    const box = $id('sb-luck'); $id('sb-luckbox').hidden = view.phase !== 'move'; const wrap = el('div', 'lucky'); luck = {};
    for (const [side, who, list] of [['p2', 'Discharge', view.bot.mons], ['p1', 'You', view.you.mons]]) list.filter(m => m.on).forEach((m, i) => {
      if (m.fainted) return; const key = side + 'ab'[i], row = el('div', 'who'); row.append(el('strong', '', `${m.name} (${who === 'You' ? 'yours' : who})`));
      for (const [k, name, labels, values] of LUCK) { const l = el('label', '', name), s = el('select'); labels.forEach((t, j) => s.append(new Option(t, values[j]))); s.dataset.who = key; s.dataset.what = k; s.addEventListener('change', () => { (luck[key] ??= {})[k] = s.value; lucktext(); }); l.append(s); row.append(l); } wrap.append(row);
    });
    box.replaceChildren(wrap); lucktext();
  }
  function lucktext() { const n = Object.values(luck).flatMap(Object.values).filter(Boolean).length; $id('sb-lucksum').textContent = n ? `${n} set` : 'all random'; }
  function render(op) {
    $id('sb-setup').hidden = true; $id('sb-game').hidden = false;
    // A played turn is animated from where the board was; anything else is drawn as it stands.
    const lines = view.lines.filter(l => !/acceptopenteamsheets/i.test(l)).map(l => l.startsWith('|player|p1|You') ? l.replace('|You', '|Your side') : l), from = op === 'step' && shownLines < lines.length ? shownLines : lines.length;
    try { battle?.destroy?.(); } catch {} battle = window.ShowdownScene?.show($id('sb-frame'), $id('sb-log'), lines.slice(0, from), {maxScale: 1.6}) ?? null; shownLines = lines.length;
    if (battle && from < lines.length) window.ShowdownScene.play(battle, lines.slice(from));
    if (op === 'step' || op === 'start') { const top = $id('sb-frame').getBoundingClientRect().top; if (top < 0 || top > innerHeight * .5) scrollTo({top: scrollY + top - 12, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'}); }
    $id('sb-turn').textContent = view.over ? view.winner === 'bot' ? 'Discharge wins' : view.winner === 'you' ? 'Your side wins' : 'A tie' : view.phase === 'preview' ? 'Team preview' : view.phase === 'switch' ? `Turn ${view.turn}, replacements` : `Turn ${view.turn}`;
    const win = $id('sb-win'); win.hidden = view.bot.win === null; if (view.bot.win !== null) win.textContent = `Discharge thinks it wins ${percent(view.bot.win)}`;
    mons($id('sb-botmons'), view.bot.mons, 'p2'); mons($id('sb-youmons'), view.you.mons, 'p1'); options(); yours(); lucky(); $id('sb-play').textContent = view.phase === 'preview' ? 'Start' : view.phase === 'switch' ? 'Send in' : 'Play turn'; buttons();
  }
  buttons();
  Object.defineProperty(window, 'sandbox', {value: {view: () => view, busy: () => busy}});
})();
