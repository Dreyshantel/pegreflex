// Entry point: navigation, routing, sync status, first load.
import { loadConfig, sync, readLive, startPolling, on, emit, store, settings, CFG, ago, probeBackend } from "./core.js";
import { loadModel } from "./model.js";
import { icon, esc, toast, closeDrawer, chip, dot } from "./ui.js";
import overview from "./pages/overview.js";
import intelligence from "./pages/intelligence.js";
import pipeline from "./pages/pipeline.js";
import explorer from "./pages/explorer.js";
import history from "./pages/history.js";
import contracts from "./pages/contracts.js";
import settingsPage from "./pages/settings.js";

const ROUTES = [
  ["overview", "Overview", "overview", overview],
  ["ai", "AI Intelligence", "ai", intelligence],
  ["pipeline", "Reactive Pipeline", "pipeline", pipeline],
  ["events", "Event Explorer", "events", explorer],
  ["executions", "Execution History", "history", history],
  ["contracts", "Smart Contracts", "contracts", contracts],
  ["settings", "Settings", "settings", settingsPage],
];
const $ = (id) => document.getElementById(id);
let current = null, cleanup = null;

function navHtml(active) {
  return ROUTES.map(([k, t, ic]) => `<a href="#/${k}" ${k === active ? 'aria-current="page"' : ""}>${icon(ic)}<span>${esc(t)}</span></a>`).join("");
}
export function go(path) { location.hash = "#/" + path; }

function route() {
  const [k, ...rest] = (location.hash.replace(/^#\/?/, "") || "overview").split("/");
  const r = ROUTES.find((x) => x[0] === k) || ROUTES[0];
  $("nav").innerHTML = navHtml(r[0]);
  $("title").textContent = r[1];
  document.title = `${r[1]} · PegReflex`;
  closeDrawer(); $("side").classList.remove("open"); $("menu").setAttribute("aria-expanded", "false");
  if (cleanup) cleanup();
  current = r;
  const ctx = { param: rest.join("/") };
  cleanup = r[3].mount($("page"), ctx) || null;
  $("page").focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function syncStatus(err) {
  const s = $("sync");
  if (!store.loaded) { s.innerHTML = `${dot("pending")} loading on-chain history…`; return; }
  const n = store.events.length;
  s.innerHTML = err
    ? `${dot("error")} <span data-tip="${esc(err)}">RPC issue, retrying</span>`
    : `<span class="sdot t-ok ${settings.motion ? "live" : ""}" aria-hidden="true"></span> live · ${n} on-chain events · synced ${esc(ago(store.lastSync / 1000))}` +
      (Object.keys(store.gaps).length ? ` · <a href="#/settings" data-tip="${esc(Object.entries(store.gaps).map(([c, g]) => `${CFG.chains[c].name}: blocks ${g.from}-${g.to} not scanned`).join("; "))}">history gap</a>` : "");
}

(async function boot() {
  $("menu").innerHTML = icon("menu");
  $("menu").onclick = () => { const o = $("side").classList.toggle("open"); $("menu").setAttribute("aria-expanded", o); $("scrim").classList.toggle("on", o); };
  $("scrim").onclick = () => { $("side").classList.remove("open"); closeDrawer(); $("scrim").classList.remove("on"); };
  if (!settings.motion) document.body.classList.add("nomotion");
  on("settings", () => document.body.classList.toggle("nomotion", !settings.motion));
  try { await loadConfig(); } catch (e) { $("page").innerHTML = `<div class="banner t-error">${icon("warn")} config.json could not be loaded: ${esc(e.message)}</div>`; return; }
  $("repo").href = CFG.repo;
  window.addEventListener("hashchange", route);
  route();
  syncStatus();
  on("data", (added) => { syncStatus(); if (store.loaded && added?.length && store.events.length !== added.length) notifyNew(added); });
  on("error", (e) => syncStatus(e));
  setInterval(() => syncStatus(), 10000);
  loadModel().then(() => emit("model")).catch((e) => { console.warn("model", e); emit("model"); });
  try { await sync(); } catch (e) { syncStatus(e.message); }
  try { await readLive(); } catch (e) { syncStatus(e.message); }
  probeBackend();
  startPolling();
})();

// toast for genuinely new on-chain activity (not on first load)
function notifyNew(added) {
  const key = added.filter((e) => ["AssessmentTriggered", "RiskStateChanged", "Protected", "Reentered", "ModelGraded", "AlarmDiscounted"].includes(e.n));
  for (const e of key.slice(-3)) {
    const t = { AssessmentTriggered: ["Reactive asked the AI for an assessment", "ai"], RiskStateChanged: [e.args.to ? "Reactive decided to PROTECT" : "Reactive released protection", e.args.to ? "error" : "ok"],
      Protected: ["Vault protected (callback confirmed)", "ok"], Reentered: ["Vault re-entered (callback confirmed)", "ok"], ModelGraded: ["A model's call was graded", "ai"], AlarmDiscounted: ["Alarm discounted: model below floor", "pending"] }[e.n];
    toast(t[0], t[1], `${CFG.chains[e.ch].name} · block ${e.bn}`);
  }
}
