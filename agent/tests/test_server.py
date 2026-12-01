"""Backend API: auth, input validation, funding guard, single-run lock, CORS, rate limit.
Chain reads are stubbed; no transaction is ever sent by these tests."""
import json
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

from pegreflex import server as S

TOKEN = "test-token"


class Api(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = S.App(demo=True, token=TOKEN, origins=["https://pegreflex.onrender.com"])
        cls.app.chain_status = lambda: {"rpc": {"lasna": {"ok": True, "block": 1, "ms": 1}}, "reactiveBalance": cls.balance}
        cls.app._run = lambda run: None  # never spawn real agents in tests
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), S.make_handler(cls.app))
        cls.base = f"http://127.0.0.1:{cls.srv.server_address[1]}"
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    balance = 5.0

    def setUp(self):
        Api.balance = 5.0
        self.app.current = None
        self.app.last_end = 0
        self.app.hits.clear()

    def req(self, path, method="GET", body=None, token=None, origin=None):
        r = urllib.request.Request(self.base + path, method=method, data=json.dumps(body).encode() if body is not None else None)
        if token:
            r.add_header("Authorization", f"Bearer {token}")
        if origin:
            r.add_header("Origin", origin)
        if body is not None:
            r.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(r) as resp:
                return resp.status, json.loads(resp.read() or b"{}"), resp.headers
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}"), e.headers

    def test_health(self):
        code, body, _ = self.req("/api/health")
        self.assertEqual(code, 200)
        self.assertTrue(body["ok"])

    def test_trigger_requires_token(self):
        self.assertEqual(self.req("/api/demo/trigger", "POST", {"scenario": "calm"})[0], 401)
        self.assertEqual(self.req("/api/demo/trigger", "POST", {"scenario": "calm"}, token="wrong")[0], 401)

    def test_trigger_validates_scenario_and_body(self):
        self.assertEqual(self.req("/api/demo/trigger", "POST", {"scenario": "drop table"}, token=TOKEN)[0], 400)
        self.assertEqual(self.req("/api/demo/trigger", "POST", {"nope": 1}, token=TOKEN)[0], 400)

    def test_trigger_refuses_without_enough_lreact(self):
        Api.balance = 0.1
        code, body, _ = self.req("/api/demo/trigger", "POST", {"scenario": "depeg"}, token=TOKEN)
        self.assertEqual(code, 412)
        self.assertIn("lREACT", body["error"])

    def test_one_run_at_a_time_then_cooldown(self):
        code, body, _ = self.req("/api/demo/trigger", "POST", {"scenario": "calm"}, token=TOKEN)
        self.assertEqual(code, 202)
        self.assertEqual(self.req("/api/demo/trigger", "POST", {"scenario": "calm"}, token=TOKEN)[0], 409)
        run = self.app.runs[body["runId"]]
        run.endedAt = time.time()
        self.app.last_end = run.endedAt
        self.assertEqual(self.req("/api/demo/trigger", "POST", {"scenario": "calm"}, token=TOKEN)[0], 429)
        code, view, _ = self.req(f"/api/demo/runs/{run.id}")
        self.assertEqual(code, 200)
        self.assertEqual(view["scenario"], "calm")

    def test_cors_only_for_allowed_origins(self):
        _, _, h = self.req("/api/health", origin="https://pegreflex.onrender.com")
        self.assertEqual(h.get("Access-Control-Allow-Origin"), "https://pegreflex.onrender.com")
        _, _, h = self.req("/api/health", origin="https://evil.example")
        self.assertIsNone(h.get("Access-Control-Allow-Origin"))

    def test_bad_query_and_unknown_routes(self):
        self.assertEqual(self.req("/api/assessments?limit=abc")[0], 400)
        self.assertEqual(self.req("/api/assessments?model=gpt")[0], 400)
        self.assertEqual(self.req("/api/nothing")[0], 404)

    def test_rate_limit(self):
        codes = [self.req("/api/health")[0] for _ in range(125)]
        self.assertIn(429, codes)

    def test_status_never_contains_keys(self):
        code, body, _ = self.req("/api/status")
        self.assertEqual(code, 200)
        self.assertNotIn("PRIVATE_KEY", json.dumps(body))


if __name__ == "__main__":
    unittest.main()
