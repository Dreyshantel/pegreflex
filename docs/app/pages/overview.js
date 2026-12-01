// Overview: what PegReflex is, whether it is running, and the latest full execution.
import { store, on, metrics, health, label, pct, price, ago, chainName, CFG, backend } from "../core.js";
import { demoHtml, bindDemo, resumeDemo } from "./demo.js";
import { NET_HASH } from "../model.js";
import { esc, icon, chip, dot, hash, term, card, skeleton, empty, when } from "../ui.js";
import { describe, lifecycle } from "../narrate.js";
import { openEvent, openExecution } from "./shared.js";

const KEY = ["AssessmentTriggered", "AssessmentRequested", "RiskSignal", "AlarmDiscounted", "ModelGraded", "RiskStateChanged", "Protected", "Reentered"];

function statusGrid() {
  const L = store.live, now = Date.now() / 1000;
  const items = [];
  // AI agents: from the timestamps of their on-chain posts
  const reps = (L.reporters || Object.keys(CFG.models || {}));
  for (const r of reps) {
    const last = [...store.inferences].reverse().find((i) => i.who.toLowerCase() === r.toLowerCase());
    const active = last && now - last.ts < 120;
    const ok = last && NET_HASH && /neural/i.test(label(r)) ? (last.modelId === NET_HASH ? " · weights verified" : " · weights differ") : "";
    items.push([active ? "ok" : "idle", `AI agent · ${label(r)}`, active ? `active · last score ${ago(last.ts)}${ok}` : last ? `idle · last score ${ago(last.ts)}${ok}. Agents run off-chain and post only while a demo runs.` : "no score posted yet"]);
  }
  const lastReact = [...store.events].reverse().find((e) => e.ch === "lasna");
  items.push([L.policy ? (L.reactiveDebt > 0 ? "error" : "ok") : "pending", "Reactive contract · Lasna",
    L.policy ? `state ${L.state ? "PROTECTED" : "NORMAL"} · ${L.reactiveBalance?.toFixed(3)} lREACT · debt ${L.reactiveDebt ? L.reactiveDebt.toFixed(4) : "none"} · last react() ${lastReact ? ago(lastReact.ts) : "–"}` : "reading…"]);
  const lastPrice = [...store.events].reverse().find((e) => e.n === "PriceObserved");
  items.push([lastPrice ? "ok" : "pending", "Event subscriptions", `RiskSignal @ RiskOracle and AnswerUpdated @ PriceFeed (Base Sepolia, set at deployment) · last delivered to react() ${lastPrice ? ago(lastPrice.ts) : "–"}`]);
  const m = metrics();
  const vaultsOk = Object.values(L.vaults || {}).every((v) => !v.debt);
  items.push([m.incomplete ? "error" : m.pending ? "pending" : "ok", "Callback processing", `${m.callbacksDelivered}/${m.callbacksRequested} callbacks delivered · ${m.pending} pending · ${m.incomplete} undelivered · callback debt ${vaultsOk ? "none" : "outstanding"}`]);
  for (const ch of ["base", "lasna", "unichain"]) {
    const h = health[ch];
    items.push([h ? (h.ok ? "ok" : "error") : "pending", `RPC · ${chainName(ch)} (${CFG.chains[ch].chainId})`, h ? (h.ok ? `reachable · ${h.ms} ms · block ${h.head ?? "–"}` : `unreachable: ${h.error}`) : "connecting…"]);
  }
  items.push([backend.state === "connected" ? "ok" : "idle", "Local backend (optional)", backend.state === "connected"
    ? `connected · v${backend.info.version} · demo runner ${backend.info.demoEnabled ? "enabled" : "disabled"}`
    : "not connected: on-chain data does not depend on it; it only runs demos from the operator's machine"]);
  return `<div class="status">${items.map(([t, b, d]) => `<div>${dot(t)}<b>${esc(b)}</b><span class="d">${esc(d)}</span></div>`).join("")}</div>`;
}

function metricsHtml() {
  const m = metrics();
  const cells = [
    [m.originEvents, "origin price events", "AnswerUpdated on Base Sepolia"],
    [m.assessments, "AI assessments requested", "by the Reactive contract"],
    [m.inferences, "AI inferences posted", "RiskSignal, both models"],
    [m.reactiveTxs, "reactive transactions", "react() runs on Lasna"],
    [`${m.callbacksDelivered}/${m.callbacksRequested}`, "callbacks delivered", "vaults + assessment desk"],
    [m.successRate == null ? "–" : (m.successRate * 100).toFixed(1) + "%", "callback success rate", `${m.pending} pending · ${m.incomplete} undelivered`],
    [m.fastest == null ? "–" : m.fastest + " s", "fastest protection", "model sees price → vault safe"],
    [m.last ? ago(m.last) : "–", "latest on-chain activity", m.last ? new Date(m.last * 1000).toLocaleString() : ""],
  ];
  return `<div class="metrics">${cells.map(([v, l, s]) => `<div class="metric"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div><div class="s">${esc(s)}</div></div>`).join("")}</div>`;
}

let sel = null;
function railHtml() {
  const X = store.executions;
  if (!X.length) return empty("No execution recorded yet", "When the Reactive contract makes a protect or release decision it appears here, traced from the origin event to every callback.");
  const x = X.find((e) => e.id === sel) || [...X].reverse().find((e) => e.to === 1) || X.at(-1);
  sel = x.id;
  const opts = [...X].reverse().map((e) => `<option value="${esc(e.id)}" ${e.id === x.id ? "selected" : ""}>${e.to ? "PROTECT" : "RELEASE"} · ${new Date(e.ts * 1000).toLocaleString()} · ${e.callbacks.length}/${e.expected} callbacks</option>`).join("");
  const stages = lifecycle(x);
  return `<div class="row between" style="padding:12px 16px;border-bottom:1px solid var(--line)">
      <label class="row muted" style="font-size:12px">Execution <select id="execSel" aria-label="choose execution">${opts}</select></label>
      <button class="btn sm" id="openExec">${icon("history", "xs")} Full lifecycle &amp; receipts</button></div>
    <div class="rail" role="list">${stages.map((s, i) => `<div class="stage k-${s.tone}" role="listitem" tabindex="0" data-stage="${i}" aria-label="${esc(s.title)}: ${esc(s.status)}">
      <div class="n">STEP ${s.n} · ${esc(chainName(s.chain))}</div><div class="t">${esc(s.title)}</div>
      <div>${chip(s.status, s.tone)}</div><div class="who">${esc(s.detail)}</div>
      ${s.event ? `<div>${hash(s.event.ch, s.event.tx)}</div><div class="when">${esc(new Date(s.event.ts * 1000).toLocaleTimeString([], { hour12: false }))}</div>` : `<div class="when">–</div>`}</div>`).join("")}</div>`;
}

function feedHtml() {
  const items = store.events.filter((e) => KEY.includes(e.n)).slice(-40).reverse();
  if (!items.length) return empty("No activity yet");
  return `<div class="feed">${items.map((e) => { const d = describe(e);
    return `<div class="fi">${dot(d.tone)}<div><div class="txt">${esc(d.title)}</div><div class="meta">${esc(chainName(e.ch))} · ${esc(new Date(e.ts * 1000).toLocaleString())} · ${esc(d.sub)}</div></div>
      <button class="btn sm" data-ev="${esc(e.id)}" aria-label="details">${icon("chev", "xs")} Details</button></div>`; }).join("")}</div>`;
}

export default {
  mount(el) {
    const draw = () => {
      if (!store.loaded) { el.innerHTML = `<p class="lede">Loading the on-chain history of all three chains…</p>${card("System status", skeleton(6))}`; return; }
      el.innerHTML = `
      <p class="lede"><b style="color:var(--text)">PegReflex protects stablecoin and tokenized-RWA holders from a depeg.</b>
        AI models estimate the risk; a ${term("Reactive contract", "A contract on Reactive Network that subscribes to events on other chains and runs automatically when they happen, then sends callbacks to destination chains.")}
        on Omni decides what to do and does it on two chains in seconds. The Reactive contract asks the AI when the price moves, weighs each model by an
        ${term("on-chain reputation", "Every alarm and all-clear is checked against the prices that followed: hits raise reputation, false alarms and misses lower it. Below the floor a model's vote is ignored.")}
        it earned against real outcomes, and moves funds only on trusted votes. No keeper, no hot keys.</p>
      <div class="grid">
        <div class="g12">${card(`${icon("pipeline")} Latest execution · origin event → AI → Reactive → callbacks`, railHtml(), `<span class="r">click a step for its transaction</span>`)}</div>
        <div class="g12">${card(`${icon("play")} Run Risk Detection Demo`, `<div id="ovDemo">${demoHtml()}</div>`, `<span class="r">real testnet transactions</span>`)}</div>
        <div class="g12">${card(`${icon("feed")} Metrics · counted from on-chain events`, `<div id="ovMetrics">${metricsHtml()}</div>`)}</div>
        <div class="g7">${card(`${icon("overview")} System status`, `<div id="ovStatus">${statusGrid()}</div>`, `<span class="r">every status is read live</span>`)}</div>
        <div class="g5">${card(`${icon("events")} Recent activity`, feedHtml(), `<a class="r" href="#/events">all events →</a>`)}</div>
        <div class="g12">${card(`${icon("play")} Judge walkthrough · under three minutes`, `<div class="card-b"><ol class="steps" style="columns:2;column-gap:40px">
          <li><b>See it run</b>The latest execution above: six on-chain steps from the origin price to callbacks on two chains.</li>
          <li><b>The AI's role</b><a href="#/ai">AI Intelligence</a>: each inference, its input prices and features, recomputed in your browser.</li>
          <li><b>Inspect the origin event</b>Click step 1, or filter <a href="#/events">Event Explorer</a> by AnswerUpdated.</li>
          <li><b>Watch Reactive respond</b><a href="#/pipeline">Reactive Pipeline</a>: the real contracts, subscriptions and callbacks.</li>
          <li><b>Open the callback</b>Step 6 → explorer link, then "Verify receipt" fetches the receipt from the chain.</li>
          <li><b>Full history</b><a href="#/executions">Execution History</a>: every decision and assessment, with durations.</li></ol></div>`)}</div>
      </div>`;
      const s = el.querySelector("#execSel"); if (s) s.onchange = () => { sel = s.value; draw(); };
      const o = el.querySelector("#openExec"); if (o) o.onclick = () => openExecution(store.executions.find((x) => x.id === sel));
      el.querySelectorAll("[data-stage]").forEach((n) => {
        const open = () => { const x = store.executions.find((e) => e.id === sel); const st = lifecycle(x)[+n.dataset.stage]; if (st.event) openEvent(st.event); else openExecution(x); };
        n.onclick = open; n.onkeydown = (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(); } };
      });
      el.querySelectorAll("[data-ev]").forEach((b) => b.onclick = () => openEvent(store.events.find((e) => e.id === b.dataset.ev)));
      bindDemo(el, redrawDemo);
    };
    const redrawDemo = () => { const d = el.querySelector("#ovDemo"); if (d) { d.innerHTML = demoHtml(); bindDemo(el, redrawDemo); } };
    draw();
    const soft = () => { const a = el.querySelector("#ovStatus"), b = el.querySelector("#ovMetrics"); if (a) a.innerHTML = statusGrid(); if (b) b.innerHTML = metricsHtml(); redrawDemo(); };
    const offs = [on("data", (added) => { if (!el.querySelector("#ovStatus") || added?.length) draw(); else soft(); }), on("live", () => (el.querySelector("#ovStatus") ? soft() : draw())), on("model", soft), on("health", soft),
      on("backend", () => { resumeDemo(redrawDemo); redrawDemo(); soft(); })];
    return () => offs.forEach((f) => f());
  },
};
