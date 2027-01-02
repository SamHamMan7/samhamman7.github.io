// openVGCengine (HibikiDev, MIT licence: https://github.com/HibikiDev/openVGCengine) for the browser: team preview as its
// practice bot plays it (the bridge's default: brings drawn from the bring-value model at temperature 0.25).
// Ports trainer/vgc_trainer/preview.py (_outcome_table), bring_value.py (OUTCOME_SEQ, roles_of, value_draw, value_probs)
// and showdown/agent.py (Agent.choose_bring -> _bring_by_value, sheet tokens via ./sheets.js).
import { sheetTokens } from './sheets.js';

export const MY_LEAD = 1, MY_BACK = 2, MY_OUT = 3, THEIR_UNKNOWN = 4, THEIR_LEAD = 5, THEIR_BACK = 6, THEIR_OUT = 7;
export const VALUE_BRING_TEMP = 0.25;

/** preview._outcome_table + bring_value.OUTCOME_SEQ: the 90 (lead pair, back pair) outcomes; each one's sequence is the
 * last of its 4-permutations of range(6) in itertools order. */
function outcomeTable() {
  const ids = new Map(), seqOf = [];
  for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) for (let c = 0; c < 6; c++) for (let d = 0; d < 6; d++) {
    if (new Set([a, b, c, d]).size !== 4) continue;
    const k = `${Math.min(a, b)},${Math.max(a, b)}|${Math.min(c, d)},${Math.max(c, d)}`;
    if (!ids.has(k)) ids.set(k, ids.size);
    seqOf[ids.get(k)] = [a, b, c, d];
  }
  return seqOf;
}
export const OUTCOME_SEQ = outcomeTable();
export const N_OUTCOMES = OUTCOME_SEQ.length;

/** bring_value.roles_of(OUTCOME_SEQ, None): (90 x 12) roles, flat. */
export function outcomeRoles() {
  const roles = new BigInt64Array(N_OUTCOMES * 12);
  OUTCOME_SEQ.forEach((seq, o) => {
    for (let i = 0; i < 6; i++) roles[o * 12 + i] = BigInt(MY_OUT);
    for (let i = 6; i < 12; i++) roles[o * 12 + i] = BigInt(THEIR_UNKNOWN);
    roles[o * 12 + seq[0]] = roles[o * 12 + seq[1]] = BigInt(MY_LEAD);
    roles[o * 12 + seq[2]] = roles[o * 12 + seq[3]] = BigInt(MY_BACK);
  });
  return roles;
}

/** The bring-value graph (openvgc/export_bring_onnx.py) behind allOptions(x: Int32Array(12 * MON_IDS)) -> 90 values. */
export async function createBringNet(ort, model, options = {}) {
  const session = await ort.InferenceSession.create(model, { graphOptimizationLevel: 'all', ...options });
  const roles = outcomeRoles();
  return {
    session,
    async allOptions(x) {
      const per = x.length;
      const ids = new Int32Array(N_OUTCOMES * per);
      for (let o = 0; o < N_OUTCOMES; o++) ids.set(x, o * per);
      const r = await session.run({
        sheet_ids: new ort.Tensor('int32', ids, [N_OUTCOMES, 12, per / 12]),
        roles: new ort.Tensor('int64', roles, [N_OUTCOMES, 12]),
      });
      return Array.from(r.value.data, Number);
    },
    /** Several match-ups at once, each on a few of the 90 options only: rows [{x, picks}] -> values per row. */
    async someOptions(rows) {
      const per = rows[0].x.length, n = rows.reduce((s, r) => s + r.picks.length, 0), ids = new Int32Array(n * per), some = new BigInt64Array(n * 12); let k = 0;
      for (const { x, picks } of rows) for (const o of picks) { ids.set(x, k * per); some.set(roles.subarray(o * 12, o * 12 + 12), k * 12); k++; }
      const r = await session.run({ sheet_ids: new ort.Tensor('int32', ids, [n, 12, per / 12]), roles: new ort.Tensor('int64', some, [n, 12]) });
      let at = 0; return rows.map(({ picks }) => Array.from(r.value.data.subarray(at, at += picks.length), Number));
    },
  };
}

/** bring_value.outcome_mask */
export function outcomeMask(nMine = 6, forceLead = null, avoidLeads = null) {
  const key = (xs) => [...xs].map(Number).sort((p, q) => p - q).join(',');
  return OUTCOME_SEQ.map((s) => {
    let ok = s.every((v) => v < nMine);
    const lead = key(s.slice(0, 2));
    if (forceLead != null) ok = ok && lead === key(forceLead);
    if (avoidLeads && avoidLeads.length) ok = ok && !avoidLeads.some((v) => key(v) === lead);
    return ok;
  });
}

/** bring_value.value_probs (one row). */
export function valueProbs(logits, temp) {
  const n = logits.length;
  if (temp <= 0) {
    let best = 0;
    for (let i = 1; i < n; i++) if (logits[i] > logits[best]) best = i;
    return logits.map((_, i) => (i === best ? 1 : 0));
  }
  const mean = logits.reduce((s, x) => s + x, 0) / n;
  const sd = Math.max(Math.sqrt(logits.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)), 1e-6);
  const z = logits.map((x) => (x - mean) / sd / temp);
  const mx = Math.max(...z);
  const e = z.map((x) => Math.exp(x - mx));
  const tot = e.reduce((s, x) => s + x, 0);
  return e.map((x) => x / tot);
}

/** bring_value.value_draw for one team: [the drawn bring (lead order flipped at random), logits]. */
export function valueDraw(logits, temp, rng, allowed = null) {
  const ok = allowed && allowed.some(Boolean) ? allowed : logits.map(() => true);
  const scored = logits.map((x, i) => (ok[i] ? x : -Infinity));
  let o;
  if (temp <= 0) {
    o = 0;
    for (let i = 1; i < scored.length; i++) if (scored[i] > scored[o]) o = i;
  } else {
    const fin = scored.map((x) => Number.isFinite(x));
    const n = Math.max(1, fin.filter(Boolean).length);
    const mean = scored.reduce((s, x, i) => s + (fin[i] ? x : 0), 0) / n;
    const sd = Math.sqrt(scored.reduce((s, x, i) => s + (fin[i] ? (x - mean) ** 2 : 0), 0) / Math.max(1, n - 1));
    const z = scored.map((x) => (x - mean) / Math.max(sd, 1e-6) / temp);
    const mx = Math.max(...z);
    const p = z.map((x) => Math.exp(x - mx));
    const tot = p.reduce((s, x) => s + x, 0);
    let r = rng() * tot;
    o = p.length - 1;
    for (let i = 0; i < p.length; i++) {
      if (p[i] <= 0) continue;
      r -= p[i];
      if (r < 0) { o = i; break; }
    }
  }
  const seq = [...OUTCOME_SEQ[o]];
  if (rng() < 0.5) [seq[0], seq[1]] = [seq[1], seq[0]];
  return [seq, logits];
}

/**
 * Agent.choose_bring as the bridge plays it (value brings, temperature 0.25): the bring (4 sheet indices, leads first)
 * and the preview report (lead_p, top_p, top_pairs) Agent.last_preview carries.
 */
export async function chooseBring(ve, bringNet, mySheet, foeSheet, { fmt = null, closed = null, avoidLead = null, forceLead = null,
  avoidLeads = null, temp = VALUE_BRING_TEMP, rng = Math.random } = {}) {
  const n = mySheet.length;
  if (n !== 6 || !bringNet) {
    const idx = [...Array(n).keys()];
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
    return { bring: idx.slice(0, 4), preview: null };
  }
  closed = closed == null ? fmt != null : closed;
  const x = new Int32Array(12 * ve.MON_IDS);
  x.set(sheetTokens(ve, mySheet, fmt), 0);
  x.set(sheetTokens(ve, foeSheet, fmt, closed, closed), 6 * ve.MON_IDS);
  const avoid = [...(avoidLeads || []).map((v) => new Set(v)), ...(avoidLead ? [new Set(avoidLead)] : [])];
  const okForce = forceLead != null && new Set(forceLead).size === 2 && forceLead.every((v) => v >= 0 && v < 6);
  const avoidSet = avoid.filter((s) => s.size === 2 && [...s].every((v) => v >= 0 && v < 6)).map((s) => [...s]);
  const mask = outcomeMask(6, okForce ? forceLead : null, okForce ? null : avoidSet);
  const logits = await bringNet.allOptions(x);
  const [four] = valueDraw(logits, temp, rng, mask);
  const bring = four.map(Number);
  if (okForce) [bring[0], bring[1]] = [Number(forceLead[0]), Number(forceLead[1])];
  const p = valueProbs(logits, temp);
  const share = new Map();
  OUTCOME_SEQ.forEach((seq, o) => {
    const k = [seq[0], seq[1]].sort((u, v) => u - v).join(',');
    share.set(k, (share.get(k) ?? 0) + p[o]);
  });
  const top = [...share.keys()].sort((u, v) => share.get(v) - share.get(u)).slice(0, 3);
  const leadKey = [bring[0], bring[1]].sort((u, v) => u - v).join(',');
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const preview = {
    lead_p: r3(share.get(leadKey)), top_p: r3(share.get(top[0])), changed: !!(avoidSet.length || forceLead != null), by_human_head: false,
    picker: 'value', top_pairs: top.map((k) => [k.split(',').map(Number), r3(share.get(k))]), logits, x,
  };
  return { bring, preview };
}
