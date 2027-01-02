#!/usr/bin/env python3
"""Writes web/openvgc/model/compact.json: how to turn the practice bot's network into its compact (8-bit weight) form.

The browser builds the compact network from the files it already has (web/openvgc/compact.js), so nothing more is
downloaded. Needs: pip install onnx onnxruntime. Run again whenever the model files change.
"""
import base64, hashlib, json, struct, tempfile
from pathlib import Path
import numpy as np, onnx
from onnx import numpy_helper
from onnxruntime.quantization import QuantType, quantize_dynamic

here = Path(__file__).parent / 'web/openvgc/model'
out = {}
for name, graph in json.loads((here / 'manifest.json').read_text())['graphs'].items():
    full = b''.join((here / p).read_bytes() for p in graph['pieces'])
    with tempfile.TemporaryDirectory() as tmp:
        a, b = Path(tmp) / 'a.onnx', Path(tmp) / 'b.onnx'
        a.write_bytes(full); quantize_dynamic(a, b, weight_type=QuantType.QInt8, op_types_to_quantize=['MatMul', 'Gemm'])
        small = b.read_bytes()
    def tensors(model):
        g = model.graph
        for t in g.initializer: yield t.name, t
        for n in g.node:
            if n.op_type == 'Constant':
                for at in n.attribute:
                    if at.name == 'value': yield n.output[0], at.t
    big = {k: t for k, t in tensors(onnx.load_from_string(full)) if len(t.raw_data) > 2000}
    now = dict(tensors(onnx.load_from_string(small)))
    spans = []
    for k, t in now.items():
        if len(t.raw_data) < 500: continue
        at = small.find(t.raw_data); assert at >= 0
        src = full.find(t.raw_data)
        if src >= 0 and len(t.raw_data) > 2000: spans.append([at, 'c', src, len(t.raw_data)]); continue
        base = k[:-len('_quantized')] if k.endswith('_quantized') else None
        if base not in big: continue
        w = numpy_helper.to_array(big[base]); q = numpy_helper.to_array(t); scale = float(numpy_helper.to_array(now[base + '_scale']))
        cut = lambda x: np.clip(np.rint(x / np.float32(scale)), -128, 127).astype(np.int8)
        if w.shape == q.shape and np.array_equal(cut(w), q): spans.append([at, 'q', full.find(big[base].raw_data), q.size, scale])
        elif w.T.shape == q.shape and np.array_equal(cut(w.T), q): spans.append([at, 't', full.find(big[base].raw_data), q.size, scale, w.shape[1]])
        else: print('kept whole:', name, k, w.shape, q.shape)
    steps, rest, pos = [], b'', 0
    for at, *op in sorted(spans):
        if at < pos: continue
        if at > pos: steps.append(['l', at - pos]); rest += small[pos:at]
        steps.append(op); pos = at + op[2]
    steps.append(['l', len(small) - pos]); rest += small[pos:]
    out[name] = {'from': graph['sha256'], 'bytes': len(small), 'sha256': hashlib.sha256(small).hexdigest(), 'steps': steps, 'rest': base64.b64encode(rest).decode()}
    print(name, len(full), '->', len(small), 'recipe', len(rest), 'steps', len(steps))
(here / 'compact.json').write_text(json.dumps({'v': 1, 'graphs': out}, separators=(',', ':')) + '\n')
