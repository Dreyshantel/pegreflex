// Event Explorer: every decoded on-chain event, searchable and filterable.
import { store, on, CFG, chainName, EVENT_INFO, label } from "../core.js";
import { esc, icon, chip, hash, card, empty, skeleton } from "../ui.js";
import { describe } from "../narrate.js";
import { openEvent } from "./shared.js";

let f = { q: "", ch: "all", type: "all", contract: "all", tone: "all", hideNoise: true, asc: false, limit: 150 };
const NOISE = ["PriceObserved", "SignalObserved"];

function rows() {
  let L = store.events;
  if (f.hideNoise) L = L.filter((e) => !NOISE.includes(e.n));
  if (f.ch !== "all") L = L.filter((e) => e.ch === f.ch);
  if (f.type !== "all") L = L.filter((e) => e.n === f.type);
  if (f.contract !== "all") L = L.filter((e) => EVENT_INFO[e.n]?.contract === f.contract);
  if (f.tone !== "all") L = L.filter((e) => describe(e).tone === f.tone);
  if (f.q) {
    const q = f.q.toLowerCase();
    L = L.filter((e) => e.tx.toLowerCase().includes(q) || e.address.toLowerCase().includes(q) || e.n.toLowerCase().includes(q) || String(e.bn).includes(q) ||
      describe(e).title.toLowerCase().includes(q) || (e.args.reporter && (e.args.reporter.toLowerCase().includes(q) || label(e.args.reporter).toLowerCase().includes(q))));
  }
  return f.asc ? L : [...L].reverse();
}

export default {
  mount(el) {
    const draw = (keepFocus) => {
      if (!store.loaded) { el.innerHTML = card("Events", skeleton(8)); return; }
      const R = rows(), types = Object.keys(EVENT_INFO), contracts = [...new Set(Object.values(EVENT_INFO).map((i) => i.contract))];
      const opt = (id, v, list, all) => `<select id="${id}" aria-label="${all}"><option value="all">${all}</option>${list.map(([k, t]) => `<option value="${k}" ${v === k ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
      el.innerHTML = `<p class="lede">Every event emitted by PegReflex's contracts on the three chains since deployment, decoded in your browser. Search by transaction hash, address, block,
        event or model name. Click a row for decoded arguments, the event signature, related AI inference and execution, and receipt verification.</p>
      ${card(`${icon("events")} ${R.length} events`, `
        <div class="row" style="padding:12px 16px;border-bottom:1px solid var(--line)">
          <input type="search" id="q" placeholder="Search tx hash, address, block, model…" value="${esc(f.q)}" aria-label="search events">
          ${opt("fch", f.ch, Object.keys(CFG.chains).map((k) => [k, chainName(k)]), "all networks")}
          ${opt("ftype", f.type, types.map((t) => [t, t]), "all event types")}
          ${opt("fcon", f.contract, contracts.map((c) => [c, c]), "all contracts")}
          ${opt("ftone", f.tone, [["ok", "success / verified"], ["ai", "AI"], ["info", "origin"], ["pending", "pending / discounted"], ["error", "alarm / protect / fail"]], "any status")}
          <label class="row muted" style="font-size:12px"><input type="checkbox" id="noise" ${f.hideNoise ? "checked" : ""}> hide per-update bookkeeping</label>
        </div>
        ${R.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th><button id="sort" aria-label="sort by time">time ${f.asc ? "↑" : "↓"}</button></th><th>network</th><th>event</th><th>summary</th><th>contract</th><th>transaction</th><th>block</th></tr></thead><tbody>
          ${R.slice(0, f.limit).map((e) => { const d = describe(e);
            return `<tr class="click" data-ev="${esc(e.id)}" tabindex="0"><td class="mono">${esc(new Date(e.ts * 1000).toLocaleString([], { hour12: false }))}</td><td>${esc(chainName(e.ch))}</td>
              <td>${chip(e.n, d.tone)}</td><td>${esc(d.title)}<div class="muted" style="font-size:11.5px">${esc(d.sub)}</div></td><td>${esc(EVENT_INFO[e.n]?.contract || "")}</td>
              <td>${hash(e.ch, e.tx)}</td><td class="mono">${e.bn}</td></tr>`; }).join("")}</tbody></table></div>
          ${R.length > f.limit ? `<div class="card-b"><button class="btn" id="more">Show ${Math.min(150, R.length - f.limit)} more of ${R.length - f.limit} remaining</button></div>` : ""}`
        : empty("No events match", "Clear the search or widen the filters.")}`)}`;
      const q = el.querySelector("#q");
      q.oninput = () => { f.q = q.value; f.limit = 150; draw(true); };
      if (keepFocus) { const n = el.querySelector("#q"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }
      for (const [id, k] of [["fch", "ch"], ["ftype", "type"], ["fcon", "contract"], ["ftone", "tone"]]) el.querySelector("#" + id).onchange = (ev) => { f[k] = ev.target.value; f.limit = 150; draw(); };
      el.querySelector("#noise").onchange = (ev) => { f.hideNoise = ev.target.checked; draw(); };
      const s = el.querySelector("#sort"); if (s) s.onclick = () => { f.asc = !f.asc; draw(); };
      const m = el.querySelector("#more"); if (m) m.onclick = () => { f.limit += 150; draw(); };
      el.querySelectorAll("[data-ev]").forEach((r) => { const o = () => openEvent(store.events.find((e) => e.id === r.dataset.ev)); r.onclick = (ev) => { if (!ev.target.closest("a,button")) o(); }; r.onkeydown = (ev) => { if (ev.key === "Enter") o(); }; });
    };
    draw();
    const offs = [on("data", (a) => { if (a?.length && document.activeElement?.id !== "q") draw(); })];
    return () => offs.forEach((x) => x());
  },
};
