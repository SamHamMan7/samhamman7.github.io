// openVGCengine 0.3.0 (HibikiDev, MIT licence) action selection, ported from its Python Agent._select
// (trainer/vgc_trainer/showdown/agent.py) and the mask helpers it uses (model.py, canonical.py).
//
// The two ONNX graphs (openvgc/export_onnx.py) do the network: `encode` takes the engine-frame observation, applies the
// canonical flips inside the graph, and returns slot-A logits + Mega logits for all 21 actions, the value, the flips and
// the state slot B needs; `slot1` takes that state and slot A's canonical action + Mega bit. Everything else (masks,
// gimmick codes, canonical relabelling of masks and actions, closer/temperature/min-p sampling, the perish check)
// is here, line for line with the Python.
//
// `net` is { encode(obs) -> Promise<{logits0, gimmick0, value, flipOwn, flipFoe, state}>,
//            slot1(state, a0, mega0) -> Promise<{logits1, gimmick1}> } (see ./onnx-net.js).

export const SLOT_ACTIONS = 21;
export const SWITCH_BASE = 16;
export const PASS_ACTION = 20;
export const TARGET_FOE_A = 0;
export const TARGET_FOE_B = 1;
export const TARGET_ALLY = 2;
export const TARGET_SELF = 3;
export const CLOSER_MIN_TURN = 4;
export const GIMMICK_FREE = 1;
export const GIMMICK_FORCED = 2;
export const MON_TOKENS = 12;
export const MON_FEATURES = 56;

// Features and dex ids the perish check reads (agent.py).
const M_IN_BATTLE = 1, M_ACTIVE_A = 2, M_ACTIVE_B = 3, M_FAINTED = 4, M_HP = 5, M_PERISH = 30;
export const SHADOW_TAG = 164; // vgc_engine.lookup("ability", "Shadow Tag")
export const SHED_SHELL = 140; // vgc_engine.lookup("item", "Shed Shell")
const GHOST = 9;

// canonical._FOE_PERM: swap the two foe targets of each move.
export const FOE_PERM = Array.from({ length: 64 }, (_, i) => {
  if (i >= 16) return i;
  const t = i % 4;
  return t === TARGET_FOE_A ? i + 1 : t === TARGET_FOE_B ? i - 1 : i;
});

export function bitsOf(mask) {
  const out = new Array(SLOT_ACTIONS);
  for (let i = 0; i < SLOT_ACTIONS; i++) out[i] = Math.floor(Number(mask) / 2 ** i) % 2 === 1;
  return out;
}

/** model.gimmick_codes for a [2] bool Mega vector; a [2][21] code array passes through. */
export function gimmickCodes(mega) {
  if (Array.isArray(mega[0])) return mega.map((row) => row.slice());
  return mega.map((m) => Array.from({ length: SLOT_ACTIONS }, (_, a) => (m && a < SWITCH_BASE ? 4 + GIMMICK_FREE : 0)));
}

/** canonical.relabel_masks for one position's [2][21] array. */
export function relabelMasks(m, own, foe) {
  let out = own ? [m[1].slice(), m[0].slice()] : [m[0].slice(), m[1].slice()];
  if (foe) out = out.map((row) => row.map((_, i) => row[FOE_PERM[i]]));
  return out;
}

const isSwitch = (a) => a >= SWITCH_BASE && a < PASS_ACTION;
const forced = (c) => (c & 3) === GIMMICK_FORCED;

export function slotAMask(bits0, codes) {
  return bits0.map((b, i) => b || forced(codes[0][i]));
}

export function narrowSlotB(bits1, a0, minSwitches) {
  const a0Switch = isSwitch(a0);
  const mask1 = bits1.map((b, i) => b && !(a0Switch && i === a0));
  const need = minSwitches - (a0Switch ? 1 : 0);
  const force = need >= 1 && mask1.some((b, i) => b && isSwitch(i));
  return force ? mask1.map((b, i) => b && isSwitch(i)) : mask1;
}

/** model.slot_b_mask: [mask, same] (same: slot A already took the one gimmick both slots share). */
export function slotBMask(bits1, codes, a0, mega0, minSwitches) {
  const k0 = codes[0][a0] >> 2;
  const k1 = Math.max(...codes[1].map((c) => c >> 2));
  const same = !!mega0 && k0 === k1 && k0 > 0;
  const widened = bits1.map((b, i) => b || (forced(codes[1][i]) && !same));
  return [narrowSlotB(widened, a0, minSwitches), same];
}

export function gimmickAt(codes, slot, a, same = false) {
  const c = codes[slot][a] & 3;
  return { ok: c === GIMMICK_FREE && !same, forced: c === GIMMICK_FORCED && !same };
}

export function maskedSoftmax(logits, mask) {
  let max = -Infinity;
  for (let i = 0; i < logits.length; i++) if (mask[i] && logits[i] > max) max = logits[i];
  const p = new Array(logits.length).fill(0);
  if (max === -Infinity) return p;
  let sum = 0;
  for (let i = 0; i < logits.length; i++) if (mask[i]) sum += p[i] = Math.exp(logits[i] - max);
  for (let i = 0; i < logits.length; i++) p[i] /= sum;
  return p;
}

const sigmoid = (x) => 1 / (1 + Math.exp(-x));

/** agent.canonical_targets: a target slot that is empty gives its probability to the other foe. */
export function canonicalTargets(p, mask, foeEmpty) {
  const q = p.slice();
  for (const t of [TARGET_FOE_A, TARGET_FOE_B]) {
    if (foeEmpty[t] && !foeEmpty[1 - t]) {
      for (let m = 0; m < 4; m++) {
        const a = m * 4 + t, b = m * 4 + (1 - t);
        if (mask[b] && q[a] > 0) {
          q[b] += q[a];
          q[a] = 0;
        }
      }
    }
  }
  return q;
}

function argmax(p) {
  let best = 0;
  for (let i = 1; i < p.length; i++) if (p[i] > p[best]) best = i;
  return best;
}

/** agent.Agent._pick */
export function pick(p, { closer, damaging, temperature, minP, rng }) {
  let best = argmax(p);
  if (closer) {
    const risky = (a) => isSwitch(a) || (a < SWITCH_BASE && a % 4 === TARGET_ALLY && damaging[Math.floor(a / 4)]);
    if (risky(best) && p[best] <= 0.5) {
      const safe = p.map((x, a) => x > 0 && !risky(a));
      if (safe.some(Boolean)) best = argmax(p.map((x, a) => (safe[a] ? x : -1)));
    }
    return best;
  }
  if (temperature === 0) return best;
  let q = p.map((x) => (x < minP ? 0 : x));
  q[best] = p[best];
  if (temperature !== 1) q = q.map((x) => x ** (1 / temperature));
  const total = q.reduce((s, x) => s + x, 0);
  let r = rng() * total;
  for (let a = 0; a < q.length; a++) {
    if (q[a] <= 0) continue;
    r -= q[a];
    if (r < 0) return a;
  }
  return best;
}

/** canonical.relabel_actions, back to the engine frame: [[a, mega], [a, mega]]. */
export function actionsToEngine(actions, own, foe) {
  const out = own ? [actions[1], actions[0]] : [actions[0], actions[1]];
  return out.map(([a, m]) => {
    const t = a % 4;
    const swap = foe && a < SWITCH_BASE && (t === TARGET_FOE_A || t === TARGET_FOE_B);
    return [swap ? a - t + (TARGET_FOE_A + TARGET_FOE_B - t) : a, m];
  });
}

/** agent.perish_doomed: own actives that Perish Song takes and that cannot leave (foe Shadow Tag active). */
export function perishDoomed(monIds, feats) {
  const id = (r, c) => monIds[r * 10 + c];
  const f = (r, c) => feats[r * MON_FEATURES + c];
  let foeTag = false;
  for (let r = 6; r < 12; r++) {
    if (id(r, 2) === SHADOW_TAG && f(r, M_FAINTED) < 0.5 && f(r, M_IN_BATTLE) > 0.5 && (f(r, M_ACTIVE_A) > 0.5 || f(r, M_ACTIVE_B) > 0.5)) foeTag = true;
  }
  const out = [];
  for (let r = 0; r < 6; r++) {
    const active = f(r, M_ACTIVE_A) > 0.5 || f(r, M_ACTIVE_B) > 0.5;
    const free = id(r, 7) === GHOST || id(r, 8) === GHOST || id(r, 2) === SHADOW_TAG || id(r, 1) === SHED_SHELL;
    out.push(active && f(r, M_PERISH) > 0.01 && !free && foeTag);
  }
  return out;
}

/**
 * agent.Agent._select. obs = {field, monIds, monFeatures, history, bring} (flat typed arrays, engine frame);
 * masks = [slot A bitmask, slot B bitmask]; mega = [bool, bool] or [2][21] gimmick codes; returns the engine-frame
 * actions [[a, mega], [a, mega]] and an explanation like Agent.last_explain.
 */
export async function selectActions(net, obs, masks, mega, minSwitches, ctx = {}, opts = {}) {
  const temperature = opts.temperature ?? 1;
  const minP = opts.minP ?? 0;
  const closerAt = opts.closer ?? null;
  const rng = opts.rng ?? Math.random;
  const enc = await net.encode(obs);
  const own = !!enc.flipOwn, foe = !!enc.flipFoe;
  const bits = relabelMasks(masks.map(bitsOf), own, foe);
  // Framed relabels the Mega input as given (a [2] vector: slots only; [2][21] codes: slots and foe targets).
  const codes = gimmickCodes(Array.isArray(mega[0]) ? relabelMasks(mega, own, foe) : own ? [mega[1], mega[0]] : [mega[0], mega[1]]);
  let v = enc.value;
  const doomed = perishDoomed(obs.monIds, obs.monFeatures);
  if (doomed.some(Boolean)) {
    const f = Float32Array.from(obs.monFeatures);
    doomed.forEach((d, r) => {
      if (d) {
        f[r * MON_FEATURES + M_HP] = 0;
        f[r * MON_FEATURES + M_FAINTED] = 1;
      }
    });
    v = (await net.encode({ ...obs, monFeatures: f }, { valueOnly: true })).value;
  }
  const closer = closerAt != null && v > closerAt && (ctx.turn ?? CLOSER_MIN_TURN) >= CLOSER_MIN_TURN;
  let foeEmpty = (ctx.foeEmpty ?? [false, false]).slice();
  let damaging = (ctx.damaging ?? [[true, true, true, true], [true, true, true, true]]).slice();
  if (foe) foeEmpty = foeEmpty.reverse();
  if (own) damaging = damaging.reverse();
  const habit = opts.habits ? relabelMasks(opts.habits.map((row) => row ?? new Array(SLOT_ACTIONS).fill(0)), own, foe) : null;
  const out = { value: v, win: Math.min(1, Math.max(0, (v + 1) / 2)), mode: closer ? 'closer' : 'sample', slots: [] };
  if (doomed.some(Boolean)) out.perishDoomed = doomed.filter(Boolean).length;
  const actions = [];
  let mask = slotAMask(bits[0], codes);
  let same = false;
  let logits = enc.logits0, gimmick = enc.gimmick0;
  for (const slot of [0, 1]) {
    if (slot === 1) {
      const [a0, m0] = actions[0];
      [mask, same] = slotBMask(bits[1], codes, a0, m0, minSwitches);
      const s1 = await net.slot1(enc.state, a0, m0 ? 1 : 0);
      logits = s1.logits1;
      gimmick = s1.gimmick1;
    }
    if (!mask.some(Boolean)) {
      actions.push([PASS_ACTION, false]);
      out.slots.push(null);
      continue;
    }
    let p = canonicalTargets(maskedSoftmax(logits, mask), mask, foeEmpty);
    // A weaker level (skill.js): now and then the slot does what a player of that rating would click instead.
    if (habit && rng() < opts.slips) {
      const q = habit[slot].map((x, i) => (mask[i] ? x : 0)), total = q.reduce((s, x) => s + x, 0);
      if (total > 0) p = q.map((x) => x / total);
    }
    const a = pick(p, { closer, damaging: damaging[slot], temperature, minP, rng });
    const g = gimmickAt(codes, slot, a, slot === 1 && same);
    const mp = sigmoid(gimmick[a]);
    const m = g.forced || (g.ok && (closer || temperature === 0 ? mp > 0.5 : rng() < mp));
    actions.push([a, m]);
    const entry = { chosen: a, p: p[a], top: p.map((x, i) => [i, x]).filter(([, x]) => x > 0).sort((x, y) => y[1] - x[1]).slice(0, 4) };
    if (g.ok) entry.megaP = mp;
    out.slots.push(entry);
  }
  const back = actionsToEngine(actions, own, foe);
  if (foe) for (const e of out.slots) if (e) { e.chosen = FOE_PERM[e.chosen]; e.top = e.top.map(([a, x]) => [FOE_PERM[a], x]); }
  if (own) out.slots.reverse();
  return { actions: back, explain: out, canonical: { actions, own, foe } };
}
