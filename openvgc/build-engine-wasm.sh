#!/usr/bin/env bash
# Build openVGCengine's engine + encoder (parity-patched) to WebAssembly for the site: web/openvgc/engine/.
#
#   openvgc/build-engine-wasm.sh <openVGCengine src checkout, with the Champions Dec 2026 patch applied> [build dir]
#
# Needs: a Rust toolchain with the wasm32-unknown-unknown target, and wasm-bindgen-cli 0.2.130 (the crate pins the
# same wasm-bindgen version). Builds offline (cargo --offline): the crates must already be in the cargo cache.
# The patch: scripts/openvgc/openvgc-champions-dec2026.patch in the bot repo (git apply in the openVGCengine checkout).
set -euo pipefail
SRC="$(cd "$1" && (pwd -W 2>/dev/null || pwd))"
HERE="$(cd "$(dirname "$0")" && pwd)"
SITE="$(cd "$HERE/.." && pwd)"
BUILD="${2:-$SRC/../wasm-build}"
TOOLCHAIN="${RUST_TOOLCHAIN:-stable}"
CARGO="${CARGO:-$HOME/.cargo/bin/cargo}"
BINDGEN="${WASM_BINDGEN:-$HOME/.cargo/bin/wasm-bindgen}"
mkdir -p "$BUILD/vgc-engine-wasm/src"
cp "$HERE/engine-wasm/src/"*.rs "$BUILD/vgc-engine-wasm/src/"
sed "s#OPENVGC_SRC#${SRC//\\//}#g" "$HERE/engine-wasm/Cargo.toml" > "$BUILD/vgc-engine-wasm/Cargo.toml"
cat > "$BUILD/Cargo.toml" <<'TOML'
[workspace]
resolver = "2"
members = ["vgc-engine-wasm"]

[profile.release]
opt-level = 3
lto = true
codegen-units = 1
panic = "abort"
TOML
BUILD_ID="openvgc-$(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || echo unknown)+champions-dec2026"
(cd "$BUILD" && VGC_ENGINE_BUILD="$BUILD_ID" "$CARGO" "+$TOOLCHAIN" build --offline --release --target wasm32-unknown-unknown -p vgc-engine-wasm)
mkdir -p "$SITE/web/openvgc/engine"
"$BINDGEN" --target web --no-typescript --out-dir "$SITE/web/openvgc/engine" --out-name vgc_engine \
  "$BUILD/target/wasm32-unknown-unknown/release/vgc_engine_wasm.wasm"
ls -l "$SITE/web/openvgc/engine"
