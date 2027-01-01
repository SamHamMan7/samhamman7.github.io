const IDENT = /^(p[12])[ab]: (.+)$/;

export function observedReplies(lines, side, turn) {
  const replies = [];
  for (const line of lines ?? []) {
    const [, event, ident, detail, target, ...tags] = line.split('|');
    if (event === 'turn' && Number(ident) > turn) break;
    const actor = IDENT.exec(ident ?? '');
    if (actor?.[1] !== side) continue;
    if (event === 'move' && detail && !tags.some(tag => tag.startsWith('[from]'))) {
      const recipient = IDENT.exec(target ?? '');
      replies.push(`${actor[2]} used ${detail}${recipient && target !== ident ? ` → ${recipient[2]}` : ''}`);
    } else if (event === 'switch') {
      replies.push(`${actor[2]} entered`);
    } else if (event === 'cant') {
      replies.push(`${actor[2]} could not act`);
    }
  }
  return replies;
}

export function appendObservedReplies(panel, lines, side, turn) {
  const observed = observedReplies(lines, side, turn);
  if (!observed.length) return;
  const p = document.createElement('p');
  p.textContent = `Opponent actions shown in the replay · ${observed.join(' · ')}`;
  panel.append(p);
}

export function searchAnalysis(step, {sampledReply = false} = {}) {
  function node(tag, text) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  }
  const panel = node('details');
  panel.className = 'search-analysis';
  panel.append(node('summary', 'Discharge analysis'));
  const replies = step.replies ?? [];
  const rows = step.rows ?? [];
  if (!replies.length) {
    panel.append(node('p', 'Reply weights were unavailable for this position.'));
    return panel;
  }
  panel.append(node('p', 'The weights show how heavily the search considered each joint reply. Targets use the Pokémon on the field before switches.'));
  if (sampledReply) panel.append(node('p', 'In this generated puzzle, the opponent’s reply can be sampled from the same search.'));
  const list = node('ol');
  for (const [index, reply] of replies.entries()) {
    const share = Number.isFinite(reply.share) ? ` · ${reply.share}% search weight` : '';
    const item = node('li', `${reply.label}${share}`);
    const checked = rows.filter(row => Number.isFinite(row.grid?.[index]));
    if (checked.length) {
      const scores = node('ul');
      for (const row of checked) scores.append(node('li', `${row.label}${row.you ? ' (your play)' : ''} · ${row.grid[index]}/100`));
      item.append(scores);
    }
    list.append(item);
  }
  if (rows.some(row => row.grid?.some(Number.isFinite))) panel.append(node('p', 'Scores show how each checked play fared against that reply. Higher is better.'));
  panel.append(list);
  return panel;
}

const make = (tag, text, cls) => { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (cls) el.className = cls; return el; };
/** One decimal under 10%, so that small chances stay visible. */
export const percent = v => !Number.isFinite(v) ? '' : v > 0 && v < .1 ? '<0.1%' : v < 10 && v % 1 ? v.toFixed(1) + '%' : Math.round(v) + '%';
function meter(label, share, played) {
  const row = make('div', undefined, 'meter' + (played ? ' played' : '')), bar = make('i'); bar.style.width = Math.max(.8, Math.min(100, share)) + '%';
  row.append(bar, make('span', label), make('b', percent(share))); return row;
}
/** What the network expected from the other side, with chances, and what the other side really did. */
export function likelyReplies(step) {
  const panel = make('div', undefined, 'likely'), yours = step.rows?.find(r => r.you), best = step.rows?.find(r => r.label === step.bot?.label), both = yours && best && best !== yours;
  panel.append(make('h2', 'Predicted opponent plays'));
  const row = (label, share, i, played) => {
    const box = make('div', undefined, 'reply'); box.append(meter(label, share, played)); const bits = [];
    if (played) bits.push('This is what it played.');
    if (Number.isFinite(yours?.grid?.[i])) bits.push(`Against this your play wins ${percent(Math.round(yours.grid[i]))}` + (both && Number.isFinite(best.grid?.[i]) ? `, the best play ${percent(Math.round(best.grid[i]))}.` : '.'));
    if (bits.length) box.append(make('p', bits.join(' '), 'soft')); panel.append(box);
  };
  step.replies.forEach((r, i) => row(r.label, r.share, i, step.reply?.listed === i));
  if (step.reply && step.reply.listed < 0) row(step.reply.label, step.reply.share, -1, true);
  const mons = (title, list) => { if (!list?.length) return; panel.append(make('h2', title)); const grid = make('div', undefined, 'mons'); for (const m of list) { const box = make('div'); box.append(make('strong', m.name)); for (const [what, p] of m.moves) box.append(meter(what, p)); grid.append(box); } panel.append(grid); };
  mons('Opponent, one Pokémon at a time', step.foeMons); mons('What the bot would do in your seat', step.yourMons);
  return panel;
}
