#!/usr/bin/env bash
set -euo pipefail

# Deterministic Soroban WASM Build & SHA-256 Checksum Manifest Generator
# Usage: ./scripts/build-reproducible.sh [--skip-optimize]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOROBAN_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SKIP_OPTIMIZE=false

for arg in "$@"; do
  case "$arg" in
    --skip-optimize)
      SKIP_OPTIMIZE=true
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      echo "Usage: $0 [--skip-optimize]" >&2
      exit 1
      ;;
  esac
done

cd "$SOROBAN_DIR"

export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-1700000000}"
CARGO_HOME_DIR="${CARGO_HOME:-$HOME/.cargo}"
export RUSTFLAGS="--remap-path-prefix=${SOROBAN_DIR}=/chesster-src --remap-path-prefix=${CARGO_HOME_DIR}=/cargo-home"

echo "Building Soroban escrow contract deterministically..."
echo "  SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH}"
echo "  RUSTFLAGS=${RUSTFLAGS}"

cargo build --target wasm32-unknown-unknown --release --locked

RELEASE_DIR="${SOROBAN_DIR}/target/wasm32-unknown-unknown/release"
RAW_WASM="${RELEASE_DIR}/escrow.wasm"

if [ ! -f "$RAW_WASM" ]; then
  echo "Error: Expected WASM binary not found at $RAW_WASM" >&2
  exit 1
fi

(
  cd "$RELEASE_DIR"
  sha256sum "escrow.wasm" > "escrow.wasm.sha256"
)
echo "Raw WASM SHA-256:"
cat "${RAW_WASM}.sha256"

if [ "$SKIP_OPTIMIZE" = false ]; then
  OPT_WASM="${RELEASE_DIR}/escrow.optimized.wasm"
  if command -v stellar >/dev/null 2>&1; then
    stellar contract optimize --wasm "$RAW_WASM" --wasm-out "$OPT_WASM"
  elif command -v soroban >/dev/null 2>&1; then
    soroban contract optimize --wasm "$RAW_WASM" --wasm-out "$OPT_WASM"
  else
    echo "Warning: neither 'stellar' nor 'soroban' CLI found; skipping WASM optimization." >&2
  fi

  if [ -f "$OPT_WASM" ]; then
    (
      cd "$RELEASE_DIR"
      sha256sum "escrow.optimized.wasm" > "escrow.optimized.wasm.sha256"
    )
    echo "Optimized WASM SHA-256:"
    cat "${OPT_WASM}.sha256"
  fi
fi
