// Execution History: every decision and every AI assessment, each traceable end to end.
import { store, on, label, pct, chainName, price } from "../core.js";
import { esc, icon, chip, hash, card, empty, skeleton, drawer, kv, when, verifyBtn } from "../ui.js";
import { openExecution } from "./shared.js";

let tab = "decisions", statusF = "all";
const stTone = (s) => (s === "complete" ? "ok" : s === "pending" ? "pending" : "error");

function decisionsTable() {
  let X = [...store.executions].reverse();
  if (statusF !== "all") X = X.filter((x) => x.status === statusF);
  if (!X.length) return empty("No decisions match", "A decision appears when the Reactive contract switches between NORMAL and PROTECTED.");
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>decided</th><th>decision</th><th>1 origin</th><th>2–3 AI asked</th><th>4 AI input</th><th>5 reactive tx</th><th>6 callbacks</th><th>duration</th><th>status</th></tr></thead><tbody>
    ${X.map((x) => `<tr class="click" data-x="${esc(x.id)}" tabindex="0"><td class="mono">${esc(new Date(x.ts * 1000).toLocaleString([], { hour12: false }))}</td>
      <td>${chip(x.to ? "PROTECT" : "RELEASE", x.to ? "error" : "ok")}</td>
      <td>${x.origin ? `${price(x.origin.args.priceE8)} ${hash("base", x.origin.tx, "tx", 4)}` : "–"}</td>
      <td>${x.request ? `${chip(`#${x.request.args.requestId}`, "ai")} ${hash("base", x.request.tx, "tx", 4)}` : `<span class="muted">own schedule</span>`}</td>
      <td>${x.inference ? `${esc(label(x.inference.who))} ${pct(x.inference.score)}` : "–"}</td>
      <td>${hash("lasna", x.decision.tx, "tx", 4)}</td>
      <td>${x.callbacks.map((c) => `<div>${esc(chainName(c.ch).split(" ")[0])} ${hash(c.ch, c.tx, "tx", 4)}</div>`).join("") || "–"}</td>
      <td class="mono">${x.duration != null ? x.duration + " s" : "–"}</td>
      <td>${chip(`${x.status} · ${x.callbacks.length}/${x.expected}`, stTone(x.status))}</td></tr>`).join("")}</tbody></table></div>`;
}

function assessmentsTable() {
  const A = [...store.assessments].reverse();
  if (!A.length) return empty("No AI assessments yet", "The Reactive contract requests one when the price moves 0.3 % within 10 s or sits 1 % off peg.");
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>requested</th><th>trigger (Lasna)</th><th>callback (Base)</th><th>delivery</th><th>AI answers</th><th>status</th></tr></thead><tbody>
    ${A.map((a) => `<tr class="click" data-a="${esc(a.id)}" tabindex="0"><td class="mono">${esc(new Date(a.ts * 1000).toLocaleString([], { hour12: false }))}</td>
      <td>${(a.trigger.args.moveBps / 100).toFixed(2)}% move ${hash("lasna", a.trigger.tx, "tx", 4)}</td>
      <td>${a.request ? `#${a.request.args.requestId} ${hash("base", a.request.tx, "tx", 4)}` : "–"}</td>
      <td class="mono">${a.request ? a.request.args.latency + " s" : "–"}</td>
      <td>${a.answers.map((i) => `<div>${esc(label(i.who))} ${pct(i.score)} <span class="muted">in ${i.responseTime}s</span></div>`).join("") || `<span class="muted">none recorded</span>`}</td>
      <td>${a.request ? chip(a.answers.length ? "answered" : "delivered, no answer", a.answers.length ? "ok" : "pending") : chip(Date.now() / 1000 - a.ts < 300 ? "callback pending" : "callback not observed", Date.now() / 1000 - a.ts < 300 ? "pending" : "error")}</td></tr>`).join("")}</tbody></table></div>`;
}

function openAssessment(a) {
  drawer("AI assessment", `${kv([["Requested", when(a.ts)], ["Why", `price moved ${(a.trigger.args.moveBps / 100).toFixed(2)}% in the trigger window, ${(a.trigger.args.devBps / 100).toFixed(2)}% off peg`]])}
    <h4>1 · Origin price</h4>${a.origin ? `<div class="row">${price(a.origin.args.priceE8)} ${hash("base", a.origin.tx)} ${verifyBtn("base", a.origin.tx)}</div>` : "<span class='muted'>–</span>"}
    <h4>2 · Reactive asks (Lasna)</h4><div class="row">AssessmentTriggered ${hash("lasna", a.trigger.tx)} ${verifyBtn("lasna", a.trigger.tx)}</div>
    <h4>3 · Callback delivered (Base)</h4>${a.request ? `<div class="row">AssessmentRequested #${a.request.args.requestId} · ${a.request.args.latency}s ${hash("base", a.request.tx)} ${verifyBtn("base", a.request.tx)}</div>` : "<span class='muted'>not observed</span>"}
    <h4>4 · AI answers (Base)</h4>${a.answers.map((i) => `<div class="row" style="margin-bottom:6px">${esc(label(i.who))} <b class="mono">${pct(i.score)}</b> in ${i.responseTime}s ${hash("base", i.signal.tx)}
      ${i.discounted ? chip("discounted", "pending") : ""} ${i.decision ? chip(i.decision.args.to ? "triggered PROTECT" : "triggered RELEASE", i.decision.args.to ? "error" : "ok") : ""} <a href="#/ai/${encodeURIComponent(i.id)}">inspect →</a></div>`).join("") || "<span class='muted'>none</span>"}`);
}

export default {
  mount(el, ctx) {
    const draw = () => {
      if (!store.loaded) { el.innerHTML = card("Executions", skeleton(8)); return; }
      el.innerHTML = `<p class="lede">Two kinds of autonomous execution. A <b>decision</b> runs origin price → (Reactive asks the AI → callback) → AI score → reactive decision → callbacks
        on every destination chain. An <b>assessment</b> is Reactive asking the AI. Every row links to its transactions; open one for the full lifecycle and receipt checks.
        Duration runs from the origin price to the last callback, from on-chain timestamps.</p>
      ${card(`${icon("history")} Execution history`, `
        <div class="row between" style="padding:12px 16px;border-bottom:1px solid var(--line)">
          <div class="seg" role="group" aria-label="execution type"><button data-tab="decisions" aria-pressed="${tab === "decisions"}">Decisions (${store.executions.length})</button><button data-tab="assessments" aria-pressed="${tab === "assessments"}">AI assessments (${store.assessments.length})</button></div>
          ${tab === "decisions" ? `<select id="hs" aria-label="status"><option value="all">any status</option>${["complete", "pending", "incomplete"].map((s) => `<option ${statusF === s ? "selected" : ""}>${s}</option>`).join("")}</select>` : ""}
        </div>${tab === "decisions" ? decisionsTable() : assessmentsTable()}`)}`;
      el.querySelectorAll("[data-tab]").forEach((b) => b.onclick = () => { tab = b.dataset.tab; draw(); });
      const hs = el.querySelector("#hs"); if (hs) hs.onchange = () => { statusF = hs.value; draw(); };
      el.querySelectorAll("[data-x]").forEach((r) => { const o = () => openExecution(store.executions.find((x) => x.id === r.dataset.x)); r.onclick = (e) => { if (!e.target.closest("a,button")) o(); }; r.onkeydown = (e) => { if (e.key === "Enter") o(); }; });
      el.querySelectorAll("[data-a]").forEach((r) => { const o = () => openAssessment(store.assessments.find((x) => x.id === r.dataset.a)); r.onclick = (e) => { if (!e.target.closest("a,button")) o(); }; r.onkeydown = (e) => { if (e.key === "Enter") o(); }; });
    };
    draw();
    if (ctx.param && store.loaded) { const x = store.executions.find((e) => e.id === decodeURIComponent(ctx.param)); if (x) openExecution(x); }
    const offs = [on("data", (a) => { if (a?.length) draw(); if (ctx.param && !store._opened) { const x = store.executions.find((e) => e.id === decodeURIComponent(ctx.param)); if (x) { store._opened = true; openExecution(x); } } })];
    return () => { store._opened = false; offs.forEach((f) => f()); };
  },
};
