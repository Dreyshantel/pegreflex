# PegReflex

**A neural network watches a stablecoin's peg. A Reactive contract on Omni decides when to act, and protects vaults on two chains within seconds.**

Reactive Omni Buildathon · track **Reactive Meets AI**

When a stablecoin or tokenized RWA starts slipping off its peg, the first minutes decide how much a holder loses. Protecting yourself today means watching charts, or running a bot that holds hot keys on every chain. PegReflex splits that job into parts that each do one thing:

| Part | Runs on | Job |
|---|---|---|
| **Depeg model**: MLP 8→16→8→1, numpy | off-chain agent | Reads the last 30 prices, outputs the probability the peg breaks within the next 8 samples |
| [`RiskOracle`](contracts/src/RiskOracle.sol) | Base Sepolia | Records every score with `modelId` = SHA-256 of the weights that produced it |
| [`ReflexReactive`](contracts/src/ReflexReactive.sol) | Reactive Omni (Lasna) | Turns noisy scores into a decision: quorum, hysteresis, freshness, cooldown. Fans the decision out to every chain |
| [`ReflexVault`](contracts/src/ReflexVault.sol) | Base Sepolia **and** Unichain Sepolia | Callback contract. On `PROTECTED` it swaps the at-risk stable into a safe asset; on `NORMAL` it re-enters |

The agent holds no vault keys and never decides to protect anything; it only reports what the model sees. The decision and the cross-chain execution belong to the Reactive contract.

```
  price feed ─► MLP (agent) ─ postSignal ─► RiskOracle                    Base Sepolia
                                               │  RiskSignal(asset, reporter, modelId, score, price, ts)
                                               ▼
                                         ReflexReactive                   Reactive Lasna (~1 s blocks)
                               quorum · hysteresis · freshness · cooldown
                                      │  requestCallbackV_1_0 × N
                         ┌────────────┴────────────┐
                         ▼                         ▼
              ReflexVault.onRiskState    ReflexVault.onRiskState
                    Base Sepolia              Unichain Sepolia
                  rUSD ─swap─► sUSD         rUSD ─swap─► sUSD
                  emits Protected(…, latency)
```

## Why the Reactive contract does the real work

Producing a score is the easy part. Acting on scores safely is harder, and that logic lives on-chain in `ReflexReactive`:

- **Quorum across models.** Several reporters (different models or operators) can post for one asset. Only *fresh* readings count, and `quorum` of them must be elevated before anything moves, so one faulty model cannot trigger protection by itself.
- **Hysteresis.** Enter at ≥ 70 %, release only at ≤ 30 %. A score hovering at 50 % never flips vaults back and forth.
- **Timers in timestamps.** Cooldown and freshness use the origin event's timestamp. Base Sepolia makes 200 ms blocks, so block counts would be meaningless.
- **Out-of-order safety.** A late, older reading never overwrites a newer one.
- **One event, every chain.** A single reactive transaction requests a callback to each registered vault on each destination chain.

With Omni's ~1 s blocks and instant finality, the time from the model's observation to the protective swap is a few seconds. Each vault records that gap on-chain in `Protected.latency`.

## The model

- **Features** ([`features.py`](agent/pegreflex/features.py)), computed from the last 30 samples: current, mean and max deviation from peg; short slope; acceleration; volatility; drawdown; share of time below 0.995.
- **Label:** will the price trade below 0.985 within the next 8 samples? The network learns to warn *before* the break.
- **Data** ([`simulate.py`](agent/pegreflex/simulate.py)): synthetic paths in regimes modelled on real episodes: calm peg, a liquidity wobble that snaps back, sharp crash (USDC Mar-2023, UST May-2022), slow bleed, crash-and-recover, a slow slide that then breaks, and a slow slide that recovers.
- **Training** ([`train.py`](agent/pegreflex/train.py)): plain numpy, Adam, class-balanced binary cross-entropy, L2 regularisation. No ML framework needed.
- **Validation:** AUC **0.969**; at the 70 % threshold, precision **0.98** and recall **0.88**. These figures are stored in [`agent/models/depeg_mlp_v1.json`](agent/models/depeg_mlp_v1.json) under `meta`.

How it behaves on the demo scenarios (`--dry-run`):

| Scenario | What the model says |
|---|---|
| calm | ~9 %, stays flat |
| wobble (sharp 0.5 % dip that recovers) | peaks at ~68 %: just below the 70 % threshold, so no action is taken |
| depeg (slow slide, then a run on the peg) | rises to 60–70 % while the price is still at 0.994–0.996, then 100 % at the break |
| recovery | 100 % during the crash, back below 30 % as the peg returns |

Telling an early slide apart from a dip that will recover is genuinely ambiguous, and the model treats the two similarly. That ambiguity is why the decision sits in the Reactive contract, with quorum and hysteresis, rather than in any single score.

## Repository

```
contracts/
  src/RiskOracle.sol          origin: where scores land
  src/ReflexReactive.sol      Reactive Omni: policy + fan-out
  src/ReflexVault.sol         destination: callback contract, guard vault
  src/mocks/                  demo tokens (rUSD, sUSD) and a fixed-rate swap desk
  test/PegReflex.t.sol        19 tests, including the full simulated loop
agent/
  pegreflex/agent.py          price → model → postSignal
  pegreflex/watch.py          follows one loop across all three chains, prints explorer links
  pegreflex/train.py          trains the MLP
  models/depeg_mlp_v1.json    trained weights + validation metrics
scripts/
  preflight.sh                checks tools, keys, networks and balances; sends nothing
  get-lreact.sh               Base Sepolia ETH → lREACT via Reactive's faucet
  deploy.sh                   deploys everything and writes the addresses into .env
  local_relay.py              emulates Reactive Network between three local anvil chains
```

## Run it

**Prerequisites:** [Foundry](https://book.getfoundry.sh/), Python 3.10+, Git Bash on Windows.

```bash
git clone --recursive <this repo> && cd pegreflex
pip install -r agent/requirements.txt
cp .env.example .env        # add a TESTNET-ONLY private key
```

### 1. Offline

```bash
cd contracts && forge test -vv
cd ../agent
python -m pegreflex.train                                          # optional: retrain
python -m pegreflex.agent --source sim --scenario depeg --dry-run  # see the model react
```

### 2. Fund one wallet

| Chain | Needed | Where |
|---|---|---|
| Base Sepolia | ~0.03 ETH (0.015 is swapped for lREACT; deploying costs under 0.001 at current gas) | any Base Sepolia faucet |
| Unichain Sepolia | ~0.01 ETH | any Unichain Sepolia faucet, or set `SKIP_UNICHAIN=1` |
| Reactive Lasna | ~1 lREACT | `./scripts/get-lreact.sh 0.015` (sends 0.015 Base Sepolia ETH, returns 1.5 lREACT) |

No Base Sepolia faucet available? Mine Ethereum Sepolia ETH on the [PoW faucet](https://sepolia-faucet.pk910.de/) (no sign-in, ≥ 0.05 SepETH), then:

```bash
./scripts/fund-from-sepolia.sh lreact 0.012   # 1.2 lREACT on Lasna
./scripts/fund-from-sepolia.sh bridge 0.03    # Base Sepolia ETH via Base's official bridge
```

```bash
./scripts/preflight.sh      # every line should say ok
```

### 3. Deploy

```bash
./scripts/deploy.sh
```

This deploys the oracle, demo tokens and swap desk on Base Sepolia, the reactive contract on Lasna, and a vault on each destination chain. It registers both vaults with the reactive contract and writes every address into `.env`. The reactive contract is funded with lREACT at deploy, and each vault with a little ETH for its callbacks. To top up later:

```bash
cast send $SYSTEM_CONTRACT "depositTo(address)" $REFLEX_REACTIVE --value 1ether --rpc-url $REACTIVE_RPC --private-key $DEPLOYER_PRIVATE_KEY
cast send $BASE_CALLBACK_PROXY "depositTo(address)" $BASE_VAULT --value 0.01ether --rpc-url $BASE_SEPOLIA_RPC --private-key $DEPLOYER_PRIVATE_KEY
```

### 4. Watch the loop

```bash
cd agent && python -m pegreflex.watch                                 # terminal 1: every hop, with tx links
cd agent && python -m pegreflex.agent --source sim --scenario recovery # terminal 2: depeg, then recovery
```

`--source live --coin usd-coin` scores the real USDC price from CoinGecko instead; it should stay calm.

### Rehearse without testnet funds

Run three local anvil chains (`--chain-id 84532`, `5318007`, `1301`). Place the test `MockSystem` at `0x8888…8888` on the Lasna one, deploy with `ENV_FILE=local.env ./scripts/deploy.sh`, then start `python scripts/local_relay.py deployments.env`. The relay plays the role of Reactive Network: it delivers origin logs to `react()` and executes the callbacks the contract requests.

## Deployments

_Filled in after the testnet deploy._

| Contract | Chain | Address |
|---|---|---|
| RiskOracle | Base Sepolia (84532) | |
| ReflexReactive | Reactive Lasna (5318007) | |
| ReflexVault | Base Sepolia (84532) | |
| ReflexVault | Unichain Sepolia (1301) | |

### One full loop, origin event to callback

| Step | Chain | Tx |
|---|---|---|
| Model posts 100 % depeg risk (`RiskSignal`) | Base Sepolia | |
| Reactive decides `NORMAL → PROTECTED` (`RiskStateChanged`) | Lasna | |
| Vault rotates into safe asset (`Protected`) | Base Sepolia | |
| Vault rotates into safe asset (`Protected`) | Unichain Sepolia | |
| Model posts recovery; Reactive decides `PROTECTED → NORMAL` | Base Sepolia → Lasna | |
| Vaults re-enter (`Reentered`) | Base Sepolia, Unichain Sepolia | |

## Limitations

- The model is trained on simulated paths. Next steps are training on historical tick data from real depegs, and backtesting.
- The swap desk is a fixed-rate mock. A production vault would route through a real DEX with a slippage bound.
- Each vault has one owner, which keeps the accounting trivial. A pooled vault with shares is the natural next step.
- The agent is a trusted reporter. Quorum across independent reporters limits the damage one bad reporter can do; recomputing the network on-chain from the posted features would remove that trust.

## License

MIT
