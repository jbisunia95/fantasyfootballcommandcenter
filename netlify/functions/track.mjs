// Receives batches of visit/click events from public/t.js and saves them to Netlify Blobs.
// No IP addresses or typed text are stored.
import { getStore } from "@netlify/blobs";

const KINDS = new Set(["pv", "view", "click", "end"]);
const DEV = new Set(["phone", "tablet", "desktop"]);
const str = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n) : "");
const id = (v) => (typeof v === "string" && /^[a-z0-9]{6,24}$/i.test(v) ? v : "");

export default async (req, context) => {
  if (req.method !== "POST") return new Response("", { status: 405 });
  const ua = req.headers.get("user-agent") || "";
  if (/bot|crawl|spider|slurp|preview|headless/i.test(ua)) return new Response(null, { status: 204 });
  let body;
  try {
    const txt = await req.text();
    if (txt.length > 30000) return new Response("", { status: 413 });
    body = JSON.parse(txt);
  } catch { return new Response("", { status: 400 }); }

  const now = Date.now();
  const ev = (Array.isArray(body && body.ev) ? body.ev : []).slice(0, 80).map((e) => {
    if (!e || !KINDS.has(e.k)) return null;
    const v = id(e.v), s = id(e.s);
    if (!v || !s) return null;
    let t = Number(e.t);
    if (!Number.isFinite(t) || Math.abs(t - now) > 864e5) t = now;
    return { t, v, s, k: e.k, x: str(e.x, 90), tab: str(e.tab, 20), d: DEV.has(e.d) ? e.d : "", r: str(e.r, 80) };
  }).filter(Boolean);
  if (!ev.length) return new Response(null, { status: 204 });

  const g = (context && context.geo) || {};
  const day = new Date(now).toISOString().slice(0, 10);
  const key = `ev/${day}/${now}-${Math.random().toString(36).slice(2, 8)}`;
  await getStore("tracker").setJSON(key, {
    c: (g.country && g.country.code) || "",
    cn: (g.country && g.country.name) || "",
    rg: (g.subdivision && g.subdivision.code) || "",
    city: g.city || "",
    ev,
  });
  return new Response(null, { status: 204 });
};

export const config = { path: "/api/t" };
