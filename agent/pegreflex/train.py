"""Train the depeg MLP on simulated price paths.

    python -m pegreflex.train            # writes models/depeg_mlp_v1.json

Label: 1 if the price falls below 0.985 within the next HORIZON samples (or
already sits there). The network is asked to warn *before* the peg breaks,
not to describe the present.
"""
from __future__ import annotations

import argparse

import numpy as np

from .features import WINDOW, extract
from .model import DEFAULT_WEIGHTS, DepegMLP, model_id
from .simulate import REGIMES, path

HORIZON = 8
BREAK = 0.985


def make_dataset(n_paths: int, seed: int) -> tuple[np.ndarray, np.ndarray]:
    rng = np.random.default_rng(seed)
    X, y = [], []
    for i in range(n_paths):
        p = path(REGIMES[i % len(REGIMES)], rng=rng)
        for t in range(WINDOW, len(p) - HORIZON, 3):
            X.append(extract(p[t - WINDOW : t]))
            y.append(float(p[t - 1 : t + HORIZON].min() < BREAK))
    return np.array(X), np.array(y)


def train(model: DepegMLP, X: np.ndarray, y: np.ndarray, epochs: int, lr: float, seed: int) -> None:
    rng = np.random.default_rng(seed)
    model.mean = X.mean(0)
    model.std = X.std(0) + 1e-8
    pos_weight = (1 - y.mean()) / max(y.mean(), 1e-6)  # balance the classes
    params = model.W + model.b
    m = [np.zeros_like(q) for q in params]
    v = [np.zeros_like(q) for q in params]
    step = 0
    for epoch in range(epochs):
        idx = rng.permutation(len(X))
        for s in range(0, len(X), 256):
            bi = idx[s : s + 256]
            out, acts = model.forward(X[bi])
            w = np.where(y[bi] == 1, pos_weight, 1.0)
            delta = ((out - y[bi]) * w / len(bi))[:, None]  # dL/dz for sigmoid + BCE
            grads_W, grads_b = [], []
            for layer in reversed(range(len(model.W))):
                grads_W.insert(0, acts[layer].T @ delta)
                grads_b.insert(0, delta.sum(0))
                if layer:
                    delta = (delta @ model.W[layer].T) * (1 - acts[layer] ** 2)
            step += 1
            for i, g in enumerate(grads_W + grads_b):
                g = g + (1e-4 * params[i] if i < len(model.W) else 0)
                m[i] = 0.9 * m[i] + 0.1 * g
                v[i] = 0.999 * v[i] + 0.001 * g * g
                params[i] -= lr * (m[i] / (1 - 0.9**step)) / (np.sqrt(v[i] / (1 - 0.999**step)) + 1e-8)
        if epoch % 10 == 0 or epoch == epochs - 1:
            print(f"epoch {epoch:3d}  loss {bce(model, X, y):.4f}")


def bce(model: DepegMLP, X: np.ndarray, y: np.ndarray) -> float:
    p = np.clip(model.forward(X)[0], 1e-7, 1 - 1e-7)
    return float(-(y * np.log(p) + (1 - y) * np.log(1 - p)).mean())


def auc(scores: np.ndarray, y: np.ndarray) -> float:
    order = np.argsort(scores)
    ranks = np.empty(len(scores))
    ranks[order] = np.arange(1, len(scores) + 1)
    pos = y == 1
    return float((ranks[pos].sum() - pos.sum() * (pos.sum() + 1) / 2) / (pos.sum() * (~pos).sum()))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--paths", type=int, default=3000)
    ap.add_argument("--epochs", type=int, default=40)
    ap.add_argument("--lr", type=float, default=3e-3)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--out", default=str(DEFAULT_WEIGHTS))
    a = ap.parse_args()

    X, y = make_dataset(a.paths, a.seed)
    Xv, yv = make_dataset(a.paths // 5, a.seed + 1000)
    print(f"train {len(X)} samples ({y.mean():.1%} positive), validation {len(Xv)}")

    model = DepegMLP.init(a.seed)
    train(model, X, y, a.epochs, a.lr, a.seed)

    pv = model.forward(Xv)[0]
    pred = pv >= 0.7
    tp, fp = int((pred & (yv == 1)).sum()), int((pred & (yv == 0)).sum())
    fn = int((~pred & (yv == 1)).sum())
    metrics = {
        "val_auc": round(auc(pv, yv), 4),
        "val_precision_at_0.7": round(tp / max(tp + fp, 1), 4),
        "val_recall_at_0.7": round(tp / max(tp + fn, 1), 4),
        "val_bce": round(bce(model, Xv, yv), 4),
    }
    model.meta = {"name": "depeg_mlp_v1", "horizon": HORIZON, "break": BREAK, "seed": a.seed, **metrics}
    model.save(a.out)
    print(metrics)
    print(f"saved {a.out}\nmodel id 0x{model_id(a.out).hex()}")


if __name__ == "__main__":
    main()
