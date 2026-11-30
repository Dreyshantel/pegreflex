"""Synthetic stablecoin price paths.

Used twice: to train the network (thousands of random paths) and to drive the
live demo (`--source sim --scenario depeg`) so a depeg can be shown on cue.

The regimes are modelled on real episodes: a calm peg, a short liquidity
wobble that snaps back, a sharp crash (USDC in March 2023, UST in May 2022), a
slow bleed and a crash followed by a recovery.
"""
from __future__ import annotations

import numpy as np

REGIMES = ("calm", "wobble", "crash", "bleed", "recovery", "precrash", "dip", "precrash", "dip")


def path(regime: str, n: int = 120, rng: np.random.Generator | None = None) -> np.ndarray:
    rng = rng or np.random.default_rng()
    noise = rng.normal(0, rng.uniform(0.0002, 0.0008), n)
    p = np.empty(n)
    x = 1.0 + rng.normal(0, 0.0005)
    target = np.ones(n)

    if regime == "wobble":
        t0 = rng.integers(20, n - 20)
        width = rng.integers(2, 6)
        target[t0 : t0 + width] -= rng.uniform(0.002, 0.007)
    elif regime in ("crash", "recovery"):
        t0 = rng.integers(30, n - 30)
        floor = rng.uniform(0.80, 0.975)
        speed = rng.uniform(0.15, 0.5)
        k = np.arange(n - t0)
        target[t0:] = floor + (1 - floor) * np.exp(-speed * k)
        if regime == "recovery":
            t1 = t0 + rng.integers(8, 20)
            if t1 < n:
                k2 = np.arange(n - t1)
                start = target[t1]
                target[t1:] = 1 - (1 - start) * np.exp(-rng.uniform(0.1, 0.3) * k2)
    elif regime in ("precrash", "dip"):
        # A slow slide that stays inside the band at first. "precrash" then
        # breaks (USDC Mar-2023 drifted before it gapped); "dip" recovers.
        t0 = rng.integers(30, n - 40)
        slide_len = rng.integers(5, 16)
        low = rng.uniform(0.990, 0.997)
        target[t0 : t0 + slide_len] = np.linspace(1.0, low, slide_len)
        k = np.arange(n - t0 - slide_len)
        if regime == "precrash":
            floor = rng.uniform(0.80, 0.975)
            target[t0 + slide_len :] = floor + (low - floor) * np.exp(-rng.uniform(0.15, 0.5) * k)
        else:
            target[t0 + slide_len :] = 1 - (1 - low) * np.exp(-rng.uniform(0.1, 0.4) * k)
    elif regime == "bleed":
        t0 = rng.integers(10, n // 2)
        end = rng.uniform(0.965, 0.992)
        target[t0:] = np.linspace(1.0, end, n - t0)

    for i in range(n):
        x += 0.5 * (target[i] - x)  # mean-revert toward the regime target
        p[i] = x + noise[i]
    return p


def scenario(name: str, seed: int = 7) -> np.ndarray:
    """Deterministic demo paths: calm for 40 steps, then the event."""
    rng = np.random.default_rng(seed)
    calm = 1.0 + rng.normal(0, 0.0003, 40)
    if name == "calm":
        tail = 1.0 + rng.normal(0, 0.0003, 80)
    elif name == "wobble":
        tail = np.concatenate([1.0 - np.array([0.002, 0.005, 0.004, 0.001]), 1.0 + rng.normal(0, 0.0003, 76)])
    elif name in ("depeg", "recovery"):
        # early stress: a slow slide that is still inside the "normal" band...
        slide = np.linspace(0.9998, 0.993, 8) + rng.normal(0, 0.0003, 8)
        # ...then the run on the peg
        k = np.arange(32)
        crash = 0.88 + (0.993 - 0.88) * np.exp(-0.25 * k) + rng.normal(0, 0.001, 32)
        crash = np.concatenate([slide, crash])
        if name == "recovery":
            k2 = np.arange(40)
            back = 1 - (1 - crash[-1]) * np.exp(-0.2 * k2) + rng.normal(0, 0.0004, 40)
            tail = np.concatenate([crash, back])
        else:
            tail = np.concatenate([crash, 0.88 + rng.normal(0, 0.002, 40)])
    else:
        raise ValueError(f"unknown scenario {name!r}; choose calm, wobble, depeg, recovery")
    return np.concatenate([calm, tail])
