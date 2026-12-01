// Reusable UI pieces. Plain DOM + template strings, no framework.
import { explorer, short, verifyTx, chainName, dateTime, ago } from "./core.js";

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ------------------------------------------------------------------ icons (inline, stroke-based)
const P = {
  overview: "M3 13h8V3H3zM13 21h8v-8h-8zM13 3v6h8V3zM3 21h8v-4H3z",
  ai: "M9 3v2M15 3v2M9 19v2M15 19v2M3 9h2M3 15h2M19 9h2M19 15h2M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM9 9h6v6H9z",
  pipeline: "M5 6a2 2 0 1 0 0-.01M19 6a2 2 0 1 0 0-.01M12 18a2 2 0 1 0 0-.01M7 6h10M6 8l5 8M18 8l-5 8",
  events: "M4 6h16M4 12h16M4 18h10",
  history: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 3",
  contracts: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1", ext: "M14 3h7v7M10 14 21 3M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5",
  check: "M5 12l5 5L20 7", x: "M6 6l12 12M18 6 6 18", clock: "M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
  menu: "M4 6h16M4 12h16M4 18h16", search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-4.3-4.3",
  shield: "M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6z", bolt: "M13 2 4 14h7l-1 8 9-12h-7z", link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  play: "M7 4v16l13-8z", info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01", chev: "M9 6l6 6-6 6", warn: "M12 3 2 20h20zM12 10v4M12 17h.01",
  feed: "M4 19V5M4 19h16M7 15l4-4 3 3 5-6",
};
export const icon = (k, cls = "") => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[k] || P.info}"/></svg>`;

// ------------------------------------------------------------------ status chips
// tone: ok (verified/success) | ai | info | pending | error | idle
export const chip = (text, tone = "idle", tip = "") => `<span class="chip t-${tone}"${tip ? ` data-tip="${esc(tip)}"` : ""}>${esc(text)}</span>`;
export const dot = (tone) => `<span class="sdot t-${tone}" aria-hidden="true"></span>`;
export const term = (text, tip) => `<span class="term" tabindex="0" data-tip="${esc(tip)}">${esc(text)}</span>`;

// ------------------------------------------------------------------ hashes + addresses
export function hash(ch, h, kind = "tx", n = 6) {
  if (!h) return `<span class="muted">–</span>`;
  return `<span class="hash"><a href="${explorer(ch, kind, h)}" target="_blank" rel="noopener" title="open on ${esc(chainName(ch))} explorer">${esc(short(h, n))}${icon("ext", "xs")}</a>` +
    `<button class="copy" data-copy="${esc(h)}" aria-label="copy ${kind === "tx" ? "transaction hash" : "address"}">${icon("copy", "xs")}</button></span>`;
}
document.addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-copy]"); if (!b) return;
  ev.preventDefault(); ev.stopPropagation();
  try { await navigator.clipboard.writeText(b.dataset.copy); toast("Copied to clipboard", "ok", short(b.dataset.copy, 10)); }
  catch { toast("Copy failed", "error", "clipboard not available"); }
});

// receipt verification button: fetches eth_getTransactionReceipt on click
export const verifyBtn = (ch, tx) => `<button class="btn sm" data-verify="${esc(tx)}" data-ch="${ch}">${icon("check", "xs")} Verify receipt</button>`;
document.addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-verify]"); if (!b) return;
  b.disabled = true; b.innerHTML = `${icon("clock", "xs")} Checking…`;
  try {
    const v = await verifyTx(b.dataset.ch, b.dataset.verify);
    if (v.state === "confirmed") { b.outerHTML = chip(`receipt: success · block ${v.block} · ${v.confirmations} confirmations`, "ok", `gas used ${v.gasUsed} · ${v.logs} logs`); }
    else if (v.state === "failed") { b.outerHTML = chip("receipt: reverted", "error"); }
    else { b.outerHTML = chip("not yet mined", "pending"); }
  } catch (e) { b.disabled = false; b.innerHTML = `${icon("warn", "xs")} Retry verification`; toast("Receipt check failed", "error", e.message); }
});

// ------------------------------------------------------------------ toasts
let tray;
export function toast(title, tone = "info", detail = "") {
  tray ??= Object.assign(document.body.appendChild(document.createElement("div")), { className: "toasts", role: "status" });
  tray.setAttribute("aria-live", "polite");
  const el = document.createElement("div");
  el.className = `toast t-${tone}`;
  el.innerHTML = `${dot(tone)}<div><b>${esc(title)}</b>${detail ? `<div class="muted">${esc(detail)}</div>` : ""}</div>`;
  tray.appendChild(el);
  setTimeout(() => el.classList.add("out"), 3600); setTimeout(() => el.remove(), 4000);
}

// ------------------------------------------------------------------ dialogs + drawer
export function confirmDialog(title, body, okLabel) {
  return new Promise((res) => {
    const d = document.createElement("dialog"); d.className = "dlg";
    d.innerHTML = `<h3>${esc(title)}</h3><p>${body}</p><div class="row end"><button class="btn" value="no">Cancel</button><button class="btn primary" value="yes">${esc(okLabel)}</button></div>`;
    document.body.appendChild(d); d.showModal();
    d.addEventListener("click", (e) => { const v = e.target.closest("button")?.value; if (v || e.target === d) { d.close(); d.remove(); res(v === "yes"); } });
  });
}
export function drawer(title, html) {
  let d = $("#drawer");
  if (!d) {
    d = document.createElement("aside"); d.id = "drawer"; d.className = "drawer"; d.setAttribute("role", "dialog"); d.setAttribute("aria-modal", "true");
    document.body.appendChild(d);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });
  }
  d.innerHTML = `<header><h2>${title}</h2><button class="btn icon" id="drawerClose" aria-label="close details">${icon("x")}</button></header><div class="drawer-body">${html}</div>`;
  d.classList.add("open"); $("#scrim").classList.add("on");
  $("#drawerClose").onclick = closeDrawer; $("#drawerClose").focus();
}
export function closeDrawer() { $("#drawer")?.classList.remove("open"); $("#scrim")?.classList.remove("on"); }

// ------------------------------------------------------------------ states
export const skeleton = (rows = 3) => `<div class="skel">${Array.from({ length: rows }, () => "<i></i>").join("")}</div>`;
export const empty = (title, body = "", action = "") => `<div class="empty">${icon("info")}<div><b>${esc(title)}</b><div class="muted">${body}</div>${action}</div></div>`;
export const kv = (rows) => `<dl class="kv">${rows.filter(Boolean).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
export const when = (t) => (t ? `<span class="mono" title="${esc(dateTime(t))}">${esc(dateTime(t))}</span> <span class="muted">· ${esc(ago(t))}</span>` : `<span class="muted">–</span>`);
export const card = (title, body, extra = "", cls = "") => `<section class="card ${cls}"><header class="card-h"><h3>${title}</h3>${extra}</header>${body}</section>`;
