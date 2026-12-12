// ONNX vs PyTorch parity for the openVGCengine policy on recorded ladder positions.
//
//   node openvgc/parity.mjs --ref <parity-ref.jsonl from parity_reference.py> --models <dir with openvgc-*.onnx>
//       [--suffix .int8] [--ort <path to onnxruntime-node>] [--out report.json]
//
// Per position: the action web/openvgc/policy-glue.js selects greedily (temperature 0, no closer) from the ONNX
// graphs, against openVGCengine's own Agent._select on PyTorch; KL(torch || onnx) of the masked slot-A policy, and of
// the slot-B policy given the reference's slot-A choice; value and Mega-probability differences.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createNet } from '../web/openvgc/onnx-net.js';
import { selectActions, maskedSoftmax } from '../web/openvgc/policy-glue.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const require = createRequire(import.meta.url);
const ort = require(args.ort || 'onnxruntime-node');
const suffix = args.suffix || '';
const net = await createNet(ort, {
  encode: join(args.models, `openvgc-encode${suffix}.onnx`),
  slot1: join(args.models, `openvgc-slot1${suffix}.onnx`),
  options: { intraOpNumThreads: Number(args.threads || 1) },
});

const kl = (p, q) => p.reduce((s, x, i) => (x > 0 ? s + x * Math.log(x / Math.max(q[i], 1e-12)) : s), 0);
const rows = readFileSync(args.ref, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const stats = { positions: 0, match: 0, matchSlotA: 0, matchSlots: 0, megaMatch: 0, flips: 0, kl0: [], kl1: [], dv: [], dlogit: [], ms: [], mismatches: [] };
for (const r of rows) {
  const obs = { field: r.field, monIds: r.mon_ids.flat(), monFeatures: r.mon_features.flat(), history: r.history.flat(), bring: r.bring };
  const t0 = performance.now();
  const { actions } = await selectActions(net, obs, r.masks, r.mega.map(Boolean), r.min_switches, {}, { temperature: 0, closer: null });
  stats.ms.push(performance.now() - t0);
  const ref = r.torch;
  const same = actions.every(([a, m], s) => a === ref.actions[s][0] && m === ref.actions[s][1]);
  stats.positions++;
  if (same) stats.match++;
  else stats.mismatches.push({ file: r.file, onnx: actions, torch: ref.actions });
  stats.matchSlots += actions.filter(([a], s) => a === ref.actions[s][0]).length;
  stats.megaMatch += actions.filter(([, m], s) => m === ref.actions[s][1]).length;
  // Canonical-frame logits against the reference's own tensors.
  const enc = await net.encode(obs);
  if (enc.flipOwn === ref.flip_own && enc.flipFoe === ref.flip_foe) stats.flips++;
  stats.dv.push(Math.abs(enc.value - ref.value));
  ref.logits0.forEach((x, i) => { if (ref.mask0[i]) stats.dlogit.push(Math.abs(x - enc.logits0[i])); });
  if (ref.mask0.some(Boolean)) stats.kl0.push(kl(maskedSoftmax(ref.logits0, ref.mask0), maskedSoftmax(enc.logits0, ref.mask0)));
  if (ref.mask1.some(Boolean)) {
    const s1 = await net.slot1(enc.state, ref.a0, ref.mega0);
    stats.kl1.push(kl(maskedSoftmax(ref.logits1, ref.mask1), maskedSoftmax(s1.logits1, ref.mask1)));
    ref.logits1.forEach((x, i) => { if (ref.mask1[i]) stats.dlogit.push(Math.abs(x - s1.logits1[i])); });
  }
}
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const report = {
  models: args.models, suffix, positions: stats.positions,
  topActionMatch: stats.match / stats.positions, slotActionMatch: stats.matchSlots / (2 * stats.positions),
  megaMatch: stats.megaMatch / (2 * stats.positions), flipsMatch: stats.flips / stats.positions,
  kl: { slotA: { mean: mean(stats.kl0), p99: q(stats.kl0, 0.99), max: Math.max(...stats.kl0) }, slotB: { mean: mean(stats.kl1), p99: q(stats.kl1, 0.99), max: Math.max(...stats.kl1) } },
  valueAbsDiff: { mean: mean(stats.dv), max: Math.max(...stats.dv) },
  logitAbsDiff: { mean: mean(stats.dlogit), p99: q(stats.dlogit, 0.99), max: Math.max(...stats.dlogit) },
  selectMs: { p50: q(stats.ms, 0.5), p90: q(stats.ms, 0.9) },
  mismatches: stats.mismatches.slice(0, 20),
};
console.log(JSON.stringify(report, null, 1));
if (args.out) writeFileSync(args.out, JSON.stringify(report, null, 1));
