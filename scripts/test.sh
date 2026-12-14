#!/usr/bin/env bash
# Build the SBF program and run the Rust test suite (run inside WSL/Linux).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"

# Keep build artifacts on the Linux filesystem; /mnt/c builds are slow.
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/target-long-tail-seeker-vault}"

cd "$ROOT"
cargo test-sbf "$@"
