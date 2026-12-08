const key = 'puzzle-feedback';
const verdicts = new Set(['mine', 'both', 'bot']);
const progressKey = 'puzzle-stats';

export const ladderProgressKey = 'ladder-puzzle-stats';
const ladderDoneKey = 'ladder-puzzle-done';

export function loadPuzzleProgress(storage, statsKey = progressKey) {
  try {
    const stats = JSON.parse(storage.getItem(statsKey));
    if (Number.isSafeInteger(stats?.played) && stats.played >= 0 &&
        Number.isSafeInteger(stats.best) && stats.best >= 0 && stats.best <= stats.played &&
        Number.isFinite(stats.loss) && stats.loss >= 0) return stats;
  } catch {}
  return {played: 0, best: 0, loss: 0};
}

export function recordPuzzleGrade(storage, stats, {same, loss}, statsKey = progressKey) {
  const gap = Number.isFinite(loss) ? Math.max(0, loss) : 0;
  stats.played++;
  stats.loss += gap;
  if (same || gap <= 1) stats.best++;
  try { storage.setItem(statsKey, JSON.stringify(stats)); } catch {}
}

export function puzzleProgressText({played, best, loss}) {
  if (!played) return '';
  return `${played} graded · ${best} within 1 pt · avg gap ${(loss / played).toFixed(1)} pts`;
}

export function feedbackEntry(position, {step, lines, foe}) {
  if (!position?.record || step?.error || step?.turn !== position.turn ||
      !Number.isFinite(step.yours?.chance) || !Number.isFinite(step.bot?.chance)) return null;
  return structuredClone({
    turn: position.turn, record: position.record,
    you: step.yours, discharge: step.bot, loss: step.loss ?? 0, same: !!step.same,
    options: step.rows ?? [], replies: step.replies ?? [], foeReply: foe ?? null,
    outcome: (lines ?? []).filter(line => /^\|(move|-damage|-heal|faint|switch|-crit|-supereffective|-resisted|-miss|cant)\|/.test(line)),
  });
}

// Ladder positions (web/ladder-puzzles.json) are real vgc.bot games, not seeded simulations: the record
// points at the game file in the bot checkout (run, file, decision index, public-log prefix hash), which
// build-ladder-puzzles.mjs --regrade uses to rebuild the position.
export const searchScore = value => Number.isFinite(value) ? Math.round(50 * (value + 1)) : null;

export function ladderFeedbackEntry(position, command) {
  const option = position?.legal?.find(x => x.command === command);
  if (!position?.record || !position.room || !option) return null;
  const row = position.search?.rows?.find(x => x.command === command);
  return structuredClone({
    source: 'ladder', id: position.id, room: position.room, ladder: position.ladder,
    turn: position.turn, side: position.side, bot: position.bot, opponent: position.opponent,
    result: position.result, tags: position.tags, record: position.record,
    you: {command, label: option.label, value: row?.value ?? null},
    played: position.played, search: position.search?.best ?? null,
  });
}

// Ladder positions the player has answered, oldest first; the next position is the first unanswered one,
// then the one answered longest ago.
export function loadLadderDone(storage) {
  try {
    const list = JSON.parse(storage.getItem(ladderDoneKey));
    return Array.isArray(list) ? list.filter(x => typeof x === 'string') : [];
  } catch { return []; }
}
export function markLadderDone(storage, id) {
  const list = [...loadLadderDone(storage).filter(x => x !== id), id].slice(-2000);
  try { storage.setItem(ladderDoneKey, JSON.stringify(list)); } catch {}
  return list;
}
export function nextLadderPosition(puzzles, done) {
  if (!puzzles?.length) return null;
  const seen = new Set(done);
  return puzzles.find(p => !seen.has(p.id)) ?? done.map(id => puzzles.find(p => p.id === id)).find(Boolean) ?? puzzles[0];
}

export function loadFeedback(storage) {
  try {
    const list = JSON.parse(storage.getItem(key));
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

export function saveFeedback(storage, entry, verdict, comment) {
  const note = comment.trim().slice(0,2000);
  if (!entry || (verdict !== null && !verdicts.has(verdict)) || (!verdict && !note)) return false;
  try {
    const saved = {...entry,verdict,comment:note,saved:new Date().toISOString()};
    storage.setItem(key,JSON.stringify([...loadFeedback(storage),saved].slice(-500)));
    return true;
  } catch { return false; }
}
