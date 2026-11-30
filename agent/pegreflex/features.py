"""Feature extraction for the depeg model.

The model sees a short window of prices for one asset (sampled at a fixed
interval, newest last) and returns a fixed-length feature vector. All
deviations are expressed in percent of the peg so the numbers sit in a sane
range for the network.
"""
from __future__ import annotations

import numpy as np

WINDOW = 30  # samples the model looks at
FEATURE_NAMES = [
    "dev_now",        # |1 - p| at the latest sample, %
    "dev_mean_5",     # mean |1 - p| over the last 5 samples, %
    "dev_max_30",     # max |1 - p| over the window, %
    "slope_5",        # signed price change over the last 5 samples, %
    "accel",          # short slope minus long slope, %
    "vol_15",         # std of step returns over the last 15 samples, %
    "drawdown_30",    # fall from the window high, %
    "below_frac_10",  # share of the last 10 samples below 0.995
]
N_FEATURES = len(FEATURE_NAMES)


def extract(prices: np.ndarray | list[float], peg: float = 1.0) -> np.ndarray:
    p = np.asarray(prices, dtype=np.float64)[-WINDOW:] / peg
    if p.size < WINDOW:
        p = np.concatenate([np.full(WINDOW - p.size, p[0] if p.size else 1.0), p])

    dev = np.abs(1.0 - p) * 100.0
    rets = np.diff(p) / p[:-1] * 100.0
    slope_5 = (p[-1] - p[-6]) * 100.0
    slope_30 = (p[-1] - p[0]) * 100.0 / (WINDOW / 5)
    return np.array(
        [
            dev[-1],
            dev[-5:].mean(),
            dev.max(),
            slope_5,
            slope_5 - slope_30,
            rets[-15:].std(),
            (p.max() - p[-1]) * 100.0,
            float((p[-10:] < 0.995).mean()),
        ],
        dtype=np.float64,
    )
