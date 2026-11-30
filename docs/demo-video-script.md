# PegReflex: demo video script (target 2:45, hard limit 3:00)

## Before you hit record

1. **Check the deployment is ready**, in Git Bash from the `pegreflex` folder:
   ```bash
   ./scripts/status.sh
   ```
   You want: asset state `NORMAL`, both vaults `ACTIVE`, reactive balance **above 0.1 lREACT**, no debt anywhere.
   If lREACT is low: `./scripts/fund-from-sepolia.sh lreact 0.01`.
   Wait **at least 30 s** after any earlier run (the contract's cooldown) before starting a new one.

2. **Arrange the screen.** Two terminals side by side, big font (around 16 pt), dark theme:
   - **Left: the watcher.** `cd agent` then `python -m pegreflex.watch`
   - **Right: the agent.** `cd agent`, with this command typed but not yet run:
     `python -m pegreflex.agent --source sim --scenario recovery --interval 1`

3. **Open browser tabs in advance:**
   - Tab 1: the GitHub README, scrolled to the architecture diagram
   - Tab 2: the Lasna decision tx from the README (`0xf2bd9f90…99c5`), showing the reactive transaction
   - Tab 3: the Unichain `Protected` tx from the README (`0xbdd5c283…d5b1`)
   - Tab 4: `contracts/src/ReflexReactive.sol` on GitHub, scrolled to `react()`

4. **Timing.** With `--interval 1`, the crash appears about 25–35 s after you start the agent, and the recovery about 60–80 s later. Talk over the waits using the lines below. If you go long, cut the waits in editing; nothing needs to be real-time except the moment the vaults flip.

5. **Record with:** OBS (free), Xbox Game Bar (`Win+Alt+R`, built into Windows), or Loom. 1080p is plenty.

---

## Script

Lines in quotes are what you say. Lines starting with ▶ are what to show or do.

### 0:00 – 0:15 · The problem

▶ README title on screen.

> "When a stablecoin starts losing its peg, the first minutes decide how much you lose. Today you either watch charts all day, or run a bot holding hot keys on every chain. PegReflex hands that job to a neural network and a Reactive contract."

### 0:15 – 0:45 · How it works

▶ Scroll to the architecture diagram.

> "An off-chain agent runs a small neural network that I trained to warn *before* a peg breaks. It posts a risk score to an oracle on Base Sepolia.
> A Reactive contract on Lasna, Reactive Omni's testnet, subscribes to those scores. This is where the decision happens: it needs a quorum of models, uses hysteresis so it doesn't flap, and enforces a cooldown in timestamps, not blocks.
> When it decides to protect, a single reactive transaction calls back vaults on *two* chains, Base Sepolia and Unichain Sepolia. Each vault swaps out of the at-risk stablecoin."

### 0:45 – 1:00 · Start the run

▶ Watcher already running on the left. Press Enter on the agent on the right.

> "On the left, a watcher follows every hop across all three chains. On the right, the agent is about to replay a depeg: a slow slide, then a run on the peg, then a recovery."

### 1:00 – 1:30 · The slide: the model warns, the policy waits

▶ Agent shows the risk climbing to 40 % and 60 %. Watcher shows `RiskSignal` lines.

> "The price is still above 0.995, but the model is already uneasy: 40 %, then 60 %. Those scores land on-chain. The Reactive contract sees them, and on purpose does nothing yet: they're below its 70 % threshold. One nervous reading shouldn't move anyone's money."

### 1:30 – 2:00 · The break: one decision, two chains *(the key moment)*

▶ Price drops to 0.97, risk 100 %. Watcher prints, within a few seconds:
`RiskStateChanged NORMAL -> PROTECTED … callbacks 2`, then `Protected` on Base Sepolia, then `Protected` on Unichain Sepolia.
Point at the `latency` values.

> "There's the break. The model says 100 %. The Reactive contract flips to PROTECTED and, in one transaction on Lasna, sends two callbacks. Base Sepolia's vault swaps out *(pause)* and Unichain's vault swaps out. Each vault records its own latency on-chain: two to three seconds from the model seeing the price to the funds being safe, on two chains. That's what Omni's one-second blocks make possible."

### 2:00 – 2:20 · Proof on the explorers

▶ Tab 2 (Lasna tx), then Tab 3 (Unichain tx). Spend about 5 s on each.

> "Here's that decision on Lasna's explorer, and the protective swap on Unichain. Every address and transaction hash is in the README, and every contract's source is verified."

### 2:20 – 2:40 · Recovery

▶ Back to the terminals. Risk falls to about 50 % (watcher shows nothing), then to about 7 %: `PROTECTED -> NORMAL`, then `Reentered` on both chains.

> "As the peg recovers the score drops to 50 %, but that's inside the hysteresis band, so the contract holds. Only when it's clearly calm, under 30 % and after the cooldown, does it release, and both vaults move back in."

### 2:40 – 2:55 · Close

▶ Tab 4 (`react()` in ReflexReactive.sol), then back to the README.

> "So the AI watches, and the Reactive contract decides and acts, on every chain at once, with no keeper and no hot keys. PegReflex is open source on GitHub. Thanks for watching."

---

## If something goes wrong while recording

| Symptom | Fix |
|---|---|
| Watcher shows `RiskSignal` but no `RiskStateChanged` after 100 % | The cooldown is still running, or the contract is already `PROTECTED`. Run `./scripts/status.sh`, wait 30 s, start again. |
| `RiskStateChanged` appears but no `Protected` | Check `callback debt` in `status.sh`. If a vault shows debt, top it up (commands in the README "Deploy" section). |
| Agent prints `post failed` | The Base Sepolia RPC hiccupped. Stop it with Ctrl+C and run it again. |
| Run started in the wrong state (vaults already `PROTECTED`) | Run `--scenario recovery` once off camera to reset them to `ACTIVE`, then record. |

Each full run costs about 0.09 lREACT. Check the balance with `status.sh` between takes.
