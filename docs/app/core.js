// PegReflex control center - data layer.
//
// Everything shown in the app comes from here, and everything here comes from
// the chains: eth_getLogs, eth_call and eth_getTransactionReceipt against the
// public RPCs in config.json. There is no backend, no demo data and no keys.
//
// Real order of operations (see contracts/src/ReflexReactive.sol):
//   1. PriceFeed.AnswerUpdated (Base)            origin event
//   2. ReflexReactive.react() (Lasna)            PriceObserved, ModelGraded, maybe AssessmentTriggered
//   3. AssessmentDesk callback (Base)            AssessmentRequested  -> the AI is asked
//   4. off-chain AI inference                    RiskOracle.RiskSignal (Base)
//   5. ReflexReactive.react() (Lasna)            SignalObserved, AlarmDiscounted, maybe RiskStateChanged
//   6. ReflexVault callbacks (Base, Unichain)    Protected / Reentered

export const BPS = 10000;
export let CFG = null;
const SEL = {}, TOPIC = {};
const LAB = {}, MOD = {};

// ------------------------------------------------------------------ settings
const LS = "pegreflex.settings.v1";
export const settings = Object.assign({ refreshMs: 8000, motion: true, rpc: {}, backend: "http://127.0.0.1:8787", token: "" }, JSON.parse(localStorage.getItem(LS) || "{}"));

// ------------------------------------------------------------------ optional local backend
// agent/pegreflex/server.py, run on the operator's machine. It holds the testnet keys
// and runs the demo; this page only talks to it from the operator's own browser.
// Nothing on-chain is ever taken from it: executions are always derived from chain logs.
export const backend = { state: "unknown", info: null, error: null, status: null };
async function api(path, opts = {}) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), opts.timeout || 6000);
  try {
    const r = await fetch(settings.backend.replace(/\/$/, "") + path, { ...opts, signal: ctl.signal,
      headers: { ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(opts.auth ? { Authorization: `Bearer ${settings.token}` } : {}) } });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(body.error || `HTTP ${r.status}`); e.status = r.status; e.body = body; throw e; }
    return body;
  } finally { clearTimeout(t); }
}
export async function probeBackend() {
  if (!settings.backend) { backend.state = "off"; emit("backend"); return backend; }
  try { backend.info = await api("/api/health", { timeout: 2500 }); backend.status = await api("/api/status"); backend.state = "connected"; backend.error = null; }
  catch (e) { backend.state = "unreachable"; backend.error = e.name === "AbortError" ? "no response" : e.message; }
  emit("backend"); return backend;
}
export const backendApi = {
  assessments: (q = "") => api(`/api/assessments?limit=200${q}`),
  scenarios: () => api("/api/demo/scenarios"),
  trigger: (scenario) => api("/api/demo/trigger", { method: "POST", body: JSON.stringify({ scenario }), auth: true }),
  stop: () => api("/api/demo/stop", { method: "POST", body: "{}", auth: true }),
  run: (id) => api(`/api/demo/runs/${id}`),
  runs: () => api("/api/demo/runs"),
};
export function saveSettings() { localStorage.setItem(LS, JSON.stringify(settings)); emit("settings"); }
export const rpcUrl = (ch) => settings.rpc[ch] || CFG.chains[ch].rpc;

// ------------------------------------------------------------------ tiny event bus
const subs = {};
export const on = (k, f) => ((subs[k] ??= new Set()).add(f), () => subs[k].delete(f));
export const emit = (k, v) => subs[k]?.forEach((f) => { try { f(v); } catch (e) { console.error(e); } });

// ------------------------------------------------------------------ RPC
export const health = {}; // chain -> { ok, ms, head, at, error }
export async function rpc(ch, method, params, tries = 4) {
  const url = rpcUrl(ch);
  for (let i = 0; i < tries; i++) {
    const t0 = performance.now();
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      if (!r.ok) throw new Error(`HTTP ${r.status}${r.status === 429 ? " (rate limited)" : ""}`);
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      health[ch] = { ...(health[ch] || {}), ok: true, ms: Math.round(performance.now() - t0), at: Date.now(), error: null };
      return j.result;
    } catch (e) {
      if (i === tries - 1) { health[ch] = { ...(health[ch] || {}), ok: false, at: Date.now(), error: e.message }; emit("health"); throw e; }
      await new Promise((r) => setTimeout(r, (/429/.test(e.message) ? 1500 : 700) * (i + 1)));
    }
  }
}
export const pad = (h) => h.replace(/^0x/, "").padStart(64, "0");
export const words = (h) => (h || "0x").replace(/^0x/, "").match(/.{64}/g) || [];
const U = (w) => BigInt("0x" + w), N = (w) => Number(U(w)), A = (w) => "0x" + w.slice(24);
export async function call(ch, to, fn, args = []) {
  return words(await rpc(ch, "eth_call", [{ to, data: SEL[fn] + args.map(pad).join("") }, "latest"]));
}

// ------------------------------------------------------------------ formatting helpers
export const short = (a, n = 6) => (a ? a.slice(0, n) + "…" + a.slice(-4) : "–");
export const pct = (b) => (b == null ? "–" : (b / 100).toFixed(b % 100 ? 1 : 0) + "%");
export const price = (e8) => (e8 == null ? "–" : (e8 / 1e8).toFixed(4));
export const label = (a) => (a ? LAB[a.toLowerCase()] || short(a) : "–");
export const modelOf = (a) => (a ? MOD[a.toLowerCase()] : null);
export const isNeural = (a) => /neural/i.test(label(a));
export const chainName = (ch) => CFG.chains[ch]?.name || ch;
export const explorer = (ch, kind, h) => `${CFG.chains[ch].explorer}/${kind}/${h}`;
export const time = (t) => (t ? new Date(t * 1000).toLocaleTimeString([], { hour12: false }) : "–");
export const dateTime = (t) => (t ? new Date(t * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "–");
export function ago(t) {
  if (!t) return "never";
  const s = Math.max(0, Date.now() / 1000 - t);
  if (s < 60) return `${Math.round(s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${(s / 3600).toFixed(1)} h ago`;
  return `${(s / 86400).toFixed(1)} d ago`;
}

// ------------------------------------------------------------------ decoding
export const GRADES = ["HIT", "FALSE ALARM", "MISS", "CORRECT CALM"];
export const EVENT_INFO = {
  AnswerUpdated: { stage: "origin", contract: "PriceFeed", desc: "price published by the feed (origin event)" },
  PriceObserved: { stage: "reactive", contract: "ReflexReactive", desc: "react() processed a price update" },
  AssessmentTriggered: { stage: "reactive", contract: "ReflexReactive", desc: "Reactive requested an urgent AI assessment" },
  AssessmentRequested: { stage: "callback", contract: "AssessmentDesk", desc: "callback delivered: the AI is asked" },
  RiskSignal: { stage: "ai", contract: "RiskOracle", desc: "an AI model posted its depeg-risk score" },
  SignalObserved: { stage: "reactive", contract: "ReflexReactive", desc: "react() weighed a model score by reputation" },
  AlarmDiscounted: { stage: "reactive", contract: "ReflexReactive", desc: "alarm ignored: model below the reputation floor" },
  ModelGraded: { stage: "reactive", contract: "ReflexReactive", desc: "a model's earlier call was graded against the market" },
  RiskStateChanged: { stage: "reactive", contract: "ReflexReactive", desc: "decision: protect or release, callbacks requested" },
  Protected: { stage: "callback", contract: "ReflexVault", desc: "callback delivered: vault swapped into the safe asset" },
  Reentered: { stage: "callback", contract: "ReflexVault", desc: "callback delivered: vault moved back" },
};
function decode(ch, l) {
  const t = l.topics, d = words(l.data), n = TOPIC[t[0]];
  if (!n) return null;
  const e = { id: `${l.transactionHash}:${parseInt(l.logIndex, 16)}`, ch, n, tx: l.transactionHash, address: l.address, bn: parseInt(l.blockNumber, 16), li: parseInt(l.logIndex, 16), args: {} };
  const a = e.args;
  switch (n) {
    case "AnswerUpdated": a.priceE8 = Number(BigInt.asIntN(256, U(pad(t[1])))); a.roundId = N(pad(t[2])); e.ts = a.updatedAt = N(d[0]); break;
    case "PriceObserved": a.priceE8 = N(d[0]); e.ts = a.observedAt = N(d[1]); a.moveBps = N(d[2]); a.devBps = N(d[3]); break;
    case "AssessmentTriggered": a.priceE8 = N(d[0]); a.moveBps = N(d[1]); a.devBps = N(d[2]); e.ts = a.observedAt = N(d[3]); break;
    case "AssessmentRequested": a.requestId = N(pad(t[1])); a.asset = A(pad(t[2])); a.priceE8 = N(d[0]); a.moveBps = N(d[1]); a.observedAt = N(d[2]); a.latency = N(d[3]); e.ts = a.observedAt + a.latency; break;
    case "RiskSignal": a.asset = A(pad(t[1])); a.reporter = A(pad(t[2])); a.modelId = "0x" + pad(t[3]); a.scoreBps = N(d[0]); a.priceE8 = N(d[1]); e.ts = a.observedAt = N(d[2]); break;
    case "SignalObserved": a.reporter = A(pad(t[1])); a.scoreBps = N(d[0]); a.rep = N(d[1]); a.elevatedWeight = N(d[2]); a.calmWeight = N(d[3]); e.ts = a.observedAt = N(d[4]); break;
    case "AlarmDiscounted": a.reporter = A(pad(t[1])); a.scoreBps = N(d[0]); a.rep = N(d[1]); a.minRep = N(d[2]); break;
    case "ModelGraded": a.reporter = A(pad(t[1])); a.grade = N(pad(t[2])); a.scoreBps = N(d[0]); a.openedAt = N(d[1]); a.rep = N(d[2]); break;
    case "RiskStateChanged": a.from = N(pad(t[1])); a.to = N(pad(t[2])); a.scoreBps = N(d[0]); a.modelId = "0x" + d[1]; e.ts = a.observedAt = N(d[2]); a.elevatedWeight = N(d[3]); a.callbacks = N(d[4]); break;
    case "Protected": a.asset = A(pad(t[1])); a.amountIn = N(d[0]) / 1e18; a.amountOut = N(d[1]) / 1e18; a.scoreBps = N(d[2]); a.observedAt = N(d[4]); a.latency = N(d[5]); e.ts = a.observedAt + a.latency; break;
    case "Reentered": a.asset = A(pad(t[1])); a.amountIn = N(d[0]) / 1e18; a.amountOut = N(d[1]) / 1e18; a.scoreBps = N(d[2]); a.observedAt = N(d[3]); break;
  }
  return e;
}

// ------------------------------------------------------------------ store
export const store = { events: [], byTx: new Map(), cursor: {}, blockTime: {}, gaps: {}, loaded: false, lastSync: 0, live: {}, executions: [], assessments: [], inferences: [] };
const ORDER = { AnswerUpdated: 0, PriceObserved: 1, ModelGraded: 2, AssessmentTriggered: 3, AssessmentRequested: 4, RiskSignal: 5, SignalObserved: 6, AlarmDiscounted: 7, RiskStateChanged: 8, Protected: 9, Reentered: 9 };

async function pull(ch, addrs) {
  const c = CFG.chains[ch];
  const head = parseInt(await rpc(ch, "eth_blockNumber", []), 16);
  health[ch] = { ...health[ch], head };
  const span = c.logSpan || 900;
  let from = store.cursor[ch] !== undefined ? store.cursor[ch] + 1 : c.fromBlock;
  // Never let a first visit crawl an unbounded gap through rate-limited public RPCs
  // (the snapshot is refreshed every 6 h by CI, so this only triggers if that stops).
  // Any range skipped this way is recorded and shown, never silently dropped.
  const cap = c.maxCatchup || span * 40;
  if (head - from > cap) {
    store.gaps[ch] = { from, to: head - cap - 1 };
    from = head - cap;
  }
  const ranges = [];
  for (let f = from; f <= head; f += span) ranges.push([f, Math.min(f + span - 1, head)]);
  const fresh = [];
  const par = span >= 10000 ? 3 : 4; // stay under public-RPC rate limits
  for (let i = 0; i < ranges.length; i += par) {
    const batch = ranges.slice(i, i + par);
    const got = await Promise.all(batch.map(([f, t]) => rpc(ch, "eth_getLogs", [{ address: addrs, fromBlock: "0x" + f.toString(16), toBlock: "0x" + t.toString(16) }])));
    for (const l of got.flat()) { const e = decode(ch, l); if (e) fresh.push(e); }
    store.cursor[ch] = batch.at(-1)[1]; // advance only once the batch is stored
    emit("progress", { ch, done: i + batch.length, total: ranges.length });
  }
  return fresh;
}
export async function blockTimestamp(ch, bn) {
  const k = ch + ":" + bn;
  if (!store.blockTime[k]) store.blockTime[k] = parseInt((await rpc(ch, "eth_getBlockByNumber", ["0x" + bn.toString(16), false])).timestamp, 16);
  return store.blockTime[k];
}
async function timestamps(list) {
  // events without a timestamp of their own inherit one from their transaction
  for (const e of list) if (e.ts) store.byTx.set(e.tx, store.byTx.get(e.tx) || e.ts);
  const need = list.filter((e) => !e.ts && !store.byTx.get(e.tx));
  for (const e of list) if (!e.ts && store.byTx.get(e.tx)) e.ts = store.byTx.get(e.tx);
  await Promise.all(need.map(async (e) => { e.ts = await blockTimestamp(e.ch, e.bn); }));
  for (const e of list) e.blockTs ??= null;
}

// Index snapshot (docs/history.json, written by scripts/dashboard_config.py): the raw
// eth_getLogs results up to a block, decoded here exactly like live logs. The app then
// fetches every block after it from the chains itself. Without a snapshot it scans
// from the deployment block, which is slower through rate-limited public RPCs.
async function loadSnapshot() {
  if (store.snapshot !== undefined) return [];
  store.snapshot = null;
  try {
    const r = await fetch("history.json", { cache: "no-cache" });
    if (!r.ok) return [];
    const snap = await r.json(), out = [];
    for (const [ch, s] of Object.entries(snap.chains || {})) {
      if (!CFG.chains[ch]) continue;
      for (const l of s.logs) { const e = decode(ch, l); if (e) out.push(e); }
      for (const [bn, t] of Object.entries(s.blockTimes || {})) store.blockTime[ch + ":" + bn] = t;
      store.cursor[ch] = s.toBlock;
    }
    store.snapshot = { generatedAt: snap.generatedAt, toBlock: Object.fromEntries(Object.entries(snap.chains).map(([k, v]) => [k, v.toBlock])) };
    return out;
  } catch (e) { console.warn("snapshot", e); return []; }
}

export async function sync() {
  const C = CFG.contracts, bases = CFG.vaults.filter((v) => v.chain === "base").map((v) => v.address);
  const indexed = await loadSnapshot();
  const jobs = [pull("base", [C.oracle, C.feed, C.desk, ...bases]), pull("lasna", [C.reactive]),
    ...CFG.vaults.filter((v) => v.chain === "unichain").map((v) => pull("unichain", [v.address]))];
  const results = await Promise.allSettled(jobs);
  const fresh = indexed.concat(results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])));
  await timestamps(fresh);
  const seen = new Set(store.events.map((e) => e.id));
  const added = fresh.filter((e) => !seen.has(e.id));
  store.events.push(...added);
  store.events.sort((a, b) => a.ts - b.ts || ORDER[a.n] - ORDER[b.n] || a.li - b.li);
  derive();
  store.loaded = true; store.lastSync = Date.now();
  emit("data", added);
  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length) throw new Error(failed.map((f) => f.reason?.message).join("; "));
  return added;
}

// ------------------------------------------------------------------ live contract reads
export async function readLive() {
  const R = CFG.contracts.reactive, out = {};
  const [pol, gr, trg, st, tr, rs] = await Promise.all([call("lasna", R, "policy"), call("lasna", R, "grading"), call("lasna", R, "trigger"),
    call("lasna", R, "state"), call("lasna", R, "transitions"), call("lasna", R, "reporters")]);
  out.policy = { enter: N(pol[0]), exit: N(pol[1]), quorum: N(pol[2]), floor: N(pol[3]), window: N(pol[4]), cooldown: N(pol[5]) };
  out.grading = { horizon: N(gr[0]), breakE8: N(gr[1]), alpha: N(gr[2]), defaultRep: N(gr[3]) };
  out.trigger = { moveBps: N(trg[0]), devBps: N(trg[1]), window: N(trg[2]), cooldown: N(trg[3]) };
  out.state = N(st[0]); out.transitions = N(tr[0]);
  out.reporters = rs.slice(2, 2 + N(rs[1])).map(A);
  out.reputation = {};
  await Promise.all(out.reporters.map(async (r) => { const w = await call("lasna", R, "reputation", [r]);
    out.reputation[r.toLowerCase()] = { rep: N(w[0]), hits: N(w[1]), falseAlarms: N(w[2]), misses: N(w[3]), correctCalms: N(w[4]) }; }));
  const bal = async (ch, a) => Number(BigInt(await rpc(ch, "eth_getBalance", [a, "latest"])) / 10n ** 12n) / 1e6;
  out.reactiveBalance = await bal("lasna", R);
  out.reactiveDebt = N((await call("lasna", CFG.proxies.lasna, "debt", [R]))[0] || "0") / 1e18;
  out.vaults = {};
  await Promise.all(CFG.vaults.map(async (v) => {
    const [b, m] = await Promise.all([call(v.chain, v.address, "balances"), call(v.chain, v.address, "mode")]);
    let debt = null; try { debt = N((await call(v.chain, CFG.proxies[v.chain], "debt", [v.address]))[0] || "0") / 1e18; } catch { /* proxy without debt() */ }
    out.vaults[v.address] = { risk: Number(U(b[0]) / 10n ** 14n) / 1e4, safe: Number(U(b[1]) / 10n ** 14n) / 1e4, mode: N(m[0]), eth: await bal(v.chain, v.address), debt };
  }));
  try { out.deskEth = await bal("base", CFG.contracts.desk); out.deskDebt = N((await call("base", CFG.proxies.base, "debt", [CFG.contracts.desk]))[0] || "0") / 1e18; } catch { /* optional */ }
  out.at = Date.now();
  store.live = out;
  emit("live", out);
  return out;
}

// ------------------------------------------------------------------ receipts (verification on demand)
const receipts = new Map();
export async function verifyTx(ch, tx) {
  if (receipts.has(tx)) return receipts.get(tx);
  const [r, head] = await Promise.all([rpc(ch, "eth_getTransactionReceipt", [tx]), rpc(ch, "eth_blockNumber", [])]);
  if (!r) return { state: "pending", ch, tx };
  const v = { state: parseInt(r.status, 16) === 1 ? "confirmed" : "failed", ch, tx, block: parseInt(r.blockNumber, 16),
    confirmations: parseInt(head, 16) - parseInt(r.blockNumber, 16) + 1, gasUsed: parseInt(r.gasUsed, 16), from: r.from, to: r.to, logs: r.logs.length };
  if (v.state === "confirmed" && v.confirmations > 5) receipts.set(tx, v);
  return v;
}

// ------------------------------------------------------------------ derived records
// An inference = one RiskSignal, linked to what prompted it and what the contract did with it.
// An execution = one protect/release decision, traced from origin event to every callback.
// An assessment = one AssessmentTriggered, traced to the callback and the AI's answers.
function derive() {
  const E = store.events;
  const by = (n) => E.filter((e) => e.n === n);
  const requests = by("AssessmentRequested"), triggers = by("AssessmentTriggered"), prices = by("AnswerUpdated");
  const lastBefore = (list, ts, maxAge) => { let r = null; for (const e of list) { if (e.ts > ts) break; if (maxAge == null || ts - e.ts <= maxAge) r = e; } return r; };

  // inferences
  store.inferences = by("RiskSignal").map((s) => {
    const who = s.args.reporter.toLowerCase();
    const obs = E.find((e) => e.n === "SignalObserved" && e.args.reporter.toLowerCase() === who && e.args.observedAt === s.ts);
    const disc = obs && E.find((e) => e.n === "AlarmDiscounted" && e.tx === obs.tx && e.args.reporter.toLowerCase() === who);
    const decision = obs && E.find((e) => e.n === "RiskStateChanged" && e.tx === obs.tx);
    const grade = E.find((e) => e.n === "ModelGraded" && e.args.reporter.toLowerCase() === who && e.args.openedAt === s.ts);
    const req = lastBefore(requests, s.ts, 15);
    return { id: s.id, signal: s, who: s.args.reporter, score: s.args.scoreBps, priceE8: s.args.priceE8, ts: s.ts, modelId: s.args.modelId,
      request: req, responseTime: req ? s.ts - req.ts : null, observed: obs || null, discounted: disc || null, decision: decision || null, grade: grade || null,
      origin: [...prices].reverse().find((p) => p.ts <= s.ts && p.args.priceE8 === s.args.priceE8) || lastBefore(prices, s.ts) };
  });

  // assessments: the n-th trigger produced the n-th request (one callback each)
  store.assessments = triggers.map((t, i) => {
    const req = requests.find((r) => r.args.requestId === i + 1) || null;
    const answers = req ? store.inferences.filter((x) => x.request && x.request.id === req.id) : [];
    const origin = E.find((e) => e.n === "PriceObserved" && e.tx === t.tx);
    const originPrice = origin ? prices.find((p) => p.ts === origin.args.observedAt && p.args.priceE8 === origin.args.priceE8) : null;
    return { id: t.id, trigger: t, request: req, answers, origin: originPrice, ts: t.ts };
  });

  // executions (decisions)
  store.executions = by("RiskStateChanged").map((d) => {
    const obs = E.find((e) => e.n === "SignalObserved" && e.tx === d.tx);
    const inf = obs ? store.inferences.find((x) => x.observed && x.observed.id === obs.id) : null;
    const kind = d.args.to === 1 ? "Protected" : "Reentered";
    const cbs = E.filter((e) => e.n === kind && e.args.observedAt === d.ts);
    const expected = d.args.callbacks;
    const done = cbs.length;
    const age = Date.now() / 1000 - d.ts;
    const status = done >= expected ? "complete" : age < 300 ? "pending" : "incomplete";
    const end = cbs.length ? Math.max(...cbs.map((c) => c.ts)) : null;
    // origin = the price that made Reactive ask the AI, if it asked; otherwise the price the model read
    const assess = inf?.request ? store.assessments.find((a) => a.request && a.request.id === inf.request.id) : null;
    const origin = assess?.origin || inf?.origin || null;
    const start = origin?.ts ?? inf?.ts ?? d.ts;
    return { id: d.id, decision: d, to: d.args.to, inference: inf, request: inf?.request || null, origin, inputPrice: inf?.origin || null, callbacks: cbs, expected, status,
      duration: end ? end - start : null, ts: d.ts };
  });
}

// ------------------------------------------------------------------ aggregate metrics (all from events)
export function metrics() {
  const E = store.events, c = (n) => E.filter((e) => e.n === n).length;
  const reactiveTxs = new Set(E.filter((e) => e.ch === "lasna").map((e) => e.tx)).size;
  const requested = store.executions.reduce((s, x) => s + x.expected, 0) + c("AssessmentTriggered");
  const delivered = c("Protected") + c("Reentered") + c("AssessmentRequested");
  const pending = store.executions.filter((x) => x.status === "pending").reduce((s, x) => s + x.expected - x.callbacks.length, 0);
  const incomplete = store.executions.filter((x) => x.status === "incomplete").reduce((s, x) => s + x.expected - x.callbacks.length, 0);
  const lat = E.filter((e) => e.n === "Protected").map((e) => e.args.latency);
  return {
    originEvents: c("AnswerUpdated"), inferences: c("RiskSignal"), reactiveTxs, assessments: c("AssessmentTriggered"),
    decisions: c("RiskStateChanged"), callbacksRequested: requested, callbacksDelivered: delivered, pending, incomplete,
    successRate: requested ? delivered / requested : null, graded: c("ModelGraded"), discounted: c("AlarmDiscounted"),
    fastest: lat.length ? Math.min(...lat) : null, last: E.length ? E.at(-1).ts : null,
  };
}

// ------------------------------------------------------------------ boot
export async function loadConfig() {
  CFG = await (await fetch("config.json", { cache: "no-store" })).json();
  Object.assign(SEL, CFG.selectors); Object.assign(TOPIC, CFG.topics);
  for (const [a, l] of Object.entries(CFG.labels || {})) LAB[a.toLowerCase()] = l;
  for (const [a, m] of Object.entries(CFG.models || {})) MOD[a.toLowerCase()] = m;
  return CFG;
}

// polling: incremental (only new blocks), paused while the tab is hidden
let timer = null, running = false;
export function startPolling() {
  const tick = async () => {
    timer = null;
    if (document.hidden || running) return;
    running = true;
    try { await sync(); await readLive(); emit("error", null); } catch (e) { emit("error", e.message); }
    probeBackend();
    running = false;
    timer = setTimeout(tick, settings.refreshMs);
  };
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !timer) tick(); });
  timer = setTimeout(tick, settings.refreshMs);
}
