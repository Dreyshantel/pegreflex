#!/usr/bin/env bash
# Fund the deployer from Ethereum Sepolia ETH (e.g. mined on a PoW faucet),
# for when Base Sepolia faucets are not an option.
#
#   ./scripts/fund-from-sepolia.sh balance          # show balances on all chains
#   ./scripts/fund-from-sepolia.sh lreact 0.012     # Sepolia ETH -> lREACT on Lasna (1 ETH = 100 lREACT)
#   ./scripts/fund-from-sepolia.sh bridge 0.025     # Sepolia ETH -> Base Sepolia ETH (Base's official bridge)
#   ./scripts/fund-from-sepolia.sh bridge-unichain 0.012  # Sepolia ETH -> Unichain Sepolia ETH (Unichain's official bridge)
#
# Both use only official contracts: Reactive's faucet on Sepolia and Base's
# L1StandardBridge on Sepolia (listed in viem's baseSepolia chain definition).
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"
set -a; source "${ENV_FILE:-.env}"; set +a

ME=$(cast wallet address --private-key "$DEPLOYER_PRIVATE_KEY")
SEP=${SEPOLIA_RPC:-https://ethereum-sepolia-rpc.publicnode.com}
FAUCET=${LASNA_FAUCET_SEPOLIA:-0x9b9BB25f1A81078C544C829c5EB7822d747Cf434}
BRIDGE=${BASE_L1_BRIDGE_SEPOLIA:-0xfd0Bf71F60660E2f608ed56e1659C450eB113120}
UNI_BRIDGE=${UNICHAIN_L1_BRIDGE_SEPOLIA:-0xea58fcA6849d79EAd1f26608855c2D6407d54Ce2}

bal() { cast balance --ether --rpc-url "$1" "$ME" 2>/dev/null || echo "?"; }
show() {
  echo "wallet $ME"
  echo "  Ethereum Sepolia  $(bal "$SEP") ETH"
  echo "  Base Sepolia      $(bal "$BASE_SEPOLIA_RPC") ETH"
  echo "  Unichain Sepolia  $(bal "$UNICHAIN_SEPOLIA_RPC") ETH"
  echo "  Reactive Lasna    $(bal "$REACTIVE_RPC") lREACT"
}
check_amount() {
  python -c "import sys; a=float('$1'); sys.exit(0 if 0 < a <= 5 else 1)" || { echo "amount must be > 0 and <= 5"; exit 1; }
  python -c "import sys; sys.exit(0 if float('$(bal "$SEP")') > float('$1') else 1)" \
    || { echo "not enough Sepolia ETH for $1 plus gas"; show; exit 1; }
}
wait_for() { # rpc label before
  echo "waiting for funds on $2 (was $3)..."
  for _ in $(seq 1 90); do
    now=$(bal "$1")
    if [[ "$now" != "$3" ]]; then echo "$2 balance: $now"; return 0; fi
    sleep 10
  done
  echo "not arrived after 15 minutes; it can take longer, check again with: $0 balance"
}

case "${1:-balance}" in
  balance) show ;;
  lreact)
    check_amount "${2:?amount}"
    before=$(bal "$REACTIVE_RPC")
    cast send --rpc-url "$SEP" --private-key "$DEPLOYER_PRIVATE_KEY" "$FAUCET" "request(address)" "$ME" \
      --value "${2}ether" | grep -E "transactionHash|status"
    wait_for "$REACTIVE_RPC" "Lasna" "$before" ;;
  bridge)
    check_amount "${2:?amount}"
    before=$(bal "$BASE_SEPOLIA_RPC")
    # depositETH(minGasLimit, extraData): credits the same address on Base Sepolia
    cast send --rpc-url "$SEP" --private-key "$DEPLOYER_PRIVATE_KEY" "$BRIDGE" "depositETH(uint32,bytes)" 200000 0x \
      --value "${2}ether" | grep -E "transactionHash|status"
    wait_for "$BASE_SEPOLIA_RPC" "Base Sepolia" "$before" ;;
  bridge-unichain)
    check_amount "${2:?amount}"
    before=$(bal "$UNICHAIN_SEPOLIA_RPC")
    # Unichain's L1StandardBridge on Sepolia (viem unichainSepolia definition)
    cast send --rpc-url "$SEP" --private-key "$DEPLOYER_PRIVATE_KEY" "$UNI_BRIDGE" "depositETH(uint32,bytes)" 200000 0x \
      --value "${2}ether" | grep -E "^(transactionHash|status)"
    wait_for "$UNICHAIN_SEPOLIA_RPC" "Unichain Sepolia" "$before" ;;
  *) echo "usage: $0 balance | lreact <eth> | bridge <eth> | bridge-unichain <eth>"; exit 1 ;;
esac
