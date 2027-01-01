// My teams: shows the teams saved in the Pokémon Showdown teambuilder on this site (same browser
// storage), lets you add one from pasted export text, and backs them up to a file.
(() => {
  const list = document.getElementById('team-list'); if (!list) return;
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text !== undefined) x.textContent = text; return x; };
  const KEY = 'showdown_teams', toID = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const read = () => { let raw = ''; try { raw = localStorage.getItem(KEY) || ''; } catch {} return raw.split('\n').filter(Boolean).map(line => { const bar = line.indexOf('|'), head = line.slice(0, bar), b = head.indexOf(']'); let format = b >= 0 ? head.slice(0, b) : '', name = b >= 0 ? head.slice(b + 1) : head, folder = ''; const slash = name.lastIndexOf('/'); if (slash >= 0) { folder = name.slice(0, slash); name = name.slice(slash + 1); } return { format, folder, name, packed: line.slice(bar + 1), line }; }); };
  let later = 0;
  const write = teams => { try { localStorage.setItem(KEY, teams.map(t => t.line).join('\n')); clearTimeout(later); later = setTimeout(() => { if (window.SiteSync?.active?.()) SiteSync.syncNow({ quiet: true, reload: false }); }, 1500); return true; } catch { return false; } };
  const species = packed => packed.split(']').map(set => { const f = set.split('|'); return f[1] || f[0]; }).filter(Boolean);
  const STATS = { hp: 0, atk: 1, def: 2, spa: 3, spd: 4, spe: 5 };

  // Showdown export text -> the packed form the teambuilder stores.
  function pack(text) {
    const sets = []; let cur = null;
    for (let line of text.replace(/\r/g, '').split('\n')) {
      line = line.trim();
      if (!line || line.startsWith('===')) { if (!line) cur = null; continue; }
      if (!cur) {
        cur = { name: '', species: '', item: '', ability: '', moves: [], nature: '', evs: ['', '', '', '', '', ''], ivs: ['', '', '', '', '', ''], gender: '', shiny: '', level: '', happiness: '', tera: '' }; sets.push(cur);
        let head = line; const at = head.lastIndexOf(' @ '); if (at >= 0) { cur.item = head.slice(at + 3).trim(); head = head.slice(0, at).trim(); }
        const g = head.match(/ \((M|F)\)$/); if (g) { cur.gender = g[1]; head = head.slice(0, -4).trim(); }
        const m = head.match(/^(.*) \(([^()]+)\)$/); if (m) { cur.name = m[1].trim(); cur.species = m[2].trim(); } else { cur.name = head; cur.species = head; }
        continue;
      }
      let m;
      if ((m = line.match(/^(?:Ability|Trait):\s*(.*)$/i))) cur.ability = m[1].trim();
      else if ((m = line.match(/^Level:\s*(\d+)/i))) cur.level = m[1] === '100' ? '' : m[1];
      else if (/^Shiny:\s*Yes/i.test(line)) cur.shiny = 'S';
      else if ((m = line.match(/^(?:Happiness|Friendship):\s*(\d+)/i))) cur.happiness = m[1] === '255' ? '' : m[1];
      else if ((m = line.match(/^Tera Type:\s*(.*)$/i))) cur.tera = m[1].trim();
      else if ((m = line.match(/^(EVs|IVs):\s*(.*)$/i))) { const into = /^E/i.test(m[1]) ? cur.evs : cur.ivs; for (const part of m[2].split('/')) { const p = part.trim().match(/^(\d+)\s*(\w+)/); if (p && STATS[p[2].toLowerCase()] !== undefined) into[STATS[p[2].toLowerCase()]] = p[1]; } }
      else if ((m = line.match(/^(\w+)\s+Nature/i))) cur.nature = m[1];
      else if (/^[-~]/.test(line)) { let mv = line.replace(/^[-~]\s*/, '').trim(); const hp = mv.match(/^Hidden Power \[?(\w+)\]?$/i); if (hp) mv = 'Hidden Power ' + hp[1]; if (mv) cur.moves.push(mv); }
    }
    const good = sets.filter(s => s.species && s.moves.length);
    if (!good.length) return null;
    return good.map(s => {
      const evs = s.evs.some(Boolean) ? s.evs.map(v => v === '0' ? '' : v).join(',') : '';
      const ivs = s.ivs.some(Boolean) ? s.ivs.map(v => v === '31' ? '' : v).join(',') : '';
      let out = [s.name, toID(s.name) === toID(s.species) ? '' : toID(s.species), toID(s.item), toID(s.ability), s.moves.map(toID).join(','), s.nature, evs, s.gender, ivs, s.shiny, s.level, s.happiness].join('|');
      if (s.tera) out += ',,,,,' + s.tera;
      return out;
    }).join(']');
  }

  const msg = $('team-msg'), say = t => { msg.textContent = t; };
  const FORMAT = 'gen9championsvgc2026regmd';
  const pic = name => { const i = el('img', 'team-pic'), id = s => s.toLowerCase().replace(/[^a-z0-9]/g, ''), file = s => { const cut = /^(kommo|jangmo|hakamo|ho|porygon|wo|chien|ting|chi)-(o|oh|z|chien|pao|lu|yu)$/i.test(s) ? -1 : s.indexOf('-'); return `/sprites/gen5/${cut < 0 ? id(s) : id(s.slice(0, cut)) + '-' + id(s.slice(cut))}.png`; }; i.alt = name; i.title = name; i.loading = 'lazy'; i.width = i.height = 36; i.src = file(name); i.addEventListener('error', () => { i.src = file(name.split('-')[0]); }, { once: true }); return i; };

  // Published teams: search, filters and one-tap play or save.
  if ($('team-samples') && window.SampleFilter) {
    const F = window.SampleFilter, all = F.index((window.BATTLE_SAMPLE_TEAMS || []).filter(t => t.format === FORMAT)), PAGE = 6;
    const box = $('team-sample-search'), style = $('team-sample-style'), top = $('team-sample-top'), reg = $('team-sample-reg'), order = $('team-sample-order'), chips = $('team-sample-chips'), out = $('team-sample-list'), more = $('team-sample-more');
    const picked = new Set(); let shown = PAGE;
    for (const s of F.styles) style.add(new Option(s, s));
    function add(t) {
      const teams = read(), sample = t.team; if (teams.some(x => x.format === sample.format && x.packed === sample.packed)) return say('That team is already in your list.');
      const base = sample.name.replace(/[|\]\r\n\/]/g, ' '), name = teams.some(x => x.name === base) ? `${base} (sample)` : base;
      teams.push({ line: `${sample.format}]${name}|${sample.packed}` }); if (!write(teams)) return say('This browser wouldn’t save it.');
      draw(); results(); say(`Added “${name}” to your teams.`);
    }
    function row(t) {
      const c = t.team.credit, li = el('li', 'team team-sample'), main = el('div', 'team-main'), pics = el('span', 'team-pics'), acts = el('div', 'team-acts');
      pics.append(...t.mons.map(pic));
      const who = c ? (c.player && c.player !== c.owner ? `${c.owner} (${c.player})` : c.owner) : 'Discharge’s practice team', about = el('span', 'small muted', [c && [c.event, c.rank].filter(Boolean).join(' '), c?.date, t.reg && 'Reg ' + t.reg].filter(Boolean).join(' · '));
      for (const [text, url] of [['Pokepaste', t.team.source], ['Post', c?.link]]) if (url) { const a = el('a', '', text); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.setAttribute('aria-label', `${text} for ${who}’s team`); if (about.childNodes.length) about.append(' · '); about.append(a); }
      main.append(el('strong', '', who), pics, about);
      const play = el('a', 'button', 'Play'), edit = el('a', 'button', 'Edit'), save = el('button', 'button', 'Save'), have = read().some(x => x.packed === t.team.packed);
      play.href = './battle.html?team=' + encodeURIComponent(t.team.id); edit.href = './team.html?sample=' + encodeURIComponent(t.team.id); save.type = 'button'; save.disabled = have; if (have) save.textContent = 'Saved';
      for (const [b, w] of [[play, 'Play'], [edit, 'Edit'], [save, have ? 'Saved:' : 'Save']]) b.setAttribute('aria-label', `${w} ${who}’s team`);
      save.addEventListener('click', () => add(t)); acts.append(play, edit, save); li.append(main, acts); return li;
    }
    function results() {
      const found = F.sort(F.search(all, { text: box.value, mons: [...picked], style: style.value, top: +top.value, reg: reg.value }), order.value);
      const rest = F.usage(found).filter(([m]) => !picked.has(m)).slice(0, 12); // only Pokemon that still narrow the list
      chips.replaceChildren();
      for (const [m, n] of [...[...picked].map(m => [m, 0]), ...rest]) { const b = el('button', 'team-chip'); b.type = 'button'; b.setAttribute('aria-pressed', String(picked.has(m))); b.append(pic(m), el('span', '', m + (n ? ` ${n}` : ''))); b.addEventListener('click', () => { picked.has(m) ? picked.delete(m) : picked.add(m); shown = PAGE; results(); [...chips.children].find(x => x.textContent.startsWith(m))?.focus(); }); chips.append(b); }
      $('team-sample-count').textContent = found.length ? `${found.length} of ${all.length} teams` : 'No published team matches. Remove a filter.';
      out.replaceChildren(...found.slice(0, shown).map(row)); more.hidden = found.length <= shown;
    }
    for (const x of [box, style, top, reg, order]) x.addEventListener('input', () => { shown = PAGE; results(); });
    more.addEventListener('click', () => { const at = shown; shown += 12; results(); out.children[at]?.querySelector('a')?.focus(); });
    results();
  }
  function draw() {
    const teams = read();
    $('team-count').textContent = teams.length ? `${teams.length} saved` : '';
    list.replaceChildren(...teams.map((t, i) => {
      const li = el('li', 'team'), main = el('div', 'team-main'), x = el('button', 'task-x', '×');
      main.append(el('strong', '', t.name || 'Untitled'), el('span', 'team-format', t.format || 'any format'), el('span', 'team-mons', species(t.packed).join(' · ')));
      x.type = 'button'; x.setAttribute('aria-label', 'Delete team ' + t.name);
      x.addEventListener('click', () => { if (x.dataset.sure !== '1') { x.dataset.sure = '1'; x.textContent = 'Delete?'; x.classList.add('sure'); return; } const all = read(); all.splice(i, 1); write(all); draw(); say('Team deleted.'); });
      li.append(main);
      if (t.format === 'gen9championsvgc2026regmd') { const edit = el('a', 'small', 'Edit'); edit.href = './team.html?saved=' + encodeURIComponent((t.folder ? t.folder + '/' : '') + t.name); edit.setAttribute('aria-label', 'Edit team ' + t.name); li.append(edit); const play = el('a', 'small', 'Play'); play.href = edit.getAttribute('href').replace('team.html', 'battle.html'); play.setAttribute('aria-label', 'Play team ' + t.name); li.append(play); }
      li.append(x); return li;
    }));
    if (!teams.length) list.append(el('li', 'muted', 'No teams yet. Paste one below, or build one in the Teambuilder.'));
    $('team-backup').hidden = !teams.length;
  }
  $('team-form').addEventListener('submit', e => {
    e.preventDefault(); const name = $('team-name').value.trim() || 'Untitled', format = $('team-format').value, packed = pack($('team-paste').value);
    if (!packed) return say('That doesn’t look like a Showdown team. Paste the text from Import/Export.');
    const teams = read(); teams.push({ line: `${format}]${name.replace(/[|\]\n\/]/g, ' ')}|${packed}` });
    if (!write(teams)) return say('This browser wouldn’t save it.');
    e.target.reset(); draw(); say(`Saved “${name}”. It’s in the Teambuilder now.`);
  });
  $('team-backup').addEventListener('click', () => { const a = el('a'); a.href = URL.createObjectURL(new Blob([read().map(t => t.line).join('\n')], { type: 'text/plain' })); a.download = 'my-showdown-teams.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); });
  $('team-restore').addEventListener('click', () => $('team-file').click());
  $('team-file').addEventListener('change', async () => {
    const file = $('team-file').files[0]; if (!file) return; const text = await file.text(); $('team-file').value = '';
    const lines = text.replace(/\r/g, '').split('\n').filter(l => /^[^|\n]*\|[^|]*\|/.test(l) && l.split('|').length >= 12);
    if (!lines.length) return say('That file isn’t a team backup from this site.');
    const teams = read(), have = new Set(teams.map(t => t.line)); let added = 0;
    for (const line of lines) if (!have.has(line)) { teams.push({ line }); have.add(line); added++; }
    write(teams); draw(); say(added ? `Restored ${added} ${added === 1 ? 'team' : 'teams'}.` : 'Those teams were already here.');
  });
  // Where the teams are kept, in one line, with a button when a server is set up.
  function syncLine() {
    const S = window.SiteSync, line = $('team-sync'), now = $('team-server'); if (!line || !S) return;
    now.hidden = !S.configured || !S.active();
    if (!S.configured) return; // the text in the page already says "this browser"
    const at = S.lastSaved(); line.textContent = S.state.busy ? 'Saving to your server…' : S.active() ? `Your teams are saved in this browser and, encrypted, on your server${at ? ' (last ' + new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ')' : ''}. ${/failed/i.test(S.state.note) ? S.state.note : ''}` : 'Teams are saved in this browser. Turn on sync in Settings to save them on your server too.';
  }
  setTimeout(() => { if (!window.SiteSync) return; SiteSync.on(() => { syncLine(); draw(); }); syncLine(); });
  $('team-server')?.addEventListener('click', () => window.SiteSync?.syncNow());
  window.addEventListener('storage', e => { if (e.key === KEY) draw(); });
  window.addEventListener('hashchange', draw);
  window.SiteTeams = { pack, read };
  draw();
})();
