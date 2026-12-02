// Settings: refresh cadence, motion, RPC overrides, and how to run the live demo.
import { CFG, settings, saveSettings, chainName, health, backend, probeBackend, store } from "../core.js";
import { esc, icon, chip, card, kv, toast, confirmDialog } from "../ui.js";

const CMDS = `cd agent
python -m pegreflex.watch                                                        # follow every hop
python -m pegreflex.agent --model mlp   --heartbeat 30                           # the neural net
python -m pegreflex.agent --model naive --heartbeat 30 --key-env AGENT2_PRIVATE_KEY
python -m pegreflex.market --scenario demo                                       # ~4.5 min of market`;

export default {
  mount(el) {
    const draw = () => {
      el.innerHTML = `<p class="lede">Preferences are stored in this browser only. This app never holds keys, so it cannot send transactions; the live demo runs from the repository's scripts.</p>
      <div class="grid">
        <div class="g6">${card(`${icon("settings")} Display & refresh`, `<div class="card-b">${kv([
          ["Environment", `${chip("LIVE testnet data", "ok")} <span class="muted">no demo or sample data exists in this app</span>`],
          ["History source", store.snapshot ? `index snapshot up to blocks ${Object.entries(store.snapshot.toBlock).map(([c, b]) => `${esc(chainName(c))} ${b}`).join(" · ")} (raw eth_getLogs, refreshed by CI), then live from the chains` : "scanned live from the deployment blocks"],
          ["Unscanned ranges", Object.keys(store.gaps).length ? Object.entries(store.gaps).map(([c, g]) => chip(`${chainName(c)}: blocks ${g.from}–${g.to}`, "pending")).join(" ") + `<div class="muted" style="font-size:12px">skipped on this visit to keep loading fast; refresh the snapshot to include them</div>` : chip("none: complete history", "ok")],
          ["Refresh interval", `<select id="rf" aria-label="refresh interval">${[5000, 8000, 15000, 30000].map((v) => `<option value="${v}" ${settings.refreshMs === v ? "selected" : ""}>every ${v / 1000} s</option>`).join("")}</select>
            <div class="muted" style="font-size:12px;margin-top:4px">only new blocks are fetched; polling pauses while the tab is hidden</div>`],
          ["Motion", `<label class="row"><input type="checkbox" id="mo" ${settings.motion ? "checked" : ""}> animate live activity</label><div class="muted" style="font-size:12px">your system's reduce-motion setting is always respected</div>`],
        ])}</div>`)}</div>
        <div class="g6">${card(`${icon("link")} RPC endpoints`, `<div class="card-b">${Object.keys(CFG.chains).map((ch) => `
          <div style="margin-bottom:12px"><label class="muted" style="font-size:12px" for="rpc-${ch}">${esc(chainName(ch))} · chain ${CFG.chains[ch].chainId} ${health[ch] ? chip(health[ch].ok ? `${health[ch].ms} ms` : "error", health[ch].ok ? "ok" : "error") : ""}</label>
          <div class="row"><input type="url" id="rpc-${ch}" style="flex:1" value="${esc(settings.rpc[ch] || "")}" placeholder="${esc(CFG.chains[ch].rpc)}">
          <button class="btn sm" data-test="${ch}">Test connection</button></div></div>`).join("")}
          <div class="row"><button class="btn primary" id="save">Save RPC overrides</button><button class="btn" id="reset">Reset all settings</button></div></div>`)}</div>
        <div class="g12">${card(`${icon("bolt")} Local backend (optional)`, `<div class="card-b">
          <p class="muted" style="margin-top:0">The backend runs on your machine (<span class="mono">python agent/run_server.py</span>), holds the agents' testnet keys and starts demo runs.
          It binds to 127.0.0.1 only. The token is the <span class="mono">DEMO_TOKEN</span> from your .env (or the one the server prints) and is stored in this browser only.</p>
          ${kv([["Status", backend.state === "connected" ? chip(`connected · v${backend.info.version}`, "ok") : chip(backend.state === "unknown" ? "checking" : `not connected${backend.error ? ": " + backend.error : ""}`, "idle")],
            ["Backend URL", `<input type="url" id="bUrl" style="width:100%" value="${esc(settings.backend)}" placeholder="http://127.0.0.1:8787">`],
            ["Demo token", `<input type="text" id="bTok" style="width:100%" value="${esc(settings.token)}" placeholder="DEMO_TOKEN" autocomplete="off" spellcheck="false">`]])}
          <div class="row" style="margin-top:10px"><button class="btn primary" id="bSave">Save and connect</button></div></div>`)}</div>
        <div class="g12">${card(`${icon("play")} Run the live demo (from the repository)`, `<div class="card-b">
          <p class="muted" style="margin-top:0">The demo needs testnet keys, so it runs on your machine, never in this page. Start these in four terminals from a clone of the repo with a funded <span class="mono">.env</span>; this page shows every transaction they cause within a refresh.</p>
          <pre class="code">${esc(CMDS)}</pre><div class="row" style="margin-top:8px"><button class="btn sm" data-copy="${esc(CMDS)}">${icon("copy", "xs")} Copy commands</button>
          <a class="btn sm" href="${esc(CFG.repo)}#run-it" target="_blank" rel="noopener">${icon("ext", "xs")} Setup guide</a></div></div>`)}</div>
      </div>`;
      el.querySelector("#bSave").onclick = async () => {
        settings.backend = el.querySelector("#bUrl").value.trim(); settings.token = el.querySelector("#bTok").value.trim(); saveSettings();
        const b = await probeBackend(); toast(b.state === "connected" ? "Backend connected" : "Backend not reachable", b.state === "connected" ? "ok" : "error", b.state === "connected" ? `v${b.info.version}` : b.error || ""); draw();
      };
      el.querySelector("#rf").onchange = (e) => { settings.refreshMs = +e.target.value; saveSettings(); toast("Refresh interval saved", "ok", `every ${settings.refreshMs / 1000} s`); };
      el.querySelector("#mo").onchange = (e) => { settings.motion = e.target.checked; saveSettings(); toast(settings.motion ? "Motion on" : "Motion off", "ok"); };
      el.querySelector("#save").onclick = () => {
        for (const ch of Object.keys(CFG.chains)) { const v = el.querySelector("#rpc-" + ch).value.trim(); if (v) settings.rpc[ch] = v; else delete settings.rpc[ch]; }
        saveSettings(); toast("RPC overrides saved", "ok", "used from the next refresh");
      };
      el.querySelector("#reset").onclick = async () => {
        if (await confirmDialog("Reset all settings?", "RPC overrides, refresh interval and motion return to their defaults. On-chain data is not affected.", "Reset settings")) {
          localStorage.removeItem("pegreflex.settings.v1"); Object.assign(settings, { refreshMs: 8000, motion: true, rpc: {} }); saveSettings(); draw(); toast("Settings reset", "ok");
        }
      };
      el.querySelectorAll("[data-test]").forEach((b) => b.onclick = async () => {
        const ch = b.dataset.test, url = el.querySelector("#rpc-" + ch).value.trim() || CFG.chains[ch].rpc, t0 = performance.now();
        b.disabled = true;
        try {
          const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) });
          const id = parseInt((await r.json()).result, 16), ms = Math.round(performance.now() - t0);
          id === CFG.chains[ch].chainId ? toast(`${chainName(ch)} reachable`, "ok", `chain ${id} · ${ms} ms`) : toast("Wrong network", "error", `endpoint reports chain ${id}, expected ${CFG.chains[ch].chainId}`);
        } catch (e) { toast("Connection failed", "error", e.message); }
        b.disabled = false;
      });
    };
    draw();
  },
};
