import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Worker} from 'node:worker_threads';
import vm from 'node:vm';

test('offline M-D practice plays the sun team with open and closed sheets', {timeout: 90000}, async t => {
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
  t.after(()=>worker.terminate());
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
  {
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
    const {enumerateChampionsActions}=await import('../.snapshot/src/ai/champions-actions.mjs');
    for(const informationMode of ['bo3','bo1']){
      const start=received.length;
      let cursor=start, turns=0;
      worker.postMessage({type:'start',options:{format:sun.format,teamPaste:sunPaste,seed:[19,71,11,731],informationMode}});
      for(let i=0;i<=120;i++){
        const msg=await waitFor(m=>m.type==='request'||m.type==='record',cursor);
        cursor=received.indexOf(msg,cursor)+1;
        if(msg.type==='record'){
          assert.equal(msg.record.opponent,'openvgc-0.3.1-policy');
          assert.equal(msg.record.informationMode,informationMode);
          assert(msg.record.choices.filter(([s])=>s==='p2').length>=3);
          break;
        }
        assert.ok(i<120,'did not finish battle');
        const {view,token}=msg;
        assert.equal(view.format,'gen9championsvgc2026regmd');
        assert.equal(view.request.side.id,'p1');
        turns=Math.max(turns,view.turn);
        const choice=view.request.teamPreview?'team 1234':enumerateChampionsActions(view.request)[0].command;
        worker.postMessage({type:'choose',side:'p1',token,choice});
      }
      assert.ok(turns>=2);
      assert.equal(received.slice(start).some(m=>m.type==='update'&&m.lines.some(l=>l.startsWith('|showteam|p2|'))),
        informationMode==='bo3');
    }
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
  }
});
