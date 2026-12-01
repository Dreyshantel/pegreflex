// "Run Risk Detection Demo": starts a real scenario through the local backend and shows
// two kinds of progress side by side, never mixed: what the processes report (backend),
// and what has actually happened on-chain since the run started (chain logs).
import { store, on, backend, backendApi, probeBackend, settings, label, pct, chainName } from "../core.js";
import { esc, icon, chip, hash, confirmDialog, toast, empty } from "../ui.js";

let run = null, poll = null, scen = "depeg";

function onchainSince(t0) {
  const E = store.events.filter((e) => e.ts >= t0 - 3);
  const c = (n) => E.filter((e) => e.n === n);
  const exec = store.executions.filter((x) => x.ts >= t0 - 3);
  return { asks: c("AssessmentTriggered").length, requests: c("AssessmentRequested").length, scores: c("RiskSignal").length, discounted: c("AlarmDiscounted").length,
    graded: c("ModelGraded").length, decisions: c("RiskStateChanged"), callbacks: [...c("Protected"), ...c("Reentered")], exec, prices: c("AnswerUpdated").length };
}

export function demoHtml() {
  const st = backend.status, S = st?.scenarios || {};
  if (backend.state !== "connected") {
    return `<div class="card-b"><div class="row between"><div>${chip(backend.state === "unknown" ? "checking for local backend…" : "local backend not connected", backend.state === "unknown" ? "pending" : "idle")}
      <p class="muted" style="margin:8px 0 0;max-width:720px">The demo signs real testnet transactions, so it runs from the operator's machine, never from this public page.
      Start <span class="mono">python agent/run_server.py</span> in the repository, then enter its URL and token in <a href="#/settings">Settings</a>.
      Everything the demo does appears on this page from the chains, whoever started it.</p></div>
      <button class="btn primary" disabled title="needs the local backend">${icon("play", "xs")} Run Risk Detection Demo</button></div></div>`;
  }
  const active = run && !run.endedAt;
  const need = S[scen]?.minLReact, bal = st.reactiveBalance, enough = bal != null && need != null && bal >= need;
  let h = `<div class="card-b"><div class="row between" style="align-items:flex-start">
    <div style="flex:1;min-width:280px">
      <div class="row">${chip(`backend v${esc(backend.info?.version)} connected`, "ok")}${!settings.token ? chip("no token set: add it in Settings", "pending") : ""}
        ${chip(`Reactive balance ${bal != null ? bal.toFixed(3) : "?"} lREACT`, enough ? "ok" : "error", "every price update and score is a reactive transaction paid in lREACT")}</div>
      <div class="row" style="margin-top:10px"><label class="muted" for="dScen" style="font-size:12px">Scenario</label>
        <select id="dScen" ${active ? "disabled" : ""}>${Object.entries(S).map(([k, v]) => `<option value="${k}" ${k === scen ? "selected" : ""}>${esc(v.title)} · needs ~${v.minLReact} lREACT</option>`).join("")}</select></div>
      <p class="muted" style="margin:8px 0 0">${esc(S[scen]?.desc || "")}</p>
    </div>
    <div class="row">${active ? `<button class="btn" id="dStop">${icon("x", "xs")} Stop run</button>` : ""}
      <button class="btn primary" id="dRun" ${active || !settings.token || !enough ? "disabled" : ""} title="${!enough ? "not enough lREACT for this scenario" : ""}">${icon("play", "xs")} Run Risk Detection Demo</button></div></div>`;
  if (run) {
    const el = Math.max(0, (run.endedAt || Date.now() / 1000) - run.startedAt), oc = onchainSince(run.startedAt), done = !!run.endedAt;
    const tone = run.phase === "failed" ? "error" : done ? (run.phase === "finished" ? "ok" : "idle") : "pending";
    h += `<div class="split" style="margin-top:14px">
      <div class="card"><div class="card-h"><h3>Reported by the demo processes</h3><span class="r">backend</span></div><div class="card-b">
        <div class="row">${chip(run.phase, tone)} <span class="mono muted">${Math.round(el)} s · scenario ${esc(run.title)}</span></div>
        ${run.error ? `<div class="banner t-error" style="margin-top:8px">${icon("warn")} ${esc(run.error)}</div>` : ""}
        <div style="margin-top:10px" class="muted">market: <b class="mono" style="color:var(--text)">${run.market.published}</b> prices published of a ${run.market.totalSeconds} s path</div>
        <div class="bar" style="margin-top:6px"><i style="width:${Math.min(100, (100 * el) / Math.max(1, run.market.totalSeconds + 50))}%;background:var(--blue)"></i></div>
        ${["mlp", "naive"].map((k) => `<div style="margin-top:10px"><b>${k === "mlp" ? "Neural net agent" : "Naive rule agent"}</b> ${chip(run.agents[k].running ? "running" : "stopped", run.agents[k].running ? "ok" : "idle")}
          <span class="muted">${run.agents[k].posted.length} scores submitted${run.agents[k].rejected ? ` · ${run.agents[k].rejected} inferences rejected` : ""}</span>
          <div style="margin-top:4px">${run.agents[k].posted.slice(-4).map((p) => `<div class="row">${hash("base", p.tx)} <span class="muted">${esc(p.reason)}</span></div>`).join("")}</div></div>`).join("")}
        <p class="muted" style="font-size:12px;margin:10px 0 0">"submitted" is what the agent reports. Confirmation is only what appears on the right, from the chains.</p>
      </div></div>
      <div class="card"><div class="card-h"><h3>Confirmed on-chain since the run started</h3><span class="r">chain logs</span></div><div class="card-b">
        <div class="metrics" style="grid-template-columns:repeat(3,1fr)">${[[oc.prices, "origin prices"], [oc.asks, "Reactive asked the AI"], [oc.scores, "AI scores on-chain"],
          [oc.discounted, "alarms discounted"], [oc.decisions.length, "decisions"], [oc.callbacks.length, "vault callbacks"]].map(([v, l]) => `<div class="metric"><div class="v">${v}</div><div class="l">${l}</div></div>`).join("")}</div>
        <div style="margin-top:10px">${oc.exec.length ? oc.exec.map((x) => `<div class="row" style="margin-bottom:6px">${chip(x.to ? "PROTECT" : "RELEASE", x.to ? "error" : "ok")} ${chip(`${x.callbacks.length}/${x.expected} callbacks`, x.status === "complete" ? "ok" : "pending")}
          ${x.duration != null ? `<span class="mono muted">${x.duration}s end to end</span>` : ""} <a href="#/executions/${encodeURIComponent(x.id)}">lifecycle →</a></div>`).join("") : `<span class="muted">no decision yet in this run</span>`}</div>
      </div></div></div>`;
  }
  return h + `</div>`;
}

export function bindDemo(root, redraw) {
  const s = root.querySelector("#dScen"); if (s) s.onchange = () => { scen = s.value; redraw(); };
  const r = root.querySelector("#dRun");
  if (r) r.onclick = async () => {
    const S = backend.status?.scenarios?.[scen];
    const ok = await confirmDialog(`Run "${S.title}" on testnet?`, `This publishes real prices to the PriceFeed on Base Sepolia and starts both AI agents. The Reactive contract will spend roughly ${S.minLReact} lREACT, and vaults on Base and Unichain may be protected and released. ${esc(S.desc)}.`, "Start demo run");
    if (!ok) return;
    try { const res = await backendApi.trigger(scen); run = res.run; toast("Demo run started", "ok", `${S.title} · run ${run.id}`); startPolling(redraw); redraw(); }
    catch (e) { toast(e.status === 401 ? "Token rejected" : e.status === 412 ? "Not enough lREACT" : e.status === 429 ? "Cooldown" : "Could not start the demo", "error", e.message); }
  };
  const st = root.querySelector("#dStop");
  if (st) st.onclick = async () => {
    if (!(await confirmDialog("Stop this demo run?", "The market simulator and both agents stop. Transactions already sent stay on-chain.", "Stop run"))) return;
    try { await backendApi.stop(); toast("Stopping run", "pending"); } catch (e) { toast("Could not stop", "error", e.message); }
  };
}

function startPolling(redraw) {
  if (poll) return;
  poll = setInterval(async () => {
    if (!run) return;
    try { run = await backendApi.run(run.id); redraw(); if (run.endedAt) { clearInterval(poll); poll = null; toast(`Demo run ${run.phase}`, run.phase === "finished" ? "ok" : "error", run.error || ""); probeBackend(); } }
    catch (e) { /* backend went away: keep the last view, chain data keeps updating */ }
  }, 2000);
}

export function resumeDemo(redraw) {
  const d = backend.status?.demo;
  if (d && (!run || run.id === d.id)) { run = d; if (!d.endedAt) startPolling(redraw); }
}
