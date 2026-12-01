// Reactive Pipeline: the real contracts, subscriptions and callbacks, and one execution traced through them.
import { store, on, CFG, short, chainName, label, pct, settings } from "../core.js";
import { esc, icon, chip, hash, verifyBtn, card, kv, empty, skeleton, drawer, when } from "../ui.js";
import { lifecycle } from "../narrate.js";
import { eventBlock } from "./shared.js";

const C = () => CFG.contracts;
const vault = (ch) => CFG.vaults.find((v) => v.chain === ch)?.address;
function nodes() {
  return {
    feed: { x: 20, y: 40, w: 180, t: "PriceFeed", s: "Base Sepolia · 84532", a: C().feed, ch: "base", role: "origin", emits: ["AnswerUpdated(int256,uint256,uint256)"], note: "Chainlink-compatible price feed. Its AnswerUpdated is the origin event." },
    desk: { x: 300, y: 40, w: 190, t: "AssessmentDesk", s: "Base Sepolia · callback", a: C().desk, ch: "base", role: "callback", emits: ["AssessmentRequested(uint256,address,uint256,uint16,uint64,uint256)"], note: "Callback contract. Receives Reactive's onAssessmentRequest and emits the request the AI agents listen for." },
    oracle: { x: 570, y: 40, w: 180, t: "RiskOracle", s: "Base Sepolia · 84532", a: C().oracle, ch: "base", role: "origin", emits: ["RiskSignal(address,address,bytes32,uint256,uint256,uint256)"], note: "Where AI scores land. Allow-listed reporters post score + modelId." },
    vb: { x: 820, y: 40, w: 180, t: "ReflexVault", s: "Base Sepolia · callback", a: vault("base"), ch: "base", role: "destination", emits: ["Protected(...)", "Reentered(...)"], note: "Callback contract. onRiskState swaps into the safe asset on PROTECTED, back on NORMAL." },
    ai: { x: 380, y: 170, w: 240, t: "AI agents (off-chain)", s: "neural net · naive rule", a: null, ch: null, role: "ai", emits: ["postSignal(asset, score, price, modelId)"], note: "Python agents: rebuild the price window from AnswerUpdated, run the model, post the score. They hold no vault keys." },
    rx: { x: 170, y: 300, w: 600, t: "ReflexReactive", s: "Reactive Lasna · 5318007 · react() on every subscribed event", a: C().reactive, ch: "lasna", role: "reactive",
      emits: ["PriceObserved", "AssessmentTriggered", "SignalObserved", "AlarmDiscounted", "ModelGraded", "RiskStateChanged"], note: "Subscribed to AnswerUpdated@PriceFeed and RiskSignal@RiskOracle. Grades calls, weighs votes by reputation, decides, requests callbacks." },
    vu: { x: 820, y: 420, w: 180, t: "ReflexVault", s: "Unichain Sepolia · callback", a: vault("unichain"), ch: "unichain", role: "destination", emits: ["Protected(...)", "Reentered(...)"], note: "Same callback contract on a second destination chain." },
  };
}
// [from, to, step, label, kind]
const EDGES = [
  ["feed", "rx", "1", "AnswerUpdated → subscription", ""], ["rx", "desk", "2", "callback: onAssessmentRequest", "cb"], ["desk", "ai", "3", "AssessmentRequested → agents", "ai"],
  ["ai", "oracle", "4", "postSignal tx", "ai"], ["oracle", "rx", "4", "RiskSignal → subscription", ""], ["rx", "vb", "6", "callback: onRiskState", "cb"], ["rx", "vu", "6", "callback: onRiskState", "cb"],
];
const STAGE_EDGES = { origin: ["feed>rx"], trigger: ["rx>desk"], request: ["desk>ai"], ai: ["ai>oracle", "oracle>rx"], decide: ["rx>vb", "rx>vu"], callbacks: ["rx>vb", "rx>vu"] };
const STAGE_NODES = { origin: ["feed"], trigger: ["rx"], request: ["desk", "ai"], ai: ["ai", "oracle"], decide: ["rx"], callbacks: ["vb", "vu"] };

// hand-routed edges for a fixed layout (viewBox 1010 x 500)
const PATHS = {
  "feed>rx": "M110,104 C110,210 230,210 230,300",
  "rx>desk": "M330,300 L330,106",
  "desk>ai": "M450,104 L450,168",
  "ai>oracle": "M590,170 L620,106",
  "oracle>rx": "M700,104 L700,298",
  "rx>vb": "M770,312 C805,312 785,72 818,72",
  "rx>vu": "M770,336 C805,336 785,452 818,452",
};
const edgePath = (N, a, b) => PATHS[`${a}>${b}`];
let selExec = null, selStage = 0, hot = { edges: [], nodes: [] };
function diagram() {
  const N = nodes();
  let s = `<defs><marker id="pa" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8z" fill="#2a3443"/></marker>
    <marker id="pah" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8z" fill="#2dd4bf"/></marker></defs>`;
  s += `<text x="8" y="22" class="plabel">BASE SEPOLIA · origin + callbacks</text><text x="8" y="292" class="plabel">REACTIVE LASNA</text><text x="1008" y="412" text-anchor="end" class="plabel">UNICHAIN SEPOLIA</text><text x="628" y="200" class="plabel">OFF-CHAIN</text>`;
  s += `<line x1="0" x2="1010" y1="128" y2="128" stroke="#1f2834" stroke-dasharray="3 6"/><line x1="0" x2="1010" y1="268" y2="268" stroke="#1f2834" stroke-dasharray="3 6"/><line x1="0" x2="1010" y1="392" y2="392" stroke="#1f2834" stroke-dasharray="3 6"/>`;
  for (const [a, b, step, lab, kind] of EDGES) {
    const d = edgePath(N, a, b), isHot = hot.edges.includes(`${a}>${b}`);
    s += `<path class="pedge ${kind}" d="${d}" marker-end="url(#${isHot ? "pah" : "pa"})" style="${isHot ? "stroke:#2dd4bf;stroke-width:2.6" : ""}"><title>step ${step}: ${esc(lab)}</title></path>`;
  }
  const lbl = [["1 · AnswerUpdated", 122, 190], ["2 · callback", 338, 262], ["3 · AssessmentRequested", 458, 142], ["4 · postSignal", 612, 150], ["4 · RiskSignal", 708, 262], ["6 · callbacks", 790, 200]];
  for (const [t, x, y] of lbl) s += `<text x="${x}" y="${y}" class="plabel">${t}</text>`;
  for (const [k, n] of Object.entries(N)) {
    const h = 64, isHot = hot.nodes.includes(k);
    s += `<g class="pnode ${isHot ? "hot" : ""}" data-node="${k}" tabindex="0" role="button" aria-label="${esc(n.t)} details"><rect class="box" x="${n.x}" y="${n.y}" width="${n.w}" height="${h}" rx="6"/>
      <rect x="${n.x}" y="${n.y + 8}" width="3" height="${h - 16}" fill="${{ origin: "#3d8bfd", callback: "#2dd4bf", destination: "#2dd4bf", ai: "#8b7cf6", reactive: "#2dd4bf" }[n.role]}"/>
      <text x="${n.x + 14}" y="${n.y + 22}">${esc(n.t)}</text><text class="s" x="${n.x + 14}" y="${n.y + 38}">${esc(n.s)}</text>
      <text class="m" x="${n.x + 14}" y="${n.y + 54}">${n.a ? esc(short(n.a)) : "no address · off-chain"}</text></g>`;
  }
  return `<svg viewBox="0 0 1010 500" role="img" aria-label="PegReflex pipeline across Base Sepolia, Reactive Lasna, Unichain Sepolia and the off-chain AI">${s}</svg>`;
}

function nodeDrawer(k) {
  const n = nodes()[k];
  const subs = k === "rx" ? `<h4>Subscriptions (set in the constructor)</h4><pre class="code">SYSTEM.subscribe(84532, ${C().oracle}, RiskSignal, *, *, *)
SYSTEM.subscribe(84532, ${C().feed}, AnswerUpdated, *, *, *)</pre>
    <h4>Callback destinations</h4>${kv([["Assessment desk", `Base Sepolia · ${hash("base", C().desk, "address")}`], ...CFG.vaults.map((v) => [`Vault`, `${chainName(v.chain)} · ${hash(v.chain, v.address, "address")}`])])}` : "";
  drawer(esc(n.t), `${kv([["Role", esc(n.role)], ["Network", n.ch ? `${esc(chainName(n.ch))} · chain ${CFG.chains[n.ch].chainId}` : "off-chain (Python)"], ["Address", n.a ? hash(n.ch, n.a, "address") : "–"]])}
    <p class="muted">${esc(n.note)}</p><h4>Emits / calls</h4><pre class="code">${n.emits.map(esc).join("\n")}</pre>${subs}`);
}

function checklist(x) {
  const st = lifecycle(x), get = (k) => st.find((s) => s.key === k);
  const assess = get("trigger").event, req = get("request").event, ai = get("ai").event, dec = get("decide").event;
  const proc = assess ? store.events.find((e) => e.n === "PriceObserved" && e.tx === assess.tx) : null;
  const rows = [
    ["Event observed", "origin AnswerUpdated on Base", get("origin").event],
    ["Event processed", "react() ran on Lasna (PriceObserved)", proc],
    ["AI assessment requested", "AssessmentTriggered on Lasna", assess],
    ["Callback received by AI desk", "AssessmentRequested on Base", req],
    ["AI inference completed", "RiskSignal posted on Base", ai],
    ["Reactive transaction submitted", "RiskStateChanged mined on Lasna", dec],
    ...x.callbacks.map((c) => [`Callback received · ${chainName(c.ch)}`, `${c.n} on the vault`, c]),
  ];
  for (let i = x.callbacks.length; i < x.expected; i++) rows.push([`Callback ${i + 1}`, x.status === "pending" ? "awaiting delivery" : "no callback log observed", null, x.status === "pending" ? "pending" : "error"]);
  return `<table class="tbl"><thead><tr><th>state</th><th>evidence</th><th>transaction</th><th>verify</th></tr></thead><tbody>${rows.map(([t, d, e, forced]) => `<tr>
    <td>${chip(e ? "✓ " + t : t, e ? "ok" : forced || "idle")}</td><td class="muted">${esc(d)}${e ? ` · <span class="mono">${esc(new Date(e.ts * 1000).toLocaleTimeString([], { hour12: false }))}</span>` : ""}</td>
    <td>${e ? hash(e.ch, e.tx) : `<span class="muted">${forced ? "–" : "not part of this execution"}</span>`}</td><td>${e ? verifyBtn(e.ch, e.tx) : ""}</td></tr>`).join("")}
    <tr><td>${chip("Callback verified", "idle")}</td><td class="muted" colspan="3">Click "Verify receipt" on a callback row: it fetches eth_getTransactionReceipt and shows status, block and confirmations.</td></tr></tbody></table>`;
}

let playing = null;
export default {
  mount(el, ctx) {
    const draw = () => {
      if (!store.loaded) { el.innerHTML = card("Pipeline", skeleton(6)); return; }
      const X = store.executions, x = X.find((e) => e.id === selExec) || [...X].reverse().find((e) => e.to === 1) || X.at(-1);
      if (x) selExec = x.id;
      const st = x ? lifecycle(x) : [], s = st[selStage];
      if (s) { hot = { edges: STAGE_EDGES[s.key] || [], nodes: STAGE_NODES[s.key] || [] }; }
      el.innerHTML = `<p class="lede">The real integration, as deployed. Two subscriptions bring events from Base Sepolia into the Reactive contract on Lasna; three callback
        contracts receive its transactions. The AI sits <b>between two reactive transactions</b>: one asks it, the next acts on its answer. Click any contract for details.</p>
      <div class="grid">
        <div class="g12">${card(`${icon("pipeline")} Pipeline`, `<div class="pipe card-b">${diagram()}</div>`, `<span class="r">highlight: ${s ? esc(s.title) : "–"}</span>`)}</div>
        <div class="g12">${x ? card(`${icon("history")} Trace one execution`, `
          <div class="row between" style="padding:12px 16px;border-bottom:1px solid var(--line)">
            <select id="pSel" aria-label="choose execution">${[...X].reverse().map((e) => `<option value="${esc(e.id)}" ${e.id === x.id ? "selected" : ""}>${e.to ? "PROTECT" : "RELEASE"} · ${new Date(e.ts * 1000).toLocaleString()} · ${e.callbacks.length}/${e.expected} callbacks</option>`).join("")}</select>
            <button class="btn" id="pPlay">${icon("play", "xs")} ${playing ? "Stop" : "Step through the trace"}</button></div>
          <div class="rail">${st.map((t, i) => `<div class="stage k-${t.tone}" data-st="${i}" tabindex="0" aria-pressed="${i === selStage}"><div class="n">STEP ${t.n}</div><div class="t">${esc(t.title)}</div>${chip(t.status, t.tone)}<div class="when">${t.event ? esc(new Date(t.event.ts * 1000).toLocaleTimeString([], { hour12: false })) : "–"}</div></div>`).join("")}</div>
          <div class="card-b" id="stageDetail">${s ? `<p class="muted" style="margin-top:0">${esc(s.detail)}</p>${s.events?.length ? s.events.map((e) => eventBlock(e, chainName(e.ch))).join("") : s.event ? eventBlock(s.event) : empty("No transaction for this step", esc(s.detail))}` : ""}</div>`)
        : card("Trace one execution", empty("No execution yet"))}</div>
        <div class="g12">${x ? card(`${icon("check")} Lifecycle states for this execution`, `<div class="card-b">${checklist(x)}</div>`) : ""}</div>
      </div>`;
      el.querySelectorAll("[data-node]").forEach((n) => { n.onclick = () => nodeDrawer(n.dataset.node); n.onkeydown = (e) => { if (e.key === "Enter") nodeDrawer(n.dataset.node); }; });
      el.querySelectorAll("[data-st]").forEach((n) => { const pick = () => { selStage = +n.dataset.st; stop(); draw(); }; n.onclick = pick; n.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } }; });
      const sel = el.querySelector("#pSel"); if (sel) sel.onchange = () => { selExec = sel.value; selStage = 0; stop(); draw(); };
      const pl = el.querySelector("#pPlay"); if (pl) pl.onclick = () => { if (playing) { stop(); draw(); return; } selStage = 0; draw(); playing = setInterval(() => { if (selStage >= 5) { stop(); draw(); return; } selStage++; draw(); }, settings.motion ? 1400 : 2400); draw(); };
    };
    const stop = () => { if (playing) clearInterval(playing); playing = null; };
    draw();
    const offs = [on("data", (a) => { if (a?.length && !playing) draw(); })];
    return () => { stop(); offs.forEach((f) => f()); };
  },
};
