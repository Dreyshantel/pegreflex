"""A small multilayer perceptron, implemented in plain numpy.

8 features -> 16 (tanh) -> 8 (tanh) -> 1 (sigmoid) = depeg probability.

The weights live in a JSON file. Its SHA-256 is the model id that gets posted
on-chain with every score, so anyone can check which exact network produced
a signal the Reactive contract acted on.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .features import FEATURE_NAMES, N_FEATURES

DEFAULT_WEIGHTS = Path(__file__).resolve().parent.parent / "models" / "depeg_mlp_v1.json"
LAYERS = (N_FEATURES, 16, 8, 1)


def _sigmoid(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -40, 40)))


@dataclass
class DepegMLP:
    W: list[np.ndarray]
    b: list[np.ndarray]
    mean: np.ndarray
    std: np.ndarray
    meta: dict

    # ------------------------------------------------------------ construction
    @classmethod
    def init(cls, seed: int = 0) -> "DepegMLP":
        rng = np.random.default_rng(seed)
        W = [rng.normal(0, np.sqrt(1.0 / a), (a, b)) for a, b in zip(LAYERS[:-1], LAYERS[1:])]
        b = [np.zeros(n) for n in LAYERS[1:]]
        return cls(W, b, np.zeros(N_FEATURES), np.ones(N_FEATURES), {})

    @classmethod
    def load(cls, path: str | Path = DEFAULT_WEIGHTS) -> "DepegMLP":
        raw = json.loads(Path(path).read_text())
        return cls(
            [np.array(w) for w in raw["W"]],
            [np.array(x) for x in raw["b"]],
            np.array(raw["mean"]),
            np.array(raw["std"]),
            raw.get("meta", {}),
        )

    def to_json(self) -> str:
        payload = {
            "arch": list(LAYERS),
            "features": FEATURE_NAMES,
            "W": [w.round(8).tolist() for w in self.W],
            "b": [x.round(8).tolist() for x in self.b],
            "mean": self.mean.round(8).tolist(),
            "std": self.std.round(8).tolist(),
            "meta": self.meta,
        }
        return json.dumps(payload, sort_keys=True, separators=(",", ":"))

    def save(self, path: str | Path = DEFAULT_WEIGHTS) -> None:
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        Path(path).write_text(self.to_json())

    # --------------------------------------------------------------- inference
    def forward(self, X: np.ndarray) -> tuple[np.ndarray, list[np.ndarray]]:
        a = (np.atleast_2d(X) - self.mean) / self.std
        acts = [a]
        for i, (w, b) in enumerate(zip(self.W, self.b)):
            z = a @ w + b
            a = _sigmoid(z) if i == len(self.W) - 1 else np.tanh(z)
            acts.append(a)
        return a[:, 0], acts

    def predict(self, features: np.ndarray) -> float:
        return float(self.forward(features)[0][0])

    def score_bps(self, features: np.ndarray) -> int:
        return int(round(self.predict(features) * 10_000))


def model_id(path: str | Path = DEFAULT_WEIGHTS) -> bytes:
    """bytes32 model id: SHA-256 of the weights file as stored on disk."""
    return hashlib.sha256(Path(path).read_bytes()).digest()
