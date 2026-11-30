"""Read the market from the chain, and listen for the Reactive contract's requests.

ChainFeedSource rebuilds the model's 30-sample window from the PriceFeed's
`AnswerUpdated` events on Base Sepolia (the same events the Reactive contract
subscribes to), resampled onto a fixed time grid. The feed only posts on
meaningful moves or a heartbeat, like Chainlink, so the last known price is
carried forward between updates.

AssessmentListener watches the AssessmentDesk for `AssessmentRequested`: the
Reactive contract asking the AI for an urgent opinion.
"""
from __future__ import annotations

import os
import time

import numpy as np
from web3 import Web3

from .features import WINDOW

ANSWER_UPDATED = "0x" + Web3.keccak(text="AnswerUpdated(int256,uint256,uint256)").hex().removeprefix("0x")
ASSESSMENT_REQUESTED = "0x" + Web3.keccak(
    text="AssessmentRequested(uint256,address,uint256,uint16,uint64,uint256)"
).hex().removeprefix("0x")

# Base Sepolia makes 200 ms blocks; public RPCs cap eth_getLogs ranges.
MAX_RANGE = int(os.getenv("LOG_RANGE", "200"))


def _logs(w3: Web3, address: str, topic: str, frm: int, to: int) -> list:
    out = []
    while frm <= to:
        end = min(frm + MAX_RANGE - 1, to)
        out += w3.eth.get_logs({"fromBlock": frm, "toBlock": end, "address": address, "topics": [topic]})
        frm = end + 1
    return out


class ChainFeedSource:
    def __init__(self, w3: Web3, feed: str, step: float = 2.0, lookback_blocks: int = 6_000):
        self.w3 = w3
        self.feed = Web3.to_checksum_address(feed)
        self.step = step
        self.points: list[tuple[int, float]] = []  # (timestamp, price)
        head = w3.eth.block_number
        self.cursor = max(0, head - lookback_blocks)
        self.poll()

    def poll(self) -> int:
        """Fetch new feed updates; returns how many arrived."""
        head = self.w3.eth.block_number
        if head <= self.cursor:
            return 0
        new = _logs(self.w3, self.feed, ANSWER_UPDATED, self.cursor + 1, head)
        self.cursor = head
        for log in new:
            price = int.from_bytes(log["topics"][1], "big", signed=True) / 1e8
            ts = int.from_bytes(bytes(log["data"])[:32], "big")
            self.points.append((ts, price))
        self.points.sort()
        self.points = self.points[-500:]
        return len(new)

    @property
    def last(self) -> tuple[int, float] | None:
        return self.points[-1] if self.points else None

    def window(self, now: float | None = None) -> np.ndarray | None:
        if not self.points:
            return None
        now = now or max(time.time(), self.points[-1][0])
        grid = now - self.step * np.arange(WINDOW - 1, -1, -1)
        ts = np.array([p[0] for p in self.points])
        px = np.array([p[1] for p in self.points])
        idx = np.searchsorted(ts, grid, side="right") - 1
        return px[np.clip(idx, 0, None)]


class AssessmentListener:
    def __init__(self, w3: Web3, desk: str):
        self.w3 = w3
        self.desk = Web3.to_checksum_address(desk)
        self.cursor = w3.eth.block_number

    def poll(self) -> list[dict]:
        head = self.w3.eth.block_number
        if head <= self.cursor:
            return []
        logs = _logs(self.w3, self.desk, ASSESSMENT_REQUESTED, self.cursor + 1, head)
        self.cursor = head
        out = []
        for log in logs:
            d = bytes(log["data"])
            out.append({
                "id": int.from_bytes(log["topics"][1], "big"),
                "price": int.from_bytes(d[0:32], "big") / 1e8,
                "move_bps": int.from_bytes(d[32:64], "big"),
                "observed_at": int.from_bytes(d[64:96], "big"),
                "latency": int.from_bytes(d[96:128], "big"),
                "tx": "0x" + log["transactionHash"].hex().removeprefix("0x"),
            })
        return out
