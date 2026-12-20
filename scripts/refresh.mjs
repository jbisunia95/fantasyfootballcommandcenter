// Rebuilds public/data.js (players, stats, projections, injuries) and
// public/bet_data.js (DraftKings lines, props and futures) from public APIs.
// Run with Node 18+:  node scripts/refresh.mjs
// Sources: Sleeper public API (stats/projections/rosters) and ESPN's public
// odds feed (DraftKings = provider 100). Read-only — nothing is ever bet or posted.
import { writeFile, readFile } from 'node:fs/promises';

const OUT = new URL('../public/', import.meta.url);
const P = ['QB', 'RB', 'WR', 'TE'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function J(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url.replace(/^http:/, 'https:'), { headers: { 'user-agent': 'Mozilla/5.0 (fantasy-dashboard refresh)' } });
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return await r.json();
    } catch (e) {
      if (i === tries - 1) throw e;
      await sleep(800 * (i + 1));
    }
  }
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}
const pulledNow = () => new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) + ' ET';
const clean = s => String(s || '').replace(/[`|;]/g, '').trim();

// ---------------- players (Sleeper) ----------------
export async function buildPlayerData() {
  const q = P.map(p => 'position[]=' + p).join('&');
  const st = await J('https://api.sleeper.app/v1/state/nfl');
  if (st.season_type !== 'regular') { console.log('Not regular season — skipping player data'); return null; }
  const S = st.season, CW = Math.min(18, +st.week);
  const pl = {}, dvp = {}, partial = new Set();
  const TK = ['pass_yd', 'pass_td', 'pass_int', 'rush_att', 'rush_yd', 'rush_td', 'rec_tgt', 'rec', 'rec_yd', 'rec_td'];
  const weeks = Array.from({ length: CW }, (_, i) => i + 1);
  const statWeeks = await pool(weeks, 4, w => J(`https://api.sleeper.com/stats/nfl/${S}/${w}?season_type=regular&${q}`));
  statWeeks.forEach((d, idx) => {
    const w = idx + 1;
    for (const e of d) {
      const s = e.stats || {}; if (!s.gp && !s.pts_ppr) continue;
      const id = e.player_id, p = e.player || {};
      if (!pl[id]) pl[id] = { w: {}, t: {} };
      const o = pl[id]; const ppr = +(+(s.pts_ppr || 0)).toFixed(1);
      o.w[w] = [ppr, s.rec || 0, (s.rec_tgt || 0) + (s.rush_att || 0), s.tm_off_snp ? Math.round(100 * (s.off_snp || 0) / s.tm_off_snp) : 0, e.opponent || '', s.rec_tgt || 0, s.rush_att || 0, 0, s.rec_rz_tgt || 0, s.rush_rz_att || 0];
      for (const k of TK) o.t[k] = (o.t[k] || 0) + (s[k] || 0);
      if (w === CW && e.team) partial.add(e.team);
      const key = (e.opponent || '') + '_' + p.position; dvp[key] = dvp[key] || {}; dvp[key][w] = (dvp[key][w] || 0) + ppr;
    }
  });
  // estimated routes run: snaps x team dropback rate x position factor (calibrated to typical league TPRR)
  const RF = { WR: 1.116, TE: 0.92, RB: 0.744 }, tw = {}, rts = {};
  statWeeks.forEach((d, idx) => { for (const e of d) { const s = e.stats || {}; if (!e.team) continue; const t = tw[e.team + '_' + (idx + 1)] = tw[e.team + '_' + (idx + 1)] || { db: 0, snp: 0 };
    if ((e.player || {}).position === 'QB') t.db += (s.pass_att || 0) + (s.pass_sack || 0); if (s.tm_off_snp) t.snp = Math.max(t.snp, s.tm_off_snp); } });
  statWeeks.forEach((d, idx) => { for (const e of d) { const s = e.stats || {}, p = e.player || {}; if (!s.off_snp || !RF[p.position]) continue;
    const t = tw[e.team + '_' + (idx + 1)]; if (!t || !t.snp) continue; const k = clean((p.first_name || '') + ' ' + (p.last_name || '')) + '|' + p.position;
    const o = rts[k] = rts[k] || [0, 0]; const rw = s.off_snp * Math.min(0.85, t.db / t.snp) * RF[p.position]; o[0] += s.off_snp; o[1] += rw;
    const pw = pl[e.player_id] && pl[e.player_id].w[idx + 1]; if (pw) pw[7] = Math.round(rw); } });
  // weekly team pass/run mix (dropbacks, rush attempts) for play-calling shift detection
  const TRm = {};
  statWeeks.forEach((d, idx) => { for (const e of d) { const s = e.stats || {}; if (!e.team || !(s.gp || s.off_snp)) continue; const t = TRm[e.team] = TRm[e.team] || []; const x = t[idx] = t[idx] || [0, 0];
    if ((e.player || {}).position === 'QB') x[0] += (s.pass_att || 0) + (s.pass_sack || 0); x[1] += s.rush_att || 0; } });
  const TEAMRATE = Object.entries(TRm).sort().map(([k, v]) => k + ':' + weeks.map((w, i) => v[i] && (v[i][0] + v[i][1]) > 0 ? v[i].join(',') : '').join(';')).join(' ');
  const ROUTES = Object.entries(rts).filter(([, v]) => v[1] >= 20).map(([k, v]) => k + ':' + v[0] + ',' + Math.round(v[1])).join(';');
  // remaining NFL schedule (ESPN), for playoff strength of schedule
  let SCHED = '';
  try {
    const ab = x => (x === 'WSH' ? 'WAS' : x);
    const parts = await pool(Array.from({ length: Math.max(0, 19 - CW) }, (_, i) => CW + i), 4, async w => {
      const sb = await J(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?seasontype=2&week=${w}&dates=${S}`);
      return w + ':' + (sb.events || []).map(e => { const c = e.competitions[0]; const h = c.competitors.find(x => x.homeAway === 'home'), a = c.competitors.find(x => x.homeAway === 'away'); return ab(a.team.abbreviation) + '@' + ab(h.team.abbreviation); }).join(',');
    });
    SCHED = parts.join(' ');
  } catch (e) { console.error('Schedule fetch failed (playoff schedule keeps the fallback):', e.message); }
  // kickoff weather for this week and next (outdoor games only; ESPN + Open-Meteo)
  let WX = null;
  try {
    const full = await buildWeather([CW, CW + 1].filter(w => w <= 18), S, J);
    WX = { pulled: pulledNow() };
    for (const [w, W] of Object.entries(full)) { WX[w] = {}; for (const [t, r] of Object.entries(W)) if (r.h === t) { const o = { ...r }; delete o.h; delete o.v; WX[w][t] = o; } }
  } catch (e) { console.error('Weather fetch failed:', e.message); }
  const proj = {};
  for (const w of [CW, CW + 1]) {
    if (w > 18) continue;
    const d = await J(`https://api.sleeper.com/projections/nfl/${S}/${w}?season_type=regular&${q}`);
    for (const e of d) { const s = e.stats || {}; (proj[e.player_id] = proj[e.player_id] || {})[w] = [+(+(s.pts_ppr || 0)).toFixed(1), e.opponent || '']; }
  }
  const all = await J('https://api.sleeper.app/v1/players/nfl');
  const cutoff = Date.now() - 300 * 864e5;
  const out = [];
  for (const [id, p] of Object.entries(all)) {
    if (!P.includes(p.position) || !p.team || !p.active) continue;
    const o = pl[id]; if (!o && !((p.news_updated || 0) > cutoff)) continue;
    out.push({ id, n: clean((p.first_name || '') + ' ' + (p.last_name || '')), pos: p.position, tm: p.team, inj: p.injury_status || '', w: o ? o.w : {}, t: o ? o.t : {}, tot: o ? Object.values(o.w).reduce((a, b) => a + b[0], 0) : 0 });
  }
  out.sort((a, b) => P.indexOf(a.pos) - P.indexOf(b.pos) || b.tot - a.tot);
  const OUTS = ['Out', 'IR', 'Doubtful', 'PUP', 'Sus', 'Suspended', 'NA'];
  const DP = ['LCB', 'RCB', 'NB', 'FS', 'SS', 'LDE', 'RDE', 'LOLB', 'ROLB', 'LDT', 'RDT', 'NT', 'MLB', 'LILB', 'RILB'];
  const dinj = {};
  for (const p of Object.values(all)) {
    if (!p.team || p.depth_chart_order !== 1 || !DP.includes(p.depth_chart_position)) continue;
    const s2 = p.injury_status || (p.status === 'Injured Reserve' ? 'IR' : null);
    if (!s2 || !OUTS.includes(s2)) continue;
    (dinj[p.team] = dinj[p.team] || []).push([((p.first_name || '') + ' ' + (p.last_name || '')).trim(), p.depth_chart_position, s2]);
  }
  // RB depth charts (handcuffs) and ages (draft prep)
  const depm = {};
  for (const p of Object.values(all)) if (p.team && p.active && p.position === 'RB' && p.depth_chart_position === 'RB' && p.depth_chart_order) (depm[p.team] = depm[p.team] || []).push([p.depth_chart_order, clean((p.first_name || '') + ' ' + (p.last_name || '')).replace(/[:,]/g, '')]);
  const DEPTH = Object.entries(depm).sort().map(([t, l]) => t + ':' + l.sort((a, b) => a[0] - b[0]).slice(0, 3).map(x => x[1]).join(';')).join(' ');
  const ageBy = {};
  for (const o of out) { const p = all[o.id]; if (p && p.age && Object.keys(o.w).length >= 3) (ageBy[p.age] = ageBy[p.age] || []).push(o.n.replace(/[:,]/g, '')); }
  // seasons in the league (taxi squad eligibility): only players in years 1-2
  const expBy = {};
  for (const o of out) { const p = all[o.id]; if (p && p.years_exp != null && p.years_exp <= 1) (expBy[p.years_exp] = expBy[p.years_exp] || []).push(o.n.replace(/[:,;]/g, '')); }
  const EXP = Object.entries(expBy).map(([a, l]) => a + ':' + l.join(',')).join(';');
  const AGES = Object.entries(ageBy).sort((a, b) => a[0] - b[0]).map(([a, l]) => a + ':' + l.join(',')).join(';');
  // final scores this season (auto-settles tracked bets)
  let FINALS = '';
  try {
    const ab = x => (x === 'WSH' ? 'WAS' : x);
    const fw = await pool(weeks, 4, async w => {
      const sb = await J(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?seasontype=2&week=${w}&dates=${S}`);
      const g = (sb.events || []).filter(e => e.competitions[0].status.type.completed).map(e => { const c = e.competitions[0]; const h = c.competitors.find(x => x.homeAway === 'home'), a = c.competitors.find(x => x.homeAway === 'away'); return ab(a.team.abbreviation) + '@' + ab(h.team.abbreviation) + '=' + a.score + '-' + h.score; });
      return g.length ? w + ':' + g.join(',') : '';
    });
    FINALS = fw.filter(Boolean).join(' ');
  } catch (e) { console.error('Final scores fetch failed:', e.message); }
  const rows = out.map(o => {
    const wk = []; for (let w = 1; w <= CW; w++) { const x = o.w[w]; wk.push(x ? x.join(',') : ''); }
    const t = o.t, pr = proj[o.id] || {}; const a = pr[CW] || ['', ''], b = pr[CW + 1] || ['', ''];
    return [o.n, o.pos, o.tm, o.inj, a[0], a[1], b[0], b[1], TK.map(k => Math.round(t[k] || 0)).join(','), wk.join(';'), o.id].join('|');
  });
  const teams = {};
  for (const [k, v] of Object.entries(dvp)) {
    const [tm, pos] = k.split('_'); if (!tm || !P.includes(pos)) continue;
    const vals = Object.values(v); (teams[tm] = teams[tm] || {})[pos] = (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1);
  }
  const D = Object.entries(teams).map(([t, o]) => t + ':' + P.map(p => o[p] || '0').join(',')).join(' ');
  const meta = { pulled: pulledNow(), completeThrough: CW - 1, currentWeek: CW, partialTeams: [...partial].sort() };
  console.log(`Players: ${rows.length}, week ${CW}, defenses with starters out: ${Object.keys(dinj).length}`);
  return '// Source: Sleeper public API (stats + projections + rosters + defensive injuries).\n' +
    'window.FF_META = ' + JSON.stringify(meta) + ';\nwindow.FF_DVP = "' + D + '";\nwindow.FF_DEFINJ = ' + JSON.stringify(dinj) + ';\nwindow.FF_RAW = `' + rows.join('\n') + '`;\nwindow.FF_ROUTES = ' + JSON.stringify(ROUTES) + ';\nwindow.FF_TEAMRATE = ' + JSON.stringify(TEAMRATE) + ';\n' + (SCHED ? 'window.FF_SCHED = ' + JSON.stringify(SCHED) + ';\n' : '') + (WX ? 'window.FF_WX = ' + JSON.stringify(WX) + ';\n' : '') + 'window.FF_DEPTH = ' + JSON.stringify(DEPTH) + ';\nwindow.FF_AGES = ' + JSON.stringify(AGES) + ';\nwindow.FF_EXP = ' + JSON.stringify(EXP) + ';\n' + (FINALS ? 'window.FF_FINALS = ' + JSON.stringify(FINALS) + ';\n' : '');
}

// ---------------- betting (DraftKings via ESPN) ----------------
export async function buildBetData() {
  const ab = x => x === 'WSH' ? 'WAS' : x;
  const C = 'https://sports.core.api.espn.com/v2/sports/football/leagues/nfl';
  let cur = await J('https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard');
  const post = cur.season && cur.season.type === 3;
  if (!cur.season || (cur.season.type !== 2 && !post)) { console.log('Not regular or postseason — skipping betting data'); return null; }
  const S = cur.season.year;
  // playoffs: ESPN numbers them 1 Wild Card, 2 Divisional, 3 Conference, 4 Pro Bowl, 5 Super Bowl. Pro Bowl week shows the Super Bowl slate.
  let PW = post ? cur.week.number : 0;
  if (post && PW === 4) { PW = 5; cur = await J(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?seasontype=3&week=5&dates=${S}`); }
  const ROUND = post ? ({ 1: 'wc', 2: 'div', 3: 'conf', 5: 'sb' })[PW] : null;
  const RW = post ? 18 : cur.week.number;          // regular-season weeks to total up team scoring
  const W = post ? 18 + PW : cur.week.number;      // week number the site uses (playoffs continue past 18)
  // team ids + every rostered athlete's name in 32 calls
  const tl = await J(`${C}/seasons/${S}/teams?limit=40`);
  const teamIds = tl.items.map(i => i.$ref.match(/teams\/(\d+)/)[1]);
  const tm = {}, names = {};
  await pool(teamIds, 8, async id => {
    const r = await J(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/${id}/roster`);
    const abbr = ab(r.team.abbreviation); tm[id] = abbr;
    for (const g of r.athletes || []) for (const a of g.items || []) names[a.id] = [a.displayName, (a.position && a.position.abbreviation) || '', abbr];
  });
  const athleteFromRef = async ref => {
    const id = (ref.match(/athletes\/(\d+)/) || [])[1]; if (!id) return null;
    if (!names[id]) {
      try { const a = await J(ref); names[id] = [a.displayName, (a.position && a.position.abbreviation) || '', a.team && a.team.$ref ? (tm[a.team.$ref.match(/teams\/(\d+)/)[1]] || '') : '']; }
      catch { names[id] = null; }
    }
    return names[id];
  };
  // season scoring + this week's unplayed games
  const tr = {}, wk = [], live = [];
  const boards = await pool(Array.from({ length: RW }, (_, i) => i + 1), 4, w => (!post && w === W) ? cur : J(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?seasontype=2&week=${w}&dates=${S}`));
  if (post) boards.push(cur);
  boards.forEach((sb, idx) => {
    const w = post && idx === boards.length - 1 ? W : idx + 1;
    for (const e of sb.events) {
      const c = e.competitions[0]; const h = c.competitors.find(x => x.homeAway === 'home'), a = c.competitors.find(x => x.homeAway === 'away');
      if (c.status.type.completed) {
        for (const [t, f, ag] of [[ab(h.team.abbreviation), +h.score, +a.score], [ab(a.team.abbreviation), +a.score, +h.score]]) { tr[t] = tr[t] || [0, 0, 0]; tr[t][0] += f; tr[t][1] += ag; tr[t][2]++; }
      } else if (w === W && c.status.type.state === 'pre') wk.push({ id: e.id, a: ab(a.team.abbreviation), h: ab(h.team.abbreviation), date: e.date });
      else if (w === W && c.status.type.state === 'in') live.push(ab(a.team.abbreviation) + '@' + ab(h.team.abbreviation));
    }
  });
  // DraftKings game lines + prop lines
  const MAP = { 'Total Passing Yards (incl. overtime)': 'PY', 'Total Rushing Yards (incl. overtime)': 'RY', 'Total Receiving Yards (incl. overtime)': 'CY', 'Total Receptions (incl. overtime)': 'RC', 'Total Passing Touchdowns (incl. overtime)': 'PT', 'Passing Yards Milestones': 'PYm', 'Rushing Yards Milestones': 'RYm', 'Receiving Yards Milestones': 'CYm', 'Team Total Points': 'TT' };
  const lines = [], pg = [], praw = [], TYPES = {};
  await pool(wk, 4, async g => {
    try {
      const o = await J(`${C}/events/${g.id}/competitions/${g.id}/odds`);
      const d = (o.items || []).find(i => i.provider && i.provider.id === '100');
      if (!d || d.awayTeamOdds.moneyLine == null) return;
      lines.push([g.a, g.h, g.date, d.spread, d.overUnder, d.awayTeamOdds.moneyLine, d.homeTeamOdds.moneyLine, d.details]);
      const gi = pg.length; pg.push([g.a, g.h, d.spread, d.awayTeamOdds.spreadOdds, d.homeTeamOdds.spreadOdds, d.overUnder, d.overOdds, d.underOdds]);
      for (let p = 1; p <= 3; p++) {
        const pb = await J(`${C}/events/${g.id}/competitions/${g.id}/odds/100/propBets?limit=1000&page=${p}`);
        // every market DraftKings lists through ESPN: known ones get short codes, the rest keep their name in FF_PROPTYPES
        for (const it of pb.items || []) {
          const nm = it.type && it.type.name; if (!nm || !it.current) continue;
          // yes/no scorer markets (first TD, anytime TD) may carry no number: keep them as 'Y'
          const tv = it.current.target && it.current.target.value != null ? it.current.target.value : (/touchdown|td scorer/i.test(nm) ? 'Y' : null); if (tv == null) continue;
          let c = MAP[nm]; if (!c) { c = 'X' + it.type.id; TYPES[c] = nm; }
          praw.push({ gi, c, ref: it.athlete && it.athlete.$ref, team: it.team && it.team.$ref, v: tv });
        }
        if (p >= (pb.pageCount || 1)) break;
      }
    } catch (e) { console.warn('Game skipped:', g.a, '@', g.h, e.message); }
  });
  const grp = {};
  for (const r of praw) {
    let who = null;
    if (r.ref) { const a = await athleteFromRef(r.ref); who = a && a[0]; }
    else if (r.team) who = tm[r.team.match(/teams\/(\d+)/)[1]];
    else who = 'GAME'; // whole-game markets (quarter / half totals, overtime)
    if (!who) continue;
    const k = r.gi + '|' + who.replace(/[`|]/g, '') + '|' + r.c; (grp[k] = grp[k] || new Set()).add(r.v);
  }
  const props = Object.entries(grp).map(([k, s]) => { const v = [...s].sort((a, b) => a - b); return k + '|' + (/m$|TT$/.test(k) ? v[0] + '-' + v[v.length - 1] : v.join(',')); });
  // alt lines: keep every rung of each milestone / team-total ladder too (code + 'L'), for the bet tracker's search
  Object.entries(grp).forEach(([k, st]) => { if (/m$|TT$/.test(k) && st.size > 1) props.push(k + 'L|' + [...st].sort((a, b) => a - b).join(',')); });
  // games already under way: DraftKings' pregame lines are gone from the feed, so keep the ones from the last refresh
  // (that's what bets were placed on, and the site's bet tracker still needs them)
  if (live.length) {
    try {
      const prev = {}; new Function('window', await readFile(new URL('bet_data.js', OUT), 'utf8'))(prev);
      if (prev.FF_BETMETA && prev.FF_BETMETA.week === W) {
        for (const key of live) {
          const [a, h] = key.split('@'); const L = (prev.FF_LINES || []).find(x => x[0] === a && x[1] === h); if (!L) continue;
          lines.push(L); const ogi = (prev.FF_PROPGAMES || []).findIndex(x => x[0] === a && x[1] === h); if (ogi < 0) continue;
          const gi = pg.length; pg.push(prev.FF_PROPGAMES[ogi]);
          (prev.FF_PROPS || '').split('\n').forEach(l => { const i = l.indexOf('|'); if (l.slice(0, i) === String(ogi)) { const rest = l.slice(i + 1); props.push(gi + '|' + rest); const c = rest.split('|')[1]; if (c && c[0] === 'X' && prev.FF_PROPTYPES && prev.FF_PROPTYPES[c]) TYPES[c] = prev.FF_PROPTYPES[c]; } });
        }
        console.log('Kept pregame lines for games in progress:', live.join(', '));
      }
    } catch (e) { console.warn('Could not carry over in-progress games:', e.message); }
  }
  // DraftKings futures
  const ren = s => s.replace('Pro Football (A)', 'AFC').replace('Pro Football (N)', 'NFC').replace(/\s+/g, ' ').replace(' - Winner', ' Winner').replace(/Division$/, 'Division Winner').replace('NFL - ', '');
  const f = await J(`${C}/seasons/${S}/futures?limit=100`);
  const fut = [];
  for (const it of f.items) {
    const fx = it.$ref ? await J(it.$ref) : it;
    const dk = (fx.futures || []).find(x => x.provider && x.provider.id === '100'); if (!dk) continue;
    const rows = [];
    for (const b of dk.books) {
      if (b.athlete) { const a = await athleteFromRef(b.athlete.$ref); if (a) rows.push([a[0], a[1], a[2], b.value]); }
      else if (b.team) rows.push([tm[b.team.$ref.match(/teams\/(\d+)/)[1]], b.value]);
    }
    fut.push([ren(fx.name), rows]);
  }
  console.log(`Betting: ${ROUND ? ROUND + ' (week ' + W + ')' : 'week ' + W}, ${lines.length} DK game lines, ${props.length} prop lines, ${fut.length} futures markets`);
  return 'window.FF_BETMETA = ' + JSON.stringify(Object.assign({ pulled: pulledNow(), week: W, source: 'DraftKings odds via ESPN odds feed' }, ROUND ? { round: ROUND } : {})) +
    ';\nwindow.FF_LINES = ' + JSON.stringify(lines) + ';\nwindow.FF_TEAMPTS = ' + JSON.stringify(tr) +
    ';\nwindow.FF_FUTURES = ' + JSON.stringify(fut) + ';\nwindow.FF_PROPGAMES = ' + JSON.stringify(pg) +
    ';\nwindow.FF_PROPTYPES = ' + JSON.stringify(TYPES) + ';\nwindow.FF_PROPS = `' + props.join('\n') + '`;\n';
}

async function buildWeather(weeks, season, getJSON) {
  const ab = x => (x === 'WSH' ? 'WAS' : x);
  const ROOFED = /sofi stadium/i; // covered stadium listed as outdoor
  const geo = {}, out = {};
  for (const w of weeks) {
    const sb = await getJSON(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?seasontype=2&week=${w}&dates=${season}`);
    const W = out[w] = {};
    for (const e of sb.events || []) {
      const c = e.competitions[0]; const h = c.competitors.find(x => x.homeAway === 'home'), a = c.competitors.find(x => x.homeAway === 'away');
      const H = ab(h.team.abbreviation), A = ab(a.team.abbreviation), v = c.venue || {};
      const indoor = v.indoor || ROOFED.test(v.fullName || '');
      let rec = { k: e.date, v: v.fullName || '', h: H };
      if (indoor) rec.i = 1;
      else {
        const ew = e.weather || {}; rec.c = ew.displayValue || ''; if (ew.temperature != null) rec.t = ew.temperature;
        try {
          const city = (v.address && v.address.city) || ''; const st = (v.address && v.address.state) || '';
          const key = city + '|' + st;
          if (city && !geo[key]) { const SN = { AZ: 'Arizona', CA: 'California', CO: 'Colorado', FL: 'Florida', GA: 'Georgia', IL: 'Illinois', IN: 'Indiana', LA: 'Louisiana', MA: 'Massachusetts', MD: 'Maryland', MI: 'Michigan', MN: 'Minnesota', MO: 'Missouri', NC: 'North Carolina', NJ: 'New Jersey', NV: 'Nevada', NY: 'New York', OH: 'Ohio', PA: 'Pennsylvania', TN: 'Tennessee', TX: 'Texas', WA: 'Washington', WI: 'Wisconsin', DC: 'District of Columbia' }; const full = SN[st] || st; const g = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=10${full ? '&countryCode=US' : ''}`); const res = g.results || []; const r = (full ? res.find(x => (x.admin1 || '') === full) : null) || res[0]; if (r) geo[key] = [r.latitude, r.longitude]; }
          const ll = geo[key]; const kick = new Date(e.date); const days = (kick - Date.now()) / 864e5;
          if (ll && days > -0.2 && days < 15) {
            const f = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${ll[0]}&longitude=${ll[1]}&hourly=temperature_2m,precipitation,snowfall,wind_speed_10m,wind_gusts_10m,precipitation_probability&wind_speed_unit=mph&temperature_unit=fahrenheit&precipitation_unit=inch&timezone=UTC&forecast_days=16`);
            const hrs = [0, 1, 2].map(o => { const t = new Date(kick.getTime() + o * 36e5); t.setUTCMinutes(0, 0, 0); return f.hourly.time.indexOf(t.toISOString().slice(0, 13) + ':00'); }).filter(i => i >= 0);
            if (hrs.length) {
              const avg = k => hrs.reduce((s, i) => s + (f.hourly[k][i] || 0), 0) / hrs.length, mx = k => Math.max(...hrs.map(i => f.hourly[k][i] || 0));
              Object.assign(rec, { t: Math.round(avg('temperature_2m')), w: Math.round(avg('wind_speed_10m')), g: Math.round(mx('wind_gusts_10m')), p: +avg('precipitation').toFixed(2), pp: Math.round(mx('precipitation_probability')), s: +avg('snowfall').toFixed(2) });
            }
          }
        } catch (err) { /* keep ESPN-only info */ }
      }
      W[H] = rec; W[A] = rec;
    }
  }
  return out;
}

// ---------------- run ----------------
const results = await Promise.allSettled([buildPlayerData(), buildBetData()]);
const files = ['data.js', 'bet_data.js'];
let wrote = 0;
for (const [i, r] of results.entries()) {
  if (r.status === 'fulfilled' && r.value) { await writeFile(new URL(files[i], OUT), r.value); wrote++; console.log('Wrote public/' + files[i]); }
  else if (r.status === 'rejected') console.error(`Failed to build ${files[i]} — keeping the previous file:`, r.reason && r.reason.message);
}
if (!wrote) console.log('Nothing updated.');
