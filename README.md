# PegReflex

**AI models watch a stablecoin's peg. A Reactive contract on Omni asks them for an opinion when the market moves, grades every call they make, trusts them by their track record, and protects vaults on two chains within seconds.**

Reactive Omni Buildathon · track **Reactive Meets AI** · [live app](https://pegreflex.onrender.com)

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

## Structured AI assessments

Every inference produces a validated assessment (`agent/pegreflex/assessment.py`, schema `pegreflex.assessment/v1`):

```json
{
  "riskLevel": "CRITICAL", "riskScore": 9989,
  "reason": "Price is more than 0.5 % off peg; price fell more than 0.3 % in the last 5 samples.",
  "indicators": ["DEVIATION_ABOVE_0_5PCT", "FAST_DECLINE", "DRAWDOWN_ABOVE_0_5PCT"],
  "recommendedAction": "PROTECT",
  "model": {"name": "mlp", "version": "depeg_mlp_v1@d73748718459", "id": "0xd737…0520"},
  "input": {"priceE8": 98130981, "samples": 30, "features": {"dev_now": 1.869, "…": "…"}},
  "inferenceTimestamp": "2026-12-01T14:01:44.120+00:00", "inferenceMs": 0.33
}
```

Where every field comes from, so nothing is invented:

| Field | Source |
|---|---|
| `riskScore` | the model's raw output in bps, unchanged (MLP probability, or the naive rule) |
| `riskLevel` | fixed bands of the score: LOW < 30 %, MEDIUM < 60 %, HIGH < 80 %, **CRITICAL ≥ 80 %**, which is the Reactive contract's alarm threshold |
| `indicators` | deterministic thresholds on the same 8 features the model saw |
| `recommendedAction` | advisory only (NONE / WATCH / PROTECT). The Reactive contract decides on its own, by threshold and reputation |
| `model.id` | SHA-256 of the weights file, posted on-chain with every score |

The pipeline in `agent.py`:
- runs the model through a **provider interface** (`providers.py`: `mlp`, `naive`) with a **2 s timeout**;
- validates the raw output (finite, 0–10000 bps) and then the full assessment against the schema;
- **posts nothing if inference or validation fails**, so a broken model can't produce a LOW or a HIGH by accident;
- retries the on-chain post up to 3 times.

Each outcome goes to an append-only audit log, `agent/.state/inferences-<model>.jsonl`. Every record keeps the **raw output and the validated assessment separately**, plus its status (`posted`, `post_failed`, `rejected`, `dry_run`) and the transaction hash.

Only `riskScore` and `model.id` go on-chain (`RiskOracle.postSignal`). The rest stays in the log, served by the backend.

## Local backend and demo runner

`python agent/run_server.py` (or `python -m pegreflex.server` from `agent/`) starts a small standard-library HTTP server on **127.0.0.1:8787**. It runs on the operator's machine because it holds the agents' testnet keys. It never returns a key, and it isn't deployed publicly.

| Endpoint | |
|---|---|
| `GET /api/health` | liveness, version |
| `GET /api/status` | agents, current demo run, RPC health, the Reactive contract's lREACT balance |
| `GET /api/assessments?model=&status=&limit=` | structured assessments from the audit logs |
| `GET /api/contracts` | addresses and chain IDs from `.env` |
| `GET /api/demo/scenarios` | `calm`, `wobble`, `depeg`, `demo`, with descriptions and lREACT needed |
| `POST /api/demo/trigger` `{"scenario": "depeg"}` | **requires `Authorization: Bearer $DEMO_TOKEN`**. Starts both agents and the market simulator |
| `GET /api/demo/runs/<id>` | progress as reported by the processes: phase, prices published, transactions submitted |
| `POST /api/demo/stop` | requires the token |

Safety rules:
- one run at a time, with a 60 s cooldown;
- it refuses to start if the Reactive contract can't afford the scenario;
- rate-limited (120 GET / 20 POST per minute per client);
- CORS only for `localhost` and `ALLOWED_ORIGINS`.

On-chain executions are deliberately **not** served by the backend. The app derives them from the chains' own logs, so the backend can never be the source of truth for whether a callback happened.

In the app, **Settings → Local backend** takes the URL and token, and **Overview → Run Risk Detection Demo** starts a scenario. The run panel shows two things side by side and never mixes them: what the processes *report*, and what is *confirmed on-chain* since the run started.

## Repository

```
contracts/src/
  ReflexReactive.sol    Reactive Omni: triggers, grading, reputation-weighted decisions, fan-out
  RiskOracle.sol        origin: model scores land here (allow-listed reporters)
  PriceFeed.sol         Chainlink-compatible feed (AnswerUpdated, latestRoundData)
  AssessmentDesk.sol    callback contract: Reactive's requests to the AI
  ReflexVault.sol       callback contract: protect / re-enter (the bounded action)
  mocks/                demo tokens (rUSD, sUSD), fixed-rate swap desk
contracts/test/         30 Foundry tests: grading, discounting, fail-safe release, triggers, auth, gas bound
agent/pegreflex/
  agent.py              reads the feed, answers Reactive's requests, posts validated assessments
  assessment.py         assessment schema, banding, indicators, validation
  providers.py          model provider interface (mlp, naive) with timeout
  server.py             local backend: status, assessments, demo runner
  market.py             market simulator that drives the PriceFeed
  watch.py              follows every hop across the three chains, with explorer links
  model.py, train.py    the MLP;  baseline.py  the naive model
agent/tests/            22 Python tests: schema, validation, providers, timeout, API auth and guards
docs/                   the app (Render): Overview, AI Intelligence, Reactive Pipeline, Event Explorer,
                        Execution History, Smart Contracts, Settings
scripts/                deploy, preflight, status, funding (faucets / PoW + official bridges), local relay
```

## Run it

**Prerequisites:** [Foundry](https://book.getfoundry.sh/), Python 3.10+, Git Bash on Windows.

```bash
git clone --recursive https://github.com/Dreyshantel/pegreflex && cd pegreflex
pip install -r agent/requirements.txt
cp .env.example .env     # TESTNET-ONLY keys: deployer, AGENT (mlp), AGENT2 (naive)
```

### Environment variables

| Variable | Used by | |
|---|---|---|
| `REACTIVE_RPC`, `BASE_SEPOLIA_RPC`, `UNICHAIN_SEPOLIA_RPC` | everything | RPC endpoints |
| `DEPLOYER_PRIVATE_KEY` | deploy, market simulator | testnet only |
| `AGENT_PRIVATE_KEY`, `AGENT2_PRIVATE_KEY` | MLP agent, naive agent | separate keys avoid nonce clashes |
| `RISK_ORACLE`, `PRICE_FEED`, `ASSESSMENT_DESK`, `REFLEX_REACTIVE`, `BASE_VAULT`, `UNICHAIN_VAULT`, `WATCHED_ASSET` | agents, backend, scripts | written by `deploy.sh` |
| `DEMO_TOKEN`, `BACKEND_PORT`, `ALLOWED_ORIGINS` | backend | token for demo endpoints |
| `SEPOLIA_RPC`, `LASNA_FAUCET_SEPOLIA`, `*_L1_BRIDGE_SEPOLIA` | funding script | PoW-faucet route |

### Tests

```bash
cd contracts && forge test                                # 30 Solidity tests
cd ../agent && python -m unittest discover -s tests -v    # 22 Python tests
```

### 1. Offline

```bash
cd agent && python -m pegreflex.agent --source sim --scenario depeg --dry-run
```

### 2. Fund the deployer

About **0.03 Base Sepolia ETH**, **0.01 Unichain Sepolia ETH** and **3–4 lREACT**. Every price update is a reactive transaction, so v2 uses roughly 1–1.5 lREACT per full demo run.

- **From faucets:** use the Base and Unichain Sepolia faucets, then `./scripts/get-lreact.sh 0.03` (Base Sepolia ETH → lREACT).
- **With no faucet access:** mine Ethereum Sepolia ETH on the [PoW faucet](https://sepolia-faucet.pk910.de/) (no sign-in), then run `./scripts/fund-from-sepolia.sh lreact 0.04`, `… bridge 0.03` (Base) and `… bridge-unichain 0.012` (Unichain). All of them use official contracts.

```bash
./scripts/preflight.sh
```

### 3. Deploy

```bash
REACTIVE_FUNDING=3ether ./scripts/deploy.sh   # deploys, verifies on Sourcify, wires everything, writes .env
python scripts/dashboard_config.py            # points the app at the deployment + writes the history snapshot
./scripts/status.sh                           # funding, debts, reputations, vaults
```

### 4. Run the story

**From the app:** start `python agent/run_server.py`, set its URL and token in Settings, then click **Run Risk Detection Demo**.

**By hand:** four terminals, all from `agent/`:

```bash
python -m pegreflex.watch                                                       # every hop, with tx links
python -m pegreflex.agent --model mlp   --heartbeat 30                          # the neural net
python -m pegreflex.agent --model naive --heartbeat 30 --key-env AGENT2_PRIVATE_KEY   # the naive model
python -m pegreflex.market --scenario demo                                      # ~4.5 min of market
```

The app ([pegreflex.onrender.com](https://pegreflex.onrender.com), or `docs/` via any static server) reads the three chains directly from the browser. It first loads `docs/history.json`, a snapshot of the raw `eth_getLogs` results written by `dashboard_config.py`, then fetches every newer block itself.

### Rehearse without testnet funds

Run three anvil chains (`--chain-id 84532`, `5318007`, `1301`), place the test `MockSystem` at `0x8888…8888` on the Lasna one, deploy with `ENV_FILE=local.env ./scripts/deploy.sh`, and run `python scripts/local_relay.py local.env` to play Reactive Network's role between them.

## Deployments

Live on testnet (v2). Every contract's source is verified on Sourcify. Watch it on the [live app](https://pegreflex.onrender.com).

| Contract | Chain | Address |
|---|---|---|
| ReflexReactive | Reactive Lasna (5318007) | [`0x4AF77B3f27F78C3869a031e16EBB07dcA85926DE`](https://lasna.reactscan.net/address/0x4AF77B3f27F78C3869a031e16EBB07dcA85926DE) |
| RiskOracle | Base Sepolia (84532) | [`0x2a947D8C86C2f10b8085978E6eb9d788102dfE45`](https://sepolia.basescan.org/address/0x2a947D8C86C2f10b8085978E6eb9d788102dfE45) |
| PriceFeed | Base Sepolia (84532) | [`0x3c07E21Bc7D5633a638914f253ccCBe4D3aD8acb`](https://sepolia.basescan.org/address/0x3c07E21Bc7D5633a638914f253ccCBe4D3aD8acb) |
| AssessmentDesk | Base Sepolia (84532) | [`0x67d7a5269fa5A97c2003cA7A13E5218c3541aE06`](https://sepolia.basescan.org/address/0x67d7a5269fa5A97c2003cA7A13E5218c3541aE06) |
| ReflexVault | Base Sepolia (84532) | [`0xc26788A2f78E10292Acde93aDce1a5f06ec0119c`](https://sepolia.basescan.org/address/0xc26788A2f78E10292Acde93aDce1a5f06ec0119c) |
| ReflexVault | Unichain Sepolia (1301) | [`0x26c741d9cd23a2d22b98e4012600651B2e508d81`](https://sepolia.uniscan.xyz/address/0x26c741d9cd23a2d22b98e4012600651B2e508d81) |
| rUSD / sUSD / MockSwap (demo) | Base Sepolia | [`0x0A00C4628fe59571035a1ca683bC94576e63E265`](https://sepolia.basescan.org/address/0x0A00C4628fe59571035a1ca683bC94576e63E265) / [`0xF00462FbD7cA133Fd01c4130b4D9e77cE4Af2f1b`](https://sepolia.basescan.org/address/0xF00462FbD7cA133Fd01c4130b4D9e77cE4Af2f1b) / [`0xe17B8D3A597B1DdC836d6B43fD8E5A78CBcc4Ced`](https://sepolia.basescan.org/address/0xe17B8D3A597B1DdC836d6B43fD8E5A78CBcc4Ced) |
| rUSD / sUSD / MockSwap (demo) | Unichain Sepolia | [`0x1621D13128C1C3be2B74daA8510344cb0617D6ee`](https://sepolia.uniscan.xyz/address/0x1621D13128C1C3be2B74daA8510344cb0617D6ee) / [`0x77Bc49BD317C71984034b2024276DE79b71Ccd78`](https://sepolia.uniscan.xyz/address/0x77Bc49BD317C71984034b2024276DE79b71Ccd78) / [`0x89410ea434006B40785b5C502740D207B9F54b39`](https://sepolia.uniscan.xyz/address/0x89410ea434006B40785b5C502740D207B9F54b39) |

Reporters: MLP `0x6835BF7577c0a7F7c357Ffe89BaEf2e2F6728e4f`, naive `0xEfbCc6D3C32cE375B3b88871871ff576470001B6`. Market simulator and deployer: `0x27D7C0C68f079B9551C90D5bA5B2D0Fd88CA074f`.

### The recorded story, on-chain

Recorded across three runs on the deployment above: two of `--scenario demo` (watched with `python -m pegreflex.watch`), and one started from the app's demo runner.

**Act 1: a trusted model raises a false alarm, and pays for it** (run 1)

| Step | Chain | Tx |
|---|---|---|
| Price wobbles; Reactive sees a 30 bps move and **asks the AI** (`AssessmentTriggered`) | Lasna | [`0x4bd923db…585a`](https://lasna.reactscan.net/tx/0x4bd923dbf356d327db291b3ba0556d4fd9520d48fee4959bc06f36b3d5f1585a) |
| The request reaches the agents 2 s later (`AssessmentRequested`) | Base Sepolia | [`0xbe1edd54…17fe`](https://sepolia.basescan.org/tx/0xbe1edd544d3c442d11fbd62e120a9af6e665887567fcc48d519a9647acd617fe) |
| MLP answers 69 % (uncertain, no alarm) · naive answers **100 %** (`RiskSignal`) | Base Sepolia | [`0xdd288ebc…cfa3`](https://sepolia.basescan.org/tx/0xdd288ebc307254f68886ba17027959b4056655352ebae0f3e021e8754da5cfa3) · [`0x9bd61681…f96c`](https://sepolia.basescan.org/tx/0x9bd6168133dde23c45fb063b8cc07498a4b7dec477cda80eb93ef31faa99f96c) |
| The naive model is still trusted (rep 70), so Reactive protects; one tx, 2 callbacks (`RiskStateChanged`) | Lasna | [`0x89e6fadf…7deb`](https://lasna.reactscan.net/tx/0x89e6fadf1558a9ffe8695aa0eec685e0a06162ea6ec1470fcfabe6ed3bc67deb) |
| Both vaults swap out: Base 1 s, Unichain 2 s (`Protected`) | Base · Unichain | [`0x321a3d73…124e`](https://sepolia.basescan.org/tx/0x321a3d73f660ec15dc6cddf7c1660440ea8d1552629782b30edf9e4dd3ab124e) · [`0x0c87448c…372e`](https://sepolia.uniscan.xyz/tx/0x0c87448cf232206c0970d66269bbd8b89035899e81680980a440083dc545372e) |
| The peg held: Reactive grades the alarm **FALSE ALARM**, reputation 70 → 49 (`ModelGraded`) | Lasna | [`0x0db97f23…3c25`](https://lasna.reactscan.net/tx/0x0db97f233d27f9ede6c39dce75a77426ea7a55807c95491ff5ed775521543c25) |

**Act 2: trust lost, then the real depeg** (run 2)

| Step | Chain | Tx |
|---|---|---|
| Next wobble: Reactive asks the AI again | Lasna | [`0xa0d92db6…c07e`](https://lasna.reactscan.net/tx/0xa0d92db65cc52448cdab79af621b61ad583ce118e93b3bf0bf6cb1faf887c07e) |
| Naive alarms 100 %, but its reputation is 49 < 50: **`AlarmDiscounted`, nothing moves** | Lasna | [`0x8dbf0ff7…c6ee`](https://lasna.reactscan.net/tx/0x8dbf0ff7e311ad0ac89aeaac0b99a87cf4343e94878065dedb4dd867f7f7c6ee) |
| Graded **FALSE ALARM** again → 34 | Lasna | [`0xeeed530f…addd`](https://lasna.reactscan.net/tx/0xeeed530fb0307080a4c14d4d10da9c5d2dd79b75d987e55b9f7474cec2cdaddd) |
| Slow slide: naive alarms early (discounted, [`0x7b2db7b1…76a8`](https://lasna.reactscan.net/tx/0x7b2db7b1cb49f1793379af9ca4ca743765e52197fb46a6a3a710a9550d4076a8)); when the peg breaks it is graded **HIT** → 54 | Lasna | [`0x6459b461…1750`](https://lasna.reactscan.net/tx/0x6459b46156ed8bc2fb13f025da77485b001be5f2d4ad255c8c9a21714f821750) |
| MLP: 99.9 % (`RiskSignal`) | Base Sepolia | [`0x89e8033a…1d59`](https://sepolia.basescan.org/tx/0x89e8033a224dbefaacdb582a363d72bc8f619886e918e45c35cd85183c6e1d59) |
| Reactive: `NORMAL → PROTECTED`, trusted vote weight 124, 2 callbacks | Lasna | [`0x5e1e77e6…0666`](https://lasna.reactscan.net/tx/0x5e1e77e64e1fdd2bcb2d374903f3597c5caa3bd25b9feb8f0f78d46ac2170666) |
| Vaults protected: Base 1 s, Unichain 2 s (`Protected`) | Base · Unichain | [`0x960dc0b2…37fb`](https://sepolia.basescan.org/tx/0x960dc0b255aa089339c556f80c056b527fe10882f64a7b281fcbc3d078f637fb) · [`0xac9fc3dd…8dcc`](https://sepolia.uniscan.xyz/tx/0xac9fc3ddb50cc69a9b2b20a3963289d4ce8021840bc0a96ea5e7cf7cea0a8dcc) |
| During the crash Reactive keeps asking the AI every ~10 s (requests #5–#14), e.g. | Lasna | [`0x26dcf75a…2100`](https://lasna.reactscan.net/tx/0x26dcf75a05ce418d83e471ea62afb0aed8d8a060358eded8654c934bbf352100) |
| Recovery: MLP's all-clear (0.05 %) → `PROTECTED → NORMAL` | Base → Lasna | [`0x68c78a7e…f697`](https://sepolia.basescan.org/tx/0x68c78a7e58151f5ffd237e80ee6c2c7fe20de60ab2d1f14be4fb525cbe0cf697) → [`0x9d6b2d05…412b`](https://lasna.reactscan.net/tx/0x9d6b2d055476fe639f9a2d7a8936949d178abda76086e28ddc2867d082ee412b) |
| Both vaults re-enter (`Reentered`) | Base · Unichain | [`0x44d09c4d…faf4`](https://sepolia.basescan.org/tx/0x44d09c4d0fd3baaa22957554b7e792b822b7f17deabacb36f33de99b33dcfaf4) · [`0xffc91fa2…0fe1`](https://sepolia.uniscan.xyz/tx/0xffc91fa24f08a4292d9927e6b073a3e99302044c0a0ccf10d3c64010baa90fe1) |

**Act 3: the structured-AI pipeline, started from the demo runner** (run 3, `POST /api/demo/trigger {"scenario":"depeg"}`, run `df611a713795`)

Every row is a separate on-chain transaction, and each receipt was checked with `eth_getTransactionReceipt` (status 1).

| # | Step | Chain | Tx |
|---|---|---|---|
| 1 | Origin: the price move that makes Reactive ask (`AnswerUpdated`) | Base Sepolia | [`0x83b395bd…6042`](https://sepolia.basescan.org/tx/0x83b395bda29d022d326124199c37d2e56751253383f00c7cfef1a808ed0a6042) |
| 2 | Reactive asks the AI (`AssessmentTriggered`). The same tx grades the naive model's earlier slide alarm a **HIT** (rep 37.8 → 56.5) | Reactive Lasna | [`0x5762f48e…690a`](https://lasna.reactscan.net/tx/0x5762f48e3016183a07570d0b73d811386d7fc7c576e89a6d411f9ea00aa0690a) |
| 3 | Callback reaches the AI (`AssessmentRequested`) | Base Sepolia | [`0x2b6ea331…6831`](https://sepolia.basescan.org/tx/0x2b6ea331341af666262f20dc401467da37833b2ca58b0ac7f24dccd435ae6831) |
| 4 | Neural net posts its validated assessment: **CRITICAL · 100 % · PROTECT** (`RiskSignal`) | Base Sepolia | [`0x13d8ba9b…bb28`](https://sepolia.basescan.org/tx/0x13d8ba9b954f2101bd11853dafc963b9fbefe1d299ea77d720d4c7dfa2c1bb28) |
| 5 | Reactive decides `NORMAL → PROTECTED`, 2 callbacks (`RiskStateChanged`) | Reactive Lasna | [`0x658b8313…5eb0`](https://lasna.reactscan.net/tx/0x658b831315596f537d8562ed30db4400a004c7f1014ce8937656b6617c695eb0) |
| 6a | Vault protected (`Protected`, latency 0 s) | Base Sepolia | [`0xf545e48d…f30e`](https://sepolia.basescan.org/tx/0xf545e48d24077bcdff1454eb9459ae17d7a53350ba22fbd133d2c507a6c2f30e) |
| 6b | Vault protected (`Protected`, latency 1 s) | Unichain Sepolia | [`0x9d03ced7…acf9`](https://sepolia.uniscan.xyz/tx/0x9d03ced715937e159e12ff2ffc3f2dc2a03252526f3a3d3d52e5f5008e64acf9) |
| 7 | Recovery: validated LOW assessment → `PROTECTED → NORMAL` | Base → Lasna | [`0x127f2791…7cb5`](https://sepolia.basescan.org/tx/0x127f27913cede2cb2266b17d986ce45ab98223684ba3fec3414d3ff7751e7cb5) → [`0xaab5549e…5f98`](https://lasna.reactscan.net/tx/0xaab5549e051508bea99068c287b91a682932ad04ac25e1bc4edf395fe1e15f98) |
| 8 | Vaults re-enter (`Reentered`) | Base · Unichain | [`0xea745091…4240`](https://sepolia.basescan.org/tx/0xea7450916aad2360d467058bacde0d86e74c9daba8d1ad158ebba7131cbf4240) · [`0x718d949d…7b04`](https://sepolia.uniscan.xyz/tx/0x718d949dcd31a7388c46feb791fc3796d01b5bfb143b8d99224a57604ba57b04) |

From the price move to both vaults protected took **8 s end to end**. The run itself:
- 42 origin price updates;
- **12 AI assessments requested by Reactive, all 12 callbacks delivered**;
- 34 scores posted, every one a schema-validated assessment, with **0 inferences rejected**;
- 2 alarms discounted and 2 calls graded;
- 4/4 vault callbacks delivered.

The audit log holds the validated JSON behind step 4: `riskLevel: CRITICAL`, `riskScore: 10000`, `recommendedAction: PROTECT`, indicators `DEVIATION_ABOVE_0_5PCT, PEG_BROKEN_1_5PCT, FAST_DECLINE, HIGH_VOLATILITY, DRAWDOWN_ABOVE_0_5PCT, SUSTAINED_BELOW_0_995`, inference 0.46 ms.

Final reputations after all three runs: **MLP 70 (0 false alarms, 0 misses)**, naive 56.5 (2 hits, 3 false alarms). Reactive requested 14 AI assessments, and each vault reacted 1–2 s after the model's observation. The two runs cost about 2.2 lREACT in total, mostly the reactive transaction for every price update.

Earlier v1 deployments (score-only design) are retired; their transactions remain on-chain.

## Limitations

- The MLP is trained on simulated paths modelled on real depegs, not on historical tick data yet; the market in the demo is simulated too (the feed is Chainlink-compatible, so a real feed drops in).
- Reputation uses a single outcome definition (break below 0.985 within 20 s). Calibration-based scoring (e.g. Brier) and per-regime reputations are natural extensions.
- The swap desk is a fixed-rate mock. A production vault would route through a real DEX with a slippage bound. Each vault has one owner.
- Reporters are allow-listed in the oracle; reputation limits the damage a bad one can do, but does not replace the allow-list.

## License

MIT
