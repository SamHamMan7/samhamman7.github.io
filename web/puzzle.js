// The official BattleRoom owns the battlefield, choices and targets. This
// adapter substitutes a single local puzzle worker for the Showdown socket.
import {parsePuzzleChoice} from './puzzle-choice.js';
import {appendObservedReplies, searchAnalysis} from './search-analysis.js';
import {feedbackEntry, ladderFeedbackEntry, ladderProgressKey, loadFeedback, loadLadderDone, loadPuzzleProgress, markLadderDone,
  nextLadderPosition, puzzleProgressText, recordPuzzleGrade, saveFeedback, searchScore} from './puzzle-feedback.js';

const roomElement = document.getElementById('puzzle-room');
const roomId = 'battle-offline-puzzle';
const progressElement = document.getElementById('puzzle-progress');
// Two sets: positions the worker generates from self-play (default) and real Reg M-D positions from
// our bots' vgc.bot ladder games (?set=ladder, web/ladder-puzzles.json, graded offline).
const ladderMode = new URLSearchParams(location.search).get('set') === 'ladder';
for (const link of document.querySelectorAll('[data-set]')) {
  if ((link.dataset.set === 'ladder') === ladderMode) link.setAttribute('aria-current', 'page');
}
const statsKey = ladderMode ? ladderProgressKey : undefined;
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

let worker, room, puzzle, feedback, requestId = 0, phase = 'loading';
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
  if (retry) feedback.append(button('Try another puzzle', ask));
  if (room) paint();
  else roomElement.replaceChildren(feedback);
}

function send(message, id) {
  if (id !== roomId || phase !== 'choosing' || !message.startsWith('/choose ')) return;
  const choice = parsePuzzleChoice(message, requestId, puzzle.legal.map(x => typeof x === 'string' ? x : x.command));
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
  if (ladderMode) { queueMicrotask(() => showLadderResult(choice)); return; }
  queueMicrotask(() => showStatus('Discharge is checking your play…'));
  worker.postMessage({type: 'puzzle-answer', choice});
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
  // Generated puzzles always seat the player as p1; ladder positions keep the bot's side.
  if (!position.request?.side?.id || (!ladderMode && position.request.side.id !== 'p1') || !position.request.active?.length) throw new Error('Missing puzzle player request');
  const host = element('div', '', 'ps-room');
  roomElement.replaceChildren(host);
  puzzle = position;
  phase = 'choosing';
  room = new PuzzleRoom({el: host, nojoin: true, title: 'What would you do?'});
  room.autoTimerActivated = true;
  room.$options.hide();
  room.updateLayout();
  room.receive('|init|battle\n|title|What would you do?\n' + position.log.filter(line => !/^\|(init|title)\|/.test(line)).join('\n'));
  room.receive('|request|' + JSON.stringify({...position.request, rqid: ++requestId, noCancel: true}));
}

function showResult(result) {
  const {step,lines} = result;
  if (phase !== 'grading') return;
  phase = 'result';
  feedback = newFeedback();
  if (step.bot?.label && Number.isFinite(step.bot.chance)) {
    feedback.append(element('h3', Number.isInteger(step.turn) ? `Discharge search · Turn ${step.turn}` : 'Discharge search recommends'));
    feedback.append(element('p', step.bot.label, 'broadcast-blue'));
    if (Number.isFinite(step.yours?.chance)) {
      recordPuzzleGrade(progressStorage, progress, step);
      showProgress();
      feedback.append(element('p', `You played ${step.yours.label}.`));
      feedback.append(element('p', `Search score out of 100 · Your play ${step.yours.chance} · Search’s pick ${step.bot.chance}`));
    }
    if (step.rows?.length) {
      const details = element('details');
      details.append(element('summary', 'Other moves checked by the puzzle search'));
      const list = element('ul');
      for (const row of step.rows) list.append(element('li', `${row.label} · ${row.chance}/100 search score`));
      details.append(list);
      feedback.append(details);
    }
  } else {
    feedback.append(element('p', step.error || 'Discharge could not grade this position.'));
  }
  const analysis = searchAnalysis(step, {sampledReply: true});
  appendObservedReplies(analysis, lines, 'p2', step.turn);
  feedback.append(analysis);
  const entry = feedbackEntry(puzzle,result);
  if (entry) feedback.append(makeFeedbackBox(entry));
  feedback.append(button('Next puzzle', ask));
  paint();
  room.request = null;
  room.side = '';
  if (lines?.length) {
    room.battle.play();
    room.add(lines.join('\n'));
  }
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
  if (!ladderMode || phase !== 'choosing' || !puzzle) return;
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
  if (ladderMode) {
    if (skipButton) skipButton.hidden = true;
    showStatus('Loading a ladder position…');
    void askLadder().catch(error => showError(error.message));
    return;
  }
  showStatus('Setting up a position…');
  worker.postMessage({type: 'puzzle', seed: crypto.getRandomValues(new Uint32Array(1))[0] || 1});
}

function showError(error) {
  phase = 'error';
  showStatus(error, !!worker || ladderMode);
}

if (ladderMode) ask();
else try {
  worker = new Worker(new URL('./champions.worker.js', import.meta.url), {type: 'module'});
  worker.onerror = () => showError('Could not load the puzzle simulator. Reload to try again.');
  worker.onmessage = ({data}) => {
    try {
      if (data.type === 'ready') ask();
      else if (data.type === 'puzzle') render(data.puzzle);
      else if (data.type === 'puzzle-result') showResult(data.result);
      else if (data.type === 'error') showError(data.message);
    } catch (error) {
      showError(error.message);
    }
  };
} catch {
  showError('This browser could not start the puzzle simulator.');
}

addEventListener('resize', () => room?.updateLayout());
addEventListener('pagehide', () => worker?.terminate());
