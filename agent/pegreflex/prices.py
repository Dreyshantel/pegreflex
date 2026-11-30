"""Price sources for the agent.

LiveSource polls CoinGecko's free public API (no key) and backfills the
window from its 1-day chart on start. SimSource replays a scripted scenario so
a depeg can be shown on cue in the demo.
"""
from __future__ import annotations

import time
from collections import deque

import numpy as np
import requests

from .features import WINDOW
from .simulate import scenario

COINGECKO = "https://api.coingecko.com/api/v3"


class SimSource:
    def __init__(self, name: str, seed: int = 7):
        self.series = scenario(name, seed)
        self.i = WINDOW  # start with a full calm window

    def next_window(self) -> np.ndarray | None:
        if self.i > len(self.series):
            return None
        w = self.series[self.i - WINDOW : self.i]
        self.i += 1
        return w


class LiveSource:
    def __init__(self, coin_id: str):
        self.coin_id = coin_id
        self.buf: deque[float] = deque(maxlen=WINDOW)
        self.session = requests.Session()
        self._backfill()

    def _backfill(self) -> None:
        try:
            r = self.session.get(
                f"{COINGECKO}/coins/{self.coin_id}/market_chart",
                params={"vs_currency": "usd", "days": 1},
                timeout=15,
            )
            r.raise_for_status()
            for _, price in r.json()["prices"][-WINDOW:]:
                self.buf.append(float(price))
        except Exception as e:  # backfill is best effort
            print(f"[prices] backfill failed ({e}); warming up live")

    def next_window(self) -> np.ndarray | None:
        for attempt in range(3):
            try:
                r = self.session.get(
                    f"{COINGECKO}/simple/price",
                    params={"ids": self.coin_id, "vs_currencies": "usd"},
                    timeout=10,
                )
                r.raise_for_status()
                self.buf.append(float(r.json()[self.coin_id]["usd"]))
                break
            except Exception as e:
                print(f"[prices] {e}; retrying")
                time.sleep(2 * (attempt + 1))
        return np.array(self.buf) if self.buf else None
