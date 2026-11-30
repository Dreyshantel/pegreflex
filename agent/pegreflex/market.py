"""Market simulator: drives the demo PriceFeed on Base Sepolia.

    python -m pegreflex.market --scenario demo        # the full story, ~6 min
    python -m pegreflex.market --scenario depeg       # straight to the crash
    python -m pegreflex.market --scenario demo --dry-run

It plays the role of the outside world. It publishes prices the way a
Chainlink feed does: on a meaningful move (--deviation bps) or a heartbeat.
The agents and the Reactive contract only ever see these on-chain prices.

The "demo" scenario, at 1 s resolution (~4.5 min):
    0-30 s     calm peg
    30-36 s    wobble #1: a 0.6 % liquidity dip that snaps back
    36-96 s    calm (time for the market to grade the alarms)
    96-102 s   wobble #2: the same dip again
    102-142 s  calm
    142-158 s  slow slide to 0.993
    158-203 s  run on the peg, down to ~0.88
    203-253 s  recovery back to 1.00
    253-268 s  calm
"""
from __future__ import annotations

import argparse
import time

import numpy as np
from dotenv import load_dotenv
from web3 import Web3

from .chain import connect, env

FEED_ABI = [{
    "type": "function", "name": "updateAnswer", "stateMutability": "nonpayable",
    "inputs": [{"name": "answer", "type": "int256"}], "outputs": [],
}]

WOBBLE = [0.998, 0.995, 0.994, 0.995, 0.998, 1.0]


def path(name: str, seed: int = 11) -> np.ndarray:
    rng = np.random.default_rng(seed)

    def calm(n: int) -> np.ndarray:
        return 1.0 + rng.normal(0, 0.0002, n)

    slide = np.linspace(0.9998, 0.993, 16)
    k = np.arange(45)
    crash = 0.88 + (0.993 - 0.88) * np.exp(-0.12 * k) + rng.normal(0, 0.0008, 45)
    k2 = np.arange(50)
    recovery = 1 - (1 - crash[-1]) * np.exp(-0.1 * k2) + rng.normal(0, 0.0004, 50)

    if name == "demo":
        parts = [calm(30), WOBBLE, calm(60), WOBBLE, calm(40), slide, crash, recovery, calm(15)]
    elif name == "depeg":
        parts = [calm(20), slide, crash, recovery, calm(30)]
    elif name == "wobble":
        parts = [calm(20), WOBBLE, calm(60), WOBBLE, calm(30)]
    elif name == "calm":
        parts = [calm(120)]
    else:
        raise SystemExit("scenario: demo | depeg | wobble | calm")
    return np.concatenate([np.asarray(p, dtype=float) for p in parts])


def main() -> None:
    load_dotenv()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--scenario", default="demo")
    ap.add_argument("--tick", type=float, default=1.0, help="seconds per simulated second")
    ap.add_argument("--deviation", type=float, default=15, help="publish on a move of this many bps")
    ap.add_argument("--heartbeat", type=float, default=30, help="publish at least this often (s)")
    ap.add_argument("--key-env", default="MARKET_PRIVATE_KEY")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    prices = path(a.scenario)
    feed = w3 = acct = None
    if not a.dry_run:
        w3 = connect(env("BASE_SEPOLIA_RPC"))
        acct = w3.eth.account.from_key(env(a.key_env, "") or env("DEPLOYER_PRIVATE_KEY"))
        feed = w3.eth.contract(address=Web3.to_checksum_address(env("PRICE_FEED")), abi=FEED_ABI)
        print(f"market {acct.address} -> feed {feed.address}")
    print(f"scenario {a.scenario}: {len(prices)} s of prices")

    last_pub, last_t = None, 0.0
    nonce = w3.eth.get_transaction_count(acct.address, "pending") if acct else 0
    start = time.time()
    for i, p in enumerate(prices):
        target = start + i * a.tick
        if (d := target - time.time()) > 0:
            time.sleep(d)
        now = time.time()
        moved = last_pub is None or abs(p - last_pub) * 1e4 >= a.deviation
        if not (moved or now - last_t >= a.heartbeat):
            continue
        line = f"{time.strftime('%H:%M:%S')}  t+{i:3d}s  price {p:.4f}"
        if feed:
            try:
                tx = feed.functions.updateAnswer(int(round(p * 1e8))).build_transaction(
                    {"from": acct.address, "nonce": nonce, "chainId": w3.eth.chain_id})
                signed = acct.sign_transaction(tx)
                raw = getattr(signed, "raw_transaction", None) or signed.rawTransaction
                w3.eth.send_raw_transaction(raw)  # don't wait: keep the market moving
                nonce += 1
                line += "  published"
            except Exception as e:
                line += f"  publish failed: {e}"
                nonce = w3.eth.get_transaction_count(acct.address, "pending")
                print(line, flush=True)
                continue
        else:
            line += "  (dry run)"
        last_pub, last_t = p, now
        print(line, flush=True)
    print("scenario finished")


if __name__ == "__main__":
    main()
