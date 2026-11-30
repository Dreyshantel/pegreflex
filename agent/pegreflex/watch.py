"""Follow the PegReflex loop across all three chains, live.

    python -m pegreflex.watch            # add --prices to also show every feed update

Each hop, as it happens, with an explorer link:

  [Base Sepolia]      AnswerUpdated       the market moved (with --prices)
  [Reactive Lasna]    AssessmentTriggered Reactive saw a sharp move and asks the AI
  [Base Sepolia]      AssessmentRequested ...the request lands next to the agents
  [Base Sepolia]      RiskSignal          a model posts its score
  [Reactive Lasna]    AlarmDiscounted     an alarm from a model that lost trust
  [Reactive Lasna]    ModelGraded         a call checked against what the market did
  [Reactive Lasna]    RiskStateChanged    the decision: protect / release
  [Base / Unichain]   Protected/Reentered vaults act on it
"""
from __future__ import annotations

import argparse
import os
import time

from dotenv import load_dotenv
from eth_account import Account
from web3 import Web3

from .chain import connect, env


def topic(sig: str) -> str:
    return "0x" + Web3.keccak(text=sig).hex().removeprefix("0x")


EVENTS = {
    topic("AnswerUpdated(int256,uint256,uint256)"): "AnswerUpdated",
    topic("AssessmentTriggered(uint256,uint256,uint256,uint256)"): "AssessmentTriggered",
    topic("AssessmentRequested(uint256,address,uint256,uint16,uint64,uint256)"): "AssessmentRequested",
    topic("RiskSignal(address,address,bytes32,uint256,uint256,uint256)"): "RiskSignal",
    topic("AlarmDiscounted(address,uint256,uint256,uint256)"): "AlarmDiscounted",
    topic("ModelGraded(address,uint8,uint256,uint256,uint256)"): "ModelGraded",
    topic("RiskStateChanged(uint8,uint8,uint256,bytes32,uint256,uint256,uint256)"): "RiskStateChanged",
    topic("Protected(address,uint256,uint256,uint16,bytes32,uint64,uint256)"): "Protected",
    topic("Reentered(address,uint256,uint256,uint16,uint64)"): "Reentered",
}
STATE = {0: "NORMAL", 1: "PROTECTED"}
GRADE = {0: "HIT", 1: "FALSE ALARM", 2: "MISS", 3: "CORRECT CALM"}
LABELS: dict[str, str] = {}


def label(addr_word: bytes) -> str:
    a = "0x" + addr_word[-20:].hex()
    return LABELS.get(a.lower(), a[:10] + "...")


def word(data: bytes, i: int) -> int:
    return int.from_bytes(data[32 * i: 32 * (i + 1)], "big")


def describe(name: str, log) -> str:
    d, t = bytes(log["data"]), log["topics"]
    if name == "AnswerUpdated":
        return f"price {int.from_bytes(t[1], 'big', signed=True) / 1e8:.4f}"
    if name == "AssessmentTriggered":
        return f"price {word(d, 0) / 1e8:.4f}  moved {word(d, 1)} bps  off-peg {word(d, 2)} bps -> asking the AI"
    if name == "AssessmentRequested":
        return f"request #{int.from_bytes(t[1], 'big')}  price {word(d, 0) / 1e8:.4f}  latency {word(d, 3)}s"
    if name == "RiskSignal":
        return f"{label(t[2]):<6} score {word(d, 0) / 100:6.2f}%  price {word(d, 1) / 1e8:.4f}"
    if name == "AlarmDiscounted":
        return f"{label(t[1]):<6} alarm {word(d, 0) / 100:.0f}% ignored: reputation {word(d, 1) / 100:.0f} < {word(d, 2) / 100:.0f}"
    if name == "ModelGraded":
        g = GRADE[int.from_bytes(t[2], "big")]
        return f"{label(t[1]):<6} {g:<12} (called {word(d, 0) / 100:.0f}%)  reputation -> {word(d, 2) / 100:.0f}"
    if name == "RiskStateChanged":
        return (f"{STATE[int.from_bytes(t[1], 'big')]} -> {STATE[int.from_bytes(t[2], 'big')]}  "
                f"score {word(d, 0) / 100:.0f}%  vote weight {word(d, 3) / 100:.0f}  callbacks {word(d, 4)}")
    if name == "Protected":
        return f"swapped {word(d, 0) / 1e18:,.2f} -> {word(d, 1) / 1e18:,.2f} safe  latency {word(d, 5)}s"
    if name == "Reentered":
        return f"re-entered {word(d, 0) / 1e18:,.2f} -> {word(d, 1) / 1e18:,.2f}"
    return ""


class Tail:
    def __init__(self, label_: str, rpc: str, addresses: list[str], explorer: str, skip: set[str]):
        self.label, self.explorer, self.skip = label_, explorer.rstrip("/"), skip
        self.w3 = connect(rpc)
        self.addresses = [Web3.to_checksum_address(a) for a in addresses if a]
        self.cursor = self.w3.eth.block_number

    def poll(self) -> None:
        head = self.w3.eth.block_number
        if head <= self.cursor or not self.addresses:
            return
        frm = max(self.cursor + 1, head - 2000)
        logs = self.w3.eth.get_logs({"fromBlock": frm, "toBlock": head, "address": self.addresses})
        self.cursor = head
        for log in logs:
            name = EVENTS.get("0x" + log["topics"][0].hex().removeprefix("0x"))
            if not name or name in self.skip:
                continue
            h = "0x" + log["transactionHash"].hex().removeprefix("0x")
            print(f"{time.strftime('%H:%M:%S')}  [{self.label:<16}] {name:<19} {describe(name, log)}\n"
                  f"           {self.explorer}/tx/{h}", flush=True)


def main() -> None:
    load_dotenv()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--prices", action="store_true", help="also show every price feed update")
    a = ap.parse_args()
    skip = set() if a.prices else {"AnswerUpdated"}

    for key, name in (("AGENT_PRIVATE_KEY", "mlp"), ("AGENT2_PRIVATE_KEY", "naive")):
        if os.getenv(key):
            LABELS[Account.from_key(os.environ[key]).address.lower()] = name

    tails = [
        Tail("Base Sepolia", env("BASE_SEPOLIA_RPC"),
             [env("RISK_ORACLE"), env("PRICE_FEED", ""), env("ASSESSMENT_DESK", ""), env("BASE_VAULT", "")],
             env("BASE_EXPLORER", "https://sepolia.basescan.org"), skip),
        Tail("Reactive Lasna", env("REACTIVE_RPC"), [env("REFLEX_REACTIVE")],
             env("LASNA_EXPLORER", "https://lasna.reactscan.net"), skip),
    ]
    if env("UNICHAIN_VAULT", ""):
        tails.append(Tail("Unichain Sepolia", env("UNICHAIN_SEPOLIA_RPC"), [env("UNICHAIN_VAULT")],
                          env("UNICHAIN_EXPLORER", "https://sepolia.uniscan.xyz"), skip))
    print("watching", ", ".join(t.label for t in tails), "- Ctrl+C to stop")
    while True:
        for t in tails:
            try:
                t.poll()
            except Exception as e:
                print(f"[{t.label}] {e}")
        time.sleep(1)


if __name__ == "__main__":
    main()
