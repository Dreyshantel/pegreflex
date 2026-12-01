"""Structured risk assessments: build from a model's output, validate, never trust blindly.

An assessment is what an agent believes about the peg right now:

    {
      "schema": "pegreflex.assessment/v1",
      "asset": "0x…",                      # on-chain asset key
      "riskLevel": "LOW|MEDIUM|HIGH|CRITICAL",
      "riskScore": 0-10000,                # the model's output in basis points, unchanged
      "reason": "…",                       # one sentence, generated from the indicators
      "indicators": ["DEVIATION_ABOVE_0_5PCT", …],
      "recommendedAction": "NONE|WATCH|PROTECT",
      "model": {"name": …, "version": …, "id": "0x…"},
      "input": {"priceE8": …, "samples": 30, "features": {…}},
      "inferenceTimestamp": "ISO-8601",
      "inferenceMs": 1.7
    }

Where each field comes from (documented, not invented):
  - riskScore is the model's raw output (MLP probability or the naive rule), in bps.
  - riskLevel is a fixed banding of that score. CRITICAL starts at the Reactive
    contract's alarm threshold (80 %), so CRITICAL means "this vote counts as an alarm".
  - indicators are deterministic thresholds on the same 8 features the model saw.
  - recommendedAction is advisory only. The Reactive contract decides what happens,
    using its own thresholds and the model's on-chain reputation.
Only `riskScore` and `model.id` go on-chain (RiskOracle.postSignal); the full JSON
is kept in the agent's local log so raw and validated results can be audited.
"""
from __future__ import annotations

import datetime as _dt
import re

SCHEMA = "pegreflex.assessment/v1"
LEVELS = ("LOW", "MEDIUM", "HIGH", "CRITICAL")
ACTIONS = ("NONE", "WATCH", "PROTECT")
# score bands in bps; CRITICAL == the on-chain alarm threshold (policy.enterBps)
BANDS = ((8000, "CRITICAL"), (6000, "HIGH"), (3000, "MEDIUM"), (0, "LOW"))
ACTION_FOR = {"LOW": "NONE", "MEDIUM": "WATCH", "HIGH": "WATCH", "CRITICAL": "PROTECT"}

# (name, feature index, threshold, description) - thresholds on the model's own features
INDICATORS = (
    ("DEVIATION_ABOVE_0_5PCT", 0, 0.5, "price is more than 0.5 % off peg"),
    ("PEG_BROKEN_1_5PCT", 0, 1.5, "price is more than 1.5 % off peg"),
    ("FAST_DECLINE", 3, -0.3, "price fell more than 0.3 % in the last 5 samples"),
    ("HIGH_VOLATILITY", 5, 0.15, "step-return volatility above 0.15 %"),
    ("DRAWDOWN_ABOVE_0_5PCT", 6, 0.5, "more than 0.5 % below the window high"),
    ("SUSTAINED_BELOW_0_995", 7, 0.5, "half of the last 10 samples below 0.995"),
)
FEATURE_NAMES = ("dev_now", "dev_mean_5", "dev_max_30", "slope_5", "accel", "vol_15", "drawdown_30", "below_frac_10")
_ADDR = re.compile(r"^0x[0-9a-fA-F]{40}$")
_HEX32 = re.compile(r"^0x[0-9a-fA-F]{64}$")


class AssessmentError(ValueError):
    """Raised when a model output or an assessment does not pass validation."""


def level_for(score_bps: int) -> str:
    for floor, name in BANDS:
        if score_bps >= floor:
            return name
    return "LOW"


def indicators_for(features) -> list[str]:
    out = []
    for name, i, thr, _ in INDICATORS:
        v = float(features[i])
        if (thr < 0 and v <= thr) or (thr >= 0 and v >= thr):
            out.append(name)
    return out


def reason_for(level: str, indicators: list[str]) -> str:
    if not indicators:
        return "No stress indicators: price is holding the peg." if level == "LOW" else "Model risk elevated without a single dominant indicator."
    desc = {n: d for n, _, _, d in INDICATORS}
    return "; ".join(desc[i] for i in indicators[:3]).capitalize() + "."


def validate_raw(score) -> int:
    """The model's raw output must be a finite number in [0, 10000] bps."""
    if isinstance(score, bool) or not isinstance(score, (int, float)):
        raise AssessmentError(f"model returned {type(score).__name__}, expected a number")
    if score != score or score in (float("inf"), float("-inf")):
        raise AssessmentError("model returned a non-finite score")
    s = int(round(score))
    if not 0 <= s <= 10_000:
        raise AssessmentError(f"model score {s} outside 0..10000 bps")
    return s


def build(*, asset: str, score_bps, features, price: float, model_name: str, model_version: str, model_id: bytes, inference_ms: float) -> dict:
    s = validate_raw(score_bps)
    lvl = level_for(s)
    ind = indicators_for(features)
    a = {
        "schema": SCHEMA,
        "asset": asset,
        "riskLevel": lvl,
        "riskScore": s,
        "reason": reason_for(lvl, ind),
        "indicators": ind,
        "recommendedAction": ACTION_FOR[lvl],
        "model": {"name": model_name, "version": model_version, "id": "0x" + model_id.hex()},
        "input": {"priceE8": int(round(price * 1e8)), "samples": 30, "features": {n: round(float(v), 6) for n, v in zip(FEATURE_NAMES, features)}},
        "inferenceTimestamp": _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="milliseconds"),
        "inferenceMs": round(float(inference_ms), 3),
    }
    validate(a)
    return a


def validate(a: dict) -> dict:
    """Strict schema check. Raises AssessmentError; returns the assessment when valid."""
    if not isinstance(a, dict):
        raise AssessmentError("assessment must be an object")
    req = ("schema", "asset", "riskLevel", "riskScore", "reason", "indicators", "recommendedAction", "model", "input", "inferenceTimestamp", "inferenceMs")
    missing = [k for k in req if k not in a]
    if missing:
        raise AssessmentError(f"missing fields: {', '.join(missing)}")
    if a["schema"] != SCHEMA:
        raise AssessmentError(f"unknown schema {a['schema']!r}")
    if not isinstance(a["asset"], str) or not _ADDR.match(a["asset"]):
        raise AssessmentError("asset must be a 0x-prefixed 20-byte address")
    if a["riskLevel"] not in LEVELS:
        raise AssessmentError(f"riskLevel must be one of {LEVELS}")
    s = validate_raw(a["riskScore"])
    if level_for(s) != a["riskLevel"]:
        raise AssessmentError(f"riskLevel {a['riskLevel']} does not match score {s} bps")
    if a["recommendedAction"] not in ACTIONS or a["recommendedAction"] != ACTION_FOR[a["riskLevel"]]:
        raise AssessmentError("recommendedAction inconsistent with riskLevel")
    known = {n for n, *_ in INDICATORS}
    if not isinstance(a["indicators"], list) or any(i not in known for i in a["indicators"]):
        raise AssessmentError("indicators must be a list of known indicator names")
    if not isinstance(a["reason"], str) or not 0 < len(a["reason"]) <= 280:
        raise AssessmentError("reason must be a non-empty string up to 280 chars")
    m = a["model"]
    if not isinstance(m, dict) or not all(isinstance(m.get(k), str) and m.get(k) for k in ("name", "version", "id")) or not _HEX32.match(m["id"]):
        raise AssessmentError("model must have name, version and a 32-byte hex id")
    inp = a["input"]
    if not isinstance(inp, dict) or not isinstance(inp.get("priceE8"), int) or inp["priceE8"] <= 0 or set(inp.get("features", {})) != set(FEATURE_NAMES):
        raise AssessmentError("input must carry a positive priceE8 and all 8 features")
    try:
        _dt.datetime.fromisoformat(a["inferenceTimestamp"])
    except (TypeError, ValueError) as e:
        raise AssessmentError("inferenceTimestamp must be ISO-8601") from e
    if not isinstance(a["inferenceMs"], (int, float)) or a["inferenceMs"] < 0:
        raise AssessmentError("inferenceMs must be a non-negative number")
    return a
