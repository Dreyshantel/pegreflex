"""Model providers: one interface, so the model can change without touching the agent.

    provider = get_provider("mlp")          # or "naive"
    score_bps = provider.infer(features)    # raises ProviderError on failure / timeout

A provider declares `name`, `version` and `model_id` (bytes32 posted on-chain with
every score). Inference runs with a hard timeout; a failure raises instead of
returning a default score, so a broken model can never produce a LOW or HIGH by
accident.
"""
from __future__ import annotations

import concurrent.futures as cf
import time
from pathlib import Path

from . import baseline
from .model import DEFAULT_WEIGHTS, DepegMLP, model_id

_POOL = cf.ThreadPoolExecutor(max_workers=2, thread_name_prefix="inference")


class ProviderError(RuntimeError):
    pass


class Provider:
    name = "base"
    version = "0"
    model_id = b"\x00" * 32
    meta: dict = {}

    def _score(self, features) -> float:  # pragma: no cover - interface
        raise NotImplementedError

    def infer(self, features, timeout_s: float = 2.0) -> tuple[int, float]:
        """Returns (score_bps, inference_ms). Raises ProviderError on failure or timeout."""
        t0 = time.perf_counter()
        fut = _POOL.submit(self._score, features)
        try:
            raw = fut.result(timeout=timeout_s)
        except cf.TimeoutError as e:
            fut.cancel()
            raise ProviderError(f"{self.name}: inference exceeded {timeout_s}s") from e
        except Exception as e:  # model raised
            raise ProviderError(f"{self.name}: {type(e).__name__}: {e}") from e
        return raw, (time.perf_counter() - t0) * 1000


class MLPProvider(Provider):
    name = "mlp"

    def __init__(self, weights: str | Path = DEFAULT_WEIGHTS):
        self.net = DepegMLP.load(weights)
        self.model_id = model_id(weights)
        self.meta = self.net.meta
        self.version = f"{self.meta.get('name', 'depeg_mlp')}@{self.model_id.hex()[:12]}"

    def _score(self, features):
        return self.net.score_bps(features)


class NaiveProvider(Provider):
    name = "naive"

    def __init__(self):
        self.rule = baseline.NaiveThreshold()
        self.model_id = baseline.model_id()
        self.meta = self.rule.meta
        self.version = f"{baseline.NAME}@{self.model_id.hex()[:12]}"

    def _score(self, features):
        return self.rule.score_bps(features)


def get_provider(name: str, weights: str | Path = DEFAULT_WEIGHTS) -> Provider:
    if name == "mlp":
        return MLPProvider(weights)
    if name == "naive":
        return NaiveProvider()
    raise ValueError(f"unknown model provider {name!r} (mlp | naive)")
