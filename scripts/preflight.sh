#!/usr/bin/env bash
# Check everything the testnet deploy needs, without sending any transaction.
#   ./scripts/preflight.sh
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"

ok=0
pass() { printf '  \033[32mok\033[0m   %s\n' "$1"; }
fail() { printf '  \033[31mFAIL\033[0m %s\n' "$1"; ok=1; }
warn() { printf '  \033[33mwarn\033[0m %s\n' "$1"; }

echo "Tools"
command -v forge >/dev/null && pass "forge $(forge --version | head -1 | awk '{print $3}')" || fail "forge not found (add ~/.foundry/bin to PATH)"
command -v cast >/dev/null && pass "cast" || fail "cast not found"
python -c "import numpy, web3, dotenv, requests" 2>/dev/null && pass "python deps" || fail "python deps missing: pip install -r agent/requirements.txt"
[[ -f contracts/lib/reactive-lib-omni/src/base/AbstractReactive.sol ]] && pass "reactive-lib-omni" || fail "run: git submodule update --init"

echo "Config"
ENV_FILE=${ENV_FILE:-.env}
[[ -f "$ENV_FILE" ]] || { fail "$ENV_FILE missing: cp .env.example .env"; exit 1; }
set -a; source "$ENV_FILE"; set +a
[[ -n "${DEPLOYER_PRIVATE_KEY:-}" ]] || { fail "DEPLOYER_PRIVATE_KEY is empty"; exit 1; }
ME=$(cast wallet address --private-key "$DEPLOYER_PRIVATE_KEY" 2>/dev/null) || { fail "DEPLOYER_PRIVATE_KEY is not a valid key"; exit 1; }
AG=$(cast wallet address --private-key "${AGENT_PRIVATE_KEY:-$DEPLOYER_PRIVATE_KEY}" 2>/dev/null) || { fail "AGENT_PRIVATE_KEY is not a valid key"; exit 1; }
[[ "$ME" != "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" ]] || fail "that is the public anvil key; use your own testnet wallet"
pass "deployer $ME"
pass "agent    $AG"

echo "Networks"
check_chain() { # label rpc expected_id
  local id; id=$(timeout 30 cast chain-id --rpc-url "$2" 2>/dev/null)
  [[ "$id" == "$3" ]] && pass "$1 reachable (chain $id)" || fail "$1: $2 returned chain '${id:-none}', expected $3"
}
check_chain "Reactive Lasna  " "$REACTIVE_RPC" 5318007
check_chain "Base Sepolia    " "$BASE_SEPOLIA_RPC" 84532
[[ "${SKIP_UNICHAIN:-0}" == 1 ]] || check_chain "Unichain Sepolia" "$UNICHAIN_SEPOLIA_RPC" 1301

has_code() { [[ $(timeout 30 cast codesize --rpc-url "$2" "$3" 2>/dev/null || echo 0) -gt 0 ]] && pass "$1" || fail "$1: no code at $3"; }
has_code "Lasna system contract" "$REACTIVE_RPC" "$SYSTEM_CONTRACT"
has_code "Base callback proxy" "$BASE_SEPOLIA_RPC" "$BASE_CALLBACK_PROXY"
[[ "${SKIP_UNICHAIN:-0}" == 1 ]] || has_code "Unichain callback proxy" "$UNICHAIN_SEPOLIA_RPC" "$UNICHAIN_CALLBACK_PROXY"

echo "Balances (need -> have)"
bal() { timeout 30 cast balance --ether --rpc-url "$1" "$2" 2>/dev/null || echo 0; }
need() { # label rpc addr min unit
  local b; b=$(bal "$2" "$3")
  if python -c "import sys; sys.exit(0 if float('$b') >= $4 else 1)"; then pass "$1 $4 $5 -> $b"; else fail "$1 $4 $5 -> $b"; fi
}
need "Lasna    deployer" "$REACTIVE_RPC" "$ME" 0.8 lREACT
need "Base     deployer" "$BASE_SEPOLIA_RPC" "$ME" 0.008 ETH
[[ "${SKIP_UNICHAIN:-0}" == 1 ]] || need "Unichain deployer" "$UNICHAIN_SEPOLIA_RPC" "$ME" 0.008 ETH
if [[ "$AG" != "$ME" ]]; then need "Base     agent   " "$BASE_SEPOLIA_RPC" "$AG" 0.002 ETH; fi

echo "Build"
(cd contracts && forge test >/dev/null 2>&1) && pass "forge test" || fail "forge test failed (cd contracts && forge test)"

echo
if [[ $ok == 0 ]]; then echo "All good: run ./scripts/deploy.sh"; else
  echo "Fix the FAIL lines above. Low on lREACT? ./scripts/get-lreact.sh 0.015   (0.015 Base ETH -> 1.5 lREACT)"; fi
exit $ok
