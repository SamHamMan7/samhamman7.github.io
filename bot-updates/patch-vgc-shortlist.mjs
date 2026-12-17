// Applies a reviewed, scope-limited fix to the Discharge VGC rollout source.
import { readFileSync, writeFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const before = "if(pr?.ensureOwn?.length){const need=pr.ensureOwn.filter(j=>!rows.some(r=>r.command===j.command));const keep=rows.slice(0,Math.max(0,o.ownCandidates-need.length));rows=[...keep,...need].slice(0,Math.max(o.ownCandidates,need.length));}";
const after = "if(pr?.ensureOwn?.length){\n  const cap=o.ownCandidates;\n  const required=[...new Map(pr.ensureOwn.map(j=>[j.command,j])).values()].slice(0,cap);\n  const requiredIds=new Set(required.map(j=>j.command));\n  const present=new Set(rows.map(j=>j.command));\n  const missing=required.filter(j=>!present.has(j.command));\n  let spare=cap-required.length;\n  rows=rows.filter(j=>{\n    if(requiredIds.has(j.command))return true;\n    if(spare===0)return false;\n    spare--;\n    return true;\n  }).concat(missing);\n}";

export function patchRollout(source) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const replacement = after.replaceAll('\n', newline + '   ');
  if (source.includes(replacement) && !source.includes(before)) return source;
  const first = source.indexOf(before);
  if (first < 0 || source.indexOf(before, first + before.length) !== -1) {
    throw new Error('Discharge rollout source differs from the reviewed version; no changes applied.');
  }
  return source.replace(before, replacement);
}

function verifyRealSwitchChoices(enumerate, run) {
  const attack = {id:'tackle', move:'Tackle', target:'adjacentFoe', pp:10};
  const protect = {id:'protect', move:'Protect', target:'self', pp:10};
  const active = () => ({moves:[attack, protect]});
  const mon = (name, active, condition='100/100') => ({ident:'p1: '+name, active, condition});
  const request = { active:[active(),active()], side:{pokemon:[
    mon('Lead A',true),mon('Lead B',true),mon('Bench A',false),
    mon('Fainted',false,'0 fnt'),mon('Bench B',false)
  ]}};
  const legal = enumerate(request);
  const get = command => {
    const joint = legal.find(row => row.command === command);
    assert.ok(joint, 'expected legal joint: '+command);
    return joint;
  };
  const ranked = ['move 1 1, move 1 1','move 1 2, move 1 1',
    'move 2, move 1 1','switch 3, move 1 1'].map(get);
  const required = [get('switch 3, move 1 1'),get('move 1 2, switch 5')];
  const result = run(ranked,{ensureOwn:required},{ownCandidates:4});
  assert.deepEqual(result.map(j=>j.command),[
    'move 1 1, move 1 1','move 1 2, move 1 1','switch 3, move 1 1','move 1 2, switch 5'
  ]);
  assert.ok(result.every(j=>legal.includes(j)));
  assert.ok(!legal.some(j=>j.actions.some(a=>a.type==='switch'&&a.choice===4)));
}

if (process.argv[2] === '--apply' && process.argv.length === 4) {
  const path = process.argv[3];
  const original = readFileSync(path, 'utf8');
  const patched = patchRollout(original);
  const actions = resolve(dirname(path), '../../src/ai/champions-actions.mjs');
  const {enumerateChampionsActions} = await import(pathToFileURL(actions).href);
  const run = new Function('rows','pr','o',patchRollout(before)+'; return rows;');
  verifyRealSwitchChoices(enumerateChampionsActions, run);
  console.log('Verified required switch choices against the extracted battle action enumerator.');
  if (patched !== original) writeFileSync(path, patched);
} else if (process.argv[2] === '--self-test') {
  const run = new Function('rows', 'pr', 'o', patchRollout(before) + '; return rows;');
  const asActions = commands => commands.map(command => ({command}));
  const shortlist = (rows, required, cap) => run(asActions(rows),
    {ensureOwn: asActions(required)}, {ownCandidates: cap}).map(j => j.command);
  assert.deepEqual(shortlist(['a','b','c','d','e','f','g','switch 1'],
    ['switch 1','switch 2','switch 3'], 8), ['a','b','c','d','e','switch 1','switch 2','switch 3']);
  assert.deepEqual(shortlist(['a','b'], ['c','c','d','e'], 2), ['c','d']);
  assert.equal(patchRollout(patchRollout(before)), patchRollout(before));
  assert.throws(() => patchRollout('unexpected source'));
  assert.throws(() => patchRollout(before + '\n' + before));
  let seed = 47;
  const rnd = n => ((seed = (Math.imul(seed,1664525) + 1013904223) >>> 0) % n);
  for (let i=0;i<10000;i++) {
    const cap=1+rnd(12), all=Array.from({length:cap+5},(_,j)=>'a'+j);
    const sample=()=>Array.from({length:rnd(cap+5)},()=>all[rnd(all.length)]);
    const rows=[...new Set(sample())].slice(0,cap), wanted=sample();
    const actual=shortlist(rows,wanted,cap);
    assert.ok(actual.length<=cap && new Set(actual).size===actual.length);
    for(const id of [...new Set(wanted)].slice(0,cap)) assert.ok(actual.includes(id));
  }
  console.log('10,000 shortlist cases and source guard checks passed.');
} else {
  throw new Error('Usage: --self-test or --apply <path-to-vgc-arena-rollout.mjs>');
}
