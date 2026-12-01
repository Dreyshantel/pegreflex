# DoraHacks submission: copy-paste text

Fill each field of the DoraHacks form with the matching section below.
Form: https://dorahacks.io/hackathon/reactive-omni-buildathon

---

## Project name

PegReflex

## Tagline (one line)

AI models watch a stablecoin's peg; a Reactive contract on Omni asks them, grades them on-chain, and protects vaults on two chains in seconds.

## Track

Reactive Meets AI

## Links

- **Live app:** https://pegreflex.onrender.com
- **Repository:** https://github.com/Dreyshantel/pegreflex (MIT)
- **Demo video:** _paste your video link here_

---

## Description

### The problem

When a stablecoin or tokenized RWA starts slipping off its peg, the first minutes decide how much holders lose. Protecting yourself today means watching charts around the clock, or running a bot that holds hot keys on every chain you use.

### What PegReflex does

AI models do the watching; a Reactive contract on Reactive Omni does the deciding and acting. The track brief asks for a model that **decides** what a reactive contract does, **interprets** the events it picks up, or is **triggered** by them. PegReflex does all three, and adds a fourth: **the Reactive contract grades the AI.**

1. **Reactive triggers the AI.** `ReflexReactive` (Lasna) subscribes to a Chainlink-compatible price feed on Base Sepolia. When the price moves 0.3 % in 10 s, or sits 1 % off peg, it calls back to Base: "assess this now".
2. **The AI interprets on-chain events.** Each agent rebuilds its 30-sample window from the feed's on-chain `AnswerUpdated` events and runs its model. One is a neural network trained from scratch (validation AUC 0.969); the other is a naive threshold rule, included as a foil. It produces a **schema-validated assessment**: risk level (LOW, MEDIUM, HIGH or CRITICAL), score, indicators, recommended action, and model version and ID. A failed or invalid inference is never posted. The score and model hash go on-chain through an allow-listed oracle; the full JSON stays in an audit log, with raw and validated output kept separately.
3. **The AI decides, weighted by trust.** The Reactive contract counts each model's score by its **on-chain reputation**. With enough trusted weight at 80 % or more, one reactive transaction calls back vaults on **Base Sepolia and Unichain Sepolia**, which swap out of the at-risk stablecoin. It also applies hysteresis, a freshness window and a cooldown, all in timestamps.
4. **Reactive grades the AI.** Every alarm and all-clear is checked against the prices that followed. Hits raise reputation; false alarms and misses lower it. Below the floor, a model's vote is ignored. A fail-safe means discredited models can never trigger protection, nor hold it forever.

### Why the Reactive contract does the real work

The AI only advises. Everything that needs trust happens on-chain, in public:
- when to ask the AI;
- whom to believe, by reputation earned against market outcomes;
- when to act;
- where to act: one decision fans out to two chains.

On the live testnet the naive model's first false alarm still moved funds, because it started out trusted. After the contract graded it, its next alarms were **discounted on-chain and nothing moved**. The neural net has a perfect record (reputation 70, no false alarms, no misses), and its calls protect both chains.

### What you can check yourself

- **The live app** (https://pegreflex.onrender.com) reads all three chains directly from the browser, with no backend and no keys.
  - The overview traces every execution in six on-chain steps.
  - The AI page recomputes posted scores from on-chain prices: **55 of the first 60 match exactly**.
  - The page hashes the model's weights in your browser and **matches them to the model ID posted on-chain**.
  - "Verify receipt" fetches any transaction's receipt from its chain.
  - The Contracts page checks each contract's bytecode, its creation transaction and its **Sourcify exact match**.
- **The demo runner:** a local, token-protected backend starts a real scenario from the app's **Run Risk Detection Demo** button. It refuses runs the Reactive contract can't afford. The run panel keeps what the processes *report* apart from what is *confirmed on-chain*.
- **Tests:** 30 Foundry tests (grading, discounting, fail-safe release, triggers, callback auth, a worst-case gas bound of about 330k against the 900k cap) and 22 Python tests (assessment schema, validation failures, model timeout and crash, API auth, funding guard, rate limit).

### Results on testnet

- The Reactive contract **requested 26 AI assessments, and all 26 callbacks were delivered**.
- **6 protect/release decisions, every one with 2/2 cross-chain callbacks.**
- From the price move to both vaults protected took **8 s**, with vault reaction latency 0–2 s after the model's observation.

### Limitations, stated plainly

- The model is trained on simulated price paths modelled on real depegs (USDC Mar-2023, UST May-2022), and the demo market is simulated. The feed is Chainlink-compatible, so a real feed drops in.
- The swap desk is a fixed-rate mock, and each vault has one owner.
- Reporters are allow-listed; reputation limits the damage a bad one can do, but doesn't replace the allow-list.

---

## Deployed contracts

All verified on Sourcify (exact match).

| Contract | Chain | Address |
|---|---|---|
| ReflexReactive (Reactive contract) | Reactive Lasna (5318007) | `0x4AF77B3f27F78C3869a031e16EBB07dcA85926DE` |
| RiskOracle (AI scores) | Base Sepolia (84532) | `0x2a947D8C86C2f10b8085978E6eb9d788102dfE45` |
| PriceFeed (origin events) | Base Sepolia (84532) | `0x3c07E21Bc7D5633a638914f253ccCBe4D3aD8acb` |
| AssessmentDesk (callback: asks the AI) | Base Sepolia (84532) | `0x67d7a5269fa5A97c2003cA7A13E5218c3541aE06` |
| ReflexVault (callback: protect / re-enter) | Base Sepolia (84532) | `0xc26788A2f78E10292Acde93aDce1a5f06ec0119c` |
| ReflexVault (callback: protect / re-enter) | Unichain Sepolia (1301) | `0x26c741d9cd23a2d22b98e4012600651B2e508d81` |

## Full loop: origin event → Reactive → AI → Reactive → callbacks

Run 3, started from the app's demo runner. Every receipt was checked (status 1).

| # | Step | Chain | Tx hash |
|---|---|---|---|
| 1 | Origin price move (`AnswerUpdated`) | Base Sepolia | `0x83b395bda29d022d326124199c37d2e56751253383f00c7cfef1a808ed0a6042` |
| 2 | Reactive asks the AI (`AssessmentTriggered`); also grades an earlier call a HIT | Reactive Lasna | `0x5762f48e3016183a07570d0b73d811386d7fc7c576e89a6d411f9ea00aa0690a` |
| 3 | Callback reaches the AI (`AssessmentRequested`) | Base Sepolia | `0x2b6ea331341af666262f20dc401467da37833b2ca58b0ac7f24dccd435ae6831` |
| 4 | Neural net's validated assessment, CRITICAL · 100 % (`RiskSignal`) | Base Sepolia | `0x13d8ba9b954f2101bd11853dafc963b9fbefe1d299ea77d720d4c7dfa2c1bb28` |
| 5 | Reactive decides PROTECT, 2 callbacks (`RiskStateChanged`) | Reactive Lasna | `0x658b831315596f537d8562ed30db4400a004c7f1014ce8937656b6617c695eb0` |
| 6a | Vault protected (`Protected`) | Base Sepolia | `0xf545e48d24077bcdff1454eb9459ae17d7a53350ba22fbd133d2c507a6c2f30e` |
| 6b | Vault protected (`Protected`) | Unichain Sepolia | `0x9d03ced715937e159e12ff2ffc3f2dc2a03252526f3a3d3d52e5f5008e64acf9` |
| 7 | Recovery: Reactive decides RELEASE (`RiskStateChanged`) | Reactive Lasna | `0xaab5549e051508bea99068c287b91a682932ad04ac25e1bc4edf395fe1e15f98` |
| 8a | Vault re-enters (`Reentered`) | Base Sepolia | `0xea7450916aad2360d467058bacde0d86e74c9daba8d1ad158ebba7131cbf4240` |
| 8b | Vault re-enters (`Reentered`) | Unichain Sepolia | `0x718d949dcd31a7388c46feb791fc3796d01b5bfb143b8d99224a57604ba57b04` |

**The reputation system at work** (run 1): the naive model's trusted false alarm protected both vaults (`0x89e6fadf1558a9ffe8695aa0eec685e0a06162ea6ec1470fcfabe6ed3bc67deb`, Lasna). The contract graded it **FALSE ALARM**, cutting its reputation from 70 to 49 (`0x0db97f233d27f9ede6c39dce75a77426ea7a55807c95491ff5ed775521543c25`, Lasna). Its next alarm was **discounted** and nothing moved (`0x8dbf0ff7e311ad0ac89aeaac0b99a87cf4343e94878065dedb4dd867f7f7c6ee`, Lasna).

Explorer links for every hash are in the README's "Deployments" section, and in the live app.

## Tech stack

Solidity 0.8.30, Foundry, Reactive Network Omni (`reactive-lib-omni`), Python 3 (numpy, web3.py, standard-library HTTP backend), vanilla ES-module frontend with no build step and no dependencies, Render (static hosting), Base Sepolia, Unichain Sepolia, Reactive Lasna.
