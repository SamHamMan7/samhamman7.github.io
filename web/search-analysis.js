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
