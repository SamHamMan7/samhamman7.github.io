import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Worker} from 'node:worker_threads';
import vm from 'node:vm';

test('offline site exposes the three formats and the M-D worker plays the sun team', {timeout: 90000}, async () => {
  const main = await readFile(new URL('../dist/main.js', import.meta.url), 'utf8');
  assert.match(main, /VGC 2026 Reg M-D/);
  assert.doesNotMatch(main, /Random Doubles Battle,f|VGC 2026 Reg M-C,e|Unrated: /);
  const samples = {window: {}};
  vm.runInNewContext(await readFile(new URL('../web/sample-teams.js', import.meta.url), 'utf8'), samples);
  const sun = samples.window.BATTLE_SAMPLE_TEAMS.find(team => team.id === 'regmd-discharge-sun');
  const workerURL = new URL('../dist/champions.worker.js', import.meta.url).href;
  const worker = new Worker(`
    const {parentPort} = require('node:worker_threads');
    globalThis.self = globalThis;
    globalThis.postMessage = data => parentPort.postMessage(data);
    import(${JSON.stringify(workerURL)}).then(() => parentPort.on('message', data => onmessage({data})));
  `, {eval: true});
  const received = [];
  let onMessage, onFailure, failure;
  worker.on('message', data => {
    received.push(data);
    if (data.type === 'error') {
      failure = Error(data.message);
      onFailure?.(failure);
    } else onMessage?.(data);
  });
  worker.on('error', error => {
    failure = error;
    onFailure?.(error);
  });
  const waitFor = (match, start = 0) => {
    if (failure) return Promise.reject(failure);
    const ready = received.slice(start).find(match);
    if (ready) return Promise.resolve(ready);
    return new Promise((resolve, reject) => {
      onMessage = data => {
        if (!match(data)) return;
        onMessage = onFailure = undefined;
        resolve(data);
      };
      onFailure = reject;
    });
  };
  try {
    await waitFor(m => m.type === 'ready');
    worker.postMessage({type:'calc', seed:731, crit:false});
    assert((await waitFor(m => m.type === 'calc')).question);
    const stats = ['HP','Atk','Def','SpA','SpD','Spe'];
    const sunPaste = sun.packed.split(']').map(set => {
      const [name,,item,ability,moves,nature,evs] = set.split('|');
      return [`${name} @ ${item}`, `Ability: ${ability}`, 'Level: 50', `EVs: ${evs.split(',').map((v, i) => v && `${v} ${stats[i]}`).filter(Boolean).join(' / ')}`,
        `${nature} Nature`, ...moves.split(',').map(move => '- ' + move)].join('\n');
    }).join('\n\n');
    worker.postMessage({type:'validate', paste:sunPaste});
    const validation = await waitFor(m => m.type === 'validation');
    assert.deepEqual(validation.validation.errors, []);
    worker.postMessage({type:'start',options:{format:sun.format,teamPaste:sunPaste,seed:[19,71,11,731]}});
    const preview = await waitFor(m => m.type === 'request' && m.view.request.teamPreview);
    assert.equal(preview.view.format, 'gen9championsvgc2026regmd');
    worker.postMessage({type:'choose',side:'p1',token:preview.token,choice:'team 1234'});
    const turn = await waitFor(m => m.type === 'request' && m.view.turn === 1);
    worker.postMessage({type:'choose',side:'p1',token:turn.token,choice:'move 1, move 1'});
    await waitFor(m => m.type === 'update' && m.lines.some(line => line === '|turn|2'));
    assert(received.some(m => m.type === 'update' && m.lines.some(line => line.startsWith('|showteam|p2|'))));
    worker.postMessage({type:'puzzle', seed:731});
    const {puzzle} = await waitFor(m => m.type === 'puzzle');
    assert.equal(puzzle.record.format, sun.format);
    assert(puzzle.legal.length > 0);
    worker.postMessage({type:'puzzle-answer',choice:puzzle.legal[0]});
    const {result} = await waitFor(m => m.type === 'puzzle-result');
    const {rows,replies} = result.step;
    assert(replies.length > 0 && rows.length > 0);
    assert(replies.every(reply => Number.isFinite(reply.share) && !/^move \d|^switch \d/.test(reply.label)));
    assert(rows.every(row => row.grid.length === replies.length));
    assert(result.lines.some(line => /^\|(?:move|switch|cant)\|p2[ab]: /.test(line)));
  } finally {
    await worker.terminate();
  }
});
