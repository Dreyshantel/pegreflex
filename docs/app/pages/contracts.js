// Smart Contracts: what is deployed where, checked live (code present, creation tx, Sourcify).
import { store, on, CFG, rpc, chainName, pct, price, short } from "../core.js";
import { esc, icon, chip, hash, card, kv, skeleton } from "../ui.js";

const LIST = () => [
  { key: "reactive", name: "ReflexReactive", ch: "lasna", a: CFG.contracts.reactive, role: "Reactive contract: triggers, grades, decides, requests callbacks",
    events: "subscribes: AnswerUpdated@PriceFeed, RiskSignal@RiskOracle", dest: "AssessmentDesk (Base) · ReflexVault (Base, Unichain)" },
  { key: "feed", name: "PriceFeed", ch: "base", a: CFG.contracts.feed, role: "origin: Chainlink-compatible price feed", events: "emits AnswerUpdated", dest: "–" },
  { key: "oracle", name: "RiskOracle", ch: "base", a: CFG.contracts.oracle, role: "origin: AI scores land here", events: "emits RiskSignal", dest: "–" },
  { key: "desk", name: "AssessmentDesk", ch: "base", a: CFG.contracts.desk, role: "callback contract: Reactive's requests to the AI", events: "emits AssessmentRequested", dest: "called by Base callback proxy" },
  ...CFG.vaults.map((v) => ({ key: "vault:" + v.chain, name: "ReflexVault", ch: v.chain, a: v.address, role: "callback contract: protect / re-enter", events: "emits Protected, Reentered", dest: `called by ${chainName(v.chain)} callback proxy` })),
];
const info = {}; // address -> { code, tx, sourcify }

async function inspect(c) {
  const out = info[c.a] = info[c.a] || {};
  try { const code = await rpc(c.ch, "eth_getCode", [c.a, "latest"]); out.code = code && code !== "0x" ? (code.length - 2) / 2 : 0; } catch (e) { out.code = null; }
  const bn = CFG.deployBlocks?.[c.a];
  if (bn != null && out.tx === undefined) {
    try {
      const b = await rpc(c.ch, "eth_getBlockByNumber", ["0x" + bn.toString(16), true]);
      out.tx = null;
      for (const t of b.transactions.filter((t) => !t.to)) {
        const r = await rpc(c.ch, "eth_getTransactionReceipt", [t.hash]);
        if (r?.contractAddress?.toLowerCase() === c.a.toLowerCase()) { out.tx = t.hash; out.status = parseInt(r.status, 16) === 1 ? "success" : "failed"; break; }
      }
      out.block = bn;
    } catch (e) { out.tx = null; out.txErr = e.message; }
  }
}
// Sourcify API v2: GET /server/v2/contract/{chainId}/{address} -> { match: "exact_match" | "match" | null }
async function sourcify(list) {
  await Promise.all(list.map(async (c) => {
    try {
      const r = await fetch(`https://sourcify.dev/server/v2/contract/${CFG.chains[c.ch].chainId}/${c.a}`);
      if (r.status === 404) { (info[c.a] ||= {}).sourcify = "not verified"; return; }
      const j = await r.json();
      (info[c.a] ||= {}).sourcify = j.match ? j.match.replace("_", " ") : "not verified";
      info[c.a].sourcifyUrl = `https://repo.sourcify.dev/${CFG.chains[c.ch].chainId}/${c.a}`;
    } catch { (info[c.a] ||= {}).sourcify = "unavailable"; }
  }));
}

export default {
  mount(el) {
    let alive = true;
    const draw = () => {
      const L = LIST(), live = store.live;
      el.innerHTML = `<p class="lede">Every deployed contract, checked live from your browser: bytecode present at the address, the creation transaction found in its deployment block,
        and source verification looked up on Sourcify. Nothing here is a placeholder: a contract that is missing would show as such.</p>
      <div class="grid">
      <div class="g12">${card(`${icon("contracts")} Deployments`, `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>contract</th><th>network · chain id</th><th>address</th><th>deployment tx</th><th>status</th><th>source</th><th>events</th><th>callback destination</th></tr></thead><tbody>
        ${L.map((c) => { const i = info[c.a] || {};
          const st = i.code == null ? chip("checking…", "pending") : i.code > 0 ? chip(`deployed · ${i.code.toLocaleString()} bytes`, "ok") : chip("no code at address", "error");
          const src = i.sourcify == null ? chip("checking…", "pending") : ["exact match", "match"].includes(i.sourcify) ? `<a href="${i.sourcifyUrl}" target="_blank" rel="noopener">${chip(`Sourcify: ${i.sourcify}`, "ok")}</a>` : chip(`Sourcify: ${i.sourcify}`, "idle");
          const tx = i.tx === undefined ? `<span class="muted">looking up…</span>` : i.tx ? `${hash(c.ch, i.tx, "tx", 4)} <span class="muted mono">#${i.block}</span>` : `<span class="muted">${i.txErr ? "lookup failed" : `block ${CFG.deployBlocks?.[c.a] ?? "?"} (factory or unknown)`}</span>`;
          return `<tr><td><b>${esc(c.name)}</b><div class="muted" style="font-size:11.5px">${esc(c.role)}</div></td><td>${esc(chainName(c.ch))} · <span class="mono">${CFG.chains[c.ch].chainId}</span></td>
            <td>${hash(c.ch, c.a, "address")}</td><td>${tx}</td><td>${st}</td><td>${src}</td><td class="muted">${esc(c.events)}</td><td class="muted">${esc(c.dest)}</td></tr>`; }).join("")}
        </tbody></table></div>`)}</div>
      <div class="g6">${card(`${icon("settings")} ReflexReactive configuration (read live)`, live.policy ? `<div class="card-b">${kv([
          ["Alarm threshold", pct(live.policy.enter)], ["All-clear threshold", pct(live.policy.exit)], ["Trusted weight to act", pct(live.policy.quorum)], ["Reputation floor", pct(live.policy.floor)],
          ["Reading freshness", live.policy.window + " s"], ["Decision cooldown", live.policy.cooldown + " s"],
          ["Calls graded over", live.grading.horizon + " s"], ["Peg broken below", price(live.grading.breakE8)], ["Reputation step", pct(live.grading.alpha)], ["New model reputation", pct(live.grading.defaultRep)],
          ["Ask the AI on", `${pct(live.trigger.moveBps)} move in ${live.trigger.window} s, or ${pct(live.trigger.devBps)} off peg · cooldown ${live.trigger.cooldown} s`],
        ])}</div>` : skeleton(6))}</div>
      <div class="g6">${card(`${icon("bolt")} Reactive Network infrastructure`, `<div class="card-b">${kv([
          ["System contract (Lasna)", hash("lasna", CFG.proxies.lasna, "address")], ["Callback proxy · Base Sepolia", hash("base", CFG.proxies.base, "address")],
          ["Callback proxy · Unichain Sepolia", hash("unichain", CFG.proxies.unichain, "address")],
          ["Reactive balance", live.reactiveBalance != null ? `${live.reactiveBalance.toFixed(4)} lREACT · debt ${live.reactiveDebt ? live.reactiveDebt.toFixed(4) : "none"}` : "–"],
          ...Object.entries(live.vaults || {}).map(([a, v]) => [`Vault ${short(a)}`, `${v.eth.toFixed(5)} ETH for callbacks · debt ${v.debt ? v.debt.toFixed(6) : "none"} · mode ${v.mode ? "PROTECTED" : "ACTIVE"}`]),
          ["Assessment desk", live.deskEth != null ? `${live.deskEth.toFixed(5)} ETH · debt ${live.deskDebt ? live.deskDebt.toFixed(6) : "none"}` : "–"],
        ])}</div>`)}</div>
      </div>`;
    };
    draw();
    const L = LIST();
    Promise.all([...L.map((c) => inspect(c).then(() => alive && draw())), sourcify(L).then(() => alive && draw())]);
    const offs = [on("live", () => alive && draw())];
    return () => { alive = false; offs.forEach((f) => f()); };
  },
};
