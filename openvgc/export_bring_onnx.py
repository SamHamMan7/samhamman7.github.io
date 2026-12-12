r"""Export openVGCengine 0.3.1's bring-value model (the team-preview picker its practice bot uses) to ONNX for the browser.

openVGCengine is by HibikiDev, MIT licence (code and weights): https://github.com/HibikiDev/openVGCengine

The bridge plays brings by these values (suite/pins.json bring.tools.practice = "value", temperature 0.25):
Agent._bring_by_value -> bring_value.value_draw over the 90 (lead pair, back pair) outcomes. The graph is
BringValueNet.forward(sheet_ids, roles): sheet_ids (B, 12, MON_IDS) int32, roles (B, 12) int64 -> value (B,). The
browser calls it once with B = 90 (all_options); the draw and its temperature stay in web/openvgc/preview.js.

  <python with torch+onnx> openvgc/export_bring_onnx.py --src C:\...\.tools\openvgc\src \
      --engine C:\...\.tools\openvgc\engine-patched --out C:\...\artifacts\openvgc-onnx [--check]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

ap = argparse.ArgumentParser()
ap.add_argument("--src", required=True)
ap.add_argument("--engine", required=True)
ap.add_argument("--checkpoint", default="")
ap.add_argument("--out", required=True)
ap.add_argument("--opset", type=int, default=17)
ap.add_argument("--check", action="store_true", help="compare onnxruntime against torch on random sheets")
ARGS = ap.parse_args()
sys.path.append(str(Path(ARGS.engine).resolve()))
sys.path.insert(0, str(Path(ARGS.src, "trainer").resolve()))

import numpy as np  # noqa: E402
import torch  # noqa: E402
import vgc_engine as ve  # noqa: E402
from vgc_trainer.bring_value import OUTCOME_SEQ, load_bring_value, roles_of  # noqa: E402

torch.backends.mha.set_fastpath_enabled(False)


def main():
    ck_path = Path(ARGS.checkpoint) if ARGS.checkpoint else Path(ARGS.src) / "models" / "ckpt_75000.pt"
    ck = torch.load(ck_path, map_location="cpu", weights_only=False)
    net = load_bring_value(ck, torch.device("cpu"))
    if net is None:
        raise SystemExit("this checkpoint has no bring values")
    net = net.float().eval()
    out = Path(ARGS.out)
    out.mkdir(parents=True, exist_ok=True)
    b = len(OUTCOME_SEQ)
    ids = torch.zeros(b, 12, ve.MON_IDS, dtype=torch.int32)
    roles = roles_of(torch.from_numpy(OUTCOME_SEQ), None)
    path = out / "openvgc-bring-value.onnx"
    with torch.no_grad():
        torch.onnx.export(net, (ids, roles), str(path), dynamo=False, opset_version=ARGS.opset, input_names=["sheet_ids", "roles"],
                          output_names=["value"], dynamic_axes={"sheet_ids": {0: "batch"}, "roles": {0: "batch"}, "value": {0: "batch"}})
    info = {"file": path.name, "bytes": path.stat().st_size, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "params": sum(p.numel() for p in net.parameters()), "outcomes": b, "checkpoint": ck_path.name}
    if ARGS.check:
        import onnxruntime as ort
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 1
        sess = ort.InferenceSession(str(path), sess_options=opts)
        rng = np.random.default_rng(0)
        worst = 0.0
        for _ in range(8):
            x = np.zeros((1, 12, ve.MON_IDS), np.int32)
            x[0, :, 0] = rng.integers(1, ve.SPECIES_VOCAB, 12)
            x[0, :, 1] = rng.integers(0, ve.ITEM_VOCAB, 12)
            x[0, :, 2] = rng.integers(0, ve.ABILITY_VOCAB, 12)
            x[0, :, 3:7] = rng.integers(0, ve.MOVE_VOCAB, (12, 4))
            x[0, :, 7:9] = rng.integers(0, ve.TYPE_VOCAB, (12, 2))
            xs = np.repeat(x, b, 0)
            with torch.no_grad():
                ref = net(torch.from_numpy(xs), roles).numpy()
            got = sess.run(None, {"sheet_ids": xs, "roles": roles.numpy()})[0]
            worst = max(worst, float(np.abs(ref - got).max()))
        info["max_abs_diff"] = worst
    print(json.dumps(info))


if __name__ == "__main__":
    main()
