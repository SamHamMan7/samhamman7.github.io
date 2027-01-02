// The team builder's Test tab: your team against the published field, and a game plan for any one opponent.
// Uses the same helpers and practice games as Evolve (evolve.worker.js).
import {startHelpers, BOT_BYTES} from './team-evolve.js';
import {engineTeam, metaTeams} from './evolve-logic.js';

const ROUNDS = 12, percent = x => Math.round(x * 100) + '%';

/** page: {el, button, sprite, samples, team, legal, checking, pickFoe(callback)}. */
export function createTest(L, {el, button, sprite, samples, team, legal, checking, pickFoe, play}) {
  let meta = null, run = null, helper = null, plan = null;
  const start = button('primary', begin, 'Test against the field'), stop = button('', () => { if (run?.live) { run.live = false; refresh(); } }, 'Stop'), other = button('', () => pickFoe(t => showPlan(t)), 'Plan for one team');
  const line = el('p', 'tb-evline'), bar = el('progress'), total = el('div', 'tb-total'), planBox = el('div', 'tb-plan'), rows = el('ul', 'tb-rows tb-foes'); line.setAttribute('role', 'status'); bar.max = 1; bar.setAttribute('aria-label', 'Progress');
  const box = el('div', '', el('h3', '', 'Test your team'), el('p', '', 'The site’s bot plays your team against the site’s ready-made teams, then lists who gives you trouble. Tap a team for a game plan: what to lead, what to bring, and what to expect from them.'), el('div', 'tb-actions tb-evgo', start, stop, other), line, bar, planBox, total, rows,
    el('p', 'small muted', 'Win rates come from the bot playing both sides with open team sheets. A handful of games per opponent is only a rough sign; the total over all of them is steadier. Runs on your device and works offline.'));
  const key = sets => JSON.stringify(sets), mon = set => { const i = sprite(set.mon, 's40', L.megaOf(set)?.sp); i.alt = L.mons.get(set.mon).n; i.title = i.alt; return i; };

  // One set of helpers for the tab, started on first use.
  let loading = 0;
  async function helpers() {
    if (helper) return helper;
    helper = startHelpers(i => d => { if (!i && d.loading) { loading = d.loading; refresh(); } });
    helper.catch(() => { helper = null; }); return helper;
  }
  // The bot is let go when Evolve starts or after two idle minutes, so it doesn't sit in memory.
  let idle = 0; const rest = () => { clearTimeout(idle); idle = setTimeout(release, 120000); };
  function release() { clearTimeout(idle); const h = helper; helper = null; if (run?.live) { run.live = false; refresh(); } h?.then(list => list.forEach(x => x.stop()), () => {}); }
  async function begin() {
    const sets = structuredClone(team()), me = run = {live: true, sets, key: key(sets), foes: null, done: 0, error: ''}; plan = null; refresh();
    try {
      meta ||= metaTeams(L, samples()); me.foes = meta.map(t => ({t, wins: 0, games: 0, guess: null}));
      const list = await helpers(), mine = engineTeam(L, sets), sheets = meta.map(t => engineTeam(L, t.sets)); if (!me.live) return refresh();
      let next = 0; const jobs = [];
      for (let i = 0; i < meta.length; i += 5) jobs.push(async h => { const at = me.foes.slice(i, i + 5), out = await h.ask('guess', {teams: [mine, ...at.map((_, k) => sheets[i + k])], jobs: at.map((_, k) => [0, k + 1])}); out.forEach((g, k) => { at[k].guess = g; }); me.done += at.length * 0.5; });
      for (let r = 0; r < ROUNDS; r++) for (let i = 0; i < meta.length; i += 10) jobs.push(async h => {
        const at = me.foes.slice(i, i + 10), seed = Math.floor(Math.random() * 2 ** 30), out = await h.ask('play', {teams: [mine, ...at.map((_, k) => sheets[i + k])], jobs: at.map((_, k) => [0, k + 1, seed * 2 + (r & 1)])});
        out.forEach((w, k) => { if (w !== null) { at[k].wins += w; at[k].games++; } }); me.done += at.length;
      });
      me.total = meta.length * (0.5 + ROUNDS); me.from = performance.now();
      await Promise.all(list.map(async h => { while (me.live && next < jobs.length) { await jobs[next++](h); if (me === run) refresh(); } }));
    } catch (error) { me.error = error.message; }
    me.live = false; rest(); if (me === run) refresh();
  }
  async function showPlan(t) {
    const sets = structuredClone(team()), me = plan = {t, sets, data: null, error: ''}; refresh(); planBox.scrollIntoView({block: 'nearest', behavior: 'smooth'});
    try { me.data = await (await helpers())[0].ask('plan', {teams: [engineTeam(L, sets), engineTeam(L, t.sets)]}); } catch (error) { me.error = error.message; }
    rest(); if (me === plan) refresh();
  }
  function drawPlan() {
    planBox.hidden = !plan; if (!plan) return; const {t, sets, data} = plan, name = t.name;
    const close = button('tb-x', () => { plan = null; refresh(); }, '×'); close.setAttribute('aria-label', 'Close the plan');
    const parts = [el('div', 'tb-planhead', el('h3', '', `Plan against ${name}`), close)];
    if (plan.error) parts.push(el('p', 'bad', plan.error)); else if (!data) parts.push(el('p', 'small muted', loading && loading < BOT_BYTES * 0.98 ? 'Loading the practice bot…' : 'Looking at both teams…'));
    else {
      parts.push(el('p', '', `The bot gives you about ${percent(data.win)} from team preview.`), el('h4', '', 'Bring'), el('ul', 'tb-brings', ...data.best.map((b, i) => el('li', '', el('span', 'tb-line', ...b.lead.map(k => mon(sets[k]))), el('span', 'small muted', 'back'), el('span', 'tb-line', ...b.back.map(k => mon(sets[k]))), el('b', '', percent(b.win))))),
        el('h4', '', 'Expect'), el('ul', 'tb-brings', ...data.leads.map(b => el('li', '', el('span', 'tb-line', ...b.lead.map(k => mon(t.sets[k]))), el('span', 'small', `leads ${percent(b.p)} of the time`)))),
        el('p', 'small', 'Most likely to come: ' + t.sets.map((s, i) => [L.mons.get(s.mon).n, data.brought[i]]).sort((x, y) => y[1] - x[1]).map(([n, p]) => `${n} ${percent(p)}`).join(', ') + '.'));
    }
    if (play && t.id) parts.push(el('div', 'tb-actions', button('primary', () => play(t.id), 'Play this matchup')));
    planBox.replaceChildren(...parts);
  }
  function refresh() {
    const sets = team(), ok = sets.length === 6 && legal(), live = !!run?.live; start.hidden = live; stop.hidden = !live; start.disabled = other.disabled = !ok; start.textContent = run && !live ? 'Test again' : 'Test against the field'; bar.hidden = !live;
    const got = loading && loading < BOT_BYTES * 0.98 ? ` ${Math.round(loading / 1e6)} of about ${Math.round(BOT_BYTES / 1e6)} MB` : '';
    if (!run) line.textContent = ok ? '' : checking() ? 'Checking the rules…' : 'Needs six Pokémon that pass the rules check.';
    else if (run.error) line.textContent = 'The test stopped: ' + run.error;
    else if (live && !run.from) { line.textContent = `Loading the practice bot…${got}`; bar.removeAttribute('value'); }
    else { const n = run.foes?.reduce((a, f) => a + f.games, 0) || 0; line.textContent = live ? `${n} games played${n ? '' : ', first results soon'}. The list gets surer as it goes; stop whenever you like.` : `${n} games played.`; bar.value = run.done / (run.total || 1); }
    drawPlan();
    const foes = run?.foes?.filter(f => f.games || f.guess !== null) || [], games = foes.reduce((a, f) => a + f.games, 0), wins = foes.reduce((a, f) => a + f.wins, 0), old = run && run.key !== key(sets);
    // Until an opponent has been played a few times, the preview estimate counts like four games.
    const rate = f => (f.wins + 4 * (f.guess ?? 0.5)) / (f.games + 4);
    total.hidden = !games; if (games) { const p = wins / games, half = 1.96 * Math.sqrt(Math.max(p * (1 - p), 0.02) / games); total.replaceChildren(el('b', '', percent(p)), el('span', '', `of ${games} games won, give or take ${Math.round(half * 100)} points.${old ? ' This was before your latest change.' : ''}`)); }
    rows.replaceChildren(...[...foes].sort((a, b) => rate(a) - rate(b)).map(f => {
      const p = rate(f), b = button('tb-foe', () => showPlan(f.t), el('span', 'tb-line', ...f.t.sets.map(s => { const i = sprite(s.mon, 's32'); i.alt = L.mons.get(s.mon).n; return i; })), el('span', 'grow', el('strong', '', f.t.name), el('span', 'small', f.games ? `Won ${f.wins} of ${f.games}` : 'Estimate from team preview')), el('b', p < 0.42 ? 'bad' : p > 0.58 ? 'good' : '', percent(p)));
      b.setAttribute('aria-label', `Plan against ${f.t.name}, about ${percent(p)} to win`); return el('li', '', b);
    }));
  }
  return {release, view: () => { refresh(); return [box]; }, refresh, status: () => run && {live: run.live, done: run.done, error: run.error}};
}
