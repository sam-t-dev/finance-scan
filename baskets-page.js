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

  let activeLegs = [];

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function coinIco(market, ticker) {
    if (market === "crypto") {
      if (ticker === "BTC") return "₿";
      if (ticker === "ETH") return "Ξ";
      if (ticker === "SOL") return "◎";
    }
    return "🏷";
  }

  function fmtPx(v) {
    if (v == null || !Number.isFinite(Number(v))) return "—";
    const n = Number(v);
    return n >= 1000 ? n.toFixed(2) : n >= 1 ? n.toFixed(2) : n.toFixed(4);
  }

  function legRowHtml(leg) {
    const sideIco = leg.side === "short" ? "🔻" : "🔺";
    const w = Number(leg.weight) || 0;
    return (
      "<div class='leg-row'>" +
      "<div class='leg-head'><span class='leg-ico'>" +
      coinIco(leg.market, leg.ticker) +
      "</span><b>" +
      esc(leg.ticker) +
      "</b> " +
      sideIco +
      " <span class='muted'>" +
      esc(leg.market) +
      "</span></div>" +
      "<div class='leg-bar'><span style='width:" +
      Math.min(100, w) +
      "%'></span></div>" +
      "<div class='leg-meta'><span>" +
      w.toFixed(1) +
      "%</span><span>$" +
      esc(fmtPx(leg.markPx)) +
      "</span></div>" +
      "<div class='leg-rationale muted'>" +
      esc(leg.rationale || "") +
      "</div></div>"
    );
  }

  function paintDraft(basket) {
    const card = document.getElementById("draftCard");
    if (!card || !basket) return;
    card.hidden = false;
    activeLegs = basket.legs || [];
    paintPlan();
    card.innerHTML =
      "<div class='wide-head'><span class='htitle'>✨ " +
      esc(basket.name) +
      "</span></div>" +
      "<p class='muted'>" +
      esc(basket.thesis || "") +
      "</p>" +
      (basket.legs || []).map(legRowHtml).join("") +
      "<div class='baskets-actions'><button type='button' class='primary' id='confirmSave'>💾 Save</button><button type='button' class='ghost' id='archiveDraft'>🗄 Archive</button></div>";
    const saveBtn = document.getElementById("confirmSave");
    if (saveBtn) {
      saveBtn.addEventListener("click", async () => {
        if (!basket.id) return;
        const legs = (basket.legs || []).map((leg) => ({
          ...leg,
          entryPx: leg.entryPx != null ? leg.entryPx : leg.markPx,
        }));
        await fetch("/api/baskets/" + basket.id, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: basket.name, legs, status: "draft" }),
        });
        await loadSaved();
      });
    }
    const arch = document.getElementById("archiveDraft");
    if (arch) {
      arch.addEventListener("click", async () => {
        if (!basket.id) return;
        await fetch("/api/baskets/" + basket.id, { method: "DELETE" });
        card.hidden = true;
        activeLegs = [];
        await loadSaved();
      });
    }
  }

  function paintPlan() {
    const out = document.getElementById("planOut");
    const avEl = document.getElementById("accountVal");
    if (!out || !avEl) return;
    const av = Number(avEl.value);
    if (!Number.isFinite(av) || av <= 0 || !activeLegs.length) {
      out.textContent = "Enter account size to preview notionals.";
      return;
    }
    const buyingPower = av * 5;
    const rows = activeLegs.slice(0, 10);
    let sumW = rows.reduce((s, l) => s + (Number(l.weight) || 0), 0) || 100;
    out.innerHTML = rows
      .map((leg) => {
        const w = (Number(leg.weight) / sumW) * 100;
        const notional = (w / 100) * buyingPower;
        return "<div class='plan-line'>🎯 <b>" + esc(leg.ticker) + "</b> · " + w.toFixed(1) + "% · ~$" + notional.toFixed(0) + "</div>";
      })
      .join("");
  }

  const avInput = document.getElementById("accountVal");
  if (avInput) avInput.addEventListener("input", paintPlan);

  async function loadSaved() {
    const el = document.getElementById("savedList");
    if (!el) return;
    try {
      const res = await fetch("/api/baskets");
      const data = await res.json();
      const rows = data.baskets || [];
      if (!rows.length) {
        el.innerHTML = "<p class='muted'>No baskets yet.</p>";
        return;
      }
      el.innerHTML = rows
        .map((b) => {
          const ret = b.returnPct != null ? (Number(b.returnPct) * 100).toFixed(2) + "%" : "—";
          return (
            "<details class='basket-saved'><summary>🧺 " +
            esc(b.name) +
            " <span class='muted'>(" +
            ret +
            ")</span></summary><p class='muted'>" +
            esc(b.thesis || "") +
            "</p></details>"
          );
        })
        .join("");
    } catch (e) {
      el.innerHTML = "<p class='muted'>Could not load baskets.</p>";
    }
  }

  const genBtn = document.getElementById("generateBtn");
  if (genBtn) {
    genBtn.addEventListener("click", async () => {
      const msg = document.getElementById("genMsg");
      const prompt = document.getElementById("prompt");
      genBtn.disabled = true;
      if (msg) msg.textContent = "Generating…";
      try {
        const res = await fetch("/api/baskets/generate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ prompt: prompt && prompt.value }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || data.error || "HTTP " + res.status);
        if (msg) msg.textContent = "Generated.";
        paintDraft(data.basket);
        await loadSaved();
      } catch (e) {
        if (msg) msg.textContent = String(e && e.message ? e.message : e);
      } finally {
        genBtn.disabled = false;
      }
    });
  }

  loadSaved();
})();