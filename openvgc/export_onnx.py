"""Export openVGCengine 0.3.1's policy network to two ONNX graphs for the browser.

openVGCengine is by HibikiDev, MIT licence (code and weights): https://github.com/HibikiDev/openVGCengine

The policy is autoregressive over the two active slots, so it is split where the browser has to choose:

  openvgc-encode.onnx  engine-frame observation -> canonical frame (flips), slot-A logits and Mega logits for all
                       21 slot actions, value, and the state the slot-B head needs.
  openvgc-slot1.onnx   that state + slot A's (canonical) action and Mega bit -> slot-B logits and Mega logits.

Masks, the Mega/gimmick rules, the canonical relabelling of masks and actions, and sampling stay in JavaScript
(web/openvgc/policy-glue.js), exactly as openVGCengine's Agent._select does them in Python.

Needs a Python with torch and the `onnx` package (the TorchScript exporter serialises through it), the openVGCengine
source (trainer/) and a vgc_engine build (dex tables and vocabulary sizes). Example (run from the website checkout):

  <python with torch+onnx> openvgc/export_onnx.py --src C:\\...\\.tools\\openvgc\\src \\
      --engine C:\\...\\.tools\\openvgc\\venv\\Lib\\site-packages --out C:\\...\\artifacts\\openvgc-onnx

The site includes split ONNX graphs. See openvgc/README.md for the checkpoint and build steps.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path


def parse_args():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, help="openVGCengine source checkout (contains trainer/)")
    ap.add_argument("--engine", required=True, help="directory that holds the vgc_engine package")
    ap.add_argument("--checkpoint", default="", help="default: <src>/models/ckpt_75000.pt")
    ap.add_argument("--out", required=True)
    ap.add_argument("--opset", type=int, default=17)
    ap.add_argument("--fp16", action="store_true", help="also write fp16 copies (needs onnx; see docs)")
    return ap.parse_args()


ARGS = parse_args()
sys.path.append(str(Path(ARGS.engine).resolve()))  # after this Python's own torch/onnx
sys.path.insert(0, str(Path(ARGS.src, "trainer").resolve()))

import torch  # noqa: E402
from torch import nn  # noqa: E402
import vgc_engine as ve  # noqa: E402
from vgc_trainer.model import load_policy, _State  # noqa: E402
from vgc_trainer.canonical import bare, flips, relabel_obs, CanonicalPolicy  # noqa: E402

# The fused TransformerEncoderLayer fast path (aten::_transformer_encoder_layer_fwd) has no ONNX export.
torch.backends.mha.set_fastpath_enabled(False)

D_STATE = ("ctx", "move_h", "tgt_h", "bench_h")


def gimmick_all(net, move_h_s, misc_s):
    """gimmick_logit for every slot action at once: misc + gimmick_move(move_h[a//4] + act_emb(a)) for moves, misc for
    switches and pass (model.PolicyNet.gimmick_logit, vectorised over the 21 actions)."""
    a = torch.arange(ve.SLOT_ACTIONS)
    h = move_h_s[:, (a // 4).clamp(max=3)] + net.act_emb(a)[None]
    term = net.gimmick_move(h).squeeze(-1)
    term = torch.where((a < ve.SWITCH_BASE)[None], term, torch.zeros_like(term))
    return misc_s[:, None] + term


class Encode(nn.Module):
    def __init__(self, policy):
        super().__init__()
        self.canonical = isinstance(policy, CanonicalPolicy) and policy.on
        self.net = bare(policy)

    def forward(self, field, mon_ids, mon_features, history, bring):
        if self.canonical:
            own, foe = flips(mon_features)
            mon_features, history = relabel_obs(mon_features, history, own, foe)
        else:
            own = foe = torch.zeros(field.shape[0], dtype=torch.bool)
        st = self.net.encode(field, mon_ids, mon_features, history, bring)
        l0, misc0 = self.net.slot_logits(st, 0)
        g0 = gimmick_all(self.net, st.move_h[:, 0], misc0)
        return l0, g0, st.value, own.to(torch.int64), foe.to(torch.int64), st.ctx, st.move_h, st.tgt_h, st.bench_h


class Slot1(nn.Module):
    def __init__(self, policy):
        super().__init__()
        self.net = bare(policy)

    def forward(self, ctx, move_h, tgt_h, bench_h, a0, mega0):
        st = _State(ctx, move_h, tgt_h, bench_h, None, None, None, None, None)
        cond = self.net.condition(st, a0, mega0)
        l1, misc1 = self.net.slot_logits(st, 1, cond)
        return l1, gimmick_all(self.net, move_h[:, 1], misc1)


def main():
    src = Path(ARGS.src)
    ck_path = Path(ARGS.checkpoint) if ARGS.checkpoint else src / "models" / "ckpt_75000.pt"
    ck = torch.load(ck_path, map_location="cpu", weights_only=False)
    meta = ck.get("meta", {})
    if meta.get("obs_version") != ve.OBS_VERSION:
        raise SystemExit(f"checkpoint obs v{meta.get('obs_version')} != engine v{ve.OBS_VERSION}")
    policy = load_policy(ck, torch.device("cpu")).eval()
    out = Path(ARGS.out)
    out.mkdir(parents=True, exist_ok=True)
    b = 1
    example = (torch.zeros(b, ve.FIELD_FEATURES), torch.zeros(b, ve.MON_TOKENS, 10, dtype=torch.int32),
               torch.zeros(b, ve.MON_TOKENS, ve.MON_FEATURES), torch.zeros(b, ve.HISTORY_LEN, 5, dtype=torch.int32),
               torch.tensor([[0, 1, 2, 3]], dtype=torch.int64))
    enc = Encode(policy).eval()
    dyn = {0: "batch"}
    names_in = ["field", "mon_ids", "mon_features", "history", "bring"]
    names_out = ["logits0", "gimmick0", "value", "flip_own", "flip_foe", *D_STATE]
    with torch.no_grad():
        torch.onnx.export(enc, example, str(out / "openvgc-encode.onnx"), dynamo=False, opset_version=ARGS.opset,
                          input_names=names_in, output_names=names_out,
                          dynamic_axes={n: dyn for n in names_in + names_out})
        state = enc(*example)[5:]
        s1 = Slot1(policy).eval()
        a0 = torch.zeros(b, dtype=torch.int64)
        torch.onnx.export(s1, (*state, a0, a0), str(out / "openvgc-slot1.onnx"), dynamo=False, opset_version=ARGS.opset,
                          input_names=[*D_STATE, "a0", "mega0"], output_names=["logits1", "gimmick1"],
                          dynamic_axes={n: dyn for n in [*D_STATE, "a0", "mega0", "logits1", "gimmick1"]})
    files = {}
    for f in sorted(out.glob("openvgc-*.onnx")):
        files[f.name] = {"bytes": f.stat().st_size, "sha256": hashlib.sha256(f.read_bytes()).hexdigest()}
    manifest = {"model": "openVGCengine 0.3.1 policy (HibikiDev, MIT)", "checkpoint": ck_path.name,
                "checkpoint_sha256": hashlib.sha256(ck_path.read_bytes()).hexdigest(), "obs_version": ve.OBS_VERSION,
                "arch": {k: meta.get(k) for k in ("d", "layers", "heads", "model_version")}, "canonical": enc.canonical,
                "params": sum(p.numel() for p in bare(policy).parameters()), "opset": ARGS.opset, "files": files,
                "constants": {k: getattr(ve, k) for k in ("SLOT_ACTIONS", "SWITCH_BASE", "PASS_ACTION", "MON_TOKENS",
                                                          "ROSTER_SIZE", "HISTORY_LEN", "MON_FEATURES", "FIELD_FEATURES")}}
    (out / "openvgc-manifest.json").write_text(json.dumps(manifest, indent=1))
    print(json.dumps(manifest, indent=1))


if __name__ == "__main__":
    main()
