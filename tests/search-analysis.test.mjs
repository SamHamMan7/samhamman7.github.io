import assert from 'node:assert/strict';
import test from 'node:test';
import {observedReplies, searchAnalysis} from '../web/search-analysis.js';

test('replay evidence uses the opponent side and stops at the next turn', () => {
  const lines = [
    '|switch|p1a: Pelipper|Pelipper|100/100',
    '|move|p1b: Sneasler|Fake Out|p2a: Sneasler',
    '|move|p2a: Sneasler|Close Combat|p1b: Sneasler',
    '|move|p1a: Pelipper|Hurricane|p2b: Rillaboom|[from] move: Sleep Talk',
    '|cant|p1b: Sneasler|slp',
    '|turn|3',
    '|move|p1a: Pelipper|Protect|p1a: Pelipper',
  ];
  assert.deepEqual(observedReplies(lines, 'p1', 2), [
    'Pelipper entered', 'Sneasler used Fake Out → Sneasler', 'Sneasler could not act',
  ]);
  assert.deepEqual(observedReplies(lines, 'p2', 2), ['Sneasler used Close Combat → Sneasler']);
});

test('analysis keeps payoff columns aligned and leaves unscored cells out', t => {
  const document = {
    createElement(tag) {
      return {tag, children: [], append(...nodes) { this.children.push(...nodes); }};
    },
  };
  globalThis.document = document;
  t.after(() => { delete globalThis.document; });
  const panel = searchAnalysis({
    replies: [{label: 'Double target', share: 60}, {label: 'Protect + switch', share: 40}],
    rows: [{label: 'Switch + attack', grid: [80, 55], you: true}, {label: 'Double attack', grid: [32]}],
  });
  assert.equal(panel.tag, 'details');
  const list = panel.children.at(-1);
  assert.deepEqual(list.children.map(item => item.children[0].children.map(score => score.textContent)), [
    ['Switch + attack (your play) · 80/100', 'Double attack · 32/100'],
    ['Switch + attack (your play) · 55/100'],
  ]);
  assert.equal(searchAnalysis({}).children[1].textContent, 'Reply weights were unavailable for this position.');
});
