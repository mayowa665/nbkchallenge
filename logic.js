/*
 * NBK Challenge rules engine. Pure functions, no DOM: used by the page (window.NBKLogic)
 * and by the tests (require("./logic.js")).
 *
 * buildModel(board, nowMs) turns the get_board() payload into everything the page shows:
 * gameweeks (status, deadline, restrictions, submissions, compliance), the league table,
 * the "fun" table (as if non-counting submissions counted) and the stats.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.NBKLogic = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULT_SCORING = { exact: 3, result: 1, miss: 0 };
  const DEFAULT_TRACKED = ["MUN", "ARS", "BRE", "TOT"];
  const LONDON = "Europe/London";
  const QUICK_TURNAROUND_MS = 48 * 3600 * 1000;
  const londonParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: LONDON, year: "numeric", month: "2-digit", day: "2-digit",
  });

  // ---------- primitives ----------
  // Safari returns NaN for "2027-01-09 15:00:00+00" or "+0000" offsets that other
  // browsers accept, so timestamps are normalised to strict ISO first. Values with no
  // offset are UTC (every timestamp here is stored in UTC).
  const ISO_LIKE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?(?:\.(\d+))?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

  function toMs(value) {
    if (value == null) return null;
    if (typeof value === "number") return Number.isNaN(value) ? null : value;
    const text = String(value).trim();
    const m = ISO_LIKE.exec(text);
    let t;
    if (m) {
      const [, date, hm, sec = "00", frac = "", zone = "Z"] = m;
      const ms = (frac + "000").slice(0, 3);
      const offset = /^z$/i.test(zone) ? "Z" : zone.length === 3 ? `${zone}:00` : zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone;
      t = Date.parse(`${date}T${hm}:${sec}.${ms}${offset}`);
    } else {
      t = Date.parse(text);
    }
    return Number.isNaN(t) ? null : t;
  }

  /** Calendar date (YYYY-MM-DD) in UK time. */
  function londonDate(value) {
    const ms = toMs(value);
    if (ms == null) return null;
    const parts = londonParts.formatToParts(new Date(ms));
    const get = type => parts.find(p => p.type === type).value;
    return `${get("year")}-${get("month")}-${get("day")}`;
  }

  function outcome(home, away) {
    return home > away ? "H" : home < away ? "A" : "D";
  }

  function pointsFor(pred, actual, scoring) {
    const s = scoring || DEFAULT_SCORING;
    if (pred[0] === actual[0] && pred[1] === actual[1]) return s.exact;
    if (outcome(pred[0], pred[1]) === outcome(actual[0], actual[1])) return s.result;
    return s.miss;
  }

  function isFinished(f) {
    return f.status === "FINISHED" && f.home_score != null && f.away_score != null;
  }

  function round1(n) {
    return Math.round(n * 10) / 10;
  }

  function pct(n, d) {
    return d > 0 ? Math.round((n / d) * 100) : 0;
  }

  // ---------- gameweek rules ----------
  /**
   * Who submitted last in a gameweek whose deadline has passed.
   * Override (from the season's legacy data) wins. Otherwise it's the latest confirmation time.
   * Anyone who didn't submit is ignored, so if nobody did, nobody was last.
   */
  function lastSubmittersFor(gw, submissions, players) {
    if (Array.isArray(gw.last_submitters_override)) return gw.last_submitters_override.slice();
    const timed = players.filter(p => toMs(submissions[p].submittedAt) != null);
    if (!timed.length) return [];
    const latest = Math.max(...timed.map(p => toMs(submissions[p].submittedAt)));
    return timed.filter(p => toMs(submissions[p].submittedAt) === latest);
  }

  /**
   * Whether a confirmed gameweek counts. Breaking the deadline is impossible for a
   * confirmed pick (the server turns late picks into fun picks); the restriction is the
   * rule that can void a week.
   */
  function complianceFor(player, gw) {
    const sub = gw.submissions[player];
    if (!gw.deadlinePassed) return { state: "pending", counted: false, reason: null };
    if (sub.status !== "submitted") return { state: "missed", counted: false, reason: "missed" };
    if (gw.restriction.players.includes(player)) {
      if (!gw.quickTurnaround && sub.submittedAt && londonDate(sub.submittedAt) === londonDate(gw.deadlineUtc)) {
        return { state: "void", counted: false, reason: "restricted_deadline_day" };
      }
      if ((gw.lastSubmitters || []).includes(player)) {
        return { state: "void", counted: false, reason: "restricted_last" };
      }
    }
    return { state: "ok", counted: true, reason: null };
  }

  /**
   * What the Predict screen should warn a player about before they confirm.
   * blocked=true means the server will store their picks as fun picks.
   */
  function submissionAdvice(model, gwKey, player, nowInput) {
    const now = toMs(nowInput) ?? model.now;
    const gw = model.gameweeks.find(g => g.key === gwKey);
    if (!gw) return { blocked: true, level: "error", reason: "unknown", messages: ["Unknown gameweek."] };
    if (now >= toMs(gw.deadlineUtc)) {
      return {
        blocked: true, level: "error", reason: "late",
        messages: ["The deadline has passed. Picks will be saved as fun picks and won't count."],
      };
    }
    const restricted = gw.restriction.players.includes(player);
    if (restricted && !gw.quickTurnaround && londonDate(now) === londonDate(gw.deadlineUtc)) {
      return {
        blocked: true, level: "error", reason: "restricted_deadline_day",
        messages: [
          `You submitted last in the previous gameweek, so you can't submit on deadline day. ` +
          `Picks saved today are fun picks and won't count.`,
        ],
      };
    }
    const messages = [];
    let level = "ok";
    if (restricted) {
      level = "warn";
      messages.push(gw.quickTurnaround
        ? "Can't go last: don't be the last to submit, or your week scores 0."
        : "Can't go last: submit before deadline day and don't be the last to submit, or your week scores 0.");
      const others = model.players.filter(p => p !== player);
      if (others.every(p => gw.submissions[p].status === "submitted")) {
        level = "error";
        messages.push("Everyone else has already submitted. If you submit now you'll be last and your week won't count.");
      }
    } else if (!gw.restriction.known) {
      level = "info";
      messages.push("Who can't go last is decided when the previous gameweek's deadline passes.");
    }
    return { blocked: false, level, reason: restricted ? "restricted" : null, messages };
  }

  /**
   * The weeks being played, oldest first: from the deadline until the end of the day the last game is on.
   * Two can overlap, when a deadline falls before the previous week's last game. Never more than the
   * latest two, so a game whose result never arrives can't pile weeks up.
   */
  function weeksInPlay(gameweeks, now) {
    return gameweeks.filter(g => g.status === "locked" || g.status === "live" ||
      (g.status === "complete" && londonDate(Math.max(...g.fixtures.map(f => toMs(f.kickoffUtc)))) === londonDate(now))).slice(-2);
  }

  // ---------- model ----------
  function buildModel(board, nowInput) {
    const now = toMs(nowInput) ?? Date.now();
    const season = board.season || {};
    const scoring = season.scoring || DEFAULT_SCORING;
    const tracked = (season.tracked_tlas || DEFAULT_TRACKED).map(t => t.toUpperCase());
    const players = (board.players || [])
      .slice()
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
      .map(p => p.name);
    const hasPin = Object.fromEntries((board.players || []).map(p => [p.name, !!p.has_pin]));

    // picks: fixtureId -> player -> { confirmed, fun }
    const picksByFixture = new Map();
    for (const p of board.picks || []) {
      if (!players.includes(p.player) || p.kind === "draft") continue;
      const fid = Number(p.fixture_id);
      if (!picksByFixture.has(fid)) picksByFixture.set(fid, {});
      const slot = (picksByFixture.get(fid)[p.player] ||= { confirmed: null, fun: null });
      const kind = p.kind === "fun" ? "fun" : "confirmed";
      slot[kind] = {
        home: Number(p.home_pred), away: Number(p.away_pred),
        reason: p.reason || null, updatedAt: p.updated_at || null,
      };
    }

    const clubNames = {};
    const fixturesByGw = new Map();
    const postponed = [];
    for (const f of board.fixtures || []) {
      if (f.home_tla) clubNames[f.home_tla] = f.home;
      if (f.away_tla) clubNames[f.away_tla] = f.away;
      if (!f.gameweek_key) {
        postponed.push(f);
        continue;
      }
      if (!fixturesByGw.has(f.gameweek_key)) fixturesByGw.set(f.gameweek_key, []);
      fixturesByGw.get(f.gameweek_key).push(f);
    }

    const subRows = new Map();
    for (const s of board.submissions || []) {
      if (!subRows.has(s.gameweek_key)) subRows.set(s.gameweek_key, {});
      subRows.get(s.gameweek_key)[s.player] = s;
    }

    const rawGws = (board.gameweeks || [])
      .filter(g => (fixturesByGw.get(g.key) || []).length)
      .slice()
      .sort((a, b) => toMs(a.first_kickoff_utc) - toMs(b.first_kickoff_utc) || a.key.localeCompare(b.key));

    const gameweeks = [];
    rawGws.forEach((g, i) => {
      const deadlineMs = toMs(g.deadline_utc);
      const deadlinePassed = now >= deadlineMs;
      const fixtures = (fixturesByGw.get(g.key) || [])
        .slice()
        .sort((a, b) => toMs(a.kickoff_utc) - toMs(b.kickoff_utc) || a.id - b.id)
        .map(f => fixtureView(f, g, now, players, picksByFixture, scoring));

      const submissions = {};
      for (const p of players) {
        const row = (subRows.get(g.key) || {})[p];
        submissions[p] = {
          status: row && row.confirmed ? "submitted" : row && row.has_draft ? "draft" : "missing",
          submittedAt: (row && row.confirmed && row.submitted_at) || null,
        };
      }

      const prev = gameweeks[i - 1];
      const restriction = !prev
        ? { players: [], known: true, fromKey: null }
        : g.count_all
          ? { players: [], known: true, fromKey: prev.key }   // the commissioner has lifted the last-submitter rule
        : prev.lastSubmitters == null
          ? { players: [], known: false, fromKey: prev.key }
          : { players: prev.lastSubmitters.slice(), known: true, fromKey: prev.key };

      const anyKicked = fixtures.some(f => f.kickedOff);
      const allFinished = fixtures.every(f => f.finished);
      const status = !deadlinePassed ? "open" : allFinished ? "complete" : anyKicked ? "live" : "locked";

      const gw = {
        key: g.key,
        number: i + 1,
        label: `Week ${i + 1}`,
        title: g.label || g.key,
        kind: g.kind || "PL",
        plMatchweek: g.pl_matchweek ?? null,
        firstKickoffUtc: g.first_kickoff_utc,
        deadlineUtc: g.deadline_utc,
        deadlineDay: londonDate(deadlineMs),
        deadlinePassed,
        isDeadlineDay: londonDate(now) === londonDate(deadlineMs),
        status,
        fixtures,
        submissions,
        restriction,
        countAll: g.count_all ?? null,   // null: the database doesn't have the switch yet
        // Deadline under 48h after the previous gameweek's last kick-off: no deadline-day ban.
        quickTurnaround: !!prev && deadlineMs - Math.max(...prev.fixtures.map(f => toMs(f.kickoffUtc))) < QUICK_TURNAROUND_MS,
        lastSubmitters: null,
        compliance: {},
        points: {},
        rawPoints: {},
        funPoints: {},
        exact: {},
        results: {},
        finishedCount: fixtures.filter(f => f.finished).length,
      };
      if (deadlinePassed) gw.lastSubmitters = lastSubmittersFor(g, submissions, players);

      for (const p of players) {
        const c = complianceFor(p, gw);
        gw.compliance[p] = c;
        let points = 0, raw = 0, fun = 0, exact = 0, results = 0;
        for (const f of gw.fixtures) {
          const slot = f.picks[p];
          slot.counted = c.counted && !!slot.confirmed;
          if (!f.finished) continue;
          if (slot.confirmed) {
            raw += slot.confirmed.points;
            if (c.counted) {
              points += slot.confirmed.points;
              if (slot.confirmed.points === scoring.exact) exact++;
              else if (slot.confirmed.points === scoring.result) results++;
            }
          }
          if (slot.shown) fun += slot.shown.points;
        }
        gw.points[p] = points;
        gw.rawPoints[p] = raw;
        gw.funPoints[p] = fun;
        gw.exact[p] = exact;
        gw.results[p] = results;
      }
      gameweeks.push(gw);
    });

    const allFixtures = gameweeks.flatMap(g => g.fixtures);
    const table = buildTable(players, gameweeks, scoring);
    const funTable = players
      .map(p => {
        const points = gameweeks.reduce((s, g) => s + (g.deadlinePassed ? g.funPoints[p] : 0), 0);
        const real = table.find(r => r.player === p).points;
        return { player: p, points, delta: points - real };
      })
      .sort((a, b) => b.points - a.points || a.player.localeCompare(b.player));
    markStandings(funTable);

    const open = gameweeks.filter(g => !g.deadlinePassed);
    const passed = gameweeks.filter(g => g.deadlinePassed);
    const model = {
      now,
      season: {
        name: season.name || "NBK Challenge",
        label: season.season_label || "",
        windowStart: season.window_start || null,
        windowEnd: season.window_end || null,
        scoring,
        tracked,
      },
      syncedAt: board.synced_at || null,
      players,
      hasPin,
      clubNames,
      gameweeks,
      openGameweeks: open,
      currentGameweek: open[0] || null,
      previousGameweek: passed[passed.length - 1] || null,
      inPlay: weeksInPlay(gameweeks, now),
      liveGameweek: gameweeks.filter(g => g.status === "live").slice(-1)[0] || null,
      postponed,
      progress: {
        finished: allFixtures.filter(f => f.finished).length,
        total: allFixtures.length,
      },
      table,
      nbkChange: table.nbkChange,
      funTable,
    };
    model.stats = buildStats(model);
    return model;
  }

  function fixtureView(f, g, now, players, picksByFixture, scoring) {
    const finished = isFinished(f);
    const kickoff = toMs(f.kickoff_utc);
    const lock = toMs(f.lock_utc) ?? toMs(g.deadline_utc);
    const actual = finished ? [Number(f.home_score), Number(f.away_score)] : null;
    const slots = picksByFixture.get(Number(f.id)) || {};
    const picks = {};
    for (const p of players) {
      const s = slots[p] || { confirmed: null, fun: null };
      const withPoints = pick => pick && { ...pick, points: actual ? pointsFor([pick.home, pick.away], actual, scoring) : null };
      const confirmed = withPoints(s.confirmed);
      const fun = withPoints(s.fun);
      const shown = confirmed || fun;
      picks[p] = {
        confirmed, fun, shown,
        shownKind: confirmed ? "confirmed" : fun ? "fun" : null,
        counted: false,
      };
    }
    return {
      id: Number(f.id),
      gameweekKey: f.gameweek_key,
      competition: f.competition || "Premier League",
      label: f.group_label || null,
      home: f.home,
      away: f.away,
      homeTla: f.home_tla || null,
      awayTla: f.away_tla || null,
      kickoffUtc: f.kickoff_utc,
      lockUtc: new Date(lock).toISOString(),
      status: f.status || "SCHEDULED",
      homeScore: f.home_score ?? null,
      awayScore: f.away_score ?? null,
      finished,
      kickedOff: now >= kickoff,
      live: now >= kickoff && !finished,
      locked: now >= lock,
      picks,
    };
  }

  function standings(players, gameweeks, scoring, excludeFixtureId) {
    const rows = players.map(player => {
      let points = 0, exact = 0, results = 0, predicted = 0, played = 0, voidWeeks = 0;
      for (const g of gameweeks) {
        if (!g.deadlinePassed) continue;
        const c = g.compliance[player];
        if (c.state === "void") voidWeeks++;
        for (const f of g.fixtures) {
          if (!f.finished || f.id === excludeFixtureId) continue;
          played++;
          const slot = f.picks[player];
          if (!c.counted || !slot.confirmed) continue;
          predicted++;
          points += slot.confirmed.points;
          if (slot.confirmed.points === scoring.exact) exact++;
          else if (slot.confirmed.points === scoring.result) results++;
        }
      }
      return { player, points, exact, results, predicted, played, missed: played - predicted, voidWeeks };
    });
    rows.sort((a, b) => b.points - a.points || a.player.localeCompare(b.player));
    markStandings(rows);
    return rows;
  }

  function markStandings(rows) {
    const lowest = Math.min(...rows.map(r => r.points));
    rows.forEach((row, i) => {
      row.rank = i && rows[i - 1].points === row.points ? rows[i - 1].rank : i + 1;
      row.nbk = row.points === lowest;
      row.crown = !row.nbk;
    });
  }

  function buildTable(players, gameweeks, scoring) {
    const rows = standings(players, gameweeks, scoring, null);
    const finished = gameweeks.filter(g => g.deadlinePassed).flatMap(g => g.fixtures).filter(f => f.finished);
    const latest = finished.slice().sort((a, b) => toMs(b.kickoffUtc) - toMs(a.kickoffUtc) || b.id - a.id)[0];
    const before = latest ? standings(players, gameweeks, scoring, latest.id) : rows;

    // Movement follows each result; form uses completed weeks only.
    const completeGws = gameweeks.filter(g => g.status === "complete");
    const lastThree = completeGws.slice(-3);
    for (const r of rows) {
      const prior = before.find(b => b.player === r.player);
      r.movement = prior.rank - r.rank;
      r.previousRank = prior.rank;
      r.previousPoints = prior.points;
      r.wasNbk = prior.nbk;
      r.wasCrowned = prior.crown;
      r.form = lastThree.map(g => ({ label: g.label, points: g.points[r.player] }));
      r.nbkWeeks = 0;
      r.gapToSafety = 0;
    }
    for (const g of completeGws) {
      const lo = Math.min(...players.map(p => g.points[p]));
      for (const r of rows) {
        if (g.points[r.player] === lo) r.nbkWeeks++;
      }
    }
    const nbkRows = rows.filter(r => r.nbk);
    const above = rows.filter(r => r.crown);
    if (above.length) {
      const next = Math.min(...above.map(r => r.points));
      for (const r of nbkRows) r.gapToSafety = next - r.points;
    }
    rows.nbkChange = {
      fixtureId: latest ? latest.id : null,
      current: nbkRows.map(r => r.player),
      joint: nbkRows.length > 1,
      everyone: nbkRows.length > 1 && nbkRows.length === rows.length,
      newcomers: rows.filter(r => r.nbk && !r.wasNbk).map(r => r.player),
      escaped: rows.filter(r => !r.nbk && r.wasNbk).map(r => r.player),
    };
    return rows;
  }

  // ---------- stats ----------
  function buildStats(model) {
    const { players, gameweeks, clubNames, season } = model;
    const scoring = season.scoring;
    const revealed = gameweeks.filter(g => g.deadlinePassed);
    const picks = [];
    for (const g of revealed) {
      for (const f of g.fixtures) {
        for (const p of players) {
          const c = f.picks[p].confirmed;
          if (c) picks.push({ player: p, gw: g, f, home: c.home, away: c.away, points: c.points });
        }
      }
    }
    const finishedPicks = picks.filter(x => x.f.finished);
    const finishedFixtures = revealed.flatMap(g => g.fixtures).filter(f => f.finished);
    const actualAvgGoals = finishedFixtures.length
      ? round1(finishedFixtures.reduce((s, f) => s + f.homeScore + f.awayScore, 0) / finishedFixtures.length)
      : null;

    const perPlayer = {};
    const clubBacking = {};
    for (const p of players) {
      const mine = picks.filter(x => x.player === p);
      const mineDone = finishedPicks.filter(x => x.player === p);
      const scoreCounts = {};
      for (const x of mine) {
        const k = `${x.home}-${x.away}`;
        scoreCounts[k] = (scoreCounts[k] || 0) + 1;
      }
      const fav = Object.entries(scoreCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] || null;

      // scoring streaks, in kickoff order
      const ordered = mineDone.slice().sort((a, b) => toMs(a.f.kickoffUtc) - toMs(b.f.kickoffUtc));
      let longest = 0, run = 0;
      for (const x of ordered) {
        run = x.points > 0 ? run + 1 : 0;
        longest = Math.max(longest, run);
      }
      let current = 0, blank = 0;
      for (let i = ordered.length - 1; i >= 0 && ordered[i].points > 0; i--) current++;
      for (let i = ordered.length - 1; i >= 0 && ordered[i].points === 0; i--) blank++;

      const early = revealed
        .map(g => ({ g, at: toMs(g.submissions[p].submittedAt) }))
        .filter(x => x.at != null)
        .map(x => (toMs(x.g.deadlineUtc) - x.at) / 3600000);

      const misses = mineDone.map(x => ({
        x, miss: Math.abs(x.home - x.f.homeScore) + Math.abs(x.away - x.f.awayScore),
      })).sort((a, b) => b.miss - a.miss);

      clubBacking[p] = {};
      const clubPoints = {};
      for (const tla of season.tracked) {
        const involved = mine.filter(x => x.f.homeTla === tla || x.f.awayTla === tla);
        const tally = { picks: involved.length, win: 0, draw: 0, loss: 0 };
        for (const x of involved) {
          const o = outcome(x.home, x.away);
          const isHome = x.f.homeTla === tla;
          if (o === "D") tally.draw++;
          else if ((o === "H") === isHome) tally.win++;
          else tally.loss++;
        }
        tally.winPct = pct(tally.win, tally.picks);
        clubBacking[p][tla] = tally;
        const done = involved.filter(x => x.f.finished);
        clubPoints[tla] = { games: done.length, points: done.reduce((s, x) => s + x.points, 0) };
      }

      perPlayer[p] = {
        picks: mine.length,
        finishedPicks: mineDone.length,
        exact: mineDone.filter(x => x.points === scoring.exact).length,
        correctResults: mineDone.filter(x => x.points > 0).length,
        accuracyPct: pct(mineDone.filter(x => x.points > 0).length, mineDone.length),
        avgGoalsPredicted: mine.length ? round1(mine.reduce((s, x) => s + x.home + x.away, 0) / mine.length) : null,
        drawPct: pct(mine.filter(x => x.home === x.away).length, mine.length),
        favouriteScore: fav ? { score: fav[0], times: fav[1] } : null,
        submittedLast: revealed.filter(g => g.lastSubmitters.includes(p) && g.submissions[p].status === "submitted").length,
        avgHoursEarly: early.length ? round1(early.reduce((s, h) => s + h, 0) / early.length) : null,
        currentStreak: current,
        blankStreak: blank,
        longestStreak: longest,
        biggestMiss: misses[0] && misses[0].miss > 0
          ? { goals: misses[0].miss, home: misses[0].x.f.home, away: misses[0].x.f.away, pick: `${misses[0].x.home}-${misses[0].x.away}`, actual: `${misses[0].x.f.homeScore}-${misses[0].x.f.awayScore}` }
          : null,
        clubPoints,
      };
    }

    // contrarian: result differs from a majority of the other players
    for (const p of players) {
      let eligible = 0, against = 0, againstHits = 0;
      for (const x of picks.filter(y => y.player === p)) {
        const others = players.filter(o => o !== p).map(o => x.f.picks[o].confirmed).filter(Boolean);
        if (others.length < 2) continue;
        const counts = { H: 0, D: 0, A: 0 };
        others.forEach(o => { counts[outcome(o.home, o.away)]++; });
        const [maj, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
        if (n <= others.length / 2) continue;
        eligible++;
        if (outcome(x.home, x.away) !== maj) {
          against++;
          if (x.f.finished && x.points > 0) againstHits++;
        }
      }
      Object.assign(perPlayer[p], { contrarianPct: pct(against, eligible), contrarianPicks: against, contrarianHits: againstHits });
    }

    const pairs = [];
    for (let i = 0; i < players.length; i++) {
      for (let j = i + 1; j < players.length; j++) {
        const a = players[i], b = players[j];
        let n = 0, sameScore = 0, sameResult = 0;
        for (const g of revealed) {
          for (const f of g.fixtures) {
            const pa = f.picks[a].confirmed, pb = f.picks[b].confirmed;
            if (!pa || !pb) continue;
            n++;
            if (pa.home === pb.home && pa.away === pb.away) sameScore++;
            if (outcome(pa.home, pa.away) === outcome(pb.home, pb.away)) sameResult++;
          }
        }
        pairs.push({ a, b, games: n, sameScore, sameResult, sameScorePct: pct(sameScore, n), sameResultPct: pct(sameResult, n) });
      }
    }

    const club = tla => clubNames[tla] || tla;
    const headlines = [];
    const add = (id, emoji, title, text, player = null, tone = "neutral") => headlines.push({ id, emoji, title, text, player, tone });
    const best = (key, dir = 1, filter = () => true) => {
      const cand = players.filter(p => perPlayer[p][key] != null && filter(p));
      if (!cand.length) return null;
      const target = dir > 0 ? Math.max(...cand.map(p => perPlayer[p][key])) : Math.min(...cand.map(p => perPlayer[p][key]));
      const who = cand.filter(p => perPlayer[p][key] === target);
      return { who, value: target };
    };
    const names = who => who.length === 1 ? who[0] : `${who.slice(0, -1).join(", ")} and ${who[who.length - 1]}`;

    // The Goldfish says 2-1 to the home team every single time.
    if (finishedFixtures.length) {
      const fish = finishedFixtures.reduce((s, f) => s + pointsFor([2, 1], [f.homeScore, f.awayScore], scoring), 0);
      const top = Math.max(...model.table.map(r => r.points));
      const leaders = model.table.filter(r => r.points === top).map(r => r.player);
      const verb = leaders.length > 1 ? "are" : "is";
      add("goldfish", "🐠", "The Goldfish", `Forgets everything and says 2-1 to the home team every game. It would have ${fish} point${fish === 1 ? "" : "s"}. ` +
        (fish === top ? `${names(leaders)} ${verb} level with it.`
          : fish > top ? `${names(leaders)} ${leaders.length > 1 ? "lead" : "leads"} the table with ${top}.`
            : `${names(leaders)} ${verb} beating it with ${top}.`), null, fish > top ? "bad" : "neutral");
    }

    if (finishedPicks.length) {
      const sharp = best("exact");
      if (sharp && sharp.value > 0) {
        add("sharpshooter", "🎯", "Sharpshooter", `${names(sharp.who)} ${sharp.who.length > 1 ? "have" : "has"} nailed ${sharp.value} exact score${sharp.value === 1 ? "" : "s"}.`, sharp.who.length === 1 ? sharp.who[0] : null, "good");
      } else {
        add("sharpshooter", "🎯", "Sharpshooter", "Nobody has nailed an exact score yet.", null, "neutral");
      }
      const acc = best("accuracyPct", 1, p => perPlayer[p].finishedPicks > 0);
      if (acc) add("accuracy", "🧠", "Ball knowledge", `${names(acc.who)} called the right result ${acc.value}% of the time.`, acc.who.length === 1 ? acc.who[0] : null, "good");
      const worst = best("accuracyPct", -1, p => perPlayer[p].finishedPicks > 0);
      if (worst && acc && worst.value !== acc.value) add("negative", "🙈", "Negative ball knowledge", `${names(worst.who)} called the right result just ${worst.value}% of the time.`, worst.who.length === 1 ? worst.who[0] : null, "bad");
    }

    const opt = best("avgGoalsPredicted", 1);
    if (opt && actualAvgGoals != null) add("optimist", "🎆", "Goal-fest merchant", `${names(opt.who)} predict${opt.who.length > 1 ? "" : "s"} ${opt.value} goals a game. Reality: ${actualAvgGoals}.`, opt.who.length === 1 ? opt.who[0] : null, "neutral");
    const pess = best("avgGoalsPredicted", -1);
    if (pess && opt && pess.value !== opt.value) add("pessimist", "🧱", "Expects a bore draw", `${names(pess.who)} predict${pess.who.length > 1 ? "" : "s"} only ${pess.value} goals a game.`, pess.who.length === 1 ? pess.who[0] : null, "neutral");

    const draws = best("drawPct", 1, p => perPlayer[p].picks > 0);
    if (draws && draws.value > 0) add("draws", "🤝", "Draw merchant", `${names(draws.who)} tip${draws.who.length > 1 ? "" : "s"} a draw ${draws.value}% of the time.`, draws.who.length === 1 ? draws.who[0] : null, "neutral");

    const favs = players.filter(p => perPlayer[p].favouriteScore && perPlayer[p].favouriteScore.times > 1)
      .sort((a, b) => perPlayer[b].favouriteScore.times - perPlayer[a].favouriteScore.times);
    if (favs.length) {
      const p = favs[0], f = perPlayer[p].favouriteScore;
      add("favourite", "🔁", "Comfort pick", `${p}'s go-to scoreline is ${f.score}, picked ${f.times} times.`, p, "neutral");
    }

    // loyalty: most extreme club win-backing per player (needs 2+ picks)
    for (const p of players) {
      const options = season.tracked
        .map(tla => ({ tla, ...clubBacking[p][tla] }))
        .filter(t => t.picks >= 2)
        .sort((a, b) => Math.abs(b.winPct - 50) - Math.abs(a.winPct - 50) || b.picks - a.picks);
      if (options.length) {
        const t = options[0];
        add(`loyalty-${p}`, t.winPct >= 50 ? "📣" : "🥶", t.winPct >= 50 ? "True believer" : "No faith", `${p} picks ${club(t.tla)} to win ${t.winPct}% of the time (${t.win} of ${t.picks}).`, p, "neutral");
      }
    }

    const contra = best("contrarianPct", 1, p => perPlayer[p].contrarianPicks > 0);
    if (contra) {
      const p = contra.who[0];
      add("contrarian", "🦄", "Contrarian", `${p} goes against the group ${contra.value}% of the time. It's paid off ${perPlayer[p].contrarianHits} time${perPlayer[p].contrarianHits === 1 ? "" : "s"}.`, p, "neutral");
    }

    const twins = pairs.filter(x => x.games >= 3).sort((a, b) => b.sameScorePct - a.sameScorePct || b.sameResultPct - a.sameResultPct)[0];
    if (twins && twins.sameScore > 0) add("twins", "👯", "Great minds", `${twins.a} and ${twins.b} picked the identical score in ${twins.sameScore} of ${twins.games} games.`, null, "neutral");

    for (const p of players) {
      const entries = season.tracked
        .map(tla => ({ tla, ...perPlayer[p].clubPoints[tla] }))
        .filter(x => x.games >= 2)
        .map(x => ({ ...x, ppg: x.points / x.games }));
      if (entries.length < 2) continue;
      entries.sort((a, b) => b.ppg - a.ppg);
      const top = entries[0], low = entries[entries.length - 1];
      if (top.ppg > low.ppg) {
        perPlayer[p].bestClub = { tla: top.tla, name: club(top.tla), ppg: round1(top.ppg), games: top.games };
        perPlayer[p].worstClub = { tla: low.tla, name: club(low.tla), ppg: round1(low.ppg), games: low.games };
      }
    }

    // kiss of death: the club that lets someone down most when they back it to win
    const kisses = [];
    for (const p of players) {
      const backed = {};
      for (const x of finishedPicks.filter(y => y.player === p && y.home !== y.away)) {
        const side = outcome(x.home, x.away), t = (backed[side === "H" ? x.f.home : x.f.away] ||= { games: 0, won: 0 });
        t.games++;
        if (outcome(x.f.homeScore, x.f.awayScore) === side) t.won++;
      }
      for (const [team, t] of Object.entries(backed)) kisses.push({ p, team, ...t, net: t.games - 2 * t.won });
    }
    const worstKiss = Math.max(0, ...kisses.map(k => k.net));
    if (worstKiss >= 2) {
      const tied = kisses.filter(k => k.net === worstKiss);
      add("kiss", "💋", "Kiss of death", tied.map(k => `${k.p} backed ${k.team} ${k.games} times. They won ${k.won || "none"} of them.`).join(" "), tied.length === 1 ? tied[0].p : null, "bad");
    }

    const hot = best("currentStreak", 1);
    if (hot && hot.value >= 2) add("streak", "🔥", "On fire", `${names(hot.who)} ${hot.who.length > 1 ? "have" : "has"} scored in ${hot.value} games in a row.`, hot.who.length === 1 ? hot.who[0] : null, "good");
    const cold = best("blankStreak", 1);
    if (cold && cold.value >= 3) add("cold", "🧊", "Ice cold", `${names(cold.who)} ${cold.who.length > 1 ? "haven't" : "hasn't"} scored in ${cold.value} games.`, cold.who.length === 1 ? cold.who[0] : null, "bad");

    const miss = players.filter(p => perPlayer[p].biggestMiss).sort((a, b) => perPlayer[b].biggestMiss.goals - perPlayer[a].biggestMiss.goals)[0];
    if (miss && perPlayer[miss].biggestMiss.goals >= 4) {
      const m = perPlayer[miss].biggestMiss;
      add("howler", "🤡", "Howler", `${miss}'s ${m.pick} for ${m.home} v ${m.away} (${m.actual}) was out by ${m.goals} goals.`, miss, "bad");
    }

    const late = best("avgHoursEarly", -1);
    const earlyBird = best("avgHoursEarly", 1);
    if (late) add("lastminute", "⏰", "Last-minute merchant", `${names(late.who)} submit${late.who.length > 1 ? "" : "s"} ${late.value}h before the deadline on average.`, late.who.length === 1 ? late.who[0] : null, "neutral");
    if (earlyBird && late && earlyBird.value !== late.value) add("earlybird", "🐦", "Early bird", `${names(earlyBird.who)} submit${earlyBird.who.length > 1 ? "" : "s"} ${earlyBird.value}h before the deadline on average.`, earlyBird.who.length === 1 ? earlyBird.who[0] : null, "good");

    for (const r of model.funTable.filter(x => x.delta > 0)) {
      add(`fun-${r.player}`, "👻", "Ghost points", `If late and unconfirmed picks counted, ${r.player} would have ${r.delta} more point${r.delta === 1 ? "" : "s"}.`, r.player, "bad");
    }

    const mostNbk = Math.max(...model.table.map(r => r.nbkWeeks));
    if (mostNbk > 0) {
      const tied = model.table.filter(r => r.nbkWeeks === mostNbk).map(r => r.player);
      add("nbkweeks", "🫠", "Weekly NBK", `${names(tied)} ${tied.length === 1 ? "has" : "have"} finished bottom of ${mostNbk} gameweek${mostNbk === 1 ? "" : "s"}.`, tied.length === 1 ? tied[0] : null, "bad");
    }

    return { headlines, perPlayer, clubBacking, pairs, actualAvgGoals, sampleSize: finishedPicks.length };
  }

  return {
    DEFAULT_SCORING,
    toMs,
    londonDate,
    outcome,
    pointsFor,
    isFinished,
    lastSubmittersFor,
    submissionAdvice,
    buildModel,
  };
});
