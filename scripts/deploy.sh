#!/usr/bin/env bash
# Deploy the whole PegReflex loop to testnets:
#   Base Sepolia      RiskOracle + demo tokens + swap desk + ReflexVault
#   Reactive Lasna    ReflexReactive (subscribes to the oracle)
#   Unichain Sepolia  second ReflexVault (skipped with SKIP_UNICHAIN=1)
#
# Usage (Git Bash):  ./scripts/deploy.sh
# Needs: forge + cast on PATH, a filled .env, Base Sepolia ETH, Unichain
# Sepolia ETH (unless skipped) and lREACT on Lasna (see README "Funding").
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"
set -a; source "${ENV_FILE:-.env}"; set +a

OUT=${OUT:-deployments.env}
PK=$DEPLOYER_PRIVATE_KEY
ME=$(cast wallet address --private-key "$PK")
AGENT=$(cast wallet address --private-key "${AGENT_PRIVATE_KEY:-$PK}")
BASE_ID=84532
UNI_ID=1301

# Reactive policy: enter >= 70%, exit <= 30%, quorum 1, 10 min freshness, 30 s cooldown
ENTER_BPS=${ENTER_BPS:-7000}
EXIT_BPS=${EXIT_BPS:-3000}
QUORUM=${QUORUM:-1}
WINDOW_S=${WINDOW_S:-600}
COOLDOWN_S=${COOLDOWN_S:-30}

create() { # rpc contract [constructor args...] -> prints the deployed address
  local rpc=$1 c=$2; shift 2
  local args=(--broadcast --rpc-url "$rpc" --private-key "$PK" --value "${VALUE:-0}" "$c")
  if (($#)); then args+=(--constructor-args "$@"); fi
  local out addr
  for attempt in 1 2 3 4 5; do
    if out=$(cd contracts && forge create "${args[@]}" 2>&1); then break; fi
    if [[ "$out" == *"nonce too low"* && $attempt -lt 5 ]]; then sleep $((attempt * 2)); continue; fi
    echo "$out" >&2; exit 1
  done
  addr=$(echo "$out" | grep -oE 'Deployed to: 0x[0-9a-fA-F]{40}' | awk '{print $3}')
  [[ -n "$addr" ]] || { echo "could not deploy $c:" >&2; echo "$out" >&2; exit 1; }
  echo "$(cast chain-id --rpc-url "$rpc") $addr $c" >> "$VERIFY_LIST"
  echo "$addr"
}
send() { # retries "nonce too low" from load-balanced public RPCs whose nodes lag a block
  local out
  for attempt in 1 2 3 4 5; do
    if out=$(cast send --rpc-url "$1" --private-key "$PK" "${@:2}" 2>&1); then return 0; fi
    if [[ "$out" == *"nonce too low"* || "$out" == *"replacement transaction underpriced"* ]]; then sleep $((attempt * 2)); continue; fi
    echo "$out" >&2; return 1
  done
  echo "$out" >&2; return 1
}

VERIFY_LIST=$(mktemp)
echo "deployer $ME, agent $AGENT"
if [[ "${ONLY_UNICHAIN:-0}" != "1" ]]; then : > "$OUT"; fi
save() { echo "$1=$2" | tee -a "$OUT"; }

deploy_dest() { # rpc label -> sets RISK SAFE DESK
  local rpc=$1
  RISK=$(create "$rpc" src/mocks/MockToken.sol:MockToken "Reflex USD" rUSD)
  SAFE=$(create "$rpc" src/mocks/MockToken.sol:MockToken "Safe USD" sUSD)
  DESK=$(create "$rpc" src/mocks/MockSwap.sol:MockSwap)
  send "$rpc" "$DESK" "setRate(address,address,uint256)" "$RISK" "$SAFE" 99000000   # 0.99 while still near peg
  send "$rpc" "$DESK" "setRate(address,address,uint256)" "$SAFE" "$RISK" 100000000
  send "$rpc" "$SAFE" "mint(address,uint256)" "$DESK" 1000000000000000000000000
  send "$rpc" "$RISK" "mint(address,uint256)" "$DESK" 1000000000000000000000000
}

if [[ "${ONLY_UNICHAIN:-0}" == "1" ]]; then
  # Add a Unichain vault to an existing deployment: reuse the live reactive contract.
  REACTIVE=${REFLEX_REACTIVE:?REFLEX_REACTIVE missing in .env}
  : "${WATCHED_ASSET:?WATCHED_ASSET missing in .env}"
  echo "== Using live ReflexReactive $REACTIVE, watched asset $WATCHED_ASSET"
else
  echo "== Base Sepolia: tokens, swap desk, oracle"
  deploy_dest "$BASE_SEPOLIA_RPC"
  save BASE_RISK_TOKEN "$RISK"; save BASE_SAFE_TOKEN "$SAFE"; save BASE_SWAP "$DESK"
  WATCHED_ASSET=$RISK
  save WATCHED_ASSET "$WATCHED_ASSET"
  ORACLE=$(create "$BASE_SEPOLIA_RPC" src/RiskOracle.sol:RiskOracle "$AGENT")
  save RISK_ORACLE "$ORACLE"

  echo "== Reactive Lasna: ReflexReactive"
  REACTIVE=$(VALUE=${REACTIVE_FUNDING:-0.5ether} create "$REACTIVE_RPC" src/ReflexReactive.sol:ReflexReactive \
    $BASE_ID "$ORACLE" "$ENTER_BPS" "$EXIT_BPS" "$QUORUM" "$WINDOW_S" "$COOLDOWN_S")
  save REFLEX_REACTIVE "$REACTIVE"

  echo "== Base Sepolia: vault"
  BVAULT=$(VALUE=${VAULT_FUNDING:-0.005ether} create "$BASE_SEPOLIA_RPC" src/ReflexVault.sol:ReflexVault \
    "$BASE_CALLBACK_PROXY" "$REACTIVE" "$WATCHED_ASSET" "$RISK" "$SAFE" "$DESK" true)
  save BASE_VAULT "$BVAULT"
  send "$BASE_SEPOLIA_RPC" "$RISK" "faucet()"
  send "$BASE_SEPOLIA_RPC" "$RISK" "approve(address,uint256)" "$BVAULT" 10000000000000000000000
  send "$BASE_SEPOLIA_RPC" "$BVAULT" "deposit(uint256)" 10000000000000000000000
  send "$REACTIVE_RPC" "$REACTIVE" "addDestination(uint256,address)" $BASE_ID "$BVAULT"
fi

if [[ "${SKIP_UNICHAIN:-0}" != "1" ]]; then
  echo "== Unichain Sepolia: tokens, swap desk, vault"
  deploy_dest "$UNICHAIN_SEPOLIA_RPC"
  save UNI_RISK_TOKEN "$RISK"; save UNI_SAFE_TOKEN "$SAFE"; save UNI_SWAP "$DESK"
  UVAULT=$(VALUE=${VAULT_FUNDING:-0.005ether} create "$UNICHAIN_SEPOLIA_RPC" src/ReflexVault.sol:ReflexVault \
    "$UNICHAIN_CALLBACK_PROXY" "$REACTIVE" "$WATCHED_ASSET" "$RISK" "$SAFE" "$DESK" true)
  save UNICHAIN_VAULT "$UVAULT"
  send "$UNICHAIN_SEPOLIA_RPC" "$RISK" "faucet()"
  send "$UNICHAIN_SEPOLIA_RPC" "$RISK" "approve(address,uint256)" "$UVAULT" 10000000000000000000000
  send "$UNICHAIN_SEPOLIA_RPC" "$UVAULT" "deposit(uint256)" 10000000000000000000000
  send "$REACTIVE_RPC" "$REACTIVE" "addDestination(uint256,address)" $UNI_ID "$UVAULT"
fi

# Publish source on Sourcify so judges can read the code on the explorers (non-fatal).
if [[ "${VERIFY:-1}" == "1" ]]; then
  echo "== Verifying sources on Sourcify"
  while read -r cid addr c; do
    if (cd contracts && forge verify-contract --verifier sourcify --chain-id "$cid" "$addr" "$c" >/dev/null 2>&1); then
      echo "  verified ${c##*:} $addr (chain $cid)"
    else
      echo "  could not verify ${c##*:} $addr (chain $cid); retry: cd contracts && forge verify-contract --verifier sourcify --chain-id $cid $addr $c"
    fi
  done < "$VERIFY_LIST"
fi

# Copy every address into the env file so the agent and watcher pick them up.
ENV_TARGET=${ENV_FILE:-.env}
while IFS='=' read -r k v; do
  [[ -z "$k" ]] && continue
  if grep -q "^$k=" "$ENV_TARGET"; then sed -i "s|^$k=.*|$k=$v|" "$ENV_TARGET"; else echo "$k=$v" >> "$ENV_TARGET"; fi
done < "$OUT"

echo
echo "Done. Addresses saved to $OUT and $ENV_TARGET."
echo "Next: cd agent && python -m pegreflex.watch   (terminal 1)"
echo "      cd agent && python -m pegreflex.agent --source sim --scenario recovery   (terminal 2)"
