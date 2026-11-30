# PegReflex

**AI models watch a stablecoin's peg. A Reactive contract on Omni asks them for an opinion when the market moves, grades every call they make, trusts them by their track record, and protects vaults on two chains within seconds.**

Reactive Omni Buildathon · track **Reactive Meets AI** · [live dashboard](https://dreyshantel.github.io/pegreflex/)

When a stablecoin or tokenized RWA starts slipping off its peg, the first minutes decide how much a holder loses. Protecting yourself today means watching charts, or running a bot that holds hot keys on every chain. PegReflex hands the watching to AI models and the deciding to a Reactive contract, and lets the Reactive contract keep the AI honest.

## How the AI and the Reactive contract work together

The track brief asks for a model that *decides* what a reactive contract does next, *interprets* the events it picks up, or is *triggered* by them. PegReflex does all three, and adds a fourth: the Reactive contract grades the AI.

| | What happens | Where |
|---|---|---|
| **1. Reactive triggers the AI** | `ReflexReactive` subscribes to the on-chain price feed. When the price moves 0.3 % within 10 s, or sits 1 % off peg, it sends a callback to the `AssessmentDesk`: *"assess this now."* The agents answer within a second or two. | Lasna → Base Sepolia |
| **2. The AI interprets on-chain events** | Each agent rebuilds its 30-sample price window from the feed's `AnswerUpdated` events (the same events the Reactive contract sees), runs its model, and posts a score to the `RiskOracle`, with the hash of the exact weights that produced it. | Base Sepolia |
| **3. The AI decides, weighted by trust** | `ReflexReactive` tallies fresh scores, **weighted by each model's on-chain reputation**. With enough trusted weight at or above 80 % it switches to PROTECTED, and one reactive transaction calls back vaults on Base Sepolia **and** Unichain Sepolia, which swap out of the at-risk stablecoin. | Lasna → Base + Unichain |
| **4. Reactive grades the AI** | Every alarm (≥ 80 %) and every all-clear (≤ 30 %) is a prediction: *will the price trade below 0.985 within 20 s?* The contract checks each one against the prices that follow: a hit raises reputation, a false alarm or a miss lowers it. Below the reputation floor, a model's vote counts for nothing. | Lasna |

The demo runs two models side by side: the **neural network** and a **naive threshold model** that panics at any 0.5 % deviation. On the first liquidity wobble the naive model's false alarm still moves money, because it starts out trusted. The contract grades the call and its reputation drops. On the second wobble, the same alarm is **discounted on-chain and nothing moves**. When the real depeg comes, the trusted neural net triggers protection on both chains, and on recovery its all-clear releases the vaults even though the naive model is still panicking.

```
                 ┌──────────────── 1. "assess this now" (callback) ───────────────┐
                 │                                                                 ▼
  PriceFeed ─AnswerUpdated─► ReflexReactive (Lasna) ◄──RiskSignal── RiskOracle ◄── AI agents
  Base Sepolia               · grades every call (4)                Base Sepolia   MLP + naive (2)
                             · reputation-weighted vote (3)
                             · hysteresis, cooldown, freshness
                                      │ one reactive tx, N callbacks
                         ┌────────────┴────────────┐
                         ▼                         ▼
                 ReflexVault (Base)       ReflexVault (Unichain)
                 rUSD ─swap─► sUSD        rUSD ─swap─► sUSD
```

## Why the Reactive contract does the real work

Producing a score is the easy part. In PegReflex everything that requires trust happens in `ReflexReactive`, on-chain and in public:

- **When to ask.** It watches the price itself and requests assessments on sharp moves, instead of waiting for an off-chain bot to notice.
- **Whom to believe.** Reputation is earned and lost against market outcomes, using the contract's own price stream. No operator decides which model counts.
- **Fair grading.** One grade per alarm episode (a repeated alarm is the same call). Alarms raised after the peg has already broken earn nothing. An all-clear the model revises before the break is not counted as a miss.
- **When to act.** Reputation-weighted quorum, hysteresis (alarm ≥ 80 %, all-clear ≤ 30 %), a freshness window and a cooldown, all in origin timestamps (Base Sepolia makes 200 ms blocks).
- **Never stuck.** Discredited models can never trigger protection. If no trusted model is left, the vaults are released only when every fresh reading is calm.
- **Where to act.** One decision, one reactive transaction, callbacks to every registered vault on every chain.

With Omni's ~1 s blocks the whole loop, from price move to AI assessment to decision to protected funds on two chains, takes a few seconds. Each vault records its own reaction latency on-chain.

## The models

**MLP (neural network)**, 8 → 16 → 8 → 1, trained from scratch in numpy ([`model.py`](agent/pegreflex/model.py), [`train.py`](agent/pegreflex/train.py)).
- Features from the last 30 prices ([`features.py`](agent/pegreflex/features.py)): current, mean and max deviation from peg, short slope, acceleration, volatility, drawdown, time below 0.995.
- Label: will the price trade below 0.985 within the next 8 samples? It is trained to warn *before* the break.
- Data ([`simulate.py`](agent/pegreflex/simulate.py)): synthetic paths in regimes modelled on real episodes: calm peg, liquidity wobble that snaps back, sharp crash (USDC Mar-2023, UST May-2022), slow bleed, crash-and-recover, slow slide that breaks, slow slide that recovers.
- Validation: AUC **0.969**; at 70 %, precision **0.98** and recall **0.88** (stored in [`depeg_mlp_v1.json`](agent/models/depeg_mlp_v1.json)).
- `modelId = sha256(weights file)` is posted with every score.

**Naive threshold** ([`baseline.py`](agent/pegreflex/baseline.py)): `score = clip((|1 − p| · 100 − 0.15) / 0.35, 0, 1)`. It is quick on a real depeg and wrong on every wobble, which is exactly what the reputation system should catch.

On the demo market both models see the same on-chain prices. Ranges come from 200 simulated runs with random block-inclusion delays and agent timing; the MLP never reached 80 % on a wobble and always alarmed on the crash:

| Moment | MLP | Naive | Reactive contract |
|---|---|---|---|
| Wobble 1 (0.6 % dip) | 64–72 % (uncertain) | **100 %** | trusts naive (rep 70) → protects → grades it **false alarm** → rep 49 |
| Wobble 2 | 64–72 % | **100 %** | naive below floor → **AlarmDiscounted**, nothing moves |
| Slow slide to 0.993 | 56–70 % | 100 % | naive discounted; its call is later graded a **hit**, partial recovery of trust |
| Run on the peg | **100 %** | 100 % | trusted MLP → **protects both chains** |
| Recovery at 0.987 | **calm** | still 100 % | releases on the MLP's all-clear; the naive alarm does not block it |

## Repository

```
contracts/src/
  ReflexReactive.sol    Reactive Omni: triggers, grading, reputation-weighted decisions, fan-out
  RiskOracle.sol        origin: model scores land here
  PriceFeed.sol         Chainlink-compatible feed (AnswerUpdated, latestRoundData)
  AssessmentDesk.sol    callback contract: Reactive's requests to the AI
  ReflexVault.sol       callback contract: protect / re-enter
  mocks/                demo tokens (rUSD, sUSD), fixed-rate swap desk
contracts/test/         27 Foundry tests: grading, discounting, triggers, fan-out, gas bound
agent/pegreflex/
  agent.py              reads the feed, answers Reactive's requests, posts scores (--model mlp|naive)
  market.py             market simulator that drives the PriceFeed
  watch.py              follows every hop across the three chains, with explorer links
  model.py, train.py    the MLP;  baseline.py  the naive model
docs/index.html         live dashboard (GitHub Pages), reads the chains from the browser
scripts/                deploy, preflight, status, funding (faucets / PoW + official bridges), local relay
```

## Run it

**Prerequisites:** [Foundry](https://book.getfoundry.sh/), Python 3.10+, Git Bash on Windows.

```bash
git clone --recursive https://github.com/Dreyshantel/pegreflex && cd pegreflex
pip install -r agent/requirements.txt
cp .env.example .env     # TESTNET-ONLY keys: deployer, AGENT (mlp), AGENT2 (naive)
```

### 1. Offline

```bash
cd contracts && forge test -vv
cd ../agent && python -m pegreflex.agent --source sim --scenario depeg --dry-run
```

### 2. Fund the deployer

About **0.03 Base Sepolia ETH**, **0.01 Unichain Sepolia ETH** and **3–4 lREACT**. Every price update is a reactive transaction, so v2 uses more lREACT than a score-only design: roughly 1–1.5 lREACT per full demo run.

- From faucets: Base/Unichain Sepolia faucets, then `./scripts/get-lreact.sh 0.03` (Base Sepolia ETH → lREACT).
- With no faucet access: mine Ethereum Sepolia ETH on the [PoW faucet](https://sepolia-faucet.pk910.de/) (no sign-in), then
  `./scripts/fund-from-sepolia.sh lreact 0.04`, `… bridge 0.03` (Base) and `… bridge-unichain 0.012` (Unichain), all via official contracts.

```bash
./scripts/preflight.sh
```

### 3. Deploy

```bash
REACTIVE_FUNDING=3ether ./scripts/deploy.sh   # deploys, verifies on Sourcify, wires everything, writes .env
python scripts/dashboard_config.py            # points the dashboard at the new deployment
./scripts/status.sh                           # funding, debts, reputations, vaults
```

### 4. Run the story

Four terminals, all from `agent/`:

```bash
python -m pegreflex.watch                                                       # every hop, with tx links
python -m pegreflex.agent --model mlp   --heartbeat 30                          # the neural net
python -m pegreflex.agent --model naive --heartbeat 30 --key-env AGENT2_PRIVATE_KEY   # the naive model
python -m pegreflex.market --scenario demo                                      # ~4.5 min of market
```

Open the dashboard (`docs/index.html` via any static server, or the GitHub Pages link) to watch prices, reputations, vaults and the event stream live.

### Rehearse without testnet funds

Run three anvil chains (`--chain-id 84532`, `5318007`, `1301`), place the test `MockSystem` at `0x8888…8888` on the Lasna one, deploy with `ENV_FILE=local.env ./scripts/deploy.sh`, and run `python scripts/local_relay.py local.env` to play Reactive Network's role between them.

## Deployments

_v2 deployment: addresses and the recorded loop are filled in below after the testnet run._

## Limitations

- The MLP is trained on simulated paths modelled on real depegs, not on historical tick data yet; the market in the demo is simulated too (the feed is Chainlink-compatible, so a real feed drops in).
- Reputation uses a single outcome definition (break below 0.985 within 20 s). Calibration-based scoring (e.g. Brier) and per-regime reputations are natural extensions.
- The swap desk is a fixed-rate mock. A production vault would route through a real DEX with a slippage bound. Each vault has one owner.
- Reporters are allow-listed in the oracle; reputation limits the damage a bad one can do, but does not replace the allow-list.

## License

MIT
