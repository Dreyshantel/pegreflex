// The same neural network the agent runs, executed in the browser.
// Scores match agent/pegreflex/model.py exactly (checked step by step).
// Used to (a) verify the weights against the modelId posted on-chain,
// (b) reproduce an on-chain inference from the on-chain prices it saw, and
// (c) the clearly-labelled simulation in the AI page. Nothing here sends anything.

import { BPS, store } from "./core.js";

export const FEATURES = [
  ["dev_now", "deviation from peg now", "%"], ["dev_mean_5", "mean deviation, last 5 samples", "%"], ["dev_max_30", "max deviation, last 30 samples", "%"],
  ["slope_5", "price change, last 5 samples", "%"], ["accel", "short slope minus long slope", "%"], ["vol_15", "volatility of step returns, last 15", "%"],
  ["drawdown_30", "fall from the window high", "%"], ["below_frac_10", "share of last 10 samples below 0.995", ""],
];
export let NET = null, NET_HASH = null;

export async function loadModel() {
  const buf = await (await fetch("models/depeg_mlp_v1.json", { cache: "force-cache" })).arrayBuffer();
  NET = JSON.parse(new TextDecoder().decode(buf));
  const dig = await crypto.subtle.digest("SHA-256", buf);
  NET_HASH = "0x" + [...new Uint8Array(dig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return NET;
}

export function features(prices) {
  const WN = 30; const p = prices.slice(-WN); while (p.length < WN) p.unshift(p[0] ?? 1);
  const dev = p.map((x) => Math.abs(1 - x) * 100), rets = [];
  for (let i = 1; i < WN; i++) rets.push(((p[i] - p[i - 1]) / p[i - 1]) * 100);
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length, std = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
  const s5 = (p[WN - 1] - p[WN - 6]) * 100, s30 = ((p[WN - 1] - p[0]) * 100) / (WN / 5);
  return [dev[WN - 1], mean(dev.slice(-5)), Math.max(...dev), s5, s5 - s30, std(rets.slice(-15)), (Math.max(...p) - p[WN - 1]) * 100, p.slice(-10).filter((x) => x < 0.995).length / 10];
}
export function mlp(f) {
  let a = f.map((x, i) => (x - NET.mean[i]) / NET.std[i]);
  NET.W.forEach((Wm, l) => {
    const out = NET.b[l].map((b, j) => b + a.reduce((s, x, i) => s + x * Wm[i][j], 0));
    a = l === NET.W.length - 1 ? out.map((z) => 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, z))))) : out.map(Math.tanh);
  });
  return Math.round(a[0] * BPS);
}
export const naive = (f) => Math.round(Math.max(0, Math.min(1, (f[0] - 0.15) / 0.35)) * BPS);
export const zscores = (f) => f.map((x, i) => (x - NET.mean[i]) / NET.std[i]);

// The agent's 30-sample window: on-chain feed prices resampled every 2 s, last price carried forward.
export function windowAt(now, step = 2) {
  const P = store.events.filter((e) => e.n === "AnswerUpdated" && e.ts <= now);
  if (!P.length) return null;
  const out = [];
  for (let k = 29; k >= 0; k--) {
    const g = now - step * k; let v = P[0].args.priceE8;
    for (const e of P) { if (e.ts > g) break; v = e.args.priceE8; }
    out.push(v / 1e8);
  }
  return out;
}

// Recompute a posted score from the on-chain prices. The agent samples wall-clock
// time a moment before its transaction lands, so we try the few seconds before the
// block timestamp and report the closest match together with the offset used.
export function reproduce(inf) {
  if (!NET) return null;
  const neural = /neural/i.test(inf.label || "");
  let best = null;
  for (let lag = 0; lag <= 4; lag += 0.5) {
    const w = windowAt(inf.ts - lag); if (!w) continue;
    const f = features(w), s = neural ? mlp(f) : naive(f), d = Math.abs(s - inf.score);
    if (!best || d < best.diff) best = { score: s, diff: d, lag, features: f, window: w };
    if (d === 0) break;
  }
  return best;
}
