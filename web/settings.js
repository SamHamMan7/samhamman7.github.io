// Settings: one window with tabs (Look, General, Access, Sync), opened by any [data-open-settings]
// button. Look changes show straight away; Done or Esc keeps them, Cancel puts them back.
// Modelled on Split Finish's Settings window (dash.splitfinish.com), with permission.
(() => {
  const Look = window.SiteLook;
  if (!Look) return;
  const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text !== undefined) x.textContent = text; return x; };
  const when = t => new Date(t).toLocaleDateString([], {month: 'short', day: 'numeric', year: 'numeric'});
  let dialog, before, panes = {}, tabs = {};

  function segs(name, options, current, label) {
    const g = el('div', 'segs'); g.setAttribute('role', 'radiogroup'); g.setAttribute('aria-label', label);
    for (const [value, text] of Object.entries(options)) {
      const l = el('label'), i = el('input'); i.type = 'radio'; i.name = name; i.value = value; i.checked = value === current;
      i.addEventListener('change', () => Look.set({[name]: value}));
      l.append(i, el('span', '', text)); g.append(l);
    }
    return g;
  }
  function field(title, ...nodes) { const f = el('div', 'field'); f.append(el('span', '', title), ...nodes); return f; }

  function drawLook(pane) {
    const look = Look.get();
    const sw = el('div', 'swatches'); sw.setAttribute('role', 'radiogroup'); sw.setAttribute('aria-label', 'Colours');
    for (const [value, text] of Object.entries(Look.TONES)) {
      const l = el('label', 'swatch sw-' + value), i = el('input'); i.type = 'radio'; i.name = 'tone'; i.value = value; i.checked = look.tone === value;
      i.addEventListener('change', () => Look.set({tone: value}));
      l.append(i, text); sw.append(l);
    }
    pane.replaceChildren(
      field('Colours', sw),
      field('Panel style', segs('finish', Look.FINISHES, look.finish, 'Panel style'), el('p', 'field-note', 'Glass blurs what’s behind each panel; Clear lets more of it through; Flat is solid.')),
      field('Light or dark', segs('mode', Look.MODES, look.mode, 'Light or dark'), el('p', 'field-note', 'Follow the sun turns light after sunrise and dark after sunset (worked out from the date and your clock).')));
  }
  function drawGeneral(pane) {
    pane.replaceChildren(
      field('Save battery', segs('power', Look.POWER, Look.get().power, 'Save battery'), el('p', 'field-note', 'Stops the light that follows your pointer, the bending glass edges and the page’s entrance motion.')));
  }
  function drawAccess(pane) {
    const G = window.SiteGate, s = G && G.status();
    pane.replaceChildren();
    if (!s) { pane.append(field('Access', el('p', 'field-note', 'This browser is not let in.'))); return; }
    const who = s.kind === 'owner' ? 'You’re in as the owner on this device.' : `You’re in with an invite${s.name ? ' for ' + s.name : ''}, until ${when(s.expires)}.`;
    const lock = el('button', 'btn', 'Lock this device'); lock.type = 'button';
    lock.addEventListener('click', () => { if (lock.dataset.sure) G.lockDevice(); else { lock.dataset.sure = '1'; lock.textContent = 'Lock now? Click again'; } });
    const row = el('div', 'row'); row.append(lock);
    pane.append(field('Access', el('p', 'field-note', who), row, el('p', 'field-note', 'Locking forgets this device’s pass; you’ll need the passphrase or an invite again. Your data on this device stays.')));
    if (s.kind !== 'owner') return;

    // Invite someone
    const name = el('input'); name.maxLength = 60; name.placeholder = 'Who it’s for';
    const nameL = el('label', '', 'Name or note'); nameL.append(name);
    const days = el('select'); for (const [d, t] of [[7, '7 days'], [30, '30 days'], [90, '90 days'], [365, '1 year']]) { const o = el('option', '', t); o.value = d; o.selected = d === 30; days.append(o); }
    const daysL = el('label', '', 'Expires after'); daysL.append(days);
    const pass = el('input'); pass.type = 'password'; pass.autocomplete = 'current-password';
    const passL = el('label', '', 'Your passphrase (to sign the invite)'); passL.append(pass); passL.hidden = G.hasSigner();
    const make = el('button', 'btn primary', 'Create invite'); make.type = 'button';
    const msg = el('p', 'field-note'); msg.setAttribute('role', 'status');
    const out = el('div', 'field'); out.hidden = true;
    const code = el('code', 'invite-code');
    const copyCode = el('button', 'btn', 'Copy code'), copyLink = el('button', 'btn primary', 'Copy link'); copyCode.type = copyLink.type = 'button';
    const outRow = el('div', 'row'); outRow.append(copyLink, copyCode);
    const outNote = el('p', 'field-note');
    out.append(code, outRow, outNote);
    let made = null;
    const copy = async (text, button, label) => {
      try { await navigator.clipboard.writeText(text); }
      catch { const r = document.createRange(); r.selectNodeContents(code); getSelection().removeAllRanges(); getSelection().addRange(r); document.execCommand?.('copy'); }
      button.textContent = 'Copied'; setTimeout(() => { button.textContent = label; }, 1400);
    };
    copyCode.addEventListener('click', () => made && copy(made.code, copyCode, 'Copy code'));
    copyLink.addEventListener('click', () => made && copy(made.link, copyLink, 'Copy link'));
    make.addEventListener('click', async () => {
      make.disabled = true; msg.textContent = '';
      try {
        if (!G.hasSigner()) {
          make.textContent = 'Checking…';
          if (!(await G.unlockSigner(pass.value))) { msg.textContent = 'That passphrase isn’t right.'; return; }
          pass.value = ''; passL.hidden = true;
        }
        made = await G.createInvite({name: name.value, days: Number(days.value)});
        code.textContent = made.link;
        outNote.textContent = `Invite id ${made.payload.id}, good until ${when(made.payload.expires)}. To withdraw it, add this id to gate-revoked.json in the site’s repository.`;
        out.hidden = false;
        drawMade();
      } catch (e) { msg.textContent = e.message || 'Couldn’t make the invite.'; }
      finally { make.disabled = false; make.textContent = 'Create invite'; }
    });
    const makeRow = el('div', 'row'); makeRow.append(make);
    pane.append(field('Invite someone', nameL, daysL, passL, makeRow, msg), out);
    const list = el('ul', 'invite-list');
    const madeField = field('Invites made on this device', list, el('p', 'field-note', 'Ids are what gate-revoked.json lists to withdraw an invite.'));
    function drawMade() {
      const items = G.invitesMade();
      madeField.hidden = !items.length;
      list.replaceChildren(...items.slice(0, 12).map(i => { const li = el('li'); li.append(el('b', '', i.name || 'No name'), el('code', '', i.id), el('span', '', (i.expires < Date.now() ? 'expired ' : 'until ') + when(i.expires))); return li; }));
    }
    drawMade();
    pane.append(madeField);
  }
  function drawSync(pane) {
    if (window.SiteSync) { pane._off?.(); pane._off = SiteSync.renderPane(pane); }
    else pane.replaceChildren(field('Sync', el('p', 'field-note', 'Sync runs on the home page.')));
  }
  const DRAW = {look: drawLook, general: drawGeneral, access: drawAccess, sync: drawSync};
  const NAMES = {look: 'Look', general: 'General', access: 'Access', sync: 'Sync'};

  function build() {
    dialog = el('dialog', 'settings'); dialog.setAttribute('aria-labelledby', 'settings-title');
    const form = el('form'); form.method = 'dialog';
    const side = el('div', 'set-side'), h = el('h2', '', 'Settings'); h.id = 'settings-title';
    const tablist = el('div', 'set-tabs'); tablist.setAttribute('role', 'tablist'); tablist.setAttribute('aria-label', 'Settings sections');
    const main = el('div', 'set-main');
    for (const id of Object.keys(DRAW)) {
      const t = el('button', 'set-tab', NAMES[id]); t.type = 'button'; t.id = 'set-tab-' + id; t.setAttribute('role', 'tab'); t.setAttribute('aria-controls', 'set-pane-' + id);
      const p = el('section', 'set-pane'); p.id = 'set-pane-' + id; p.setAttribute('role', 'tabpanel'); p.setAttribute('aria-labelledby', t.id);
      t.addEventListener('click', () => pick(id));
      tabs[id] = t; panes[id] = p; tablist.append(t); main.append(p);
    }
    tablist.addEventListener('keydown', e => {
      const ids = Object.keys(DRAW), i = ids.findIndex(id => tabs[id] === document.activeElement);
      if (i < 0) return;
      const next = {ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1}[e.key];
      if (next) { e.preventDefault(); const id = ids[(i + next + ids.length) % ids.length]; pick(id); tabs[id].focus(); }
    });
    const actions = el('div', 'dialog-actions');
    const cancel = el('button', 'btn', 'Cancel'); cancel.type = 'button';
    const done = el('button', 'btn primary', 'Done'); done.type = 'submit';
    cancel.addEventListener('click', () => { if (before) Look.set(before); dialog.close(); });
    actions.append(el('p', 'field-note', 'Look changes show straight away. Done or Esc keeps them; Cancel puts them back.'), cancel, done);
    main.append(actions);
    side.append(h, tablist);
    form.append(side, main);
    dialog.append(form);
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
    document.body.append(dialog);
    addEventListener('sitegate', () => { if (dialog.open) drawAccess(panes.access); });
  }
  function pick(id) {
    for (const k of Object.keys(DRAW)) { const on = k === id; tabs[k].setAttribute('aria-selected', String(on)); tabs[k].tabIndex = on ? 0 : -1; panes[k].hidden = !on; }
    DRAW[id](panes[id]);
  }
  function open(id = 'look') {
    if (!dialog) build();
    before = Look.get();
    pick(id);
    dialog.showModal();
  }
  document.addEventListener('click', e => {
    const b = e.target instanceof Element && e.target.closest('[data-open-settings]');
    if (b) { e.preventDefault(); open(b.dataset.openSettings || 'look'); }
  });
  window.SiteSettings = {open};
})();
