// Detail views reused across pages: one event, one execution, one inference.
import { store, label, pct, chainName, CFG, EVENT_INFO } from "../core.js";
import { esc, hash, verifyBtn, chip, kv, when, drawer } from "../ui.js";
import { describe, decodedArgs, lifecycle } from "../narrate.js";

export const tone = { ok: "ok", ai: "ai", info: "info", pending: "pending", error: "error", idle: "idle" };

export function eventBlock(e, heading = "") {
  if (!e) return "";
  const d = describe(e), info = EVENT_INFO[e.n];
  return `${heading ? `<h4>${heading}</h4>` : ""}
    <div class="row" style="margin-bottom:8px">${chip(e.n, d.tone)} <span class="muted">${esc(info?.desc || "")}</span></div>
    ${kv([["Summary", `<b>${esc(d.title)}</b><div class="muted">${esc(d.sub)}</div>`], ["Network", `${esc(chainName(e.ch))} · chain ${CFG.chains[e.ch].chainId}`],
      ["Contract", `${esc(info?.contract || "")} ${hash(e.ch, e.address, "address")}`], ["Transaction", `${hash(e.ch, e.tx)} ${verifyBtn(e.ch, e.tx)}`],
      ["Block · log", `<span class="mono">${e.bn} · #${e.li}</span>`], ["Time", when(e.ts)]])}
    <h4>Decoded arguments</h4>${kv(decodedArgs(e).map(([k, v]) => [`<span class="mono">${esc(k)}</span>`, `<span class="mono">${v}</span>`]))}
    <h4>Event signature</h4><pre class="code">${esc(CFG.signatures[e.n] || e.n)}</pre>`;
}

export function openEvent(e) {
  const rel = related(e);
  drawer(`${esc(describe(e).title)}`, eventBlock(e) + (rel ? `<h4>Related</h4>${rel}` : ""));
}

// what this event belongs to: the inference it is, the execution it is part of
export function related(e) {
  const out = [];
  const inf = store.inferences.find((i) => i.signal.id === e.id || i.observed?.id === e.id || i.grade?.id === e.id || i.discounted?.id === e.id);
  if (inf) out.push(`<div class="row">${chip("AI inference", "ai")} <a href="#/ai/${encodeURIComponent(inf.id)}">${esc(label(inf.who))} · ${pct(inf.score)} · open in AI Intelligence →</a></div>`);
  const ex = store.executions.find((x) => x.decision.id === e.id || x.callbacks.some((c) => c.id === e.id) || x.inference?.signal.id === e.id || x.request?.id === e.id);
  if (ex) out.push(`<div class="row" style="margin-top:6px">${chip("execution", ex.to ? "error" : "ok")} <a href="#/executions/${encodeURIComponent(ex.id)}">${ex.to ? "PROTECT" : "RELEASE"} decision · open full lifecycle →</a></div>`);
  const as = store.assessments.find((a) => a.trigger.id === e.id || a.request?.id === e.id);
  if (as) out.push(`<div class="row" style="margin-top:6px">${chip("AI assessment", "ai")} <span class="muted">request ${as.request ? "#" + as.request.args.requestId : "pending"} · ${as.answers.length} model answers</span></div>`);
  return out.join("");
}

export function lifecycleHtml(x) {
  return lifecycle(x).map((s) => `
    <div class="card" style="margin-bottom:10px"><div class="card-b">
      <div class="row between"><b>${s.n}. ${esc(s.title)}</b>${chip(s.status, s.tone)}</div>
      <div class="muted" style="margin:4px 0 8px">${esc(s.detail)}</div>
      ${(s.events || (s.event ? [s.event] : [])).map((ev) => `<div class="row" style="margin-top:4px"><span class="muted" style="min-width:120px">${esc(chainName(ev.ch))}</span>${hash(ev.ch, ev.tx)} ${verifyBtn(ev.ch, ev.tx)}</div>`).join("")}
    </div></div>`).join("");
}

export function openExecution(x) {
  const dur = x.duration != null ? `${x.duration}s from origin price to last callback` : "–";
  drawer(`${x.to ? "PROTECT" : "RELEASE"} execution`, `
    ${kv([["Status", chip(x.status === "complete" ? `complete · ${x.callbacks.length}/${x.expected} callbacks` : `${x.status} · ${x.callbacks.length}/${x.expected} callbacks`, x.status === "complete" ? "ok" : x.status === "pending" ? "pending" : "error")],
      ["Decided", when(x.ts)], ["Duration", `<span class="mono">${esc(dur)}</span>`],
      ["AI input", x.inference ? `${esc(label(x.inference.who))} · ${pct(x.inference.score)}` : "–"]])}
    <h4>Lifecycle, origin event → verified outcome</h4>
    <p class="muted" style="margin:0 0 10px">Each step is a separate on-chain transaction. "Verify receipt" fetches it from the chain's RPC.</p>
    ${lifecycleHtml(x)}`);
}
