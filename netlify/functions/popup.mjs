// Pop-up messages for the dashboard.
//   Public:  GET  /api/popup            -> the active pop-up (or null)
//            POST /api/popup            -> {id, v, opt}  opt = option index, -1 = closed without answering, "view" = shown
//   Private: GET  /api/popups           -> all pop-ups with results       (header x-tracker-key)
//            POST /api/popups           -> {action: create|update|delete, ...}
// Responses are stored one per visitor per option, so totals count people, not repeat clicks.
import { getStore } from "@netlify/blobs";

const CFG = "popups/config";
const DEFAULT = [];
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const str = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n) : "");
const vid = v => (typeof v === "string" && /^[a-z0-9]{6,24}$/i.test(v) ? v : "");
const pid = v => (typeof v === "string" && /^[a-z0-9-]{3,40}$/i.test(v) ? v : "");

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function loadCfg(store) {
  const c = await store.get(CFG, { type: "json" });
  if (!Array.isArray(c)) return DEFAULT.map(x => ({ ...x }));
  // one-time: switch off the original Cowboys popup (its results stay in the tracker; it can be turned back on there)
  if (!(await store.get("popups/migr-cowboys-off"))) {
    const cb = c.find(x => x.id === "cowboys");
    if (cb && cb.active) { cb.active = false; await store.setJSON(CFG, c); }
    await store.set("popups/migr-cowboys-off", "1");
  }
  return c;
}
const publicView = p => p ? { id: p.id, text: p.text, options: p.options, freq: p.freq } : null;

async function results(store, p) {
  const [views, answers] = await Promise.all([store.list({ prefix: `popview/${p.id}/` }), store.list({ prefix: `popans/${p.id}/` })]);
  const viewers = new Set(views.blobs.map(b => b.key.split("/")[2].split("-")[0]));
  const per = p.options.map(() => new Set()); const closed = new Set(); let clicks = 0;
  for (const b of answers.blobs) {
    const [, , opt, rest] = b.key.split("/"); const v = (rest || "").split("-")[0]; clicks++;
    if (opt === "x") closed.add(v); else if (per[+opt]) per[+opt].add(v);
  }
  return { viewers: viewers.size, views: views.blobs.length, clicks, closed: closed.size, counts: per.map(s => s.size) };
}

export default async (req) => {
  const url = new URL(req.url); const store = getStore("tracker");
  const admin = url.pathname.endsWith("/popups");

  if (!admin) {
    if (req.method === "GET") { const cfg = await loadCfg(store); return json({ popup: publicView(cfg.find(p => p.active)) }); }
    if (req.method === "POST") {
      let b; try { const t = await req.text(); if (t.length > 2000) return json({}, 413); b = JSON.parse(t); } catch { return json({}, 400); }
      const id = pid(b.id), v = vid(b.v); if (!id || !v) return json({}, 400);
      const cfg = await loadCfg(store); const p = cfg.find(x => x.id === id); if (!p) return json({}, 404);
      const now = Date.now(), r = Math.random().toString(36).slice(2, 6);
      if (b.opt === "view") await store.set(`popview/${id}/${v}-${now}${r}`, "1");
      else { const o = b.opt === -1 ? "x" : Number.isInteger(b.opt) && b.opt >= 0 && b.opt < p.options.length ? String(b.opt) : null; if (o === null) return json({}, 400); await store.set(`popans/${id}/${o}/${v}-${now}${r}`, "1"); }
      return new Response(null, { status: 204 });
    }
    return json({}, 405);
  }

  // ---- private (tracker page) ----
  const pw = (typeof Netlify !== "undefined" && Netlify.env && Netlify.env.get("TRACKER_PASSWORD")) || process.env.TRACKER_PASSWORD;
  if (!pw) return json({ error: "Tracker password isn't set yet." }, 503);
  if (!safeEqual(req.headers.get("x-tracker-key") || "", pw)) { await new Promise(r => setTimeout(r, 600)); return json({ error: "Wrong password." }, 401); }
  let cfg = await loadCfg(store);

  if (req.method === "POST") {
    let b; try { b = JSON.parse(await req.text()); } catch { return json({ error: "Bad request" }, 400); }
    if (b.action === "create") {
      const text = str(b.text, 200); const options = (Array.isArray(b.options) ? b.options : []).map(o => str(o, 40)).filter(Boolean).slice(0, 4);
      if (!text || options.length < 1) return json({ error: "Add a message and at least one button." }, 400);
      const p = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), text, options, freq: b.freq === "once" ? "once" : "every", active: !!b.active, created: Date.now() };
      if (p.active) cfg.forEach(x => (x.active = false));
      cfg.unshift(p);
    } else if (b.action === "update") {
      const p = cfg.find(x => x.id === pid(b.id)); if (!p) return json({ error: "Not found" }, 404);
      if (typeof b.active === "boolean") { if (b.active) cfg.forEach(x => (x.active = false)); p.active = b.active; }
      if (b.freq === "once" || b.freq === "every") p.freq = b.freq;
    } else if (b.action === "delete") {
      const id = pid(b.id); cfg = cfg.filter(x => x.id !== id);
      const [v, a] = await Promise.all([store.list({ prefix: `popview/${id}/` }), store.list({ prefix: `popans/${id}/` })]);
      for (const k of [...v.blobs, ...a.blobs]) await store.delete(k.key);
    } else return json({ error: "Unknown action" }, 400);
    await store.setJSON(CFG, cfg);
  }
  const out = [];
  for (const p of cfg) out.push({ ...p, results: await results(store, p) });
  return json({ popups: out });
};

export const config = { path: ["/api/popup", "/api/popups"] };
