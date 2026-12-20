// GET /api/live — this week's NFL scores (pre / in progress / final), quarter-by-quarter scoring,
// and player box scores (passing, rushing, receiving) for games in progress or already final.
// Read-only; a shared CDN cache keeps ESPN calls low. Stats are the official NFL numbers as ESPN publishes them.
const SB = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const SUM = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=';
const ab = x => (x === 'WSH' ? 'WAS' : x);
const J = async u => { const r = await fetch(u, { headers: { 'user-agent': 'ffcc-live' } }); if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); };
const clean = n => String(n || '').replace(/[.'’]/g, '').replace(/\s+(jr|sr|ii|iii|iv|v)$/i, '').trim().toLowerCase();
const num = v => { const n = parseFloat(String(v).replace(/,/g, '')); return isNaN(n) ? 0 : n; };

export default async () => {
  try {
    const sb = await J(SB);
    // playoffs continue the site's week count past 18 (Wild Card = 19 … Super Bowl = 23), matching the betting data
    const pw = sb.week && sb.week.number;
    const week = sb.season && sb.season.type === 3 ? 18 + pw : pw;
    const g = {}, rec = {}, ps = {}, need = [];
    for (const e of sb.events || []) {
      const c = e.competitions && e.competitions[0]; if (!c) continue;
      const h = c.competitors.find(x => x.homeAway === 'home'), a = c.competitors.find(x => x.homeAway === 'away');
      if (!h || !a) continue;
      const st = c.status.type.state; // pre | in | post
      const key = ab(a.team.abbreviation) + '@' + ab(h.team.abbreviation);
      const lq = [a, h].map(t => (t.linescores || []).map(q => num(q.value)));
      g[key] = { st, as: +a.score || 0, hs: +h.score || 0, d: c.status.type.shortDetail || '', per: c.status.period || 0, lq };
      if (st === 'in' || st === 'post') need.push([e.id, key, ab(a.team.abbreviation), ab(h.team.abbreviation)]);
    }
    for (let i = 0; i < need.length; i += 4) {
      await Promise.all(need.slice(i, i + 4).map(async ([id, key]) => {
        try {
          const s = await J(SUM + id);
          for (const tm of (s.boxscore && s.boxscore.players) || []) {
            const team = ab(tm.team && tm.team.abbreviation);
            for (const cat of tm.statistics || []) {
              const L = cat.labels || [], ix = k => L.indexOf(k);
              for (const at of cat.athletes || []) {
                const n = clean(at.athlete && at.athlete.displayName); if (!n) continue;
                const v = at.stats || [], o = ps[n] = ps[n] || { tm: team, g: key };
                if (cat.name === 'passing') { const ca = String(v[ix('C/ATT')] || '0/0').split('/'); o.pc = num(ca[0]); o.pa = num(ca[1]); o.py = num(v[ix('YDS')]); o.pt = num(v[ix('TD')]); o.pi = num(v[ix('INT')]); }
                else if (cat.name === 'rushing') { o.ra = num(v[ix('CAR')]); o.ry = num(v[ix('YDS')]); o.rt = num(v[ix('TD')]); }
                else if (cat.name === 'receiving') { o.rc = num(v[ix('REC')]); o.cy = num(v[ix('YDS')]); o.ct = num(v[ix('TD')]); rec[n] = o.rc; }
              }
            }
          }
          // first touchdown of the game, for First TD Scorer bets
          const ftd = (s.scoringPlays || []).find(p => /touchdown/i.test((p.type && p.type.text) || '') || /\bTD\b|touchdown/i.test(p.scoringType && p.scoringType.displayName || ''));
          if (ftd) g[key].ftd = { txt: ftd.text || '', tm: ab(ftd.team && ftd.team.abbreviation) };
          g[key].rec = 1; g[key].box = 1; // box score known for this game
        } catch { /* box score not ready yet */ }
      }));
    }
    return new Response(JSON.stringify({ w: week, at: Date.now(), g, rec, ps }), {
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
