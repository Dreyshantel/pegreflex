"""PegReflex agent: watch a price, run the network, post the score on-chain.

    python -m pegreflex.agent --source sim --scenario depeg        # scripted demo
    python -m pegreflex.agent --source live --coin usd-coin        # real market
    python -m pegreflex.agent --source sim --scenario depeg --dry-run

The agent only reports; it never decides to protect anything. That decision
(quorum, hysteresis, cooldown, fan-out) belongs to the Reactive contract.
To save gas it posts when the score moves a lot, crosses a policy band, or a
heartbeat is due.
"""
from __future__ import annotations

import argparse
import time

from dotenv import load_dotenv

from .chain import OraclePoster, env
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


def main() -> None:
    load_dotenv()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--source", choices=["sim", "live"], default="sim")
    ap.add_argument("--scenario", default="depeg", help="sim: calm | wobble | depeg | recovery")
    ap.add_argument("--coin", default="usd-coin", help="live: CoinGecko coin id")
    ap.add_argument("--interval", type=float, default=None, help="seconds between steps (sim 2, live 30)")
    ap.add_argument("--heartbeat", type=float, default=120)
    ap.add_argument("--delta", type=int, default=1500, help="post when the score moves this many bps")
    ap.add_argument("--weights", default=str(DEFAULT_WEIGHTS))
    ap.add_argument("--asset", default=None, help="on-chain asset key (default: $WATCHED_ASSET)")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    model = DepegMLP.load(a.weights)
    mid = model_id(a.weights)
    interval = a.interval if a.interval is not None else (2.0 if a.source == "sim" else 30.0)
    src = SimSource(a.scenario) if a.source == "sim" else LiveSource(a.coin)

    poster = None
    asset = a.asset or env("WATCHED_ASSET", "0x0000000000000000000000000000000000000001")
    if not a.dry_run:
        poster = OraclePoster(env("BASE_SEPOLIA_RPC"), env("RISK_ORACLE"), env("AGENT_PRIVATE_KEY", "") or env("DEPLOYER_PRIVATE_KEY"))
        print(f"reporter {poster.acct.address} -> oracle {poster.oracle.address} (chain {poster.chain_id})")
    print(f"model {model.meta.get('name')} id 0x{mid.hex()[:16]}…  val_auc {model.meta.get('val_auc')}")

    last, last_t = None, 0.0
    while True:
        w = src.next_window()
        if w is None:
            print("scenario finished")
            break
        score = model.score_bps(extract(w))
        now = time.time()
        reason = should_post(score, last, last_t, now, a.heartbeat, a.delta)
        line = f"{time.strftime('%H:%M:%S')}  price {w[-1]:.4f}  risk {score / 100:6.2f}%  [{bar(score)}]"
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
        time.sleep(interval)


if __name__ == "__main__":
    main()
