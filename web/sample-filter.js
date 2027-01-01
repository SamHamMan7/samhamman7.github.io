// Search and filters for the published teams (sample-teams.js). No page code, so tests can run it.
window.SampleFilter = (() => {
  const id = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const STYLES = {
    'Trick Room': t => t.moves.has('trickroom'), 'Tailwind': t => t.moves.has('tailwind'),
    'Rain': t => t.abilities.has('drizzle') || t.moves.has('raindance'), 'Sun': t => t.abilities.has('drought') || t.moves.has('sunnyday') || t.items.has('charizarditey'),
    'Sand': t => t.abilities.has('sandstream') || t.moves.has('sandstorm'), 'Snow': t => t.abilities.has('snowwarning') || t.moves.has('snowscape'),
    'Redirection': t => t.moves.has('followme') || t.moves.has('ragepowder'), 'Fake Out': t => t.moves.has('fakeout'),
  };
  // "Champion", "Runner Up", "Top 8", "13th" -> the best place it can mean; Infinity when none is given.
  function place(rank) {
    const r = String(rank || ''); if (/champion|winner/i.test(r)) return 1; if (/runner/i.test(r)) return 2;
    if (/peak/i.test(r)) return Infinity; // a ladder peak, not a tournament place
    const n = r.match(/\d+/); return n ? +n[0] : Infinity;
  }
  function index(teams) {
    return teams.map((team, order) => {
      const t = {team, order, mons: [], moves: new Set(), abilities: new Set(), items: new Set(), place: team.place || place(team.credit?.rank), reg: team.reg || ''};
      for (const set of team.packed.split(']')) { const f = set.split('|'); t.mons.push(f[1] || f[0]); t.items.add(id(f[2])); t.abilities.add(id(f[3])); for (const m of (f[4] || '').split(',')) t.moves.add(id(m)); }
      t.styles = Object.keys(STYLES).filter(k => STYLES[k](t)); t.ids = t.mons.map(id);
      const c = team.credit || {}; t.words = [...t.ids, ...t.moves, ...t.abilities, ...t.items, ...t.styles.map(id), id(team.id), id(c.owner), id(c.player), id(c.event), id(team.name)].filter(Boolean);
      return t;
    });
  }
  /** Every word has to match something on the team; a word starting with "-" must match nothing. */
  function search(list, {text = '', mons = [], style = '', top = 0, reg = ''} = {}) {
    const words = text.split(/[\s,]+/).map(w => ({no: w.startsWith('-'), w: id(w)})).filter(x => x.w), want = mons.map(id);
    return list.filter(t => want.every(m => t.ids.includes(m)) && (!style || t.styles.includes(style)) && (!top || t.place <= top) && (!reg || t.reg === reg)
      && words.every(({no, w}) => (no ? t.words.slice(0, -1) : t.words).some(x => x.includes(w)) !== no));
  }
  // Biggest results first: majors by place, then other events; newest first within a tie.
  const day = t => Date.parse(t.team.credit?.date) || 0, rank = t => t.place + (t.team.major ? 0 : 6);
  const sorts = {best: (a, b) => (rank(a) - rank(b) || 0) || day(b) - day(a), newest: (a, b) => day(b) - day(a) || rank(a) - rank(b)};
  const sort = (list, by = 'best') => [...list].sort((a, b) => (a.team.credit ? 0 : 1) - (b.team.credit ? 0 : 1) || sorts[by](a, b));
  const usage = list => { const n = new Map(); for (const t of list) for (const m of new Set(t.mons)) n.set(m, (n.get(m) || 0) + 1); return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])); };
  return {index, search, sort, usage, place, styles: Object.keys(STYLES)};
})();
