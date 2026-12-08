(function () {
  const nav = document.getElementById("nav");
  const menuBtn = document.getElementById("menuBtn");
  const themeBtn = document.getElementById("themeBtn");
  if (menuBtn && nav) menuBtn.addEventListener("click", () => nav.classList.toggle("open"));
  function applyTheme(next) {
    document.documentElement.setAttribute("data-theme", next);
    if (themeBtn) themeBtn.textContent = next === "light" ? "Dark" : "Light";
    try {
      localStorage.setItem("scan-theme", next);
    } catch (e) {}
  }
  const saved = (function () {
    try {
      return localStorage.getItem("scan-theme");
    } catch (e) {
      return null;
    }
  })();
  applyTheme(saved === "light" ? "light" : "dark");
  if (themeBtn) themeBtn.addEventListener("click", () => applyTheme(document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light"));

  const panels = {
    open: document.getElementById("panel-open"),
    closed: document.getElementById("panel-closed"),
    passed: document.getElementById("panel-passed"),
  };
  document.querySelectorAll(".journal-tabs .tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".journal-tabs .tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const tab = btn.getAttribute("data-tab");
      Object.keys(panels).forEach((k) => {
        if (panels[k]) panels[k].hidden = k !== tab;
      });
    });
  });

  function fmtUsd(n) {
    if (n == null || !Number.isFinite(Number(n))) return "—";
    const v = Number(n);
    const sign = v < 0 ? "-" : "";
    return sign + "$" + Math.abs(v).toFixed(2);
  }

  function fmtPct(n) {
    if (n == null || !Number.isFinite(Number(n))) return "—";
    return (Number(n) * 100).toFixed(1) + "%";
  }

  function sideIco(side) {
    return side === "short" ? "🔻" : side === "long" ? "🔺" : "➖";
  }

  function rowHtml(t) {
    const title = `${sideIco(t.side)} <b>${t.ticker}</b> <span class="muted">${t.market}</span>`;
    if (t.status === "passed") {
      return `<div class="jr"><div class="jr-head">${title}</div><div class="jr-meta">${t.thesis || "—"}</div></div>`;
    }
    const pnl = t.status === "closed" ? fmtUsd(t.pnl_usd) : "";
    const r = t.r_multiple != null ? ` · ${Number(t.r_multiple).toFixed(2)}R` : "";
    return `<div class="jr"><div class="jr-head">${title}</div>
      <div class="jr-meta">E ${t.entry ?? "—"} · S ${t.stop ?? "—"} · T ${t.target ?? "—"} · ${t.size ?? "—"} @ ${fmtUsd(t.notional)}</div>
      <div class="jr-meta">${t.status === "closed" ? `Exit ${t.exit_px} · ${pnl}${r}` : t.thesis || ""}</div></div>`;
  }

  function drawSpark(values) {
    const c = document.getElementById("spark");
    if (!c || !values.length) return;
    const ctx = c.getContext("2d");
    const w = c.width;
    const h = c.height;
    ctx.clearRect(0, 0, w, h);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue("--pass").trim() || "#3dd68c";
    ctx.beginPath();
    values.forEach((v, i) => {
      const x = (i / Math.max(1, values.length - 1)) * (w - 4) + 2;
      const y = h - 2 - ((v - min) / span) * (h - 4);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  async function load() {
    const msg = document.getElementById("loadMsg");
    if (msg) msg.textContent = "Loading…";
    try {
      const res = await fetch("/api/journal");
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      const trades = data.trades || [];
      const stats = data.stats || {};
      document.getElementById("winRate").textContent = fmtPct(stats.winRate);
      document.getElementById("totalPnl").textContent = fmtUsd(stats.totalPnl);
      document.getElementById("avgR").textContent = stats.avgR != null ? Number(stats.avgR).toFixed(2) + "R" : "—";
      drawSpark(stats.equity || []);
      panels.open.innerHTML = trades.filter((t) => t.status === "open").map(rowHtml).join("") || '<p class="muted">No open trades</p>';
      panels.closed.innerHTML = trades.filter((t) => t.status === "closed").map(rowHtml).join("") || '<p class="muted">No closed trades</p>';
      panels.passed.innerHTML = trades.filter((t) => t.status === "passed").map(rowHtml).join("") || '<p class="muted">No passes logged</p>';
      if (msg) msg.textContent = trades.length + " rows";
    } catch (e) {
      if (msg) msg.textContent = String(e && e.message ? e.message : e);
    }
  }

  const syncBtn = document.getElementById("syncBtn");
  if (syncBtn) {
    syncBtn.addEventListener("click", async () => {
      syncBtn.disabled = true;
      try {
        await fetch("/api/journal/sync");
        await load();
      } finally {
        syncBtn.disabled = false;
      }
    });
  }

  load();
})();