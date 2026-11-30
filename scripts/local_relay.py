"""Emulate Reactive Network between three local anvil chains.

For rehearsing the full loop offline, before spending testnet funds:

  1. watch RiskOracle and PriceFeed logs on the "Base" anvil
  2. deliver each one to ReflexReactive.react() on the "Lasna" anvil, sent
     from the system address (a MockSystem is placed there, which records the
     callback requests)
  3. execute every recorded callback on its destination anvil, sent from the
     callback proxy address, with the first argument overwritten by the
     reactive contract's address, as the real proxy does

    python scripts/local_relay.py deployments.env

On testnet none of this is needed: Reactive Network does it.
"""
from __future__ import annotations

import sys
import time

from dotenv import dotenv_values
from web3 import Web3

SYSTEM = "0x8888888888888888888888888888888888888888"
TOPICS = [Web3.keccak(text="RiskSignal(address,address,bytes32,uint256,uint256,uint256)"),
          Web3.keccak(text="AnswerUpdated(int256,uint256,uint256)")]
REACT_ABI = [{
    "type": "function", "name": "react", "stateMutability": "nonpayable", "outputs": [],
    "inputs": [{"name": "log", "type": "tuple", "components": [
        {"name": n, "type": t} for n, t in [
            ("chainId", "uint256"), ("contractAddress", "address"), ("topic0", "uint256"),
            ("topic1", "uint256"), ("topic2", "uint256"), ("topic3", "uint256"), ("data", "bytes"),
            ("blockNumber", "uint256"), ("opCode", "uint256"), ("blockHash", "uint256"),
            ("txHash", "uint256"), ("logIndex", "uint256")]]}],
}]
MOCK_ABI = [
    {"type": "function", "name": "callbackCount", "stateMutability": "view", "inputs": [],
     "outputs": [{"type": "uint256"}]},
    {"type": "function", "name": "callbackAt", "stateMutability": "view", "inputs": [{"type": "uint256"}],
     "outputs": [{"type": "tuple", "components": [
         {"name": "chainId", "type": "uint256"}, {"name": "recipient", "type": "address"},
         {"name": "gasLimit", "type": "uint64"}, {"name": "payload", "type": "bytes"}]}]},
]


def impersonate(w3: Web3, addr: str) -> None:
    w3.provider.make_request("anvil_impersonateAccount", [addr])
    w3.provider.make_request("anvil_setBalance", [addr, hex(10**20)])


def main() -> None:
    env = {**dotenv_values(".env"), **dotenv_values(sys.argv[1] if len(sys.argv) > 1 else "deployments.env")}
    base = Web3(Web3.HTTPProvider(env["BASE_SEPOLIA_RPC"]))
    lasna = Web3(Web3.HTTPProvider(env["REACTIVE_RPC"]))
    dest = {base.eth.chain_id: (base, env["BASE_CALLBACK_PROXY"])}
    if env.get("UNICHAIN_VAULT"):
        uni = Web3(Web3.HTTPProvider(env["UNICHAIN_SEPOLIA_RPC"]))
        dest[uni.eth.chain_id] = (uni, env["UNICHAIN_CALLBACK_PROXY"])

    oracle = Web3.to_checksum_address(env["RISK_ORACLE"])
    feed = Web3.to_checksum_address(env["PRICE_FEED"])
    reactive = lasna.eth.contract(address=Web3.to_checksum_address(env["REFLEX_REACTIVE"]), abi=REACT_ABI)
    mock = lasna.eth.contract(address=Web3.to_checksum_address(SYSTEM), abi=MOCK_ABI)
    impersonate(lasna, SYSTEM)
    for w3, proxy in dest.values():
        impersonate(w3, Web3.to_checksum_address(proxy))

    cursor, delivered = base.eth.block_number, mock.functions.callbackCount().call()
    print(f"relay up: oracle {oracle} + feed {feed} -> reactive {reactive.address} -> chains {list(dest)}")
    while True:
        head = base.eth.block_number
        if head > cursor:
            for log in base.eth.get_logs({"fromBlock": cursor + 1, "toBlock": head, "address": [oracle, feed], "topics": [TOPICS]}):
                t = [int.from_bytes(x, "big") for x in log["topics"]] + [0] * (4 - len(log["topics"]))
                rec = (base.eth.chain_id, log["address"], t[0], t[1], t[2], t[3], bytes(log["data"]), log["blockNumber"],
                       4, int.from_bytes(log["blockHash"], "big"), int.from_bytes(log["transactionHash"], "big"),
                       log["logIndex"])
                h = reactive.functions.react(rec).transact({"from": SYSTEM, "gas": 900_000})
                ok = lasna.eth.wait_for_transaction_receipt(h)["status"]
                print(f"react   <- {'price' if log['address'] == feed else 'signal'} block {log['blockNumber']}  status {ok}  gas {lasna.eth.get_transaction_receipt(h)['gasUsed']}")
            cursor = head

        n = mock.functions.callbackCount().call()
        for i in range(delivered, n):
            chain_id, recipient, gas, payload = mock.functions.callbackAt(i).call()
            payload = bytearray(payload)
            payload[4:36] = bytes(12) + bytes.fromhex(reactive.address[2:])  # proxy overwrites arg 0
            w3, proxy = dest[chain_id]
            h = w3.eth.send_transaction({"from": Web3.to_checksum_address(proxy), "to": recipient,
                                         "data": bytes(payload), "gas": gas})
            r = w3.eth.wait_for_transaction_receipt(h)
            print(f"callback -> chain {chain_id} {recipient}  status {r['status']}  gas {r['gasUsed']}")
        delivered = n
        time.sleep(0.5)


if __name__ == "__main__":
    main()
