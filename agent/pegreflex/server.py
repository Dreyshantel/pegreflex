"""PegReflex local backend: status, structured assessments, and the demo runner.

    python -m pegreflex.server                 # http://127.0.0.1:8787
    python -m pegreflex.server --port 8787 --no-demo

Why a *local* backend: running the demo means signing testnet transactions, so it
needs the agents' keys from .env. This server binds to 127.0.0.1 only and never
returns a key. The public dashboard (Render) talks to it from your own browser
when you point Settings at it; judges without it still see everything on-chain.

Endpoints (JSON):
    GET  /api/health                 liveness + version
    GET  /api/status                 agents, demo run, RPCs, Reactive lREACT balance
    GET  /api/assessments            structured assessments from the agents' audit logs
    GET  /api/contracts              deployed addresses and chain ids (from .env)
    GET  /api/demo/scenarios         what can be run, how long, roughly what it costs
    POST /api/demo/trigger           {"scenario": "..."}     needs  Authorization: Bearer <DEMO_TOKEN>
    GET  /api/demo/runs[/<id>]       progress reported by the processes themselves
    POST /api/demo/stop                                     needs the token

On-chain executions are not served from here on purpose: the dashboard derives
them from the chains' own logs, so the backend can never be the source of truth
for whether a callback happened.
"""
from __future__ import annotations

import argparse
import collections
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from dotenv import load_dotenv

VERSION = "1.0.0"
AGENT_DIR = Path(__file__).resolve().parent.parent
STATE = AGENT_DIR / ".state"

# Each scenario is the market simulator's path (see market.py). Costs are rough
# lREACT estimates from the recorded runs (one reactive tx per price update + scores).
SCENARIOS = {
    "calm": {"title": "Normal activity", "market": "calm", "desc": "two minutes of a calm peg: nothing should happen", "minLReact": 0.4},
    "wobble": {"title": "Liquidity wobble", "market": "wobble", "desc": "two short 0.6 % dips that recover: a false alarm, then a discounted alarm", "minLReact": 0.7},
    "depeg": {"title": "Depeg and recovery", "market": "depeg", "desc": "slow slide, run on the peg to ~0.88, recovery: protect both chains, then release", "minLReact": 1.2},
    "demo": {"title": "Full story", "market": "demo", "desc": "wobble, wobble, slide, crash, recovery (~4.5 min)", "minLReact": 1.6},
}
SETTLE_S = 40  # keep agents running after the market ends so final callbacks land
COOLDOWN_S = 60


class Run:
    def __init__(self, scenario: str):
        self.id = uuid.uuid4().hex[:12]
        self.scenario = scenario
        self.startedAt = time.time()
        self.endedAt = None
        self.phase = "starting agents"
        self.error = None
        self.procs: dict[str, subprocess.Popen] = {}
        self.lines: dict[str, collections.deque] = {k: collections.deque(maxlen=200) for k in ("mlp", "naive", "market")}
        self.posted: dict[str, list] = {"mlp": [], "naive": []}
        self.rejected: dict[str, int] = {"mlp": 0, "naive": 0}
        self.published = 0
        self.total = 0
        self.exit: dict[str, int | None] = {}
        self.stopping = False

    def view(self) -> dict:
        return {"id": self.id, "scenario": self.scenario, "title": SCENARIOS[self.scenario]["title"], "phase": self.phase, "error": self.error,
                "startedAt": self.startedAt, "endedAt": self.endedAt,
                "market": {"published": self.published, "totalSeconds": self.total, "last": self.lines["market"][-1] if self.lines["market"] else None},
                "agents": {k: {"posted": self.posted[k], "rejected": self.rejected[k], "last": self.lines[k][-1] if self.lines[k] else None,
                               "running": k in self.procs and self.procs[k].poll() is None} for k in ("mlp", "naive")},
                "exitCodes": self.exit}


class App:
    def __init__(self, demo: bool, token: str, origins: list[str]):
        self.demo, self.token, self.origins = demo, token, origins
        self.started = time.time()
        self.runs: dict[str, Run] = {}
        self.current: Run | None = None
        self.last_end = 0.0
        self.lock = threading.Lock()
        self.hits: dict[str, collections.deque] = collections.defaultdict(lambda: collections.deque(maxlen=120))
        self._chain_cache = (0.0, None)

    # ------------------------------------------------------------- chain reads (cached)
    def chain_status(self) -> dict:
        t, cached = self._chain_cache
        if cached and time.time() - t < 10:
            return cached
        from web3 import Web3
        out = {"rpc": {}}
        for k, var in (("base", "BASE_SEPOLIA_RPC"), ("lasna", "REACTIVE_RPC"), ("unichain", "UNICHAIN_SEPOLIA_RPC")):
            url = os.getenv(var)
            if not url:
                continue
            t0 = time.perf_counter()
            try:
                w3 = Web3(Web3.HTTPProvider(url, request_kwargs={"timeout": 8}))
                out["rpc"][k] = {"ok": True, "block": w3.eth.block_number, "ms": round((time.perf_counter() - t0) * 1000)}
                if k == "lasna" and os.getenv("REFLEX_REACTIVE"):
                    out["reactiveBalance"] = w3.eth.get_balance(Web3.to_checksum_address(os.environ["REFLEX_REACTIVE"])) / 1e18
            except Exception as e:
                out["rpc"][k] = {"ok": False, "error": str(e)[:160]}
        self._chain_cache = (time.time(), out)
        return out

    # ------------------------------------------------------------- assessments
    def assessments(self, model: str | None, status: str | None, limit: int) -> list[dict]:
        rows = []
        for f in sorted(STATE.glob("inferences-*.jsonl")):
            if model and f.stem != f"inferences-{model}":
                continue
            for line in f.read_text(encoding="utf-8").splitlines()[-2000:]:
                try:
                    r = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if status and r.get("status") != status:
                    continue
                r["model"] = f.stem.split("-", 1)[1]
                rows.append(r)
        rows.sort(key=lambda r: r.get("loggedAt", 0), reverse=True)
        return rows[:limit]

    # ------------------------------------------------------------- demo runner
    def trigger(self, scenario: str) -> tuple[int, dict]:
        if not self.demo:
            return 403, {"error": "demo runner disabled (--no-demo)"}
        if scenario not in SCENARIOS:
            return 400, {"error": f"unknown scenario; choose one of {sorted(SCENARIOS)}"}
        with self.lock:
            if self.current and self.current.endedAt is None:
                return 409, {"error": "a demo run is already in progress", "runId": self.current.id}
            wait = COOLDOWN_S - (time.time() - self.last_end)
            if wait > 0:
                return 429, {"error": f"cooldown: try again in {int(wait)} s"}
            bal = self.chain_status().get("reactiveBalance")
            need = SCENARIOS[scenario]["minLReact"]
            if bal is None:
                return 503, {"error": "cannot read the Reactive contract's lREACT balance; refusing to start"}
            if bal < need:
                return 412, {"error": f"Reactive contract holds {bal:.3f} lREACT; this scenario needs about {need}. Top up first (README: Funding).", "balance": bal, "needed": need}
            run = Run(scenario)
            self.runs[run.id] = run
            self.current = run
        threading.Thread(target=self._run, args=(run,), daemon=True).start()
        return 202, {"runId": run.id, "run": run.view()}

    def stop(self) -> tuple[int, dict]:
        r = self.current
        if not r or r.endedAt is not None:
            return 409, {"error": "no demo run in progress"}
        r.stopping = True
        return 202, {"runId": r.id}

    def _spawn(self, run: Run, key: str, args: list[str]) -> subprocess.Popen:
        p = subprocess.Popen([sys.executable, "-u", "-m", *args], cwd=AGENT_DIR, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                             text=True, encoding="utf-8", errors="replace", env={**os.environ, "PYTHONUNBUFFERED": "1"})
        run.procs[key] = p

        def pump():
            for line in p.stdout:
                line = line.rstrip()
                run.lines[key].append(line)
                if key == "market" and "published" in line:
                    run.published += 1
                m = re.search(r"POSTED \((\w+)\) (0x[0-9a-fA-F]{64})", line)
                if m and key in run.posted:
                    run.posted[key].append({"reason": m.group(1), "tx": m.group(2), "at": time.time()})
                if "inference rejected" in line and key in run.rejected:
                    run.rejected[key] += 1
        threading.Thread(target=pump, daemon=True).start()
        return p

    def _run(self, run: Run) -> None:
        try:
            from .market import path
            run.total = len(path(SCENARIOS[run.scenario]["market"]))
            self._spawn(run, "mlp", ["pegreflex.agent", "--model", "mlp", "--heartbeat", "30"])
            self._spawn(run, "naive", ["pegreflex.agent", "--model", "naive", "--heartbeat", "30", "--key-env", "AGENT2_PRIVATE_KEY"])
            for _ in range(30):  # wait until both agents are listening
                if run.stopping or all(any("listening" in l for l in run.lines[k]) for k in ("mlp", "naive")):
                    break
                for k in ("mlp", "naive"):
                    if run.procs[k].poll() is not None:
                        raise RuntimeError(f"{k} agent exited early: {run.lines[k][-1] if run.lines[k] else 'no output'}")
                time.sleep(1)
            if not run.stopping:
                run.phase = "market running"
                mk = self._spawn(run, "market", ["pegreflex.market", "--scenario", SCENARIOS[run.scenario]["market"]])
                while mk.poll() is None and not run.stopping:
                    time.sleep(1)
                if mk.poll() is None:
                    mk.terminate()
                run.exit["market"] = mk.wait(10)
                if run.exit["market"] not in (0, None) and not run.stopping:
                    raise RuntimeError(f"market exited with code {run.exit['market']}: {run.lines['market'][-1] if run.lines['market'] else ''}")
            if not run.stopping:
                run.phase = f"settling: waiting {SETTLE_S} s for final reactive callbacks"
                t_end = time.time() + SETTLE_S
                while time.time() < t_end and not run.stopping:
                    time.sleep(1)
            run.phase = "stopped" if run.stopping else "finished"
        except Exception as e:
            run.phase, run.error = "failed", str(e)
        finally:
            for k in ("mlp", "naive", "market"):
                p = run.procs.get(k)
                if p and p.poll() is None:
                    p.terminate()
                    try:
                        p.wait(10)
                    except subprocess.TimeoutExpired:
                        p.kill()
                if p:
                    run.exit[k] = p.returncode
            run.endedAt = time.time()
            self.last_end = run.endedAt

    # ------------------------------------------------------------- rate limit
    def allow(self, ip: str, per_min: int = 120) -> bool:
        q, now = self.hits[ip], time.time()
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= per_min:
            return False
        q.append(now)
        return True


def contracts() -> dict:
    keys = ["REFLEX_REACTIVE", "RISK_ORACLE", "PRICE_FEED", "ASSESSMENT_DESK", "BASE_VAULT", "UNICHAIN_VAULT", "WATCHED_ASSET"]
    return {"chains": {"base": 84532, "lasna": 5318007, "unichain": 1301}, "addresses": {k: os.getenv(k) for k in keys if os.getenv(k)}}


def make_handler(app: App):
    class H(BaseHTTPRequestHandler):
        server_version = f"pegreflex/{VERSION}"

        def log_message(self, fmt, *args):  # quieter console
            sys.stderr.write(f"{time.strftime('%H:%M:%S')} {self.command} {self.path} {args[1] if len(args) > 1 else ''}\n")

        def _cors(self):
            o = self.headers.get("Origin")
            if o and (o in app.origins or o.startswith("http://localhost") or o.startswith("http://127.0.0.1")):
                self.send_header("Access-Control-Allow-Origin", o)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Private-Network", "true")

        def _json(self, code: int, body):
            data = json.dumps(body, default=str).encode()
            self.send_response(code)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def _authed(self) -> bool:
            h = self.headers.get("Authorization", "")
            return h.startswith("Bearer ") and secrets.compare_digest(h[7:].strip(), app.token)

        def do_OPTIONS(self):
            self.send_response(204)
            self._cors()
            self.end_headers()

        def do_GET(self):
            if not app.allow(self.client_address[0]):
                return self._json(429, {"error": "rate limited"})
            u = urlparse(self.path)
            q = {k: v[0] for k, v in parse_qs(u.query).items()}
            if u.path == "/api/health":
                return self._json(200, {"ok": True, "service": "pegreflex-backend", "version": VERSION, "uptime": round(time.time() - app.started), "demoEnabled": app.demo})
            if u.path == "/api/status":
                cs = app.chain_status()
                agents = {}
                for m in ("mlp", "naive"):
                    last = app.assessments(m, None, 1)
                    agents[m] = {"lastLogged": last[0] if last else None,
                                 "runningInDemo": bool(app.current and app.current.endedAt is None and m in app.current.procs and app.current.procs[m].poll() is None)}
                return self._json(200, {"agents": agents, "demo": app.current.view() if app.current else None, "chains": cs["rpc"],
                                        "reactiveBalance": cs.get("reactiveBalance"), "scenarios": SCENARIOS})
            if u.path == "/api/assessments":
                try:
                    limit = max(1, min(500, int(q.get("limit", 100))))
                except ValueError:
                    return self._json(400, {"error": "limit must be an integer"})
                model = q.get("model")
                if model and model not in ("mlp", "naive"):
                    return self._json(400, {"error": "model must be mlp or naive"})
                return self._json(200, {"assessments": app.assessments(model, q.get("status"), limit)})
            if u.path == "/api/contracts":
                return self._json(200, contracts())
            if u.path == "/api/demo/scenarios":
                return self._json(200, {"scenarios": SCENARIOS, "enabled": app.demo})
            if u.path == "/api/demo/runs":
                return self._json(200, {"runs": [r.view() for r in sorted(app.runs.values(), key=lambda r: -r.startedAt)]})
            m = re.fullmatch(r"/api/demo/runs/([0-9a-f]{12})", u.path)
            if m:
                r = app.runs.get(m.group(1))
                return self._json(200, r.view()) if r else self._json(404, {"error": "no such run"})
            return self._json(404, {"error": "not found"})

        def do_POST(self):
            if not app.allow(self.client_address[0], per_min=20):
                return self._json(429, {"error": "rate limited"})
            u = urlparse(self.path)
            if u.path not in ("/api/demo/trigger", "/api/demo/stop"):
                return self._json(404, {"error": "not found"})
            if not self._authed():
                return self._json(401, {"error": "missing or wrong token (Authorization: Bearer <DEMO_TOKEN>)"})
            if u.path == "/api/demo/stop":
                return self._json(*app.stop())
            try:
                n = int(self.headers.get("Content-Length", 0))
                body = json.loads(self.rfile.read(min(n, 4096)) or b"{}")
            except (ValueError, json.JSONDecodeError):
                return self._json(400, {"error": "body must be JSON"})
            if not isinstance(body, dict) or not isinstance(body.get("scenario"), str):
                return self._json(400, {"error": 'body must be {"scenario": "<name>"}'})
            return self._json(*app.trigger(body["scenario"]))
    return H


def main() -> None:
    load_dotenv(AGENT_DIR.parent / ".env")
    load_dotenv()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=int(os.getenv("BACKEND_PORT", "8787")))
    ap.add_argument("--no-demo", action="store_true", help="serve status and assessments only")
    a = ap.parse_args()
    token = os.getenv("DEMO_TOKEN") or secrets.token_urlsafe(18)
    origins = [o.strip() for o in os.getenv("ALLOWED_ORIGINS", "https://pegreflex.onrender.com").split(",") if o.strip()]
    app = App(demo=not a.no_demo, token=token, origins=origins)
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), make_handler(app))
    print(f"pegreflex backend {VERSION} on http://127.0.0.1:{a.port}  (demo {'enabled' if app.demo else 'disabled'})")
    if not os.getenv("DEMO_TOKEN"):
        print(f"DEMO_TOKEN not set; generated one for this session: {token}")
    print(f"allowed browser origins: localhost, {', '.join(origins)}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
