"""Write docs/config.json for the live dashboard from a deployment.

    python scripts/dashboard_config.py                 # reads .env (+ deployments.env)
    python scripts/dashboard_config.py local.env       # e.g. a local rehearsal

Computes every function selector and event topic the page needs, so the page
itself carries no hand-written hashes. Reporter labels come from the agent
keys in the env file (only the public addresses are written).
"""
from __future__ import annotations

import json
import time
import sys
from pathlib import Path

from dotenv import dotenv_values
from eth_account import Account
from web3 import Web3

ROOT = Path(__file__).resolve().parent.parent

FUNCTIONS = {
    "state": "state()", "reporters": "reporters()", "reputation": "reputation(address)",
    "readings": "readings(address)", "policy": "policy()", "grading": "grading()",
    "assessments": "assessments()", "lastTransition": "lastTransition()",
    "mode": "mode()", "balances": "balances()", "protections": "protections()", "lastLatency": "lastLatency()",
    "debt": "debt(address)", "trigger": "trigger()", "transitions": "transitions()", "requests": "requests()",
    "lastPriceAt": "lastPriceAt()", "signalCount": "signalCount()",
}
EVENTS = {
    "AnswerUpdated": "AnswerUpdated(int256,uint256,uint256)",
    "AssessmentTriggered": "AssessmentTriggered(uint256,uint256,uint256,uint256)",
    "AssessmentRequested": "AssessmentRequested(uint256,address,uint256,uint16,uint64,uint256)",
    "RiskSignal": "RiskSignal(address,address,bytes32,uint256,uint256,uint256)",
    "AlarmDiscounted": "AlarmDiscounted(address,uint256,uint256,uint256)",
    "ModelGraded": "ModelGraded(address,uint8,uint256,uint256,uint256)",
    "RiskStateChanged": "RiskStateChanged(uint8,uint8,uint256,bytes32,uint256,uint256,uint256)",
    "Protected": "Protected(address,uint256,uint256,uint16,bytes32,uint64,uint256)",
    "Reentered": "Reentered(address,uint256,uint256,uint16,uint64)",
    "PriceObserved": "PriceObserved(uint256,uint256,uint256,uint256)",
    "SignalObserved": "SignalObserved(address,uint256,uint256,uint256,uint256,uint256)",
}


def deployment_block(rpc: str, address: str) -> int:
    """First block where `address` has code (binary search on eth_getCode)."""
    w3 = Web3(Web3.HTTPProvider(rpc, request_kwargs={"timeout": 20}))
    a = Web3.to_checksum_address(address)
    hi = w3.eth.block_number
    lo = max(0, hi - 2_000_000)
    try:
        if not w3.eth.get_code(a, lo):
            while lo < hi:
                mid = (lo + hi) // 2
                if w3.eth.get_code(a, mid):
                    hi = mid
                else:
                    lo = mid + 1
        return lo
    except Exception as e:  # node without history: fall back to a recent window
        print(f"  could not search history on {rpc} ({e}); using head - 20000")
        return max(0, w3.eth.block_number - 20_000)


def h(text: str) -> str:
    return "0x" + Web3.keccak(text=text).hex().removeprefix("0x")


def main() -> None:
    if "--snapshot-only" in sys.argv:
        # CI mode (.github/workflows/refresh-history.yml): refresh docs/history.json from the
        # committed docs/config.json. Needs no .env and no keys, only public RPCs.
        write_snapshot(json.loads((ROOT / "docs" / "config.json").read_text()))
        return
    env_file = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / ".env"
    env = {**dotenv_values(env_file), **dotenv_values(ROOT / "deployments.env")} if len(sys.argv) == 1 else dotenv_values(env_file)

    labels = {}
    models = {}
    for key, name, kind in (("AGENT_PRIVATE_KEY", "Neural net", "MLP 8-16-8-1, trained on depeg regimes"),
                            ("AGENT2_PRIVATE_KEY", "Naive rule", "alarms at any 0.5 % deviation")):
        if env.get(key):
            a = Account.from_key(env[key]).address
            labels[a] = name
            models[a] = {"name": name, "kind": kind}

    local = "127.0.0.1" in (env.get("BASE_SEPOLIA_RPC") or "")
    cfg = {
        "chains": {
            # sepolia.base.org caps eth_getLogs at a few hundred blocks (~1 min of
            # 200 ms blocks); the dashboard needs longer history, so use publicnode.
            "base": {"rpc": env.get("DASHBOARD_BASE_RPC") or (env["BASE_SEPOLIA_RPC"] if local
                     else "https://base-sepolia-rpc.publicnode.com"), "explorer": "https://sepolia.basescan.org",
                     "logSpan": 2000, "lookback": 2000 if local else 10000},
            "lasna": {"rpc": env["REACTIVE_RPC"], "explorer": "https://lasna.reactscan.net",
                      "logSpan": 2000, "lookback": 2000 if local else 4000},
            "unichain": {"rpc": env["UNICHAIN_SEPOLIA_RPC"], "explorer": "https://sepolia.uniscan.xyz",
                         "logSpan": 2000, "lookback": 2000 if local else 4000},
        },
        "contracts": {
            "reactive": env["REFLEX_REACTIVE"], "oracle": env["RISK_ORACLE"],
            "feed": env["PRICE_FEED"], "desk": env["ASSESSMENT_DESK"],
        },
        "vaults": [v for v in (
            {"name": "Base Sepolia vault", "chain": "base", "address": env.get("BASE_VAULT")},
            {"name": "Unichain Sepolia vault", "chain": "unichain", "address": env.get("UNICHAIN_VAULT")},
        ) if v["address"]],
        "labels": labels,
        "models": models,
        "repo": "https://github.com/Dreyshantel/pegreflex",
        "selectors": {k: h(sig)[:10] for k, sig in FUNCTIONS.items()},
        "topics": {h(sig): name for name, sig in EVENTS.items()},
        "signatures": EVENTS,
        "proxies": {"base": env.get("BASE_CALLBACK_PROXY"), "unichain": env.get("UNICHAIN_CALLBACK_PROXY"),
                    "lasna": env.get("SYSTEM_CONTRACT", "0x8888888888888888888888888888888888888888")},
        "refreshMs": 5000,
    }
    meta = {"base": (84532, "Base Sepolia"), "lasna": (5318007, "Reactive Lasna"), "unichain": (1301, "Unichain Sepolia")}
    for k, (cid, nm) in meta.items():
        cfg["chains"][k]["chainId"], cfg["chains"][k]["name"] = cid, nm
    # where each contract lives and was deployed, for the Smart Contracts page
    placed = [("reactive", "lasna"), ("oracle", "base"), ("feed", "base"), ("desk", "base")]
    placed += [(f"vault:{v['chain']}", v["chain"]) for v in cfg["vaults"]]
    cfg["deployBlocks"] = {}
    for key, chain in placed:
        addr = cfg["contracts"][key] if ":" not in key else next(v["address"] for v in cfg["vaults"] if v["chain"] == key.split(":")[1])
        cfg["deployBlocks"][addr] = deployment_block(cfg["chains"][chain]["rpc"], addr)
    starts = {"base": cfg["contracts"]["feed"], "lasna": cfg["contracts"]["reactive"]}
    if env.get("UNICHAIN_VAULT"):
        starts["unichain"] = env["UNICHAIN_VAULT"]
    for chain, addr in starts.items():
        cfg["chains"][chain]["fromBlock"] = deployment_block(cfg["chains"][chain]["rpc"], addr)
        print(f"  {chain}: history from block {cfg['chains'][chain]['fromBlock']}")
    # eth_getLogs range caps: publicnode Base 50k, Lasna and Unichain 1k
    spans = {"base": 2000 if local else 49_000, "lasna": 1000, "unichain": 1000}
    for name, c in cfg["chains"].items():
        c["logSpan"] = spans[name]
        c.pop("lookback", None)
    out = ROOT / "docs" / "config.json"
    out.write_text(json.dumps(cfg, indent=2) + "\n")
    print(f"wrote {out}")
    if "--no-snapshot" not in sys.argv:
        write_snapshot(cfg)


def write_snapshot(cfg: dict) -> None:
    """docs/history.json: raw logs up to the current head, so the app can start
    from an index instead of re-scanning every block through rate-limited public
    RPCs. These are the unmodified eth_getLogs results; the app decodes them
    exactly like live logs and fetches everything after `toBlock` itself."""
    C = cfg["contracts"]
    vaults = [v["address"].lower() for v in cfg["vaults"]]
    addrs = {"base": [C["oracle"], C["feed"], C["desk"]] + [v["address"] for v in cfg["vaults"] if v["chain"] == "base"],
             "lasna": [C["reactive"]], "unichain": [v["address"] for v in cfg["vaults"] if v["chain"] == "unichain"]}
    out = ROOT / "docs" / "history.json"
    # Incremental: continue each chain from the previous snapshot's toBlock, keeping its logs,
    # as long as that snapshot belongs to the same deployment (same contract set + start block).
    prev = {}
    if out.exists() and "--full" not in sys.argv:
        try:
            old = json.loads(out.read_text())
            if old.get("deployment") == deployment_key(cfg):
                prev = old.get("chains", {})
        except (ValueError, OSError):
            prev = {}
    snap = {"generatedAt": int(time.time()), "deployment": deployment_key(cfg), "chains": {}}
    for ch, a in addrs.items():
        if not a:
            continue
        c = cfg["chains"][ch]
        w3 = Web3(Web3.HTTPProvider(c["rpc"], request_kwargs={"timeout": 30}))
        head = w3.eth.block_number
        p = prev.get(ch)
        logs = list(p["logs"]) if p else []
        times = dict(p.get("blockTimes", {})) if p else {}
        frm = p["toBlock"] + 1 if p else c["fromBlock"]
        done = frm - 1
        while frm <= head:
            to = min(frm + c["logSpan"] - 1, head)
            for attempt in range(8):
                try:
                    got = w3.eth.get_logs({"fromBlock": frm, "toBlock": to, "address": [Web3.to_checksum_address(x) for x in a]})
                    break
                except Exception:
                    time.sleep(min(30, 2 * (attempt + 1)))
            else:
                # keep what was read so far; the next run continues from here
                print(f"  {ch}: stopped at block {done} after repeated RPC errors on {frm}-{to}")
                break
            for l in got:
                logs.append({"address": l["address"], "topics": ["0x" + bytes(x).hex() for x in l["topics"]], "data": "0x" + bytes(l["data"]).hex(),
                             "blockNumber": hex(l["blockNumber"]), "transactionHash": "0x" + bytes(l["transactionHash"]).hex(), "logIndex": hex(l["logIndex"])})
                if ch != "lasna" and l["address"].lower() in vaults and str(l["blockNumber"]) not in times:
                    times[str(l["blockNumber"])] = w3.eth.get_block(l["blockNumber"])["timestamp"]  # vault events need their block time
            done = to
            frm = to + 1
        snap["chains"][ch] = {"toBlock": done, "logs": logs, "blockTimes": times}
        print(f"  snapshot {ch}: {len(logs)} logs up to block {done}{' (incremental)' if p else ''}")
    out.write_text(json.dumps(snap, separators=(",", ":")) + "\n")
    print(f"wrote {out} ({out.stat().st_size // 1024} KB)")


def deployment_key(cfg: dict) -> str:
    c = cfg["contracts"]
    return f"{c['reactive']}:{c['oracle']}:{c['feed']}:{cfg['chains']['lasna']['fromBlock']}".lower()


if __name__ == "__main__":
    main()
