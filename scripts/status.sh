#!/usr/bin/env bash
# One screen of truth about a deployment: funding, debts, policy state, vaults.
#   ./scripts/status.sh
# Any debt to the system contract or a callback proxy stops execution, so
# check this before recording the demo.
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"
set -a; source "${ENV_FILE:-.env}"; set +a

STATE=(NORMAL PROTECTED)
MODE=(ACTIVE PROTECTED)
call() { cast call --rpc-url "$1" "${@:2}" 2>/dev/null | awk '{print $1}'; }
eth() { cast from-wei "${1:-0}" 2>/dev/null || echo "?"; }
flag() { [[ "${1:-0}" == "0" ]] && echo "none" || echo "$(eth "$1")  <-- UNPAID: top up (see README)"; }

echo "Reactive Lasna  ReflexReactive $REFLEX_REACTIVE"
echo "  balance       $(cast balance --ether --rpc-url "$REACTIVE_RPC" "$REFLEX_REACTIVE") lREACT"
echo "  debt          $(flag "$(call "$REACTIVE_RPC" "$SYSTEM_CONTRACT" "debt(address)(uint256)" "$REFLEX_REACTIVE")")"
st=$(call "$REACTIVE_RPC" "$REFLEX_REACTIVE" "state()(uint8)")
echo "  state         ${STATE[${st:-0}]}  (transitions $(call "$REACTIVE_RPC" "$REFLEX_REACTIVE" "transitions()(uint32)"), AI assessments requested $(call "$REACTIVE_RPC" "$REFLEX_REACTIVE" "assessments()(uint32)"))"
echo "  policy        $(cast call --rpc-url "$REACTIVE_RPC" "$REFLEX_REACTIVE" "policy()(uint16,uint16,uint32,uint16,uint32,uint32)" | awk '{print $1}' | tr '\n' ' ')  (enter exit quorumWeight minRep window cooldown)"
echo "  destinations  $(cast call --rpc-url "$REACTIVE_RPC" "$REFLEX_REACTIVE" "destinations()((uint256,address)[])")"
echo "  desk          $(cast call --rpc-url "$REACTIVE_RPC" "$REFLEX_REACTIVE" "assessmentDesk()(uint256,address)" | tr '\n' ' ')"
for r in $(cast call --rpc-url "$REACTIVE_RPC" "$REFLEX_REACTIVE" "reporters()(address[])" | tr -d '[],'); do
  rep=$(cast call --rpc-url "$REACTIVE_RPC" "$REFLEX_REACTIVE" "reputation(address)(uint16,uint32,uint32,uint32,uint32)" "$r" | awk '{print $1}' | tr '\n' ' ')
  read -r rv hits fa miss calm <<< "$rep"
  echo "  model $r  reputation ${rv}  hits ${hits}  false alarms ${fa}  misses ${miss}"
done

vault() { # label rpc vault proxy
  [[ -n "$3" ]] || return 0
  echo "$1  ReflexVault $3"
  echo "  mode          ${MODE[$(call "$2" "$3" "mode()(uint8)")]}"
  echo "  balances      $(cast call --rpc-url "$2" "$3" "balances()(uint256,uint256)" | awk '{print $1}' | xargs -n1 cast from-wei | paste -sd' ' | awk '{printf "rUSD %s  sUSD %s", $1, $2}')"
  echo "  protections   $(call "$2" "$3" "protections()(uint32)")   last latency $(call "$2" "$3" "lastLatency()(uint256)") s"
  echo "  ETH balance   $(cast balance --ether --rpc-url "$2" "$3")"
  echo "  callback debt $(flag "$(call "$2" "$4" "debt(address)(uint256)" "$3")")"
}
vault "Base Sepolia    " "$BASE_SEPOLIA_RPC" "${BASE_VAULT:-}" "$BASE_CALLBACK_PROXY"
vault "Unichain Sepolia" "$UNICHAIN_SEPOLIA_RPC" "${UNICHAIN_VAULT:-}" "$UNICHAIN_CALLBACK_PROXY"
