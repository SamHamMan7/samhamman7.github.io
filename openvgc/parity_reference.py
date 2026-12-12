"""PyTorch reference for the ONNX parity check (openvgc/parity.mjs).

Reads recorded ladder decisions' policy inputs (the bridge's --dump .npz files: our openVGC bots' vgc.bot positions,
replayed through scripts/openvgc/openvgc_bridge.py) and writes one JSON line per position with:
  - the inputs and request masks as recorded,
  - the action openVGCengine's own Agent._select plays greedily (temperature 0, no closer), in the engine frame,
  - the logits the two exported graphs must reproduce: slot-A logits and Mega logits, value, the canonical flips, and
    slot-B logits/Mega logits for the reference's own slot-A choice.

  <python with torch> openvgc/parity_reference.py --src ...\\.tools\\openvgc\\src --engine ...\\venv\\Lib\\site-packages \\
      --npz ...\\artifacts\\openvgc-bc\\harvest\\npz --n 600 --out ...\\artifacts\\openvgc-onnx\\parity-ref.jsonl
"""
from __future__ import annotations

import argparse
import json
import random
import sys
from pathlib import Path

ap = argparse.ArgumentParser()
ap.add_argument("--src", required=True)
ap.add_argument("--engine", required=True)
ap.add_argument("--npz", required=True)
ap.add_argument("--n", type=int, default=600)
ap.add_argument("--seed", type=int, default=1)
ap.add_argument("--checkpoint", default="")
ap.add_argument("--out", required=True)
ARGS = ap.parse_args()
sys.path.append(str(Path(ARGS.engine).resolve()))
sys.path.insert(0, str(Path(ARGS.src, "trainer").resolve()))

import numpy as np  # noqa: E402
import torch  # noqa: E402
import vgc_engine as ve  # noqa: E402
from vgc_trainer.showdown.agent import Agent  # noqa: E402
from vgc_trainer.canonical import Framed  # noqa: E402
from vgc_trainer.model import gimmick_codes, slot_a_mask, slot_b_mask  # noqa: E402

torch.backends.mha.set_fastpath_enabled(False)


def main():
    ck = ARGS.checkpoint or str(Path(ARGS.src) / "models" / "ckpt_75000.pt")
    agent = Agent(ck, "cpu", seed=0, temperature=0.0, min_p=0.0, closer=None)
    files = sorted(Path(ARGS.npz).glob("*.npz"))
    random.Random(ARGS.seed).shuffle(files)
    out = open(ARGS.out, "w", encoding="utf8")
    n = 0
    for f in files:
        if n >= ARGS.n:
            break
        d = np.load(f)
        obs = [d["field"], d["mon_ids"], d["mon_features"], d["history"]]
        masks, mega, min_sw = d["masks"][0], d["mega"][0], d["min_switches"]
        bits = torch.tensor([[[(int(masks[s]) >> i) & 1 == 1 for i in range(ve.SLOT_ACTIONS)] for s in (0, 1)]])
        if not bits.any():
            continue
        mega_t = torch.tensor([[bool(x) for x in mega]])
        ms = torch.tensor(min_sw)
        inputs = tuple(torch.from_numpy(a) for a in obs) + (torch.from_numpy(d["bring"]),)
        with torch.no_grad():
            actions = agent._select(inputs, bits, mega_t, ms, {})
            # The same pass, in the canonical frame, with the tensors the ONNX graphs output.
            fr = Framed(agent.policy, inputs, bits, gimmick_codes(mega_t))
            pol = fr.net
            st = pol.encode(*fr.inputs)
            l0, m0 = pol.slot_logits(st, 0)
            a = torch.arange(ve.SLOT_ACTIONS)
            g0 = torch.stack([pol.gimmick_logit(st, 0, x.view(1), m0)[0] for x in a])
            mask0 = slot_a_mask(fr.bits[:, 0], fr.codes)
            lp0 = l0[0].float().masked_fill(~mask0[0], float("-inf"))
            c_a0 = int(lp0.argmax()) if bool(mask0[0].any()) else ve.PASS_ACTION
            ok0 = (int(fr.codes[0, 0, c_a0]) & 3) == 1
            forced0 = (int(fr.codes[0, 0, c_a0]) & 3) == 2
            c_m0 = forced0 or (ok0 and float(torch.sigmoid(g0[c_a0])) > 0.5)
            cond = pol.condition(st, torch.tensor([c_a0]), torch.tensor([int(c_m0)]))
            l1, m1 = pol.slot_logits(st, 1, cond)
            g1 = torch.stack([pol.gimmick_logit(st, 1, x.view(1), m1)[0] for x in a])
            mask1, _ = slot_b_mask(fr.bits[:, 1], fr.codes, torch.tensor([c_a0]), torch.tensor([int(c_m0)]), ms)
        row = {"file": f.name, "field": obs[0][0].tolist(), "mon_ids": obs[1][0].tolist(), "mon_features": obs[2][0].tolist(),
               "history": obs[3][0].tolist(), "bring": d["bring"][0].tolist(), "masks": [int(x) for x in masks],
               "mega": [int(x) for x in mega], "min_switches": int(min_sw[0]),
               "torch": {"actions": [[int(x), bool(y)] for x, y in actions], "flip_own": bool(fr.own[0]), "flip_foe": bool(fr.foe[0]),
                         "value": float(st.value[0]), "logits0": l0[0].tolist(), "gimmick0": g0.tolist(),
                         "a0": c_a0, "mega0": bool(c_m0), "logits1": l1[0].tolist(), "gimmick1": g1.tolist(),
                         "mask0": mask0[0].tolist(), "mask1": mask1[0].tolist()}}
        out.write(json.dumps(row) + "\n")
        n += 1
    out.close()
    print(json.dumps({"positions": n, "out": ARGS.out}))


if __name__ == "__main__":
    main()
