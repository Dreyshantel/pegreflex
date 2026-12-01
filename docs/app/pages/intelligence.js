// AI Intelligence: what the models saw, what they said, and what the contract did with it.
import { store, on, label, pct, price, ago, CFG, modelOf, BPS, backend, backendApi } from "../core.js";
import { NET, NET_HASH, FEATURES, features, mlp, naive, zscores, reproduce } from "../model.js";
import { esc, icon, chip, dot, hash, verifyBtn, card, kv, when, empty, skeleton, term, drawer } from "../ui.js";

const P = () => store.live.policy || { enter: 8000, exit: 3000, quorum: 6000, floor: 5000 };
const cls = (s) => (s >= P().enter ? ["alarm", "error"] : s <= P().exit ? ["all-clear", "ok"] : ["uncertain", "pending"]);

function treatment(inf) {
  if (!inf.observed) return ["not yet processed by react()", "pending"];
  if (inf.discounted) return [`alarm discounted: reputation ${pct(inf.observed.args.rep)} below floor`, "pending"];
  const [c] = cls(inf.score);
  if (c === "uncertain") return [`counted, but mid-band: neither alarm nor all-clear (rep ${pct(inf.observed.args.rep)})`, "idle"];
  return [`counted as ${c} with weight ${pct(inf.observed.args.rep)}`, c === "alarm" ? "error" : "ok"];
}
function outcome(inf) {
  if (inf.decision) return [`triggered ${inf.decision.args.to ? "PROTECT" : "RELEASE"} · ${inf.decision.args.callbacks} callbacks`, inf.decision.args.to ? "error" : "ok"];
  if (!inf.observed) return ["–", "idle"];
  return ["no state change", "idle"];
}

function modelsHtml() {
  const L = store.live, reps = L.reporters?.length ? L.reporters : Object.keys(CFG.models || {});
  return `<div class="split" style="padding:14px 16px">${reps.map((r) => {
    const w = r.toLowerCase(), m = modelOf(r) || { name: label(r), kind: "" }, rp = L.reputation?.[w];
    const mine = store.inferences.filter((i) => i.who.toLowerCase() === w), last = mine.at(-1), neural = /neural/i.test(m.name);
    const active = last && Date.now() / 1000 - last.ts < 120;
    const verified = neural && NET_HASH && last ? last.modelId === NET_HASH : null;
    const rep = rp?.rep ?? null, trusted = rep != null && rep >= P().floor;
    return `<div class="card"><div class="card-b">
      <div class="row between"><b style="font-size:15px">${icon(neural ? "ai" : "events")} ${esc(m.name)}</b>${chip(active ? "active" : "idle", active ? "ok" : "idle", "derived from the time of its last on-chain score")}</div>
      <div class="muted" style="margin:2px 0 10px">${esc(m.kind)}</div>
      ${kv([["Provider", "self-hosted Python agent (agent/pegreflex), runs off-chain"],
        ["Reporter", hash("base", r, "address")],
        ["Model id", last ? `<span class="mono">${esc(last.modelId.slice(0, 18))}…</span> ${verified == null ? "" : verified ? chip("weights verified in browser", "ok", "SHA-256 of models/depeg_mlp_v1.json computed in your browser equals the modelId this agent posts on-chain") : chip("hash differs", "error")}` : "–"],
        ["Health", last ? `last score ${esc(ago(last.ts))} · ${mine.length} scores posted` : "no scores yet"],
        ["Reputation", rep == null ? "–" : `<span class="mono">${pct(rep)}</span> ${chip(trusted ? "vote counts" : "vote ignored", trusted ? "ok" : "pending")} <span class="muted">floor ${pct(P().floor)}</span>`],
        ["Track record", rp ? `<span class="mono">${rp.hits}</span> hits · <span class="mono">${rp.falseAlarms}</span> false alarms · <span class="mono">${rp.misses}</span> misses <span class="muted">(graded on-chain)</span>` : "–"]])}
      ${neural && NET ? `<div class="muted" style="margin-top:10px;font-size:12px">${term("Score", "The network's output: its estimated probability that the price trades below 0.985 within the next ~16 s. Trained with binary cross-entropy on simulated depeg regimes.")}: validation AUC <b class="mono" style="color:var(--text)">${NET.meta.val_auc}</b>, precision ${NET.meta["val_precision_at_0.7"]} / recall ${NET.meta["val_recall_at_0.7"]} at 0.7. Calibration was not separately validated, so treat the score as a ranking signal; the contract only uses it against fixed thresholds.</div>` : ""}
      ${!neural ? `<div class="muted" style="margin-top:10px;font-size:12px">A deliberately naive baseline: score = clip((|1 − price| × 100 − 0.15) / 0.35). It shows the contract learning whom to trust.</div>` : ""}
    </div></div>`; }).join("")}</div>`;
}

function featureTable(f) {
  if (!NET) return "";
  const z = zscores(f);
  return `<table class="tbl"><thead><tr><th>feature</th><th>value</th><th>vs training data (z-score)</th></tr></thead><tbody>${FEATURES.map(([k, d, u], i) => {
    const zz = Math.max(-4, Math.min(4, z[i])), w = Math.abs(zz) / 4 * 50;
    return `<tr><td><span class="mono">${k}</span><div class="muted" style="font-size:11.5px">${esc(d)}</div></td><td class="mono">${f[i].toFixed(4)}${u}</td>
      <td style="min-width:160px"><div class="bar" style="position:relative"><i style="position:absolute;left:${zz < 0 ? 50 - w : 50}%;width:${w}%;background:${Math.abs(zz) > 2 ? "var(--amber)" : "var(--violet)"}"></i></div><span class="mono muted" style="font-size:11px">${z[i].toFixed(2)}</span></td></tr>`; }).join("")}</tbody></table>`;
}

function spark(w) {
  if (!w) return "";
  const lo = Math.min(...w, 0.985) - 0.001, hi = Math.max(...w, 1.001), X = (i) => 4 + (592 * i) / 29, Y = (p) => 86 - (80 * (p - lo)) / (hi - lo);
  return `<svg class="chart" viewBox="0 0 600 92" aria-label="the 30 on-chain prices the model saw"><line x1="0" x2="600" y1="${Y(0.985)}" y2="${Y(0.985)}" stroke="var(--red)" stroke-dasharray="4 5" opacity=".6"/>
    <path d="${w.map((p, i) => `${i ? "L" : "M"}${X(i)},${Y(p)}`).join(" ")}" fill="none" stroke="var(--blue)" stroke-width="2"/>${w.map((p, i) => `<circle cx="${X(i)}" cy="${Y(p)}" r="1.8" fill="var(--blue)"/>`).join("")}</svg>
    <div class="legend"><span><i style="background:var(--blue)"></i>30 samples, 2 s apart, rebuilt from on-chain AnswerUpdated events</span><span><i style="background:var(--red)"></i>break level 0.985</span></div>`;
}

function detailHtml(inf) {
  if (!inf) return empty("No inference selected");
  const [c, ct] = cls(inf.score), [tr, tt] = treatment(inf), [oc, ot] = outcome(inf), re = reproduce({ ts: inf.ts, score: inf.score, label: label(inf.who) });
  const grade = inf.grade ? `${["HIT", "FALSE ALARM", "MISS", "CORRECT"][inf.grade.args.grade]} → reputation ${pct(inf.grade.args.rep)}` : (c === "uncertain" ? "mid-band calls are not graded" : "not graded yet (or superseded)");
  return `<div class="card-b">
    <div class="row" style="gap:6px;margin-bottom:12px">${chip("1 raw model output", "ai")}${icon("chev", "xs")}${chip("2 accepted on-chain", "info")}${icon("chev", "xs")}${chip("3 contract policy decision", "idle")}${icon("chev", "xs")}${chip("4 final on-chain outcome", "ok")}</div>
    <div class="split">
      <div>${kv([
        ["Model", `${esc(label(inf.who))}`],
        ["Prompted by", inf.request ? `Reactive's request #${inf.request.args.requestId} ${hash("base", inf.request.tx)} · answered in <b class="mono">${inf.responseTime}s</b>` : "its own schedule (band change / heartbeat), not a Reactive request"],
        ["Input", `on-chain feed, last price ${price(inf.priceE8)} · ${inf.origin ? `latest update ${hash("base", inf.origin.tx)}` : ""}`],
        ["1 · Raw output", `<b class="mono" style="font-size:16px">${pct(inf.score)}</b> ${chip(c, ct)}`],
        ["Reproduced here", re ? `<span class="mono">${pct(re.score)}</span> ${re.diff === 0 ? chip("exact match", "ok", `recomputed from on-chain prices with a ${re.lag}s sampling offset`) : chip(`Δ ${pct(re.diff)}`, re.diff < 300 ? "pending" : "error", `closest over a 0-4 s sampling offset (agent samples wall-clock time before its tx lands); offset ${re.lag}s`)}` : "model not loaded"],
        ["2 · Accepted on-chain", `RiskSignal ${hash("base", inf.signal.tx)} ${verifyBtn("base", inf.signal.tx)}`],
        ["3 · Contract decision", `${chip(tr, tt)}${inf.observed ? ` ${hash("lasna", inf.observed.tx)}` : ""}`],
        ["4 · Outcome", `${chip(oc, ot)}${inf.decision ? ` ${hash("lasna", inf.decision.tx)} · <a href="#/executions/${encodeURIComponent((store.executions.find((x) => x.decision.id === inf.decision.id) || {}).id || "")}">lifecycle →</a>` : ""}`],
        ["Graded later", inf.grade ? `${chip(grade, inf.grade.args.grade === 0 ? "ok" : "error")} ${hash("lasna", inf.grade.tx)}` : `<span class="muted">${esc(grade)}</span>`],
        ["Time", when(inf.ts)],
        ["Inference duration", `<span class="muted">not recorded on-chain; response time to Reactive's request is shown above</span>`],
      ])}</div>
      <div><h4 style="margin:0 0 6px;font-size:12px;color:var(--muted);letter-spacing:.6px">WHAT THE MODEL SAW</h4>${re ? spark(re.window) : ""}
        <h4 style="margin:14px 0 6px;font-size:12px;color:var(--muted);letter-spacing:.6px">EVIDENCE · FEATURES</h4>${re ? featureTable(re.features) : skeleton(4)}</div>
    </div></div>`;
}

let filt = { model: "all", kind: "all", src: "all" }, selId = null, repro = { n: -1 };
function reproducibility() {
  if (!NET || repro.n === store.inferences.length) return repro;
  let exact = 0, close = 0, maxDiff = 0;
  for (const i of store.inferences) { const r = reproduce({ ts: i.ts, score: i.score, label: label(i.who) }); if (!r) continue; if (r.diff === 0) exact++; else close++; maxDiff = Math.max(maxDiff, r.diff); }
  return (repro = { n: store.inferences.length, exact, close, maxDiff });
}
function historyHtml() {
  let L = [...store.inferences].reverse();
  if (filt.model !== "all") L = L.filter((i) => i.who.toLowerCase() === filt.model);
  if (filt.kind !== "all") L = L.filter((i) => (filt.kind === "discounted" ? i.discounted : filt.kind === "decision" ? i.decision : cls(i.score)[0] === filt.kind));
  if (filt.src !== "all") L = L.filter((i) => (filt.src === "requested" ? i.request : !i.request));
  const reps = Object.keys(CFG.models || {});
  const sel = (id, v, opts) => `<select id="${id}" aria-label="${id}">${opts.map(([k, t]) => `<option value="${k}" ${v === k ? "selected" : ""}>${t}</option>`).join("")}</select>`;
  return `<div class="row" style="padding:12px 16px;border-bottom:1px solid var(--line)">
      ${sel("fModel", filt.model, [["all", "all models"], ...reps.map((r) => [r.toLowerCase(), label(r)])])}
      ${sel("fKind", filt.kind, [["all", "all calls"], ["alarm", "alarms"], ["all-clear", "all-clears"], ["uncertain", "uncertain"], ["discounted", "discounted"], ["decision", "triggered a decision"]])}
      ${sel("fSrc", filt.src, [["all", "any prompt"], ["requested", "answering Reactive's request"], ["self", "own schedule"]])}
      <span class="muted" style="font-size:12px">${L.length} inferences</span></div>
    ${L.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>time</th><th>model</th><th>score</th><th>prompted by</th><th>contract treatment</th><th>outcome</th><th>grade</th></tr></thead><tbody>
      ${L.slice(0, 200).map((i) => { const [c, ct] = cls(i.score), [tr, tt] = treatment(i), [oc, ot] = outcome(i);
        return `<tr class="click" data-inf="${esc(i.id)}" tabindex="0"><td class="mono">${esc(new Date(i.ts * 1000).toLocaleString([], { hour12: false }))}</td><td>${esc(label(i.who))}</td>
          <td><span class="mono">${pct(i.score)}</span> ${chip(c, ct)}</td><td>${i.request ? chip(`request #${i.request.args.requestId} · ${i.responseTime}s`, "ai") : `<span class="muted">own schedule</span>`}</td>
          <td>${chip(tr.split(":")[0], tt)}</td><td>${chip(oc, ot)}</td><td>${i.grade ? chip(["HIT", "FALSE ALARM", "MISS", "CORRECT"][i.grade.args.grade], i.grade.args.grade === 0 ? "ok" : "error") : `<span class="muted">–</span>`}</td></tr>`; }).join("")}
    </tbody></table></div>` : empty("No inferences match these filters")}`;
}

// ------------------------------------------------------------------ structured assessments (local backend audit log)
let LOG = null, logErr = null;
const LVL_TONE = { LOW: "ok", MEDIUM: "pending", HIGH: "pending", CRITICAL: "error" };
const ST_TONE = { posted: "info", dry_run: "idle", rejected: "error", post_failed: "error" };
async function loadLog(redraw) {
  if (backend.state !== "connected") { LOG = null; return; }
  try { LOG = (await backendApi.assessments()).assessments; logErr = null; } catch (e) { logErr = e.message; }
  redraw();
}
function logHtml() {
  if (backend.state !== "connected") return `<div class="card-b">${empty("Structured assessments come from the agents' local audit log", "Connect the local backend in <a href='#/settings'>Settings</a> to see each inference as validated JSON (risk level, score, indicators, recommended action), with its raw output kept separately. On-chain scores above are always available.")}</div>`;
  if (logErr) return `<div class="card-b">${empty("Could not read the audit log", esc(logErr))}</div>`;
  if (!LOG) return skeleton(4);
  if (!LOG.length) return `<div class="card-b">${empty("No assessments logged yet", "They appear as soon as an agent runs (the demo runner starts both).")}</div>`;
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>logged</th><th>model</th><th>pipeline status</th><th>risk level</th><th>score</th><th>indicators</th><th>advice</th><th>on-chain</th></tr></thead><tbody>
    ${LOG.slice(0, 150).map((r, i) => { const v = r.validated, onc = r.txHash ? store.inferences.find((x) => x.signal.tx.toLowerCase() === r.txHash.toLowerCase()) : null;
      return `<tr class="click" data-log="${i}" tabindex="0"><td class="mono">${esc(new Date((r.loggedAt || 0) * 1000).toLocaleString([], { hour12: false }))}</td><td>${esc(r.model)}</td>
        <td>${chip(r.status, ST_TONE[r.status] || "idle")}${r.error ? `<div class="muted" style="font-size:11.5px">${esc(r.stage || "")}: ${esc(r.error)}</div>` : ""}</td>
        <td>${v ? chip(v.riskLevel, LVL_TONE[v.riskLevel]) : "–"}</td><td class="mono">${v ? pct(v.riskScore) : "–"}</td>
        <td style="max-width:260px">${v ? (v.indicators.map((x) => `<span class="mono" style="font-size:11px">${esc(x)}</span>`).join("<br>") || `<span class="muted">none</span>`) : "–"}</td>
        <td>${v ? chip(v.recommendedAction, v.recommendedAction === "PROTECT" ? "error" : v.recommendedAction === "WATCH" ? "pending" : "ok") : "–"}</td>
        <td>${r.txHash ? (onc ? chip("confirmed in RiskSignal", "ok") : chip("submitted, not seen on-chain yet", "pending")) : `<span class="muted">${r.status === "dry_run" ? "dry run" : "not posted"}</span>`}</td></tr>`; }).join("")}
    </tbody></table></div>`;
}
function openLog(r) {
  const onc = r.txHash ? store.inferences.find((x) => x.signal.tx.toLowerCase() === r.txHash.toLowerCase()) : null;
  drawer("Structured assessment", `${kv([["Pipeline status", chip(r.status, ST_TONE[r.status] || "idle")], ["Model", esc(r.model)], ["Logged", when(r.loggedAt)],
      ["Submitted tx", r.txHash ? `${hash("base", r.txHash)} ${verifyBtn("base", r.txHash)}` : "–"],
      ["On-chain match", onc ? `${chip("RiskSignal found", "ok")} <a href="#/ai/${encodeURIComponent(onc.id)}">inspect the on-chain inference →</a>` : r.txHash ? chip("not indexed yet", "pending") : "–"],
      ["Reactive request", r.request ? `#${r.request.id} · ${r.request.move_bps} bps move` : "own schedule"]])}
    <p class="muted">The advice is the model's suggestion only. The Reactive contract decides independently, using its own thresholds and the model's on-chain reputation.</p>
    <h4>1 · Raw model output</h4><pre class="code">${esc(JSON.stringify(r.raw ?? { error: r.error }, null, 2))}</pre>
    <h4>2 · Validated assessment (schema ${esc(r.validated?.schema || "–")})</h4><pre class="code">${esc(JSON.stringify(r.validated ?? null, null, 2))}</pre>`);
}

// ------------------------------------------------------------------ simulation (labelled, off-chain)
let sim = { kind: "wobble", depth: 6, naiveTrusted: true };
function simPath(kind, depthPct) {
  const n = 90, p = [], d = depthPct / 100;
  for (let i = 0; i < n; i++) {
    const k = i - 35; let v = 1 + 0.0002 * Math.sin(i * 1.7);
    if (k >= 0) {
      if (kind === "wobble") v = k < 3 ? 1 - d * [0.4, 0.9, 1][k] : k < 5 ? 1 - d * [0.6, 0.2][k - 3] : v;
      if (kind === "slide") v = 1 - d * Math.min(1, k / 25);
      if (kind === "crash") v = 1 - d * (1 - Math.exp(-0.45 * k));
      if (kind === "recover") v = k < 14 ? 1 - d * (1 - Math.exp(-0.45 * k)) : 1 - d * (1 - Math.exp(-0.45 * 14)) * Math.exp(-0.18 * (k - 14));
    }
    p.push(v);
  }
  return p;
}
function simOut() {
  const pol = P(), prices = simPath(sim.kind, sim.depth / 10), rows = [];
  let state = 0, last = -99, trig = null;
  for (let i = 30; i < prices.length; i++) {
    const f = features(prices.slice(0, i + 1)), m = mlp(f), nv = naive(f);
    const elev = (m >= pol.enter ? 7000 : 0) + (sim.naiveTrusted && nv >= pol.enter ? 7000 : 0);
    if (i - last >= 15) { if (!state && elev >= pol.quorum) { state = 1; last = i; trig ??= m >= pol.enter ? "the neural net" : "the naive rule"; } else if (state && !elev && m <= pol.exit) { state = 0; last = i; } }
    rows.push({ i, p: prices[i], m, nv, state });
  }
  const W = 1000, X = (i) => 50 + (930 * (i - 30)) / (prices.length - 31), lo = Math.min(...rows.map((r) => r.p)) - 0.002, Y = (p) => 110 - (90 * (p - lo)) / (1.002 - lo), YS = (s) => 250 - (110 * s) / BPS;
  let h = "", run = null;
  rows.forEach((r, k) => { if (r.state && run === null) run = r.i; if ((!r.state || k === rows.length - 1) && run !== null) { h += `<rect x="${X(run)}" y="14" width="${X(r.i) - X(run)}" height="240" fill="rgba(242,107,107,.1)"/>`; run = null; } });
  const line = (f, y, c, w) => `<path d="${rows.map((r, k) => `${k ? "L" : "M"}${X(r.i)},${y(f(r))}`).join(" ")}" fill="none" stroke="${c}" stroke-width="${w}"/>`;
  h += `<line x1="50" x2="980" y1="${YS(pol.enter)}" y2="${YS(pol.enter)}" stroke="var(--red)" stroke-dasharray="4 5" opacity=".6"/><text x="980" y="${YS(pol.enter) - 5}" text-anchor="end" fill="var(--red)" font-size="11">alarm ${pct(pol.enter)}</text>
    <text x="44" y="${Y(1) + 4}" text-anchor="end" fill="var(--dim)" font-size="11">1.000</text><text x="44" y="${YS(BPS) + 4}" text-anchor="end" fill="var(--dim)" font-size="11">100%</text><text x="44" y="${YS(0) + 4}" text-anchor="end" fill="var(--dim)" font-size="11">0%</text>
    ${line((r) => r.p, Y, "var(--text)", 2)}${line((r) => r.nv, YS, "#e879b9", 1.8)}${line((r) => r.m, YS, "var(--violet)", 2.4)}`;
  const broke = rows.some((r) => r.p < 0.985), prot = rows.some((r) => r.state);
  const verdict = broke ? (prot ? `The peg broke and the policy would protect (first trusted alarm: ${trig}).` : "The peg broke and nothing protected: a miss.")
    : (prot ? `The peg held, but the policy would protect on ${trig}'s false alarm, which on-chain costs that model reputation.` : "The peg held and nothing moved.");
  return `<svg class="chart" viewBox="0 0 ${W} 264" role="img" aria-label="simulated price and both model scores">${h}</svg>
    <div class="legend"><span><i style="background:var(--text)"></i>price</span><span><i style="background:var(--violet)"></i>neural net score</span><span><i style="background:#e879b9"></i>naive rule score</span><span><i style="background:rgba(242,107,107,.4)"></i>policy would protect</span></div>
    <p style="margin:10px 0 0">Peak scores: neural net <b class="mono">${pct(Math.max(...rows.map((r) => r.m)))}</b>, naive rule <b class="mono">${pct(Math.max(...rows.map((r) => r.nv)))}</b>. ${esc(verdict)}</p>`;
}
function simHtml() {
  if (!NET) return skeleton(3);
  const btn = (k, t) => `<button class="btn sm" data-sim="${k}" aria-pressed="${sim.kind === k}" style="${sim.kind === k ? "border-color:var(--blue)" : ""}">${t}</button>`;
  return `<div class="card-b">
    <div class="banner t-ai">${icon("info")} <div><b>Simulation, not on-chain.</b> Runs the exact on-chain neural network in your browser on a market you choose, with the live policy thresholds. Nothing is sent anywhere.</div></div>
    <div class="row">${btn("wobble", "Liquidity wobble")}${btn("slide", "Slow slide")}${btn("crash", "Sudden crash")}${btn("recover", "Crash and recover")}
      <label class="row muted" style="font-size:12px">shock depth <input type="range" id="simDepth" min="2" max="150" value="${sim.depth}" aria-label="shock depth"> <b class="mono" id="simDepthV" style="color:var(--text)">${(sim.depth / 10).toFixed(1)}%</b></label>
      <label class="row muted" style="font-size:12px"><input type="checkbox" id="simNaive" ${sim.naiveTrusted ? "checked" : ""}> naive rule still trusted</label></div>
    <div id="simOut">${simOut()}</div></div>`;
}

export default {
  mount(el, ctx) {
    selId = ctx.param ? decodeURIComponent(ctx.param) : selId;
    const draw = () => {
      if (!store.loaded) { el.innerHTML = card("AI models", skeleton(6)); return; }
      const inf = store.inferences.find((i) => i.id === selId) || [...store.inferences].reverse().find((i) => i.request) || store.inferences.at(-1);
      if (inf) selId = inf.id;
      el.innerHTML = `<p class="lede">The AI's job is to read the market and estimate depeg risk. It does not move funds. Its scores go on-chain, where the Reactive contract
        counts them by reputation and decides. This page keeps the four layers apart: <b>raw model output</b> → <b>accepted on-chain</b> → <b>contract policy decision</b> → <b>final outcome</b>.</p>
      <div class="grid">
        <div class="g12">${card(`${icon("ai")} Models`, modelsHtml(), `<span class="r">${NET_HASH ? `weights in browser: <span class="mono">${NET_HASH.slice(0, 14)}…</span>` : "loading weights…"}</span>`)}</div>
        <div class="g12">${card(`${icon("bolt")} Inference ${inf ? `· ${esc(label(inf.who))} · ${esc(new Date(inf.ts * 1000).toLocaleString())}` : ""}`, detailHtml(inf), `<span class="r">select a row below to inspect another</span>`)}</div>
        <div class="g12">${card(`${icon("ai")} Structured assessments · validated model output`, `<div id="logBox">${logHtml()}</div>`, `<span class="r">${backend.state === "connected" ? "from the local backend audit log" : "needs the local backend"}</span>`)}</div>
        <div class="g12">${card(`${icon("history")} Inference history`, historyHtml(), (() => { const r = reproducibility(); return r.n > 0 ? `<span class="r">${chip(`${r.exact}/${r.n} recomputed exactly from on-chain prices`, "ok", `Each posted score was recomputed in your browser from the AnswerUpdated history. The other ${r.close} differ by at most ${pct(r.maxDiff)} because the agent samples wall-clock time a moment before its transaction lands.`)}</span>` : ""; })())}</div>
        <div class="g12">${card(`${icon("play")} Model lab`, `<div id="simBox">${simHtml()}</div>`)}</div>
      </div>`;
      el.querySelectorAll("[data-inf]").forEach((r) => { const pick = () => { selId = r.dataset.inf; history.replaceState(null, "", `#/ai/${encodeURIComponent(selId)}`); draw(); window.scrollTo({ top: 0, behavior: "smooth" }); };
        r.onclick = pick; r.onkeydown = (e) => { if (e.key === "Enter") pick(); }; });
      for (const [id, k] of [["fModel", "model"], ["fKind", "kind"], ["fSrc", "src"]]) { const s = el.querySelector("#" + id); if (s) s.onchange = () => { filt[k] = s.value; draw(); }; }
      bindSim(el);
      bindLog();
    };
    const bindLog = () => el.querySelectorAll("[data-log]").forEach((r) => { const o = () => openLog(LOG[+r.dataset.log]); r.onclick = o; r.onkeydown = (e) => { if (e.key === "Enter") o(); }; });
    const redrawLog = () => { const b = el.querySelector("#logBox"); if (b) { b.innerHTML = logHtml(); bindLog(); } };
    const bindSim = (root) => {
      root.querySelectorAll("[data-sim]").forEach((b) => b.onclick = () => { sim.kind = b.dataset.sim; sim.depth = { wobble: 6, slide: 10, crash: 80, recover: 60 }[sim.kind]; redrawSim(root); });
      const d = root.querySelector("#simDepth"); if (d) d.oninput = () => { sim.depth = +d.value; root.querySelector("#simDepthV").textContent = (sim.depth / 10).toFixed(1) + "%"; root.querySelector("#simOut").innerHTML = simOut(); };
      const n = root.querySelector("#simNaive"); if (n) n.onchange = () => { sim.naiveTrusted = n.checked; root.querySelector("#simOut").innerHTML = simOut(); };
    };
    const redrawSim = (root) => { root.querySelector("#simBox").innerHTML = simHtml(); bindSim(root); };
    draw();
    loadLog(redrawLog);
    const offs = [on("data", (a) => { if (a?.length) draw(); }), on("model", draw), on("backend", () => loadLog(redrawLog))];
    return () => offs.forEach((f) => f());
  },
};
