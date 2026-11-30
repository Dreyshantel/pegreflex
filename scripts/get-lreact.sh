#!/usr/bin/env bash
# Swap Base Sepolia ETH for Lasna lREACT through Reactive's faucet contract.
# Rate: 1 ETH -> 100 lREACT. Max 5 ETH per transaction (anything above is lost).
#   ./scripts/get-lreact.sh 0.03      # 0.03 Base Sepolia ETH -> 3 lREACT
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"
set -a; source .env; set +a

AMOUNT=${1:?usage: ./scripts/get-lreact.sh <base-sepolia-eth-amount>}
python -c "import sys; a=float('$AMOUNT'); sys.exit(0 if 0 < a <= 5 else 1)" || { echo "amount must be > 0 and <= 5"; exit 1; }
ME=$(cast wallet address --private-key "$DEPLOYER_PRIVATE_KEY")

before=$(cast balance --ether --rpc-url "$REACTIVE_RPC" "$ME")
echo "Sending $AMOUNT Base Sepolia ETH from $ME to the faucet ($LASNA_FAUCET_BASE)..."
cast send --rpc-url "$BASE_SEPOLIA_RPC" --private-key "$DEPLOYER_PRIVATE_KEY" \
  "$LASNA_FAUCET_BASE" "request(address)" "$ME" --value "${AMOUNT}ether" | grep -E "transactionHash|status"

echo "Waiting for lREACT on Lasna (was $before)..."
for _ in $(seq 1 60); do
  now=$(cast balance --ether --rpc-url "$REACTIVE_RPC" "$ME")
  if [[ "$now" != "$before" ]]; then echo "Lasna balance: $now lREACT"; exit 0; fi
  sleep 5
done
echo "Not arrived after 5 minutes; check https://lasna.reactscan.net/address/$ME"
