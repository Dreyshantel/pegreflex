# PegReflex: demo video script (target 2:50, hard limit 3:00)

The video shows one **live** run, started from the app, while you walk through the pages. The run takes about 4 minutes, but the key moment (protection on two chains) comes around 50–60 s after you click Run, so the timing below fits under 3 minutes. Everything you show is real on-chain data.

## Before you record (10 minutes, once)

1. **Start the local backend** in a terminal from the `pegreflex` folder and leave it open (it can be off-screen):
   ```
   python agent/run_server.py
   ```
2. **Open the app.** Use https://pegreflex.onrender.com after you've redeployed Render with the latest commit. Otherwise run `python -m http.server 8811 --directory docs` and open http://localhost:8811.
3. **Connect the backend:** in **Settings → Local backend**, keep the URL `http://127.0.0.1:8787`, paste the `DEMO_TOKEN` value from your `.env`, and click **Save and connect**. You should see "connected".
4. **Check the funds:** **Overview → Run Risk Detection Demo** should show the Reactive balance in green for "Depeg and recovery" (about 1.2 lREACT needed). If it's red, ask me to top it up.
5. **Wait 60 s after any earlier run** (the backend's cooldown) and make sure the status reads `NORMAL`.
6. **Screen setup:** a full-screen browser at 1440 px or wider, zoomed to 100–110 %, with the sidebar visible. Close other tabs and notifications.
7. **Recorder:** Xbox Game Bar (`Win + Alt + R`), OBS or Loom, at 1080p.

Do one rehearsal without recording, so you know where each click is.

---

## Script

Lines in quotes are what you say. Lines starting with ▶ are what you do.

### 0:00 – 0:15 · The problem

▶ **Overview**, top of the page.

> "When a stablecoin starts losing its peg, the first minutes decide how much holders lose. PegReflex puts AI models on watch, and lets a Reactive contract on Omni decide and act on two chains within seconds, with no keeper and no hot keys."

### 0:15 – 0:40 · One execution, six on-chain steps

▶ Point along the **Latest execution** strip, left to right.

> "This is one real execution, recorded on-chain. One: the price moves on Base Sepolia. Two: the Reactive contract on Lasna sees it and asks the AI for an assessment. Three: that callback reaches the AI. Four: the neural network posts its score. Five: Reactive decides to protect. Six: callbacks to vaults on Base and Unichain. Six transactions, about eight seconds."

▶ Glance at the metrics row: assessments requested, callbacks delivered and the 100 % success rate.

### 0:40 – 0:55 · Start a live run

▶ Scroll to **Run Risk Detection Demo**, choose **Depeg and recovery**, click **Run Risk Detection Demo**, then **Start demo run** in the dialog.

> "Now a live run. This starts the market simulator and both AI agents on testnet. The panel keeps two things apart: what the processes report, and what's actually confirmed on-chain."

### 0:55 – 1:25 · The AI, as the contract sees it

▶ **AI Intelligence** in the sidebar.

> "Two models report: a neural network I trained, and a naive rule as a foil. The weights running in this browser hash to the same model ID the agent posts on-chain: verified. Every inference is a validated, structured assessment, with risk level, score, indicators and recommended action, and the raw output is kept separately."

▶ Click a row in **Structured assessments** to show the raw and validated JSON, then close the drawer.

> "But the AI only advises. The Reactive contract keeps a reputation for each model, earned against what the market actually did. The naive rule raised false alarms, so its votes count for less."

### 1:25 – 1:55 · The key moment: protection on two chains

▶ Back to **Overview → Run Risk Detection Demo**. The right-hand panel ("Confirmed on-chain since the run started") should now show **Reactive asked the AI**, then **decisions: 1** and **vault callbacks: 2** with a **PROTECT · 2/2 callbacks** line.

> "There's the slide. Reactive asks the AI, the neural net says critical, and Reactive decides to protect. One reactive transaction, two callbacks, and both vaults, on Base and Unichain, are in the safe asset. All of it confirmed on-chain within seconds."

If the protection hasn't fired yet, keep talking about the left panel (prices published, scores submitted) for a few seconds. It always comes.

### 1:55 – 2:25 · Prove it on the explorers

▶ Click **lifecycle →** on the new PROTECT line (or go to **Execution History** and open it).

> "Here's that execution, step by step. Each step is its own transaction."

▶ On step 6, click **Verify receipt**; it turns into "receipt: success · N confirmations". Then click the hash to open it on the explorer, show it for 2 s, and come back.

> "Verify receipt reads it straight from the chain: success. And here it is on the block explorer."

### 2:25 – 2:45 · The integration, as deployed

▶ **Reactive Pipeline**, then click **Step through the trace**.

> "This is the deployed integration: two subscriptions into the Reactive contract on Lasna, three callback contracts out. The AI sits between two reactive transactions: one asks it, the next acts on its answer."

### 2:45 – 2:55 · Close

▶ **Smart Contracts** for a second (every contract shows "Sourcify: exact match"), then back to **Overview**.

> "Every contract is verified, every number here is read from the chains, and it's all open source. AI watches the peg; Reactive decides, grades the AI, and acts. That's PegReflex."

---

## If something goes wrong

| Symptom | Fix |
|---|---|
| Run button greyed out | Backend not connected (Settings), token missing, or not enough lREACT (shown red). Fix and reload. |
| "Cooldown" message | A run ended less than 60 s ago. Wait and click again. |
| No PROTECT after ~90 s | Look at the left panel: if the agents are stopped, there's an error message there. Stop the run, restart the backend, try again. |
| Want a cleaner take | Stop the run (Stop run button), wait 60 s, start again. Each full run costs about 1–1.5 lREACT. |
| Page looks out of date | Hard-reload (Ctrl + F5). The app syncs new blocks every 8 s. |

Upload the video (YouTube unlisted, Loom or Google Drive), and paste the link into the DoraHacks form. The text for that form is in `docs/dorahacks-submission.md`.
