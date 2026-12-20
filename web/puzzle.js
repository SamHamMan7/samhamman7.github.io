// Showdown handles targeting and choices. Saved ladder records supply the outcomes.
import {parsePuzzleChoice} from './puzzle-choice.js';
import {appendObservedReplies, searchAnalysis} from './search-analysis.js';
import {ladderFeedbackEntry, ladderProgressKey, loadFeedback, loadLadderDone, loadPuzzleProgress, markLadderDone,
  nextLadderPosition, puzzleProgressText, recordPuzzleGrade, saveFeedback, searchScore} from './puzzle-feedback.js';

const roomElement = document.getElementById('puzzle-room');
const roomId = 'battle-offline-puzzle';
const progressElement = document.getElementById('puzzle-progress');
// Both the legacy puzzle URL and the ladder link share the existing ladder history.
const statsKey = ladderProgressKey;
let progressStorage;
try { progressStorage = localStorage; } catch {}
const progress = loadPuzzleProgress(progressStorage, statsKey);

function showProgress() {
  progressElement.textContent = puzzleProgressText(progress);
  progressElement.hidden = !progress.played;
}
showProgress();

const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};
function button(text, action) {
  const node = element('button', text, 'button');
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function exportFeedback() {
  const items = loadFeedback(localStorage);
  if (!items.length) return;
  const exported = new Date().toISOString();
  const data = new Blob([JSON.stringify({v:1,kind:'puzzle-feedback',exported,items},null,2)],{type:'application/json'});
  const url = URL.createObjectURL(data);
  const link = element('a');
  link.href = url;
  link.download = 'puzzle-feedback-'+exported.slice(0,10)+'.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),5000);
}

function makeFeedbackBox(entry, botName = 'Discharge') {
  const box = element('section','','puzzle-take');
  box.append(element('h3','Your take'));
  const note = element('textarea');
  note.rows = 2;
  note.maxLength = 2000;
  note.placeholder = 'Comment (optional)';
  note.setAttribute('aria-label','Puzzle feedback comment');
  const status = element('span');
  status.setAttribute('role','status');
  let verdict = null;
  const labels = [['mine','My move is better'],['both','Both are fine'],['bot',`${botName} is right`]];
  const choices = labels.map(([key,label])=>{
    const choice = button(label,()=>{
      verdict = verdict === key ? null : key;
      choices.forEach((item,i)=>item.setAttribute('aria-pressed',String(verdict === labels[i][0])));
    });
    choice.setAttribute('aria-pressed','false');
    return choice;
  });
  const download = button('Export feedback',exportFeedback);
  download.disabled = !loadFeedback(localStorage).length;
  const save = button('Save feedback',()=>{
    if (!verdict && !note.value.trim()) { status.textContent='Choose a verdict or enter a comment.'; return; }
    if (!saveFeedback(localStorage,entry,verdict,note.value)) { status.textContent='The browser could not save feedback.'; return; }
    save.disabled = note.disabled = true;
    for (const choice of choices) choice.disabled = true;
    download.disabled = false;
    status.textContent='Saved on this device.';
  });
  const buttons = element('div');
  buttons.append(...choices);
  const actions = element('div');
  actions.append(save,download,status);
  box.append(buttons,note,actions);
  return box;
}

let room, puzzle, feedback, requestId = 0, phase = 'loading';
const newFeedback = () => {
  const panel = element('section', '', 'puzzle-feedback');
  panel.setAttribute('aria-live', 'polite');
  return panel;
};

function paint() {
  if (!room) return;
  if (phase === 'choosing') return;
  if (room.$controls[0]?.firstChild !== feedback) room.$controls.empty().append(feedback);
}

function showStatus(text, retry = false) {
  feedback = newFeedback();
  feedback.append(element('p', text));
  if (retry) feedback.append(button('Try again', ask));
  if (room) paint();
  else roomElement.replaceChildren(feedback);
}

function send(message, id) {
  if (id !== roomId || phase !== 'choosing' || !message.startsWith('/choose ')) return;
  const choice = parsePuzzleChoice(message, requestId, puzzle.legal.map(x => x.command));
  if (!choice) {
    // The pinned room may generate an unavailable command as the active
    // list changes. Reset its actual choice builder after endTurn() finishes.
    queueMicrotask(() => {
      if (phase === 'choosing') {
        room.clearChoice();
        window.alert('That combination is unavailable. Choose another play.');
      }
    });
    return;
  }
  phase = 'grading';
  queueMicrotask(() => showLadderResult(choice));
}

// BattleRoom's shared App hooks only. There is no App connection, chat input
// or account operation inside the puzzle room.
window.app = {
  user: new Backbone.Model(),
  topbar: {updateTabbar() {}},
  roomTitleChanged() {},
  dismissPopups() {},
  addPopupMessage(message) { window.alert(message); },
  send,
};
const PuzzleRoom = BattleRoom.extend({
  initialize(data) {
    this.id = roomId;
    BattleRoom.prototype.initialize.call(this, data);
  },
  notifyRequest() {},
  closeNotification() {},
  updateControls() {
    if (phase === 'choosing') return BattleRoom.prototype.updateControls.call(this);
    paint();
  },
});

function render(position) {
  if (!['p1', 'p2'].includes(position.request?.side?.id) || !position.request.active?.length) throw new Error('Missing ladder player request');
  const host = element('div', '', 'ps-room');
  roomElement.replaceChildren(host);
  puzzle = position;
  phase = 'choosing';
  room = new PuzzleRoom({el: host, nojoin: true, title: 'Ladder positions'});
  room.autoTimerActivated = true;
  room.$options.hide();
  room.updateLayout();
  room.receive('|init|battle\n|title|Ladder positions\n' + position.log.filter(line => !/^\|(init|title)\|/.test(line)).join('\n'));
  room.receive('|request|' + JSON.stringify({...position.request, rqid: ++requestId, noCancel: true}));
}

const LADDERS = {ots: 'open sheets', otsrandom: 'open sheets, random teams', '': 'closed sheets', random: 'closed sheets, random teams'};
const ladderName = id => 'Reg M-D ' + (LADDERS[/regmd(.*)$/.exec(id || '')?.[1] ?? ''] ?? 'ladder');
const scoreText = value => searchScore(value) ?? '–';
const escapeHTML = text => String(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

function showLadderResult(choice) {
  if (phase !== 'grading') return;
  phase = 'result';
  const p = puzzle, rows = p.search.rows, best = p.search.best;
  const option = p.legal.find(x => x.command === choice), mine = rows.find(x => x.command === choice);
  feedback = newFeedback();
  feedback.append(element('h3', `${p.bot} played`));
  feedback.append(element('p', p.played.label, 'broadcast-blue'));
  feedback.append(element('p', choice === p.played.command ? `You played the same: ${option.label}.` : `You played ${option.label}.`));
  feedback.append(element('p', `Discharge search score out of 100 · Your play ${scoreText(mine?.value)} · ${p.bot}’s play ${scoreText(p.played.value)} · Search’s pick ${scoreText(best.value)}`));
  if (best.command !== p.played.command) feedback.append(element('p', `The search preferred ${best.label}.`));
  if (mine) {
    recordPuzzleGrade(progressStorage, progress, {same: choice === best.command, loss: searchScore(best.value) - searchScore(mine.value)}, statsKey);
    showProgress();
  }
  feedback.append(element('p', `${p.bot} (openVGCengine) vs ${p.opponent} · ${ladderName(p.ladder)} · turn ${p.turn} · ${p.result}`, 'puzzle-meta'));
  if (rows.length > 1) {
    const details = element('details');
    details.append(element('summary', `Search scores for ${rows.length} of ${p.search.legal} options`));
    const list = element('ol');
    for (const row of rows.slice(0, 12)) list.append(element('li', `${row.label} · ${scoreText(row.value)}/100`));
    details.append(list);
    feedback.append(details);
  }
  const analysis = searchAnalysis(p.search);
  appendObservedReplies(analysis, p.next, p.side === 'p1' ? 'p2' : 'p1', p.turn);
  feedback.append(analysis);
  const entry = ladderFeedbackEntry(p, choice);
  if (entry) feedback.append(makeFeedbackBox(entry, p.bot));
  feedback.append(button('Next position', ask));
  done = markLadderDone(progressStorage, p.id);
  paint();
  room.request = null;
  room.side = '';
  if (p.next?.length) {
    room.battle.play();
    room.add('|\n|raw|<div class="infobox">The game went on with ' + escapeHTML(p.bot) + '’s play:</div>\n' + p.next.join('\n'));
  }
}

let ladder = null, done = [];
async function askLadder() {
  try {
    if (!ladder) {
      const response = await fetch('./ladder-puzzles.json');
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (data.schema !== 'ladder-puzzles-v1' || !data.puzzles?.length) throw new Error();
      ladder = data;
      done = loadLadderDone(progressStorage);
    }
  } catch {
    showError('Could not load the ladder positions. Reload to try again.');
    return;
  }
  render(nextLadderPosition(ladder.puzzles, done));
  if (skipButton) skipButton.hidden = false;
}
const skipButton = document.getElementById('puzzle-skip');
skipButton?.addEventListener('click', () => {
  if (phase !== 'choosing' || !puzzle) return;
  done = markLadderDone(progressStorage, puzzle.id);
  ask();
});

function ask() {
  phase = 'loading';
  if (room) {
    room.battle.subscribe(null);
    room.battle.scene.stopAnimation();
    room.battle.destroy();
    room.remove();
    room = null;
  }
  if (skipButton) skipButton.hidden = true;
  showStatus('Loading a ladder position…');
  void askLadder().catch(error => showError(error.message));
}

function showError(error) {
  phase = 'error';
  showStatus(error, true);
}

ask();
addEventListener('resize', () => room?.updateLayout());
