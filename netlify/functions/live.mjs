// GET /api/live — current NFL week scores (pre / in progress / final) plus receptions
// for games in progress or just finished. Read-only; shared CDN cache keeps ESPN calls low.
const SB = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const SUM = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=';
const ab = x => (x === 'WSH' ? 'WAS' : x);
const J = async u => { const r = await fetch(u, { headers: { 'user-agent': 'ffcc-live' } }); if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); };
const clean = n => String(n || '').replace(/[.'’]/g, '').replace(/\s+(jr|sr|ii|iii|iv|v)$/i, '').trim().toLowerCase();

export default async () => {
  try {
    const sb = await J(SB);
    const week = sb.week && sb.week.number;
    const g = {}, rec = {}, need = [];
    for (const e of sb.events || []) {
      const c = e.competitions && e.competitions[0]; if (!c) continue;
      const h = c.competitors.find(x => x.homeAway === 'home'), a = c.competitors.find(x => x.homeAway === 'away');
      if (!h || !a) continue;
      const st = c.status.type.state; // pre | in | post
      const key = ab(a.team.abbreviation) + '@' + ab(h.team.abbreviation);
      g[key] = { st, as: +a.score || 0, hs: +h.score || 0, d: c.status.type.shortDetail || '' };
      // receptions: games in progress, and finals from the last 12 hours (before the 3-hour data refresh catches up)
      if (st === 'in' || (st === 'post' && Date.now() - Date.parse(e.date) < 12 * 3600e3)) need.push([e.id, key]);
    }
    for (let i = 0; i < need.length; i += 4) {
      await Promise.all(need.slice(i, i + 4).map(async ([id, key]) => {
        try {
          const s = await J(SUM + id);
          for (const tm of (s.boxscore && s.boxscore.players) || []) for (const cat of tm.statistics || []) {
            if (cat.name !== 'receiving') continue;
            const ix = (cat.labels || []).indexOf('REC'); if (ix < 0) continue;
            for (const at of cat.athletes || []) rec[clean(at.athlete && at.athlete.displayName)] = +at.stats[ix] || 0;
          }
          g[key].rec = 1; // receptions known for this game
        } catch { /* box score not ready yet */ }
      }));
    }
    return new Response(JSON.stringify({ w: week, at: Date.now(), g, rec }), {
      headers: {
        'content-type': 'application/json',
        'cache-control': 'public, max-age=30',
        'netlify-cdn-cache-control': 'public, s-maxage=45, stale-while-revalidate=60',
      },
    });
  } catch (err) {
    return new Response(JSON.stringify({ err: 'live scores unavailable' }), { status: 502, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  }
};

export const config = { path: '/api/live' };
