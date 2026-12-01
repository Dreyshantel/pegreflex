// Plain-English descriptions and execution lifecycles, shared by every page.
import { store, label, pct, price, chainName, CFG } from "./core.js";
import { esc } from "./ui.js";

const fmtAmt = (x) => x.toLocaleString(undefined, { maximumFractionDigits: 2 });

// tone: ok | ai | info | pending | error | idle
export function describe(e) {
  const a = e.args;
  switch (e.n) {
    case "AnswerUpdated": return { tone: "info", title: `Price published: ${price(a.priceE8)}`, sub: `round ${a.roundId} · origin event` };
    case "PriceObserved": return { tone: "idle", title: `Reactive processed price ${price(a.priceE8)}`, sub: `moved ${(a.moveBps / 100).toFixed(2)}% in window · ${(a.devBps / 100).toFixed(2)}% off peg` };
    case "AssessmentTriggered": return { tone: "ai", title: "Reactive requested an AI assessment", sub: `${(a.moveBps / 100).toFixed(2)}% move · ${(a.devBps / 100).toFixed(2)}% off peg · callback to Base` };
    case "AssessmentRequested": return { tone: "ai", title: `AI request #${a.requestId} delivered`, sub: `callback landed ${a.latency}s after the move` };
    case "RiskSignal": return { tone: a.scoreBps >= (store.live.policy?.enter ?? 8000) ? "error" : "ai", title: `${label(a.reporter)} scored depeg risk ${pct(a.scoreBps)}`, sub: `at price ${price(a.priceE8)} · posted on-chain` };
    case "SignalObserved": return { tone: "idle", title: `Reactive weighed ${label(a.reporter)}'s ${pct(a.scoreBps)}`, sub: `reputation ${pct(a.rep)} · alarm weight ${pct(a.elevatedWeight)} · calm weight ${pct(a.calmWeight)}` };
    case "AlarmDiscounted": return { tone: "pending", title: `${label(a.reporter)}'s ${pct(a.scoreBps)} alarm discounted`, sub: `reputation ${pct(a.rep)} is below the ${pct(a.minRep)} floor: nothing moves` };
    case "ModelGraded": { const g = ["HIT", "FALSE ALARM", "MISS", "CORRECT"][a.grade]; return { tone: a.grade === 0 ? "ok" : "error", title: `${label(a.reporter)}'s ${pct(a.scoreBps)} call graded ${g}`, sub: `reputation → ${pct(a.rep)}` }; }
    case "RiskStateChanged": return { tone: a.to ? "error" : "ok", title: a.to ? "Decision: PROTECT" : "Decision: RELEASE", sub: `trusted alarm weight ${pct(a.elevatedWeight)} · ${a.callbacks} callbacks requested` };
    case "Protected": return { tone: "ok", title: `${chainName(e.ch)} vault protected`, sub: `${fmtAmt(a.amountIn)} rUSD → ${fmtAmt(a.amountOut)} sUSD · ${a.latency}s after the model saw the price` };
    case "Reentered": return { tone: "ok", title: `${chainName(e.ch)} vault re-entered`, sub: `${fmtAmt(a.amountIn)} sUSD → ${fmtAmt(a.amountOut)} rUSD` };
  }
  return { tone: "idle", title: e.n, sub: "" };
}

export const decodedArgs = (e) => Object.entries(e.args).map(([k, v]) => {
  let s = v;
  if (/priceE8$/.test(k)) s = `${price(v)} (${v})`;
  else if (/Bps$|^rep$|Weight$|^minRep$/.test(k)) s = `${pct(v)} (${v} bps)`;
  else if (/At$/.test(k)) s = `${new Date(v * 1000).toISOString()} (${v})`;
  else if (k === "grade") s = `${["HIT", "FALSE_ALARM", "MISS", "CORRECT_CALM"][v]} (${v})`;
  else if (k === "reporter") s = `${label(v)} · ${v}`;
  else if (k === "from" || k === "to") s = `${["NORMAL", "PROTECTED"][v]} (${v})`;
  return [k, esc(String(s))];
});

// ------------------------------------------------------------------ lifecycle of one decision
// stage: { key, n, title, chain, event, tone, status, detail }
export function lifecycle(x) {
  const assess = x.request ? store.assessments.find((a) => a.request && a.request.id === x.request.id) : null;
  const inf = x.inference;
  const S = [];
  S.push({ key: "origin", n: "1", title: "Origin event", chain: "base", event: x.origin, tone: x.origin ? "info" : "idle",
    status: x.origin ? "observed" : "not linked", detail: x.origin ? `PriceFeed published ${price(x.origin.args.priceE8)}${assess ? ", the move that made Reactive ask the AI" : ""}` : "no earlier price in the indexed history" });
  S.push({ key: "trigger", n: "2", title: "Reactive asks the AI", chain: "lasna", event: assess?.trigger || null, tone: assess ? "ai" : "idle",
    status: assess ? "requested" : "not requested", detail: assess ? `AssessmentTriggered after a ${(assess.trigger.args.moveBps / 100).toFixed(2)}% move` : "the model reported on its own heartbeat / band change" });
  S.push({ key: "request", n: "3", title: "Callback reaches AI", chain: "base", event: x.request, tone: x.request ? "ok" : "idle",
    status: x.request ? "delivered" : "n/a", detail: x.request ? `AssessmentRequested #${x.request.args.requestId}, ${x.request.args.latency}s after the move` : "no assessment callback for this decision" });
  S.push({ key: "ai", n: "4", title: "AI inference posted", chain: "base", event: inf?.signal || null, tone: inf ? "ai" : "pending",
    status: inf ? `${pct(inf.score)} · ${label(inf.who)}` : "not linked", detail: inf ? `${label(inf.who)} posted ${pct(inf.score)} reading price ${price(inf.priceE8)}${inf.responseTime != null ? `, ${inf.responseTime}s after the request` : ""}` : "" });
  S.push({ key: "decide", n: "5", title: "Reactive decision", chain: "lasna", event: x.decision, tone: x.to ? "error" : "ok",
    status: x.to ? "PROTECT" : "RELEASE", detail: `trusted alarm weight ${pct(x.decision.args.elevatedWeight)} vs ${pct(store.live.policy?.quorum ?? 6000)} needed · ${x.expected} callbacks requested in one reactive tx` });
  const cbTone = x.status === "complete" ? "ok" : x.status === "pending" ? "pending" : "error";
  S.push({ key: "callbacks", n: "6", title: "Destination callbacks", chain: x.callbacks[0]?.ch || "base", event: x.callbacks[0] || null, events: x.callbacks, tone: cbTone,
    status: `${x.callbacks.length}/${x.expected} ${x.status === "complete" ? "delivered" : x.status}`,
    detail: x.callbacks.map((c) => `${CFG.chains[c.ch].name}${c.args.latency != null ? ` (${c.args.latency}s)` : ""}`).join(" · ") || "awaiting callback logs" });
  return S;
}
