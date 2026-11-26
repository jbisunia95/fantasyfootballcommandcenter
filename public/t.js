// Private visit + click tracker. Sends anonymous events to /api/t (see netlify/functions/track.mjs).
// Never records typed text. Turn it off for your own device from the tracker page.
(() => {
  try {
    if (navigator.webdriver || /bot|crawl|spider|preview|headless/i.test(navigator.userAgent)) return;
    if (localStorage.getItem("ffcc_notrack") === "1") return;
    const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    let v = localStorage.getItem("ffcc_vid"); if (!v) { v = rid(); localStorage.setItem("ffcc_vid", v); }
    const last = +sessionStorage.getItem("ffcc_slast") || 0;
    let s = sessionStorage.getItem("ffcc_sid");
    if (!s || Date.now() - last > 30 * 60e3) { s = rid(); sessionStorage.setItem("ffcc_sid", s); }
    const dev = () => (innerWidth < 700 ? "phone" : innerWidth < 1100 ? "tablet" : "desktop");
    const curTab = () => { const el = document.querySelector(".view.on"); return el ? el.id.replace(/^v-/, "") : ""; };
    const q = [];
    const push = (k, x, extra) => { q.push(Object.assign({ t: Date.now(), v, s, k, x: x || "", tab: curTab(), d: dev() }, extra || {})); sessionStorage.setItem("ffcc_slast", Date.now()); if (q.length >= 40) flush(); };
    const flush = () => {
      if (!q.length) return;
      const body = JSON.stringify({ ev: q.splice(0, q.length) });
      try { if (navigator.sendBeacon && navigator.sendBeacon("/api/t", new Blob([body], { type: "application/json" }))) return; } catch (e) {}
      fetch("/api/t", { method: "POST", body, headers: { "content-type": "application/json" }, keepalive: true }).catch(() => {});
    };

    // page view
    let ref = "";
    try { if (document.referrer) { const u = new URL(document.referrer); if (u.host !== location.host) ref = u.host.replace(/^www\./, ""); } } catch (e) {}
    const start = () => {
      push("pv", document.title.slice(0, 60), { r: ref });
      let lastTab = curTab(); if (lastTab) push("view", "", { tab: lastTab });
      // tab switches
      new MutationObserver(() => { const t = curTab(); if (t && t !== lastTab) { lastTab = t; push("view", "", { tab: t }); } })
        .observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"] });
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();

    // clicks (labels only, never typed text)
    const clean = (t) => (t || "").replace(/\s+/g, " ").trim().slice(0, 60);
    document.addEventListener("click", (e) => {
      const el = e.target.closest("button,a,summary,th[data-s],[data-pid],label,input[type=checkbox]");
      if (!el || el.closest("input[type=text],input[type=search],textarea")) return;
      if (el.matches("#tabs button")) return; // tab changes are logged as views
      let x;
      if (el.dataset && el.dataset.track) x = el.dataset.track;
      else if (el.matches("[data-pid]") && !el.matches("button,a")) { const n = el.querySelector(".nm b, b, .nm"); x = "Player: " + clean(n ? n.textContent : el.textContent).slice(0, 40); }
      else if (el.matches("th[data-s]")) x = "Sorted by " + clean(el.textContent).replace(/[↑↓]/g, "").trim();
      else if (el.matches("input[type=checkbox]")) { const l = el.closest("label"); x = clean(l ? l.textContent : el.id) + (el.checked ? " (on)" : " (off)"); }
      else if (el.matches("label")) return; // the checkbox inside reports it
      else x = clean(el.getAttribute("aria-label") || el.textContent || el.title || el.id);
      if (x) push("click", x);
    }, true);
    document.addEventListener("change", (e) => {
      const el = e.target;
      if (el.tagName === "SELECT" && el.id !== "tabsel") push("click", "Picked: " + clean(el.options[el.selectedIndex] ? el.options[el.selectedIndex].text : el.value));
    }, true);

    setInterval(flush, 10000);
    let gone = false;
    const bye = () => { if (!gone) { gone = true; push("end", ""); } flush(); };
    addEventListener("pagehide", bye);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") bye(); else gone = false; });
  } catch (e) {}
})();
