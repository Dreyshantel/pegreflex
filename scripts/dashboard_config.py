"""Write docs/config.json for the live dashboard from a deployment.

    python scripts/dashboard_config.py                 # reads .env (+ deployments.env)
    python scripts/dashboard_config.py local.env       # e.g. a local rehearsal

Computes every function selector and event topic the page needs, so the page
itself carries no hand-written hashes. Reporter labels come from the agent
keys in the env file (only the public addresses are written).
"""
from __future__ import annotations

import json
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
}


def h(text: str) -> str:
    return "0x" + Web3.keccak(text=text).hex().removeprefix("0x")


def main() -> None:
    env_file = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / ".env"
    env = {**dotenv_values(env_file), **dotenv_values(ROOT / "deployments.env")} if len(sys.argv) == 1 else dotenv_values(env_file)

    labels = {}
    for key, name in (("AGENT_PRIVATE_KEY", "MLP (neural net)"), ("AGENT2_PRIVATE_KEY", "Naive threshold")):
        if env.get(key):
            labels[Account.from_key(env[key]).address] = name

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
        "selectors": {k: h(sig)[:10] for k, sig in FUNCTIONS.items()},
        "topics": {h(sig): name for name, sig in EVENTS.items()},
        "refreshMs": 4000,
    }
    out = ROOT / "docs" / "config.json"
    out.write_text(json.dumps(cfg, indent=2) + "\n")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
