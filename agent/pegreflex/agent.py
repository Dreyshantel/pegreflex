"""PegReflex agent: read the market, run a model, post the score on-chain.

    # the live system: prices from the on-chain feed, answers Reactive's requests
    python -m pegreflex.agent --source chain --model mlp
    python -m pegreflex.agent --source chain --model naive --key-env AGENT2_PRIVATE_KEY

    # offline / without the feed
    python -m pegreflex.agent --source sim --scenario depeg --dry-run
    python -m pegreflex.agent --source live --coin usd-coin --dry-run

The agent only reports; it never decides to protect anything. The Reactive
contract decides, grades every model's calls against what the market did,
and weights each model's vote by its on-chain track record.

With --source chain the agent posts when:
  - the Reactive contract asks for an assessment (AssessmentRequested), at once
  - its score crosses a policy band or moves by --delta
  - a heartbeat is due, so its reading stays fresh in the contract
"""
from __future__ import annotations

import argparse
import time

from dotenv import load_dotenv

from . import baseline
from .chain import OraclePoster, connect, env
from .features import extract
from .model import DEFAULT_WEIGHTS, DepegMLP, model_id
from .prices import LiveSource, SimSource

BANDS = (3000, 7000)  # mirror the Reactive policy's exit / enter thresholds


def should_post(score: int, last: int | None, last_t: float, now: float, heartbeat: float, delta: int) -> str | None:
    if last is None:
        return "first"
    if any((last < b) != (score < b) for b in BANDS):
        return "band"
    if abs(score - last) >= delta:
        return "delta"
    if now - last_t >= heartbeat:
        return "heartbeat"
    return None


def bar(score: int) -> str:
    n = score * 30 // 10_000
    return "#" * n + "." * (30 - n)


def load_model(name: str, weights: str):
    if name == "naive":
        return baseline.NaiveThreshold(), baseline.model_id()
    return DepegMLP.load(weights), model_id(weights)


def main() -> None:
    load_dotenv()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--source", choices=["chain", "sim", "live"], default="chain")
    ap.add_argument("--model", choices=["mlp", "naive"], default="mlp")
    ap.add_argument("--scenario", default="depeg", help="sim: calm | wobble | depeg | recovery")
    ap.add_argument("--coin", default="usd-coin", help="live: CoinGecko coin id")
    ap.add_argument("--interval", type=float, default=None, help="seconds between steps (chain 2, sim 2, live 30)")
    ap.add_argument("--heartbeat", type=float, default=60)
    ap.add_argument("--delta", type=int, default=1500, help="post when the score moves this many bps")
    ap.add_argument("--weights", default=str(DEFAULT_WEIGHTS))
    ap.add_argument("--key-env", default="AGENT_PRIVATE_KEY", help="env var holding this reporter's key")
    ap.add_argument("--asset", default=None, help="on-chain asset key (default: $WATCHED_ASSET)")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    model, mid = load_model(a.model, a.weights)
    interval = a.interval if a.interval is not None else (30.0 if a.source == "live" else 2.0)
    tag = f"[{a.model}]"

    feed = listener = None
    if a.source == "chain":
        from .onchain import AssessmentListener, ChainFeedSource

        w3 = connect(env("BASE_SEPOLIA_RPC"))
        feed = ChainFeedSource(w3, env("PRICE_FEED"), step=2.0, lookback_blocks=1_500)
        if env("ASSESSMENT_DESK", ""):
            listener = AssessmentListener(w3, env("ASSESSMENT_DESK"))
        src = None
    else:
        src = SimSource(a.scenario) if a.source == "sim" else LiveSource(a.coin)

    poster = None
    asset = a.asset or env("WATCHED_ASSET", "0x0000000000000000000000000000000000000001")
    if not a.dry_run:
        key = env(a.key_env, "") or env("DEPLOYER_PRIVATE_KEY")
        poster = OraclePoster(env("BASE_SEPOLIA_RPC"), env("RISK_ORACLE"), key)
        print(f"{tag} reporter {poster.acct.address} -> oracle {poster.oracle.address} (chain {poster.chain_id})")
    print(f"{tag} model {model.meta.get('name')} id 0x{mid.hex()[:16]}...  val_auc {model.meta.get('val_auc')}")
    if listener:
        print(f"{tag} listening for Reactive assessment requests on {listener.desk}")

    last, last_t, next_step = None, 0.0, 0.0
    while True:
        requested = None
        if a.source == "chain":
            reqs = listener.poll() if listener else []
            if reqs:
                requested = reqs[-1]
            feed.poll()
            if not requested and time.time() < next_step:
                time.sleep(0.5)
                continue
            next_step = time.time() + interval
            w = feed.window()
            if w is None:
                print(f"{tag} waiting for the first price on the feed...", flush=True)
                time.sleep(interval)
                continue
        else:
            w = src.next_window()
            if w is None:
                print(f"{tag} scenario finished")
                break

        score = model.score_bps(extract(w))
        now = time.time()
        reason = should_post(score, last, last_t, now, a.heartbeat, a.delta)
        if requested and not reason:
            # answer the Reactive contract, unless this exact view was just posted
            reason = None if (last == score and now - last_t < 5) else "requested"
        line = f"{time.strftime('%H:%M:%S')} {tag} price {w[-1]:.4f}  risk {score / 100:6.2f}%  [{bar(score)}]"
        if requested:
            line += f"  <- Reactive asked (#{requested['id']}, {requested['move_bps']} bps move)"
        if reason:
            if poster:
                try:
                    h = poster.post(asset, score, float(w[-1]), mid)
                    line += f"  POSTED ({reason}) {h}"
                except Exception as e:
                    line += f"  post failed: {e}"
                    reason = None
            else:
                line += f"  would post ({reason})"
            if reason:
                last, last_t = score, now
        print(line, flush=True)
        if a.source != "chain":
            time.sleep(interval)


if __name__ == "__main__":
    main()
