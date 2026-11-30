"""Follow one PegReflex loop across all three chains, live.

    python -m pegreflex.watch

Prints each hop as it happens, with transaction hashes and explorer links:

  [Base Sepolia]      RiskSignal         model score posted by the agent
  [Reactive Lasna]    RiskStateChanged   policy decided to protect / release
  [Base Sepolia]      Protected          vault rotated into the safe asset
  [Unichain Sepolia]  Protected          ...and on the second chain

Use it while recording the demo; the hashes it prints are the ones to put in
the submission.
"""
from __future__ import annotations

import time

from dotenv import load_dotenv
from web3 import Web3

from .chain import connect, env


def topic(sig: str) -> str:
    return "0x" + Web3.keccak(text=sig).hex().removeprefix("0x")


EVENTS = {
    topic("RiskSignal(address,address,bytes32,uint256,uint256,uint256)"): "RiskSignal",
    topic("RiskStateChanged(address,uint8,uint8,uint256,bytes32,uint256,uint256)"): "RiskStateChanged",
    topic("Protected(address,uint256,uint256,uint16,bytes32,uint64,uint256)"): "Protected",
    topic("Reentered(address,uint256,uint256,uint16,uint64)"): "Reentered",
    topic("SignalIgnored(address,uint8)"): "SignalIgnored",
}
STATE = {0: "NORMAL", 1: "PROTECTED"}


def word(data: bytes, i: int) -> int:
    return int.from_bytes(data[32 * i : 32 * (i + 1)], "big")


def describe(name: str, log) -> str:
    d = bytes(log["data"])
    t = log["topics"]
    if name == "RiskSignal":
        return f"score {word(d, 0) / 100:.2f}%  price {word(d, 1) / 1e8:.4f}  observedAt {word(d, 2)}"
    if name == "RiskStateChanged":
        return f"{STATE[int(t[2].hex(), 16)]} -> {STATE[int(t[3].hex(), 16)]}  score {word(d, 0) / 100:.2f}%  callbacks {word(d, 3)}"
    if name == "Protected":
        return f"swapped {word(d, 0) / 1e18:,.2f} -> {word(d, 1) / 1e18:,.2f} safe  latency {word(d, 5)}s"
    if name == "Reentered":
        return f"re-entered {word(d, 0) / 1e18:,.2f} -> {word(d, 1) / 1e18:,.2f}"
    return ""


class Tail:
    def __init__(self, label: str, rpc: str, addresses: list[str], explorer: str):
        self.label, self.explorer = label, explorer.rstrip("/")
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
            if not name:
                continue
            ts = time.strftime("%H:%M:%S")
            h = "0x" + log["transactionHash"].hex().removeprefix("0x")
            print(f"{ts}  [{self.label:<16}] {name:<17} {describe(name, log)}\n           {self.explorer}/tx/{h}", flush=True)


def main() -> None:
    load_dotenv()
    tails = [
        Tail("Base Sepolia", env("BASE_SEPOLIA_RPC"), [env("RISK_ORACLE"), env("BASE_VAULT", "")],
             env("BASE_EXPLORER", "https://sepolia.basescan.org")),
        Tail("Reactive Lasna", env("REACTIVE_RPC"), [env("REFLEX_REACTIVE")],
             env("LASNA_EXPLORER", "https://lasna.reactscan.net")),
    ]
    if env("UNICHAIN_VAULT", ""):
        tails.append(Tail("Unichain Sepolia", env("UNICHAIN_SEPOLIA_RPC"), [env("UNICHAIN_VAULT")],
                          env("UNICHAIN_EXPLORER", "https://sepolia.uniscan.xyz")))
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
