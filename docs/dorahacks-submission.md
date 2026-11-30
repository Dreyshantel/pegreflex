# DoraHacks submission: copy-paste text

Fill each field on the DoraHacks submission form with the matching section below.

---

## Project name

PegReflex

## Tagline (one line)

A neural network spots a stablecoin depeg; a Reactive contract on Omni decides and protects vaults on two chains in 2–3 seconds.

## Track

Reactive Meets AI

## Links

- **Repository:** https://github.com/Dreyshantel/pegreflex
- **Demo video:** _paste your video link here_

---

## Description

### The problem

When a stablecoin or tokenized RWA starts slipping off its peg, the first minutes decide how much a holder loses. Protecting yourself today means watching charts around the clock, or running a bot that holds hot keys on every chain you use.

### What PegReflex does

PegReflex splits that job into parts that each do one thing:

1. **A neural network watches the price.** A small MLP (8→16→8→1, trained from scratch in numpy) reads the last 30 prices and outputs the probability that the peg breaks within the next 8 samples. It is trained to warn *before* the break. Validation: AUC 0.97; at the 70 % threshold, precision 0.98 and recall 0.88.
2. **The agent only reports.** It posts each score to a `RiskOracle` on Base Sepolia, together with `modelId`, the SHA-256 of the exact weights that produced it. It holds no vault keys and makes no decisions.
3. **The Reactive contract decides.** `ReflexReactive` on Reactive Lasna subscribes to the oracle's `RiskSignal` events and turns noisy scores into a decision:
   - a **quorum** of fresh readings from independent models before anything moves
   - **hysteresis**: enter at ≥ 70 %, release only at ≤ 30 %, so it never flaps
   - a **cooldown and freshness window in timestamps**, not blocks, given Base Sepolia's 200 ms blocks
   - **out-of-order safety**: a late, older reading never overrides a newer one
4. **One decision, every chain.** On a transition, a single reactive transaction requests callbacks to every registered vault. In the demo that's Base Sepolia **and** Unichain Sepolia. Each `ReflexVault` swaps its at-risk stablecoin into a safe asset, and records the latency on-chain.

### Why the Reactive contract does the real work

Producing a score is the easy part. Deciding when a score is worth acting on, and acting on several chains at once without a keeper, is the hard part. All of that logic lives in the Reactive contract. The AI interprets the market; Reactive Omni decides and executes. With Omni's ~1 s blocks and instant finality, the vaults were safe **2 s (Base Sepolia) and 3 s (Unichain Sepolia)** after the model saw the price.

The policy is visible on-chain in the recorded run: the 40 % and 60 % warnings during the early slide triggered nothing, the 49.9 % reading during recovery was held inside the hysteresis band, and release came only once the score fell under 30 %.

### What's in the repo

- Solidity contracts on `reactive-lib-omni`, with 19 Foundry tests covering the full simulated loop
- The model, its trainer and its weights; the agent; a cross-chain watcher that prints every hop with explorer links
- Scripts: preflight checks, one-command deploy with Sourcify verification, a status view, and funding helpers (including a no-faucet route from a PoW faucet via the official bridges)
- A local relay that emulates Reactive Network across three anvil chains, so the whole loop can be rehearsed offline

### Limitations, stated plainly

The model is trained on simulated price paths modelled on real depeg episodes (USDC March 2023, UST May 2022), not on historical tick data yet. The swap desk is a fixed-rate mock. Each vault has one owner. All of this is listed in the README along with the next steps.

---

## Deployed contracts

| Contract | Chain | Address |
|---|---|---|
| RiskOracle | Base Sepolia (84532) | `0x4AF77B3f27F78C3869a031e16EBB07dcA85926DE` |
| ReflexReactive | Reactive Lasna (5318007) | `0xA83cA1507916A5eC554c5387C0211750916332D7` |
| ReflexVault | Base Sepolia (84532) | `0x07512f7C7109BA1bAD8B9679F5E8d27d6e498A4e` |
| ReflexVault | Unichain Sepolia (1301) | `0x6a5AeE8cb4f4a01843E429bB43c30bec3EA0F0E8` |

All sources verified on Sourcify.

## Full loop: origin event → reactive decision → callbacks

| # | Step | Chain | Tx hash |
|---|---|---|---|
| 1 | Model posts 100 % depeg risk (`RiskSignal`) | Base Sepolia | `0x299fe2c227fe5a7a19a1c7f4c8b474d6f6f65759982668c2873a26b9f8283e48` |
| 2 | Reactive decides `NORMAL → PROTECTED`, 2 callbacks in one tx | Reactive Lasna | `0xf2bd9f90f8d90d38a660d149fe32a8936e4badbd1f40e47024d75f03331d99c5` |
| 3a | Vault protected (`Protected`, latency 2 s) | Base Sepolia | `0x72ab34335ca858dd611b4079142e19e10055f4d7e51e7d7f6ffdb710b7cafb95` |
| 3b | Vault protected (`Protected`, latency 3 s) | Unichain Sepolia | `0xbdd5c2830cf6aaa4e6ba2db319386637d4f5c3b10b3a58c0f544020e384ed5b1` |
| 4 | Model posts recovery, 7.48 % (`RiskSignal`) | Base Sepolia | `0xe76ac001944fcb85bf443af41c9a34f8cd0d2a267f5bf58d45528de4b24d0452` |
| 5 | Reactive decides `PROTECTED → NORMAL`, 2 callbacks | Reactive Lasna | `0x0a148e3aa54670f23abac192befbdd7cfb88863485c34b5c6a19f84b06cd9d9a` |
| 6a | Vault re-enters (`Reentered`) | Base Sepolia | `0x4161735d5fc844ad1b1e0214f7ee7cb0cf4f46c97ca8ac68a3f505a7dd3f86e5` |
| 6b | Vault re-enters (`Reentered`) | Unichain Sepolia | `0xe75152969159ebe696f585c2749e55d94c1fe26b30a2ec6d2418e8c2827588ca` |

Explorer links for every hash are in the README's "Deployments" section.

## Tech stack

Solidity 0.8.30, Foundry, Reactive Network Omni (`reactive-lib-omni`), Python 3 (numpy, web3.py), Base Sepolia, Unichain Sepolia, Reactive Lasna.
