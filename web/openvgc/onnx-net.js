// The openVGCengine policy's two ONNX graphs behind the `net` interface policy-glue.js uses. Works with onnxruntime-web
// (browser, WASM backend) and onnxruntime-node (tests and the parity harness): pass the runtime module as `ort`.

export const D_STATE = ['ctx', 'move_h', 'tgt_h', 'bench_h'];

export async function createNet(ort, { encode, slot1, preview = null, options = {} }) {
  const opts = { graphOptimizationLevel: 'all', ...options };
  const [encSession, s1Session, previewSession] = await Promise.all([
    ort.InferenceSession.create(encode, opts),
    ort.InferenceSession.create(slot1, opts),
    preview ? ort.InferenceSession.create(preview, opts) : null,
  ]);
  const t = (type, data, dims) => new ort.Tensor(type, data, dims);
  return {
    sessions: { encode: encSession, slot1: s1Session, preview: previewSession },
    async encode(obs) {
      const r = await encSession.run({
        field: t('float32', Float32Array.from(obs.field), [1, 46]),
        mon_ids: t('int32', Int32Array.from(obs.monIds), [1, 12, 10]),
        mon_features: t('float32', Float32Array.from(obs.monFeatures), [1, 12, 56]),
        history: t('int32', Int32Array.from(obs.history), [1, 16, 5]),
        bring: t('int64', BigInt64Array.from(obs.bring.map((x) => BigInt(x))), [1, 4]),
      });
      return {
        logits0: Array.from(r.logits0.data),
        gimmick0: Array.from(r.gimmick0.data),
        value: Number(r.value.data[0]),
        flipOwn: Number(r.flip_own.data[0]) !== 0,
        flipFoe: Number(r.flip_foe.data[0]) !== 0,
        state: Object.fromEntries(D_STATE.map((k) => [k, r[k]])),
      };
    },
    async slot1(state, a0, mega0) {
      const r = await s1Session.run({
        ...state,
        a0: t('int64', BigInt64Array.from([BigInt(a0)]), [1]),
        mega0: t('int64', BigInt64Array.from([BigInt(mega0 ? 1 : 0)]), [1]),
      });
      return { logits1: Array.from(r.logits1.data), gimmick1: Array.from(r.gimmick1.data) };
    },
  };
}
