// Password-protected stats for the private tracker page (public/tracker/).
// Set the password in Netlify: Site configuration → Environment variables → TRACKER_PASSWORD.
import { getStore } from "@netlify/blobs";

const TZ = "America/New_York";
const dayET = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
const hourET = (t) => +new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(t);
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-robots-tag": "noindex" } });

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

const inc = (o, k, n = 1) => { if (k) o[k] = (o[k] || 0) + n; };
const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n);

export default async (req) => {
  const pw = (typeof Netlify !== "undefined" && Netlify.env && Netlify.env.get("TRACKER_PASSWORD")) || process.env.TRACKER_PASSWORD;
  if (!pw) return json({ error: "Tracker password isn't set yet. Add TRACKER_PASSWORD in Netlify's environment variables, then redeploy." }, 503);
  if (!safeEqual(req.headers.get("x-tracker-key") || "", pw)) {
    await new Promise((r) => setTimeout(r, 600));
    return json({ error: "Wrong password." }, 401);
  }
  const url = new URL(req.url);
  const days = Math.max(1, Math.min(90, parseInt(url.searchParams.get("days") || "7", 10) || 7));
  const store = getStore("tracker");
  const now = Date.now();
  const etMidnight = (d) => { let g = Date.parse(d + "T05:00:00Z"); const h = hourET(g); return g - (h > 12 ? h - 24 : h) * 36e5; };
  const since = days === 1 ? now - 864e5 : etMidnight(dayET(now - (days - 1) * 864e5));
  const today = new Date(now).toISOString().slice(0, 10);

  // UTC day folders that can hold events in the range (+1 day of slack for the time zone)
  const utcDays = [];
  for (let d = since - 864e5; d <= now; d += 864e5) utcDays.push(new Date(d).toISOString().slice(0, 10));
  if (!utcDays.includes(today)) utcDays.push(today);

  const batches = [];
  await mapLimit([...new Set(utcDays)], 6, async (day) => {
    const { blobs } = await store.list({ prefix: `ev/${day}/` });
    if (!blobs.length) return;
    const datas = (await mapLimit(blobs, 40, (b) => store.get(b.key, { type: "json" }))).filter(Boolean);
    // Compact finished days into one blob so future loads stay fast.
    if (day < today && blobs.length > 1) {
      const merged = datas.flatMap((d) => (Array.isArray(d.batches) ? d.batches : [d]));
      await store.setJSON(`ev/${day}/0-merged`, { batches: merged });
      await mapLimit(blobs.filter((b) => b.key !== `ev/${day}/0-merged`), 20, (b) => store.delete(b.key));
    }
    for (const d of datas) for (const b of Array.isArray(d.batches) ? d.batches : [d]) batches.push(b);
  });

  const events = [];
  for (const b of batches) for (const e of b.ev || []) if (e.t >= since && e.t <= now + 6e4) events.push({ ...e, c: b.c, cn: b.cn, rg: b.rg, city: b.city });
  events.sort((a, b) => a.t - b.t);

  const visitors = new Set(), sessions = {}, daily = {}, tabs = {}, clicks = {}, devices = {}, countries = {}, regions = {}, refs = {}, hours = Array(24).fill(0), vDays = {};
  let pageviews = 0, nClicks = 0, tabViews = 0;
  for (let d = since; d <= now; d += 864e5) daily[dayET(d)] = { visitors: new Set(), sessions: new Set(), clicks: 0 };
  daily[dayET(now)] = daily[dayET(now)] || { visitors: new Set(), sessions: new Set(), clicks: 0 };

  for (const e of events) {
    visitors.add(e.v);
    const day = dayET(e.t);
    const D = daily[day] || (daily[day] = { visitors: new Set(), sessions: new Set(), clicks: 0 });
    D.visitors.add(e.v); D.sessions.add(e.s);
    (vDays[e.v] = vDays[e.v] || new Set()).add(day);
    const S = sessions[e.s] || (sessions[e.s] = { v: e.v, start: e.t, end: e.t, n: 0, d: e.d, c: e.c });
    S.end = Math.max(S.end, e.t); S.start = Math.min(S.start, e.t); S.n++;
    if (e.k === "pv") {
      pageviews++; hours[hourET(e.t)]++; inc(devices, e.d || "unknown"); inc(countries, e.cn || e.c || "Unknown");
      if (e.c === "US" && e.rg) inc(regions, e.rg);
      inc(refs, e.r || "Direct / bookmark");
    } else if (e.k === "view") { tabViews++; inc(tabs, e.tab); }
    else if (e.k === "click") { nClicks++; D.clicks++; inc(clicks, (e.tab ? e.tab + " › " : "") + e.x); }
  }
  const sess = Object.values(sessions);
  const durs = sess.map((s) => s.end - s.start).filter((d) => d > 0);
  const avgDur = durs.length ? durs.reduce((a, b) => a + b, 0) / durs.length : 0;
  const returning = Object.values(vDays).filter((s) => s.size > 1).length;

  return json({
    range: { days, since, now },
    totals: { visitors: visitors.size, sessions: sess.length, pageviews, tabViews, clicks: nClicks, avgSessionSec: Math.round(avgDur / 1000), returning },
    daily: Object.entries(daily).sort().map(([d, o]) => ({ day: d, visitors: o.visitors.size, sessions: o.sessions.size, clicks: o.clicks })),
    hours,
    tabs: top(tabs, 20), clicks: top(clicks, 25), devices: top(devices, 5), countries: top(countries, 12), regions: top(regions, 12), referrers: top(refs, 12),
    recent: events.slice(-150).reverse().map((e) => ({ t: e.t, k: e.k, x: e.x, tab: e.tab, d: e.d, where: [e.city, e.rg, e.c].filter(Boolean).join(", "), v: e.v.slice(0, 5) })),
  });
};

export const config = { path: "/api/stats" };
