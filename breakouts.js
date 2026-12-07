/* Newt Fantasy: Breakout candidates (Waivers > Breakouts)
 * Everything runs in the browser when the tab opens. No scheduled job.
 *   Sleeper weekly stats   -> snap share, targets, carries, points (per game)
 *   Sleeper players        -> depth chart order, injury tags, rookie flag
 *   Sleeper league rosters -> who is still available
 *   Sleeper projections    -> next week's projection
 *   Sleeper trending adds  -> waiver buzz
 *   ESPN NFL news          -> latest headline per player (best effort)
 * Uses the app's globals at call time: API, PRJ, j, esc, store, players, getProj, state, scoringKey, rows.
 */
(() => {
  const BPOS = ['QB', 'RB', 'WR', 'TE'];
  const SNAP_HIGH = { QB: 0.8, RB: 0.65, WR: 0.7, TE: 0.7 };
  const SEVERITY = { Out: 3, IR: 3, PUP: 3, Sus: 3, NA: 3, Doubtful: 2, Questionable: 1 };
  const NEWS = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/news?limit=100';
  const LOOKBACK = 8;
  let posFilter = 'ALL';
  let lastResult = null;

  const pct = v => v == null ? '–' : Math.round(v * 100) + '%';
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  const nameKey = s => String(s || '').toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, '').replace(/[^a-z]/g, '');

  /* One week of stats, squeezed to what we need. Finished weeks are cached in localStorage. */
  async function weekStats(season, week, live) {
    const k = `bo_wk_${season}_${week}`;
    const c = store.get(k);
    if (c) {
      try {
        const o = JSON.parse(c);
        if (!live || Date.now() - o.t < 10 * 60e3) return o.d;
      } catch (e) {}
    }
    const q = BPOS.map(p => 'position[]=' + p).join('&');
    const raw = await j(`${PRJ}/stats/nfl/${season}/${week}?season_type=regular&${q}`);
    const d = { teams: {}, p: {} };
    rows(raw).forEach(r => {
      const id = r.player_id, s = r.stats || {}, tm = r.team || (r.player || {}).team;
      if (!id || !tm) return;
      if (s.tm_off_snp > 0) d.teams[tm] = Math.max(d.teams[tm] || 0, s.tm_off_snp);
      if (!(s.off_snp > 0) && !(s.gp > 0)) return;
      d.p[id] = [tm, s.off_snp || 0, s.rec_tgt || 0, s.rush_att || 0, s.pass_att || 0, s.pts_std || 0, s.rec || 0, s.tm_off_snp || 0];
    });
    if (Object.keys(d.teams).length) store.set(k, JSON.stringify({ t: Date.now(), d }));
    return d;
  }

  async function news() {
    try {
      const r = await j(NEWS);
      const m = {};
      (r.articles || []).forEach(a => {
        const href = ((a.links || {}).web || {}).href;
        (a.categories || []).forEach(c => {
          if (c.type !== 'athlete') return;
          const n = nameKey((c.athlete || {}).description || c.description);
          if (!n) return;
          if (!m[n] || new Date(a.published) > new Date(m[n].published)) m[n] = { headline: a.headline, href, published: a.published };
        });
      });
      return m;
    } catch (e) { return {}; }
  }

  function ago(iso) {
    const h = (Date.now() - new Date(iso)) / 36e5;
    if (!(h >= 0)) return '';
    return h < 1 ? 'just now' : h < 24 ? Math.round(h) + 'h ago' : Math.round(h / 24) + 'd ago';
  }

  async function build(league) {
    await (typeof ready !== 'undefined' ? ready : Promise.resolve());
    const season = state.season, cw = Math.max(1, state.week || 1);
    const key = scoringKey(league);
    const recPts = (league.scoring_settings || {}).rec || 0;
    const weeks = [];
    for (let w = Math.max(1, cw - LOOKBACK + 1); w <= cw; w++) weeks.push(w);

    const [db, rosters, trend, headlines, ...wk] = await Promise.all([
      players(),
      j(`${API}/league/${league.league_id}/rosters`),
      j(`${API}/players/nfl/trending/add?lookback_hours=48&limit=100`).catch(() => []),
      news(),
      ...weeks.map(w => weekStats(season, w, w >= cw - 1).catch(() => ({ teams: {}, p: {} })))
    ]);
    const played = weeks.map((w, i) => ({ w, d: wk[i] })).filter(x => Object.keys(x.d.teams).length);
    if (!played.length) return { empty: true };
    const latest = played[played.length - 1].w;
    const projWeek = latest >= cw ? cw + 1 : cw;
    const proj = (await getProj(season, projWeek, key)) || {};

    const taken = new Set();
    rosters.forEach(r => [...(r.players || []), ...(r.reserve || []), ...(r.taxi || [])].forEach(x => taken.add(x)));
    const hot = {};
    (trend || []).forEach(t => hot[t.player_id] = t.count);

    /* Per-player usage, one entry per week their team played (0 snaps if they sat). */
    const usage = {};
    const teamOf = id => (db[id] || {}).t;
    const ids = new Set();
    played.forEach(x => Object.keys(x.d.p).forEach(id => ids.add(id)));
    for (const id in db) if (BPOS.includes(db[id].p) && db[id].t) ids.add(id);
    /* Team targets per week, for target share. */
    const tmTgt = {};
    played.forEach(({ w, d }) => {
      const t = tmTgt[w] = {};
      for (const id in d.p) { const r = d.p[id]; t[r[0]] = (t[r[0]] || 0) + r[2]; }
    });
    ids.forEach(id => {
      const p = db[id];
      if (!p || !BPOS.includes(p.p)) return;
      const g = [];
      played.forEach(({ w, d }) => {
        const r = d.p[id];
        const tm = r ? r[0] : p.t;
        const ts = d.teams[tm];
        if (!ts) return; /* bye or game not played yet */
        if (r) g.push({ w, s: r[1] / ts, tgt: r[2], ts: tmTgt[w][tm] ? r[2] / tmTgt[w][tm] : 0, car: r[3], pa: r[4], pts: r[5] + r[6] * recPts, tm });
        else if (tm === p.t) g.push({ w, s: 0, tgt: 0, ts: 0, car: 0, pa: 0, pts: 0, tm });
      });
      if (g.length) usage[id] = g;
    });

    const memo = {};
    const summary = id => memo[id] || (memo[id] = summarize(id));
    const summarize = id => {
      const g = usage[id] || [];
      const last = g[g.length - 1], prev = g.slice(-4, -1);
      /* Baseline = the player's last 3 games actually played before this one.
         Missed weeks (injury, inactive) are skipped, so a starter returning
         from a short absence compares against his old role, not the zero. */
      const prevPlayed = g.slice(0, -1).filter(x => x.s > 0).slice(-3);
      return {
        g, last, prev,
        sL: last ? last.s : 0,
        sP: avg(prevPlayed.map(x => x.s)),
        sPmax: Math.max(0, ...prev.map(x => x.s)),
        tP: avg(prevPlayed.map(x => x.tgt)),
        cP: avg(prevPlayed.map(x => x.car)),
        recent: avg(g.slice(-2).map(x => x.s)),
        role: avg(g.filter(x => x.s > 0).slice(-3).map(x => x.s)),
        tsh: avg(g.filter(x => x.s > 0).slice(-3).map(x => x.ts)),
        tshL: last ? last.ts : 0,
        ptsAvg: avg(g.filter(x => x.s > 0).map(x => x.pts)),
        everHigh: g.slice(0, -1).some(x => x.s >= 0.7)
      };
    };
    const available = id => {
      const p = db[id];
      return !!(p && !taken.has(id) && p.t && BPOS.includes(p.p) && (!SEVERITY[p.i] || p.i === 'Questionable') && (!p.a || p.a === 'Active'));
    };
    const trendLine = id => (usage[id] || []).slice(-4).map(x => pct(x.s)).join(' · ');
    const headlineFor = n => headlines[nameKey(n)];

    /* Depth-chart groups: team + slot (QB, RB, TE, LWR/RWR/SWR). */
    const groups = {};
    for (const id in db) {
      const p = db[id];
      if (!BPOS.includes(p.p) || !p.t) continue;
      const slot = p.dp || p.p;
      const k = p.t + '|' + slot;
      (groups[k] = groups[k] || []).push(id);
    }

    const cover = [], bets = {}, addBet = (id, tag, why, score) => {
      const b = bets[id] = bets[id] || { id, tags: [], why: [], score: 0 };
      if (!b.tags.includes(tag)) b.tags.push(tag);
      b.why.push(why);
      b.score += score;
    };

    /* Injury cover: a team's real starter (by recent snaps) is hurt; who steps in. */
    const NSTART = { QB: 1, RB: 1, TE: 1, WR: 3 };
    const byTeamPos = {};
    for (const id in db) {
      const p = db[id];
      if (!BPOS.includes(p.p) || !p.t) continue;
      const k = p.t + '|' + p.p;
      (byTeamPos[k] = byTeamPos[k] || []).push(id);
    }
    const hurt = p => SEVERITY[p.i] || (p.a && p.a !== 'Active' ? 3 : 0);
    const coverSeen = new Set();
    for (const k in byTeamPos) {
      const pos = k.split('|')[1];
      const grp = byTeamPos[k].map(id => ({ id, p: db[id], u: summary(id) }))
        .sort((a, b) => Math.max(b.u.recent, b.u.role) - Math.max(a.u.recent, a.u.role) || (a.p.o || 99) - (b.p.o || 99));
      let starters = grp.filter(x => Math.max(x.u.recent, x.u.role) >= 0.5).slice(0, NSTART[pos]);
      if (!starters.length) starters = grp.filter(x => x.p.o === 1).slice(0, NSTART[pos]);
      const startIds = new Set(starters.map(x => x.id));
      const used = new Set();
      if (pos === 'WR') {
        /* WR1 down: the targets go to the next WR in the pecking order (usually the WR2),
           not to the depth-chart fill-in who takes the empty WR3 snaps. */
        starters.filter(x => hurt(x.p)).sort((a, b) => b.u.tsh - a.u.tsh).forEach(st => {
          /* Pecking order from the starter's last 3 games, before the injury shifted things. */
          const wks = new Set(st.u.g.filter(gm => gm.s > 0).slice(-3).map(gm => gm.w));
          const share = x => avg(x.u.g.filter(gm => wks.has(gm.w)).map(gm => gm.ts));
          const stShare = share(st);
          if (stShare < 0.15) return; /* a low-target WR sitting frees up little */
          const pool = grp.filter(x => x.id !== st.id && !used.has(x.id) && (!hurt(x.p) || x.p.i === 'Questionable') && x.u.g.some(gm => gm.s > 0))
            .map(x => Object.assign(x, { sh: share(x) }))
            .sort((a, b) => b.sh - a.sh || b.u.role - a.u.role);
          const next = pool[0];
          if (!next || coverSeen.has(next.id)) return;
          used.add(next.id);
          coverSeen.add(next.id);
          const rank = pool.indexOf(next) === 0 && stShare >= next.sh ? 2 : grp.filter(x => share(x) > next.sh).length + 1;
          cover.push({ id: next.id, starter: st.p, starterU: st.u, sev: hurt(st.p), wr: true, rank, rostered: !available(next.id),
            stShare, nextShare: next.sh,
            score: hurt(st.p) * Math.max(st.u.ptsAvg, 4) + next.sh * 30 + (proj[next.id] || 0) });
        });
        continue;
      }
      starters.filter(x => hurt(x.p)).forEach(st => {
        const sev = hurt(st.p);
        const pool = grp.filter(x => !startIds.has(x.id) && !used.has(x.id) && !hurt(x.p) || (!startIds.has(x.id) && !used.has(x.id) && x.p.i === 'Questionable'));
        pool.sort((a, b) => {
          const sa = st.p.dp && a.p.dp === st.p.dp ? 0 : 1, sb = st.p.dp && b.p.dp === st.p.dp ? 0 : 1;
          return sa - sb || (a.p.o || 99) - (b.p.o || 99) || b.u.recent - a.u.recent;
        });
        const next = pool[0];
        if (!next) return;
        used.add(next.id);
        if (coverSeen.has(next.id)) return;
        coverSeen.add(next.id);
        cover.push({ id: next.id, starter: st.p, starterU: st.u, sev, rostered: !available(next.id),
          score: sev * Math.max(st.u.ptsAvg, 4) + next.u.sL * 10 + (proj[next.id] || 0) });
      });
    }

    /* Breakout bets: unrostered players whose usage just jumped. */
    for (const id in usage) {
      if (!available(id)) continue;
      const p = db[id], u = summary(id);
      if (!u.last || u.last.w < latest - 1) continue;
      const hi = SNAP_HIGH[p.p];
      const jump = u.sL - u.sP;
      /* WR/TE: snaps alone don't score. Need real targets too (filters WR3 fill-ins). */
      const catches = p.p !== 'WR' && p.p !== 'TE' || u.last.tgt >= 6 || u.tshL >= 0.18;
      if (catches && u.sL >= hi && (jump >= 0.2 || (p.y === 0 && !u.everHigh))) {
        const rookie = p.y === 0 && !u.everHigh;
        addBet(id, rookie ? 'Rookie 70%+' : 'Snap jump',
          `Snaps ${pct(u.sP)} → ${pct(u.sL)} (wk ${u.last.w})${rookie ? ', first time over 70% as a rookie' : ''}`,
          40 + jump * 60 + (rookie ? 15 : 0));
      } else if (catches && jump >= 0.3 && u.sL >= hi - 0.15) {
        addBet(id, 'Snap jump', `Snaps ${pct(u.sP)} → ${pct(u.sL)} (wk ${u.last.w})`, 20 + jump * 50);
      }
      if ((p.p === 'WR' || p.p === 'TE' || p.p === 'RB') && u.last.tgt >= 8 && u.last.tgt >= u.tP + 4) {
        addBet(id, 'Targets up', `${u.last.tgt} targets (avg ${u.tP.toFixed(1)} before)`, 15 + (u.last.tgt - u.tP) * 2);
      }
      if (p.p === 'RB' && u.last.car >= 14 && u.last.car >= u.cP + 6) {
        addBet(id, 'Carries up', `${u.last.car} carries (avg ${u.cP.toFixed(1)} before)`, 15 + (u.last.car - u.cP) * 1.5);
      }
      if (p.p === 'QB' && u.last.pa >= 20 && u.sP < 0.3) {
        addBet(id, 'Took QB snaps', `${u.last.pa} pass attempts after ${pct(u.sP)} snaps before`, 25);
      }
    }

    /* Depth chart: a new name sits at No. 1 ahead of the recent snap leader. */
    for (const k in groups) {
      const grp = groups[k].map(id => ({ id, p: db[id], u: summary(id) }));
      const top = grp.find(x => x.p.o === 1);
      if (!top || !available(top.id) || top.p.p === 'WR') continue;
      const leader = grp.filter(x => x.id !== top.id).sort((a, b) => b.u.recent - a.u.recent)[0];
      if (!leader || leader.u.recent < 0.5 || top.u.recent >= leader.u.recent) continue;
      if (SEVERITY[leader.p.i] >= 2 || (leader.p.a && leader.p.a !== 'Active')) continue; /* that's injury cover */
      addBet(top.id, 'Depth chart', `Now listed 1st at ${k.split('|')[1]}, ahead of ${leader.p.n} (${pct(leader.u.recent)} snaps lately)`, 30);
    }

    const finish = (x, extra) => {
      const p = db[x.id], u = summary(x.id);
      return Object.assign({
        id: x.id, n: p.n, pos: p.p, t: p.t, inj: p.i, rookie: p.y === 0,
        sL: u.sL, lastWk: u.last && u.last.w, trend: trendLine(x.id),
        last: u.last, proj: proj[x.id], hot: hot[x.id], news: headlineFor(p.n)
      }, extra);
    };
    const coverList = cover.sort((a, b) => (a.rostered - b.rostered) || b.score - a.score).map(x => finish(x, {
      wr: x.wr, rank: x.rank, rostered: x.rostered, starterTsh: x.stShare, tsh: x.nextShare,
      starterName: x.starter.n, starterStatus: x.starter.i || x.starter.a, starterBody: x.starter.ib,
      starterSnaps: x.starterU.role, tags: (bets[x.id] || {}).tags || [], why: (bets[x.id] || {}).why || [], starterPts: x.starterU.ptsAvg, sev: x.sev,
      starterNews: headlineFor(x.starter.n), score: x.score
    }));
    const betList = Object.values(bets).filter(b => !coverSeen.has(b.id)).map(b => {
      b.score += (proj[b.id] || 0) * 2 + Math.min(hot[b.id] || 0, 5000) / 1000;
      return finish(b, { tags: b.tags, why: b.why, score: b.score });
    }).sort((a, b) => b.score - a.score);

    return { cover: coverList, bets: betList, latest, projWeek, weeks: played.map(x => x.w), at: new Date() };
  }

  /* ---------- rendering ---------- */
  const CSS = `
  .bo li.bo-pick{box-shadow:inset 4px 0 0 var(--accent)}
  .bo-pick .bo-flag{display:inline-block;margin-bottom:2px;padding:1px 8px;border-radius:999px;background:var(--accent);color:#fff;font-size:11px;font-weight:800;letter-spacing:.03em;text-transform:uppercase}
  .bo li{align-items:flex-start}
  .bo li.bo-pos{padding:6px 14px;background:var(--bg);font-size:12px;font-weight:800;letter-spacing:.05em;color:var(--mute);box-shadow:inset 4px 0 0 var(--c)}
  .bo li.bo-owned{opacity:.72}
  .bo .who b{white-space:normal}
  .bo .why{display:block;color:var(--ink);font-size:13px;margin-top:3px}
  .bo .trend{display:block;color:var(--mute);font-size:12px;margin-top:2px;font-variant-numeric:tabular-nums}
  .bo .news{display:block;font-size:12px;margin-top:3px;color:var(--mute)}
  .bo .news a{color:var(--accent)}
  .bo .tagpill{display:inline-flex;padding:1px 7px;border-radius:999px;background:var(--bg);border:1px solid var(--line);font-size:11px;font-weight:700;color:var(--ink)}
  .bo .sev3{color:var(--bad);font-weight:800}
  .bo .sev2{color:var(--opp);font-weight:800}
  .bo .sev1{color:var(--mute);font-weight:800}
  .bo-note{color:var(--mute);font-size:13px;margin:14px 2px}
  .bo-filter{margin:0 0 8px}
  `;
  const st = document.createElement('style');
  st.textContent = CSS;
  document.head.appendChild(st);

  function newsHtml(n, label) {
    if (!n) return '';
    const h = esc(n.headline);
    return `<span class="news">${label}: ${n.href ? `<a href="${esc(n.href)}" target="_blank" rel="noopener">${h}</a>` : h} · ${ago(n.published)}</span>`;
  }

  function rightCol(x) {
    return `<span class="pts">${pct(x.sL)}<small>snaps wk ${x.lastWk || '–'}</small></span>`;
  }
  function metaHtml(x) {
    const bits = [`<span>${esc(x.t)}</span>`];
    if (x.rookie) bits.push('<span class="tagpill">Rookie</span>');
    if (x.inj) bits.push(`<span class="tag">${esc(x.inj)}</span>`);
    bits.push(`<span>${x.proj ? 'Wk proj ' + x.proj.toFixed(1) : 'No projection'}</span>`);
    if (x.hot) bits.push(`<span>${x.hot.toLocaleString()} adds 48h</span>`);
    return bits.join('');
  }
  function usageLine(x) {
    const l = x.last;
    if (!l) return '';
    const u = [];
    if (x.pos === 'QB') u.push(`${l.pa} att`);
    if (l.car) u.push(`${l.car} car`);
    if (l.tgt) u.push(`${l.tgt} tgt`);
    u.push(`${l.pts.toFixed(1)} pts`);
    return `<span class="trend">Snaps by week: ${x.trend} · last game ${u.join(', ')}</span>`;
  }

  function coverItem(x, i) {
    const pick = x.pick;
    const sevTxt = `${esc(x.starterStatus || 'Hurt')}${x.starterBody ? ' (' + esc(x.starterBody) + ')' : ''}`;
    const watch = x.sev >= 3 ? 'Starter ruled out or on IR.' : 'Watch the Wed-Fri practice reports.';
    const ord = ['', '1st', '2nd', '3rd', '4th', '5th'][x.rank] || x.rank + 'th';
    const why = x.wr
      ? `Next in line for targets with <b style="display:inline">${esc(x.starterName)}</b> <span class="sev${x.sev}">${sevTxt}</span>. ${esc(x.starterName)} draws ${pct(x.starterTsh)} of targets; ${esc(x.n)} draws ${pct(x.tsh)}, ${ord} on the team in those games. ${watch}`
      : `Backup to <b style="display:inline">${esc(x.starterName)}</b>: <span class="sev${x.sev}">${sevTxt}</span>. Starter's role: ${pct(x.starterSnaps)} snaps, ${x.starterPts.toFixed(1)} pts/game. ${watch}`;
    return `<li class="${pick ? 'bo-pick' : ''}${x.rostered ? ' bo-owned' : ''}" data-p="${x.pos}"><span class="chip">${x.pos}</span><div class="who">
      ${pick ? '<span class="bo-flag">Pick of the week</span>' : ''}<b>${esc(x.n)}</b><small>${x.rostered ? '<span class="tagpill">Rostered</span>' : ''}${metaHtml(x)}${x.tags.map(t => `<span class="tagpill">${esc(t)}</span>`).join('')}</small>
      <span class="why">${why}</span>
      ${x.why.length ? `<span class="why">${x.why.map(esc).join('. ')}.</span>` : ''}${usageLine(x)}${newsHtml(x.starterNews, 'Starter news')}${newsHtml(x.news, 'News')}
    </div>${rightCol(x)}</li>`;
  }
  function betItem(x, i) {
    return `<li${x.pick ? ' class="bo-pick"' : ''} data-p="${x.pos}"><span class="chip">${x.pos}</span><div class="who">
      ${x.pick ? '<span class="bo-flag">Pick of the week</span>' : ''}<b>${esc(x.n)}</b><small>${metaHtml(x)}${x.tags.map(t => `<span class="tagpill">${esc(t)}</span>`).join('')}</small>
      <span class="why">${x.why.map(esc).join('. ')}.</span>
      ${usageLine(x)}${newsHtml(x.news, 'News')}
    </div>${rightCol(x)}</li>`;
  }

  /* Grouped by position (QB, RB, WR, TE); best first inside each group.
     Pick of the week = best available player in the whole list. */
  function section(title, sub, items, fn, empty) {
    const pickId = (items.find(x => !x.rostered) || {}).id;
    const sorted = items.map(x => Object.assign({}, x, { pick: x.id === pickId }))
      .sort((a, b) => BPOS.indexOf(a.pos) - BPOS.indexOf(b.pos));
    let list = '', lastPos = '';
    sorted.forEach((x, i) => {
      if (x.pos !== lastPos) { list += `<li class="bo-pos" data-p="${x.pos}"><span>${x.pos}</span></li>`; lastPos = x.pos; }
      list += fn(x, i);
    });
    if (!items.length) list = `<li><div class="who"><b>${empty}</b></div></li>`;
    return `<div class="msec"><span>${title}</span><span>${items.length}</span></div><p class="waiver-subtitle" style="margin:0 0 8px">${sub}</p><article class="card bo"><ul>${list}</ul></article>`;
  }

  function paint(el, r) {
    const f = x => posFilter === 'ALL' || x.pos === posFilter;
    const cover = r.cover.filter(f).slice(0, 8), bets = r.bets.filter(f).slice(0, 10);
    const seg = ['ALL', ...BPOS].map(p => `<button type="button" data-bo="${p}" aria-pressed="${posFilter === p}">${p === 'ALL' ? 'All' : p}</button>`).join('');
    el.innerHTML = `
      <div class="bar bo-filter"><div class="seg" role="group" aria-label="Position">${seg}</div><button type="button" class="ghost" id="bo-refresh">Refresh</button></div>
      <p class="waiver-subtitle">Breakout bets are available in your league only. Injury cover also shows who gets the work when that player is already rostered, marked Rostered. Usage through week ${r.latest}; projections are for week ${r.projWeek}. Waivers run Tuesday night, so claims go in before Wednesday practice reports.</p>
      ${section('Injury cover', 'Who gains when a starter sits. For WRs that is the next receiver in the target pecking order (usually the WR2), not the depth-chart fill-in.', cover, coverItem, 'No available backups to injured starters right now.')}
      ${section('Breakout bets', 'Snap share jumps (rookies crossing 70% stand out), rising targets or carries, and depth chart moves.', bets, betItem, 'No usage jumps among available players this week.')}
      <p class="bo-note">Snaps, targets and carries come from Sleeper’s weekly stats, which fill in once each game ends. Depth charts and injury tags are Sleeper’s and can trail breaking news by a few hours, so check the headlines before you claim. Headlines are ESPN’s. Loaded ${r.at.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.</p>`;
    el.querySelectorAll('[data-bo]').forEach(b => b.addEventListener('click', () => { posFilter = b.dataset.bo; paint(el, r); }));
  }

  async function render(el, league) {
    el.innerHTML = '<p class="status">Checking snap counts, depth charts and injuries…</p>';
    try {
      const key = league.league_id;
      const r = lastResult && lastResult.key === key && Date.now() - lastResult.r.at < 5 * 60e3 ? lastResult.r : await build(league);
      if (r.empty) { el.innerHTML = '<p class="hint">No game stats yet this season.</p>'; return; }
      lastResult = { key, r };
      paint(el, r);
      const btn = el.querySelector('#bo-refresh');
      if (btn) btn.addEventListener('click', () => { lastResult = null; render(el, league); });
    } catch (e) {
      console.error(e);
      el.innerHTML = '<p class="err">Could not load breakout data. Try again in a moment.</p>';
    }
  }

  window.NFBreakouts = { render, build };
})();
