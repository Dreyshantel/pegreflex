"""Thin web3 helpers: post scores to the RiskOracle and read event logs."""
from __future__ import annotations

import os

from web3 import Web3

ORACLE_ABI = [
    {
        "type": "function",
        "name": "postSignal",
        "stateMutability": "nonpayable",
        "inputs": [
            {"name": "asset", "type": "address"},
            {"name": "scoreBps", "type": "uint16"},
            {"name": "priceE8", "type": "uint128"},
            {"name": "modelId", "type": "bytes32"},
        ],
        "outputs": [],
    }
]


def connect(rpc: str) -> Web3:
    w3 = Web3(Web3.HTTPProvider(rpc, request_kwargs={"timeout": 20}))
    if not w3.is_connected():
        raise SystemExit(f"cannot reach RPC {rpc}")
    return w3


class OraclePoster:
    def __init__(self, rpc: str, oracle: str, private_key: str):
        self.w3 = connect(rpc)
        self.acct = self.w3.eth.account.from_key(private_key)
        self.oracle = self.w3.eth.contract(address=Web3.to_checksum_address(oracle), abi=ORACLE_ABI)
        self.chain_id = self.w3.eth.chain_id

    def post(self, asset: str, score_bps: int, price: float, model_id: bytes) -> str:
        tx = self.oracle.functions.postSignal(
            Web3.to_checksum_address(asset), int(score_bps), int(round(price * 1e8)), model_id
        ).build_transaction(
            {
                "from": self.acct.address,
                "nonce": self.w3.eth.get_transaction_count(self.acct.address, "pending"),
                "chainId": self.chain_id,
            }
        )
        signed = self.acct.sign_transaction(tx)
        raw = getattr(signed, "raw_transaction", None) or signed.rawTransaction
        h = self.w3.eth.send_raw_transaction(raw)
        self.w3.eth.wait_for_transaction_receipt(h, timeout=60)
        return "0x" + h.hex().removeprefix("0x")


def env(name: str, default: str | None = None) -> str:
    v = os.getenv(name) or default  # an empty value in .env counts as unset
    if v is None:
        raise SystemExit(f"missing env var {name} (see .env.example)")
    return v
