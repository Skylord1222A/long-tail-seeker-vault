#!/usr/bin/env bash
# Deploy the built program to devnet. Run inside WSL/Linux.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/target-long-tail-seeker-vault}"

cd "$ROOT"
solana config set --url devnet >/dev/null
solana program deploy \
  --url devnet \
  --keypair "$ROOT/keys/devnet-wallet.json" \
  --program-id "$ROOT/keys/program-keypair.json" \
  "$CARGO_TARGET_DIR/deploy/long_tail_seeker_vault.so"
