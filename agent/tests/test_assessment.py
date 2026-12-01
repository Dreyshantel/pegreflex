"""Structured assessment: schema, banding, indicators, and rejection of bad model output."""
import copy
import time
import unittest

import numpy as np

from pegreflex import assessment as A
from pegreflex.features import extract
from pegreflex.providers import Provider, ProviderError, get_provider

ASSET = "0x0A00C4628fe59571035a1ca683bC94576e63E265"
CALM = [1.0 + 0.0002 * np.sin(i) for i in range(30)]
CRASH = CALM[:22] + [0.998, 0.995, 0.99, 0.98, 0.97, 0.95, 0.93, 0.92]


def build(score, prices=CALM):
    return A.build(asset=ASSET, score_bps=score, features=extract(prices), price=prices[-1], model_name="mlp",
                   model_version="test@0", model_id=b"\x11" * 32, inference_ms=0.5)


class Banding(unittest.TestCase):
    def test_levels_follow_documented_bands(self):
        self.assertEqual([A.level_for(s) for s in (0, 2999, 3000, 5999, 6000, 7999, 8000, 10000)],
                         ["LOW", "LOW", "MEDIUM", "MEDIUM", "HIGH", "HIGH", "CRITICAL", "CRITICAL"])

    def test_critical_starts_at_the_onchain_alarm_threshold(self):
        self.assertEqual(A.BANDS[0], (8000, "CRITICAL"))
        self.assertEqual(A.ACTION_FOR["CRITICAL"], "PROTECT")

    def test_calm_market_has_no_indicators(self):
        self.assertEqual(A.indicators_for(extract(CALM)), [])

    def test_crash_raises_indicators(self):
        ind = A.indicators_for(extract(CRASH))
        for i in ("DEVIATION_ABOVE_0_5PCT", "PEG_BROKEN_1_5PCT", "FAST_DECLINE", "DRAWDOWN_ABOVE_0_5PCT"):
            self.assertIn(i, ind)


class Build(unittest.TestCase):
    def test_valid_assessment(self):
        a = build(9100, CRASH)
        self.assertEqual(a["riskLevel"], "CRITICAL")
        self.assertEqual(a["riskScore"], 9100)
        self.assertEqual(a["recommendedAction"], "PROTECT")
        self.assertEqual(a["model"]["id"], "0x" + "11" * 32)
        self.assertEqual(set(a["input"]["features"]), set(A.FEATURE_NAMES))
        A.validate(a)

    def test_score_is_passed_through_unchanged(self):
        self.assertEqual(build(4321)["riskScore"], 4321)

    def test_rejects_bad_raw_outputs(self):
        for bad in (None, "0.9", float("nan"), float("inf"), -1, 10001, True):
            with self.subTest(bad=bad), self.assertRaises(A.AssessmentError):
                build(bad)


class Validate(unittest.TestCase):
    def setUp(self):
        self.a = build(7000, CRASH)

    def broken(self, **changes):
        b = copy.deepcopy(self.a)
        for k, v in changes.items():
            if v is KeyError:
                del b[k]
            else:
                b[k] = v
        return b

    def test_rejections(self):
        cases = {
            "missing field": self.broken(riskLevel=KeyError),
            "wrong schema": self.broken(schema="other/v9"),
            "bad asset": self.broken(asset="0x123"),
            "unknown level": self.broken(riskLevel="SEVERE"),
            "level/score mismatch": self.broken(riskLevel="LOW"),
            "action/level mismatch": self.broken(recommendedAction="PROTECT"),
            "unknown indicator": self.broken(indicators=["MADE_UP"]),
            "empty reason": self.broken(reason=""),
            "bad model id": self.broken(model={"name": "m", "version": "v", "id": "0x12"}),
            "missing features": self.broken(input={"priceE8": 1, "samples": 30, "features": {}}),
            "bad timestamp": self.broken(inferenceTimestamp="yesterday"),
            "negative duration": self.broken(inferenceMs=-1),
        }
        for name, bad in cases.items():
            with self.subTest(name), self.assertRaises(A.AssessmentError):
                A.validate(bad)


class Providers(unittest.TestCase):
    def test_mlp_and_naive_have_versions_and_ids(self):
        for name in ("mlp", "naive"):
            p = get_provider(name)
            score, ms = p.infer(extract(CALM))
            self.assertTrue(0 <= score <= 10000)
            self.assertGreaterEqual(ms, 0)
            self.assertEqual(len(p.model_id), 32)
            self.assertIn("@", p.version)

    def test_mlp_scores_crash_critical_and_calm_low(self):
        p = get_provider("mlp")
        self.assertEqual(A.level_for(p.infer(extract(CRASH))[0]), "CRITICAL")
        self.assertEqual(A.level_for(p.infer(extract(CALM))[0]), "LOW")

    def test_timeout_raises_instead_of_returning_a_score(self):
        class Slow(Provider):
            name = "slow"
            def _score(self, f):
                time.sleep(0.5)
                return 9000
        with self.assertRaises(ProviderError):
            Slow().infer(extract(CALM), timeout_s=0.05)

    def test_model_exception_raises_provider_error(self):
        class Broken(Provider):
            name = "broken"
            def _score(self, f):
                raise RuntimeError("weights corrupted")
        with self.assertRaises(ProviderError):
            Broken().infer(extract(CALM))

    def test_unknown_provider(self):
        with self.assertRaises(ValueError):
            get_provider("gpt")


if __name__ == "__main__":
    unittest.main()
