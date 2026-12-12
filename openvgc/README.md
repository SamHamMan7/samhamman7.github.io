# Champions M-D practice

The opponent uses the [openVGCengine 0.3.1 release](https://github.com/HibikiDev/openVGCengine/releases/tag/v0.3.1) policy `ckpt_75000.pt` and its 90-option bring model. The practice worker consumes the p2 stream only. OTS preview waits for both sheets. CTS does not see the other side's hidden sets. Team preview, turns, Mega choices and replacements all use the exported models. Only a legal Showdown command is accepted. The worker reports an inference error if the model cannot be loaded.

The ladder adds search. The local practice policy runs without search, while puzzles and reviews use the existing counterfactual search. Neither surface gives live assistance on external games. Singles are independent.

## Practice comparison

On a fixed local panel of Reg M-D teams, this build won 191 of 256 closed-sheet games and 188 of 256 open-sheet games against the previous browser opponent. Each version piloted both teams in each pairing. Both results passed the paired randomization test with a two-sided threshold of 0.005 per format. These results measure the change in browser practice difficulty. They do not predict a ladder rating.

## Reproduction

The code and weights are MIT licensed by HibikiDev. See `web/openvgc/LICENSE`, `THIRD_PARTY_NOTICES.txt`, `THIRD_PARTY_RUST.txt` and `ORT-LICENSE.txt` in that directory. The model manifest includes the original checkpoint SHA-256 and the hashes of the three ONNX files. The game download includes the compiled assets. The source ZIP excludes the weights, compiled runtime and WASM.

1. Use an openVGCengine checkout at `8775ca8aeea3bb442d49e82951b78596f8fd937c`, the accompanying Python engine, PyTorch, ONNX and the official 0.3.1 checkpoint. Run `openvgc/export_onnx.py` and `openvgc/export_bring_onnx.py` with `--src CHECKOUT --engine ENGINE_PACKAGE_PARENT --checkpoint PATH_TO_CKPT_75000 --out OUT`. The bring exporter accepts `--check`.
2. Run `node openvgc/package.mjs OUT`. Copy `ort.wasm.min.mjs`, `ort-wasm-simd-threaded.wasm` and `ort-wasm-simd-threaded.mjs` from onnxruntime-web 1.29.0 dist into `web/openvgc/ort/`. The packer checks the pinned checkpoint and splits the graphs for the offline cache.
3. To rebuild the observation engine, use a separate checkout with `openvgc-champions-dec2026.patch` applied and run `openvgc/build-engine-wasm.sh CHECKOUT`. The Showdown battle simulator remains authoritative.
4. Build the worker from the source ZIP root with `PRACTICE_CHAMPIONS_SIM_DIST` pointing to the built Showdown dist at `3d2b7c4d040a68d4c7790ba594699fa02ccbf070` and run `node scripts/build-champions-browser.mjs OUT`. In the site repository the readable worker override lives in `bot-updates/practice/`. Review the resulting bundle and update its checksum in `bot-updates/current.json` together.
5. Verify the built site with `node verify-offline.mjs` and `node --test tests/*.test.mjs`. Optional numerical parity uses recorded owner-side inputs with `parity_reference.py` and `parity.mjs`. To compare the WASM engine with Python, run `node openvgc/engine-parity.mjs --python PYTHON --engine ENGINE_PACKAGE_PARENT --src CHECKOUT --botRepo DIRECTORY_WITH_PKMN_SIM`. The deployed model contains no account credentials or replay archive.
