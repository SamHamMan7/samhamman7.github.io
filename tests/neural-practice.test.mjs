import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {asCommand,checkpoint,readGraph} from '../web/openvgc/practice.js';

test('practice uses the release model, including its independent preview graph', async()=>{
  const json=path=>JSON.parse(readFileSync(new URL(path,import.meta.url)));
  const m=json('../dist/openvgc/model/manifest.json');
  assert.equal(m.source,checkpoint);
  assert.equal(m.source,json('../dist/browser-build-info.json').botUpdate.championsCheckpoint);
  assert.deepEqual(Object.keys(m.graphs),['encode','slot1','bring-value']);
  for(const graph of Object.values(m.graphs)){
    const data=await readGraph(graph,f=>readFileSync(new URL('../dist/openvgc/model/'+f, import.meta.url)));
    assert.equal(data.length,graph.bytes);
  }
});
test('incomplete, corrupted and non-local pieces are rejected before inference',async()=>{
  const sha256=createHash('sha256').update('abc').digest('hex');
  const entry={sha256,bytes:3,pieces:['abc.bin']};
  await assert.rejects(readGraph(entry,async()=>Buffer.from('ab')),/integrity/);
  await assert.rejects(readGraph(entry,async()=>Buffer.from('abd')),/integrity/);
  await assert.rejects(readGraph({...entry,pieces:['../abc.bin']}),/filename/);
});
test('preview order, targets, Mega and forced slots survive the command bridge',()=>{
  assert.equal(asCommand('team 6421',{teamPreview:true}),'team 6421');
  assert.equal(asCommand('move 3 2 mega,move 4 -1',{}),'move 3 2 mega, move 4 -1');
  assert.equal(asCommand('switch 3',{forceSwitch:[false,true]}),'pass, switch 3');
  assert.equal(asCommand('switch 4',{forceSwitch:[true,false]}),'switch 4, pass');
  assert.equal(asCommand('pass, switch 3',{forceSwitch:[true,true]}),'pass, switch 3');
  assert.throws(()=>asCommand('switch 4',{forceSwitch:[true,true]}));
});
