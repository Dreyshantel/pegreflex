"""A naive threshold model, as a foil for the neural network.

It panics on any deviation from the peg: 0.15 % off -> 0 %, 0.5 % off -> 100 %.
It is not useless (it fires early on a real depeg), but it raises false alarms
on every short liquidity wobble. Running it next to the MLP shows the Reactive
contract learning, on-chain, which model to trust.
"""
from __future__ import annotations

import hashlib

import numpy as np

NAME = "naive-threshold-v1"
RULE = "score = clip((|1 - p| * 100 - 0.15) / 0.35, 0, 1)"


class NaiveThreshold:
    meta = {"name": NAME, "rule": RULE, "val_auc": "n/a (rule, not trained)"}

    def score_bps(self, features: np.ndarray) -> int:
        dev_now = float(features[0])  # |1 - p| in percent
        return int(round(float(np.clip((dev_now - 0.15) / 0.35, 0, 1)) * 10_000))


def model_id() -> bytes:
    return hashlib.sha256(f"{NAME}: {RULE}".encode()).digest()
