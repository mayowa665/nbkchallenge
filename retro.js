/*
 * NBK Challenge: the 90s views. Wacky race and vidiprinter (Table), teletext (Gameweeks), pinball
 * (Reveal), the vehicles on the trump cards and the versus fight (Stats). app.js decides when each one
 * shows; nothing here loads data. The plan*() functions are pure, so Node can test them.
 */
(function () {
  "use strict";

  const INK = "#14221B";
  const range = n => Array.from({ length: n }, (_, i) => i);

  // ---------- what each view shows ----------

  /** Where each player sits on the road, as % of its width. The gap grows with the points gap. */
  function planRace(table) {
    const points = table.map(r => r.points);
    const lead = Math.max(...points), gap = lead - Math.min(...points);
    const spread = gap ? 24 + 22 * Math.min(1, gap / 12) : 0;
    return Object.fromEntries(table.map(r => [r.player, {
      left: gap ? Math.round((48 - spread * (lead - r.points) / gap) * 10) / 10 : 24,
      leader: gap > 0 && r.points === lead,
    }]));
  }

  /**
   * What the banana button does for whoever is using this phone. Not NBK: you drop them on everyone
   * behind you. NBK: you may only aim at someone who isn't, and it backfires. No name chosen on this
   * phone: the leader drops them. Null when there's nobody to aim at.
   */
  function planBananas(table, viewer) {
    const me = table.find(r => r.player === viewer);
    if (me && me.nbk) {
      const targets = table.filter(r => !r.nbk).map(r => r.player);
      return targets.length ? { from: viewer, targets, backfires: true } : null;
    }
    const from = me || table.reduce((a, b) => (b.points > a.points ? b : a));
    const targets = table.filter(r => r.points < from.points).map(r => r.player);
    return targets.length ? { from: from.player, targets, backfires: false } : null;
  }

  /** The ball's route through a gameweek: per finished game, who gets a bumper hit and how many. */
  function planPinball(m, gw) {
    const games = gw.fixtures.filter(f => f.finished).map(f => ({
      home: f.home, away: f.away, score: `${f.homeScore}-${f.awayScore}`,
      hits: m.players.map(p => ({ player: p, points: f.picks[p].counted ? f.picks[p].confirmed.points : 0 })).filter(x => x.points > 0),
    }));
    const low = Math.min(...m.players.map(p => gw.points[p]));
    return {
      games, exact: m.season.scoring.exact, finished: games.length === gw.fixtures.length,
      bottom: m.players.filter(p => gw.points[p] === low),
      tilt: m.players.filter(p => ["missed", "void"].includes(gw.compliance[p].state)),
    };
  }

  const pad = (text, n) => String(text).slice(0, n).padEnd(n);
  const code = name => name.toUpperCase().slice(0, 3);

  /**
   * One teletext page as lines of [colour class, text] pieces, 40 columns wide.
   * Page 0 is the table; page n is the nth gameweek. `t` has app.js's names and formatting.
   */
  function planTeletext(m, page, t) {
    const lines = [], line = (...parts) => lines.push(parts), gap = () => line(["", " "]);
    const title = text => { lines.push([["title", pad(` ${text}`, 40)]]); gap(); };
    const row = cell => line(...m.players.slice(0, 4).map((p, i) => cell(p, i)).flat());
    if (!page) {
      title("LEAGUE TABLE");
      line(["c", pad("   PLAYER          EXACT  RESULT   PTS", 40)]);
      gap();
      for (const r of m.table) {
        line([r.nbk ? "" : "y", ` ${r.rank} ${pad(t.name(r.player).toUpperCase(), 16)}${pad(r.exact, 7)}${pad(r.results, 9)}${pad(r.points, 3)}`], ["r", r.nbk ? "◄" : ""]);
        gap();
      }
      line(["r", " ◄ NEGATIVE BALL KNOWLEDGE"]);
      gap();
      line(["g", ` ${m.progress.finished} OF ${m.progress.total} GAMES PLAYED`]);
      return lines;
    }
    const gw = m.gameweeks[page - 1];
    title(`${gw.label.toUpperCase()}${gw.status === "complete" ? " RESULTS" : gw.status === "live" ? " LIVE" : ""}`);
    if (!gw.deadlinePassed) line(["c", ` DEADLINE ${t.when(gw.deadlineUtc).toUpperCase()}`]), gap();
    let provisional = false;
    for (const f of gw.fixtures) {
      const scored = f.homeScore != null && f.awayScore != null && f.kickedOff;
      line(["", f.home.slice(0, 16).padStart(16)],
        [f.live ? "r" : "y", (scored ? `${f.homeScore}-${f.awayScore}` : "v").padStart(4).padEnd(5)],
        ["c", f.away.slice(0, 16)]);
      if (!scored) line(["g", " ".repeat(Math.max(0, 18 - Math.floor(t.when(f.kickoffUtc).length / 2))) + t.when(f.kickoffUtc)]);
      if (gw.deadlinePassed) row(p => {
        const slot = f.picks[p], pick = slot.shown;
        const points = pick && slot.counted && scored ? pick.points ?? t.live(pick, f) : null;
        if (pick && slot.counted && scored && f.live) provisional = true;
        const text = pick ? `${pick.home}-${pick.away}` : " - ";
        const after = points ? `+${points}` : pick && slot.shownKind === "fun" ? " F" : pick && !slot.counted ? " V" : "";
        return [["m", `${code(t.name(p))} `], [points === m.season.scoring.exact ? "y flash" : pick && !slot.counted ? "dim" : "", text],
          [points === m.season.scoring.exact ? "y" : points ? "g" : "dim", pad(after, 6 - text.length)]];
      });
      gap();
    }
    if (!gw.deadlinePassed) {
      const list = s => m.players.filter(p => (gw.submissions[p].status === "submitted") === s).map(p => t.name(p).toUpperCase()).join(" ") || "NOBODY";
      line(["g", " IN       "], ["", list(true)]);
      line(["r", " WAITING  "], ["", list(false)]);
      return lines;
    }
    const low = Math.min(...m.players.map(p => gw.points[p])), any = gw.fixtures.some(f => f.finished);
    line(["c", "WEEK TOTAL"]);
    row(p => [[any && gw.points[p] === low ? "r" : "y", pad(`${code(t.name(p))} ${gw.points[p]}`, 10)]]);
    const tags = { missed: "MISSED", void: "VOID" };
    if (m.players.some(p => tags[gw.compliance[p].state])) row(p => [["r", pad(tags[gw.compliance[p].state] || "", 10)]]);
    if (gw.fixtures.some(f => m.players.some(p => f.picks[p].fun || (f.picks[p].shown && !f.picks[p].counted)))) gap(), line(["dim", "F FUN  V VOID: NOT COUNTED"]);
    if (provisional) gap(), line(["g", "LIVE POINTS IF IT ENDS LIKE THIS"]);
    if (gw.status === "complete") {
      const who = m.players.filter(p => gw.points[p] === low).map(p => t.name(p).toUpperCase());
      gap();
      line(["r", `NBK THIS WEEK: ${who.length === m.players.length ? "EVERYONE" : who.join(who.length > 2 ? ", " : " AND ")}`]);
    }
    return lines;
  }

  /** Lines on the longest page, header included, so every page can be the same height. */
  const teletextLines = (m, t) => 1 + Math.max(...Array.from({ length: m.gameweeks.length + 1 }, (_, page) => planTeletext(m, page, t).length));

  // A game stays on the vidiprinter until about an hour after full time, so its FT line gets seen.
  const ON_AIR_MS = 3 * 3600000;
  const STUCK_MS = 6 * 3600000;   // still not finished by now: the result never arrived
  const SPELLED = { 7: "SEVEN", 8: "EIGHT", 9: "NINE", 10: "TEN" };   // big scores are spelled out, so nobody thinks it's a typo

  /**
   * What the vidiprinter types next. `seen` is what it had already typed (the last plan's `seen`, or {}).
   * Each line is { kind, text, rows? }: `rows` is the table as it stands once that line is out, live points included.
   */
  function planVidiprinter(m, seen, t) {
    const games = m.inPlay.flatMap(g => g.fixtures)
      .filter(f => f.kickedOff && m.now < Date.parse(f.kickoffUtc) + (f.live ? STUCK_MS : ON_AIR_MS))
      .sort((a, b) => Date.parse(a.kickoffUtc) - Date.parse(b.kickoffUtc) || a.id - b.id);
    const scored = f => f.homeScore != null && f.awayScore != null;
    const worth = (f, p) => { const s = f.picks[p]; return s.counted && scored(f) ? s.confirmed.points ?? t.live(s.confirmed, f) : 0; };
    const shown = {}, lines = [];
    for (const f of games) if (seen[f.id]) shown[f.id] = seen[f.id];

    // the league table already counts finished games: take these ones out, then add back what's been typed
    const standing = () => {
      const typed = Object.values(shown);
      const rows = m.table.map(r => ({
        player: r.player,
        points: r.points - games.reduce((s, f) => s + (f.finished ? worth(f, r.player) : 0), 0) + typed.reduce((s, x) => s + x.points[r.player], 0),
        live: typed.reduce((s, x) => s + (x.over ? 0 : x.points[r.player]), 0),
      })).sort((a, b) => b.points - a.points);   // stable, so level players keep the league table's order
      rows.forEach((r, i) => { r.rank = i && rows[i - 1].points === r.points ? rows[i - 1].rank : i + 1; });
      return rows;
    };
    const side = (rows, points) => rows.filter(r => r.points === points).map(r => r.player);
    const ends = rows => ({ TOP: side(rows, rows[0].points), BOTTOM: side(rows, rows[rows.length - 1].points) });
    const goals = n => (SPELLED[n] ? `${n} (${SPELLED[n]})` : n);

    let rows = standing();
    const start = rows;
    for (const f of games) {
      const old = shown[f.id], score = scored(f) ? `${f.homeScore}-${f.awayScore}` : "";
      if (old && old.score === score && old.over === f.finished) continue;
      const points = Object.fromEntries(m.players.map(p => [p, worth(f, p)]));
      shown[f.id] = { score, over: f.finished, points };
      lines.push({ kind: "score", text: (score ? `${f.home} ${goals(f.homeScore)} ${f.away} ${goals(f.awayScore)}${f.finished ? " FT" : ""}` : `${f.home} v ${f.away}: kick-off`).toUpperCase() });
      for (const p of m.players) {
        const change = points[p] - (old ? old.points[p] : 0);
        if (change) lines.push({ kind: "points", text: `  ${t.name(p).toUpperCase()} ${change > 0 ? "+" : "-"}${Math.abs(change)}${points[p] === m.season.scoring.exact ? " EXACT" : ""}` });
      }
      const was = ends(rows);
      rows = standing();
      const is = ends(rows);
      for (const end of ["TOP", "BOTTOM"]) {
        // new there, or no longer sharing it
        const fresh = is[end].filter(p => !was[end].includes(p) || (is[end].length === 1 && was[end].length > 1));
        if (!fresh.length || is[end].length === rows.length) continue;
        lines.push({ kind: "move", text: `  ${fresh.map(p => t.name(p).toUpperCase()).join(" & ")} ${is[end].length > 1 ? "JOINT" : "GOES"} ${end}` });
      }
      lines[lines.length - 1].rows = rows;
    }
    return { games, live: games.some(f => f.live), lines, seen: shown, start, rows };
  }

  /**
   * Two players' weeks as rounds. Winning a week by n points lands n hits, and the bars are sized so the
   * loser's always empties: whoever has more points in the league wins the fight.
   */
  function planVersus(m, a, b) {
    const rounds = m.gameweeks.filter(g => g.deadlinePassed && g.finishedCount > 0).map(g => {
      const points = [g.points[a], g.points[b]], gap = points[0] - points[1];
      const winner = gap ? (gap > 0 ? 0 : 1) : null;
      return { label: g.label, points, winner, hits: Math.abs(gap), exact: winner != null && g.exact[winner ? b : a] > 0 };
    });
    const taken = [1, 0].map(w => rounds.reduce((s, r) => s + (r.winner === w ? r.hits : 0), 0));   // hits each player takes
    const health = Math.max(...taken, 1);
    const down = taken.map(n => n === health && rounds.some(r => r.hits));
    const winner = down[0] === down[1] ? null : down[0] ? 1 : 0;
    const headline = winner != null ? (taken[winner] ? "K.O.!" : "Perfect!") : down[0] ? "Double K.O." : "Time up!";
    return { rounds, taken, health, down, winner, headline };
  }

  if (typeof module !== "undefined" && module.exports) { module.exports = { planRace, planBananas, planPinball, planTeletext, teletextLines, planVidiprinter, planVersus }; return; }

  // ---------- drawing ----------
  window.NBKRetro = function ({ h, art, token, faceMarkup, lookOf, lookStyle, nameOf, still, flipMount, format }) {
    const faceIn = (player, mood, x, y, scale) => {
      const look = lookOf(player);
      return `<g data-mood="${mood}" transform="translate(${x} ${y}) scale(${scale})" style="${lookStyle(player)}${look.faceInk ? `;--face-ink:${look.faceInk}` : ""}"><g class="face">${faceMarkup(look)}</g></g>`;
    };
    const line = `stroke="${INK}" stroke-width="3" stroke-linejoin="round"`;
    const wheel = (x, y, r) => `<g class="wheel"><circle cx="${x}" cy="${y}" r="${r}" fill="#2B2430" stroke="${INK}" stroke-width="2.5"/><circle cx="${x}" cy="${y}" r="${r * .45}" fill="#FFD23F"/><path d="M${x - r * .8} ${y}h${r * 1.6}" stroke="${INK}" stroke-width="2"/></g>`;
    /** Vehicles, 0-120 wide, facing right. `c` is the player's colour, `driver(x, y, scale)` their face. */
    const CARS = {
      bathtub: (c, driver) => driver(40, 2, .8) +
        `<path d="M8 38H114Q112 68 92 68H32Q10 68 8 38z" fill="#fff" ${line}/><path d="M12 50q3 18 22 18h58q14 0 19-18-46 12-99 0z" fill="${c}" opacity=".5"/><rect x="3" y="33" width="116" height="9" rx="4.5" fill="#fff" ${line}/>` +
        `<path d="M106 34V16q0-8-8-8h-5v8" fill="none" stroke="#FFB400" stroke-width="6"/><g fill="#E9FBFF" stroke="${INK}" stroke-width="2"><circle cx="24" cy="29" r="8"/><circle cx="36" cy="32" r="6"/><circle cx="14" cy="22" r="4"/><circle cx="86" cy="31" r="7"/></g>` + wheel(32, 72, 11) + wheel(92, 72, 11),
      "football boot": (c, driver) => driver(14, -2, .84) +
        `<path d="M10 34Q28 26 50 32L62 45Q88 47 106 55 118 60 114 70H14Q8 52 10 34z" fill="${c}" ${line}/><path d="M12 62h102q3 4 0 8H14z" fill="#fff" ${line}/><path d="M26 60L36 36l9 1-9 23z" fill="#fff"/><path d="M52 40l8-6m0 14l9-6m0 11l9-7" stroke="#fff" stroke-width="4" stroke-linecap="round"/>` + wheel(28, 76, 9) + wheel(62, 76, 9) + wheel(98, 76, 9),
      "rocket trolley": (c, driver) => `<path class="flame" d="M8 48L-12 40l7 11-9 9z" fill="#FFD23F" stroke="#E9743B" stroke-width="3"/><rect x="6" y="40" width="40" height="19" rx="9" fill="#E8E4EA" ${line}/><path d="M12 40l-7-9h12l7 9z" fill="${c}" ${line}/>` + driver(52, 0, .8) +
        `<path d="M34 32H112L102 64H46z" fill="${c}" ${line}/><path d="M50 32l6 32M66 32l3 32M82 32v32M97 32l-4 32M38 43h70M43 54h62" stroke="#fff" stroke-width="2.6"/><path d="M34 32L26 20H16" fill="none" stroke="${INK}" stroke-width="5" stroke-linecap="round"/>` + wheel(50, 74, 8) + wheel(98, 74, 8),
      toaster: (c, driver) => `<g class="toast-pop"><path d="M20 40V20q0-7 8-7h8q8 0 8 7v20z" fill="#F6C37A" stroke="${INK}" stroke-width="3"/><path d="M26 34V22h12v12z" fill="#FBE2B4"/></g>` + driver(54, -1, .8) +
        `<path d="M12 68V46q0-12 14-12h70q14 0 14 12v22z" fill="${c}" ${line}/><path d="M16 60h90" stroke="#fff" stroke-width="5"/><path d="M110 46h8v7" fill="none" stroke="${INK}" stroke-width="5" stroke-linecap="round"/><circle cx="96" cy="47" r="5" fill="#fff" ${line}/>` + wheel(34, 72, 11) + wheel(90, 72, 11),
    };
    const carName = player => (CARS[lookOf(player).car] ? lookOf(player).car : "bathtub");
    const car = (player, mood) => art("-16 -14 138 102", CARS[carName(player)](lookOf(player).colour, (x, y, s) => faceIn(player, mood, x, y, s)), { class: "car" });

    // --- race ---
    const tile = (w, height, body) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${height}">${body}</svg>`)}")`;
    const root = document.documentElement.style;
    root.setProperty("--race-far", tile(600, 110, `<path d="M0 110V72h60l14-40h96l16 40h70l10-20h64l12 20h50l20-60h84l18 60h86v38z" fill="#F2A65A"/><path d="M170 32l16 40v38h-40V32zM496 12l18 60v38h-46V12z" fill="#DD8646"/>`));
    root.setProperty("--race-near", tile(400, 84, `<path d="M0 84V60q60-34 130-10t130-6 140 16v24z" fill="#E2683A"/><g fill="#1F7A55"><rect x="78" y="8" width="13" height="52" rx="6.5"/><path d="M62 22v9q0 10 12 10h7v-7h-5q-6 0-6-5v-7zM108 16v11q0 10-12 10h-7v-7h5q6 0 6-5v-9z"/><rect x="300" y="26" width="11" height="38" rx="5"/></g>`));

    function buildRace(m, viewer) {
      const plan = planRace(m.table), bananas = planBananas(m.table, viewer);
      return h("div", { class: "race", style: `--n:${m.players.length}` },
        h("div", { class: "race-bg", "aria-hidden": "true" },
          h("i", { class: "race-sun" }), h("i", { class: "race-layer far" }), h("i", { class: "race-layer near" }), h("i", { class: "race-road" }), h("i", { class: "race-layer dash" })),
        h("ul", { class: "race-cars", "aria-label": "Wacky race standings" }, m.players.map((player, i) => {
          const row = m.table.find(r => r.player === player);
          return h("li", { class: "race-car", "data-flip": player, style: `left:${plan[player].left}%;--i:${i}` },
            car(player, row.nbk ? "sad" : "ok"),
            h("span", { class: "race-tag" }, `${nameOf(player)} ${row.points}`, h("span", { class: "sr-only" }, row.points === 1 ? " point" : " points"), row.nbk && h("b", {}, " NBK")));
        })),
        bananas && !still() && (!bananas.backfires ? h("button", { type: "button", class: "btn small race-banana", "data-banana": "" }, "Drop a banana")
          : bananas.targets.length === 1   // nobody to choose between, so the whole box is the button
          ? h("button", { type: "button", class: "race-banana aim", "data-banana": bananas.targets[0], "aria-label": `Drop a banana on ${nameOf(bananas.targets[0])}` }, "Drop a banana on", token(bananas.targets[0], "ok"))
          : h("div", { class: "race-banana aim", role: "group", "aria-label": "Drop a banana on" }, h("span", { "aria-hidden": "true" }, "Drop a banana on"),
            bananas.targets.map(p => h("button", { type: "button", "data-banana": p, "aria-label": nameOf(p) }, token(p, "ok"))))));
    }

    /** Everyone drives in from the left. Resolves once they've all arrived; rejects if it's restarted. */
    function driveIn(box) {
      if (still()) return Promise.reject();
      return Promise.all([...box.querySelectorAll(".race-car")].map((el, lane) => {
        for (const a of el.getAnimations()) a.cancel();
        const from = el.offsetLeft + el.offsetWidth;
        return el.animate([
          { transform: `translateX(${-from}px)` },
          { transform: `translateX(${-from * .35}px) rotate(-3deg)`, offset: .6 },
          { transform: "none" },
        ], { duration: 1200 + lane * 110, delay: lane * 90, easing: "cubic-bezier(.35,.05,.25,1)", fill: "backwards" }).finished;
      }));
    }

    const carOf = (box, player) => [...box.querySelectorAll(".race-car")].find(el => el.dataset.flip === player);
    const laneY = el => el.offsetTop + el.offsetHeight - 24;
    function peel(box, x, y) {
      const skin = h("i", { class: "race-skin", "aria-hidden": "true" }, art("0 0 34 24", `<path d="M17 3q2 9 14 15-9 5-14-3-5 8-14 3 12-6 14-15z" fill="#FFE14D" stroke="${INK}" stroke-width="2.5" stroke-linejoin="round"/>`));
      skin.style.left = `${x}px`;
      skin.style.top = `${y}px`;
      box.querySelector(".race-cars").append(skin);
      return skin;
    }
    /** A new throw takes over: cars still driving in arrive, and any banana in flight is gone. */
    function clearRoad(box) {
      for (const el of box.querySelectorAll(".race-car")) for (const a of el.getAnimations()) a.finish();
      for (const el of box.querySelectorAll(".race-skin")) { for (const a of el.getAnimations()) a.cancel(); el.remove(); }
    }
    const SPIN = [
      { transform: "none" }, { transform: "translateY(-30px) rotate(-200deg)", offset: .35 },
      { transform: "translateY(-8px) rotate(-390deg)", offset: .75 }, { transform: "rotate(-360deg)" },
    ];
    const spin = el => el.querySelector(".car").animate(SPIN, { duration: 900, easing: "ease-out" });

    /** Knocked back, a moment to feel it, then back to where the points put them. */
    function knock(el, distance, duration) {
      const push = -Math.min(distance, el.offsetLeft + 36);
      spin(el);
      el.animate([
        { transform: "none", easing: "cubic-bezier(.1, .7, .3, 1)" }, { transform: `translateX(${push}px)`, offset: .3 },
        { transform: `translateX(${push}px)`, offset: .62, easing: "ease-in-out" }, { transform: "none" },
      ], { duration });
    }

    /** One banana per target, and each target falls back. */
    function dropBananas(box, plan) {
      const from = plan && carOf(box, plan.from);
      if (!from || still()) return;
      clearRoad(box);
      plan.targets.map(p => carOf(box, p)).filter(Boolean).forEach((el, i) => {
        const to = el.offsetLeft + el.offsetWidth * .7, skin = peel(box, to, laneY(el));
        const slide = skin.animate([{ transform: `translateX(${from.offsetLeft - to}px)` }, { transform: "none" }], { duration: 950, delay: i * 160, fill: "backwards" });
        slide.onfinish = () => { skin.remove(); knock(el, 42, 2100); };
        slide.oncancel = () => skin.remove();
      });
    }

    /** NBK's go: the target hops over it, it bounces into NBK's own lane, and NBK is knocked back. */
    async function backfire(box, plan, target) {
      const me = carOf(box, plan.from), them = carOf(box, target);
      if (!me || !them || still()) return;
      clearRoad(box);
      const ahead = { x: Math.min(them.offsetLeft + them.offsetWidth + 14, box.clientWidth - 40), y: laneY(them) };
      const mine = { x: me.offsetLeft + me.offsetWidth * .8, y: laneY(me) };
      const skin = peel(box, ahead.x, ahead.y);
      const hop = (x, y, up, turn) => `translate(${x}px, ${y - up}px) rotate(${turn}deg)`;
      try {
        // thrown from NBK's car, over the top, to land just in front of the target
        const dx = mine.x - ahead.x, dy = mine.y - ahead.y;
        await skin.animate([
          { transform: hop(dx, dy, 0, 0), easing: "ease-out" },
          { transform: hop(dx / 2, dy / 2, 70, 200), easing: "ease-in", offset: .5 },
          { transform: "none" },
        ], { duration: 800 }).finished;
        // the target drives up and jumps it, while the banana slides underneath
        them.querySelector(".car").animate([
          { transform: "none", easing: "ease-out" }, { transform: "translate(12px, -46px) rotate(-10deg)", easing: "ease-in", offset: .5 }, { transform: "none" },
        ], { duration: 720 });
        await skin.animate([{ transform: "none" }, { transform: `translateX(${them.offsetLeft - ahead.x}px)` }], { duration: 620, fill: "forwards" }).finished;
        // and bounces into NBK's lane
        const back = them.offsetLeft - ahead.x;
        await skin.animate([
          { transform: hop(back, 0, 0, 0), easing: "ease-out" },
          { transform: hop((back + dx) / 2, dy / 2, 34, -180), easing: "ease-in", offset: .5 },
          { transform: hop(dx, dy, 0, -360) },
        ], { duration: 560, fill: "forwards" }).finished;
        skin.remove();
        knock(me, 80, 2900);   // your own banana is the biggest hit
      } catch (_) { /* the race was rebuilt or replayed part-way */ }
      skin.remove();
    }

    // --- teletext ---
    const LAST = m => m.gameweeks.length;
    function latestPage(m) {
      const gw = m.liveGameweek || m.previousGameweek || m.currentGameweek;
      return gw ? m.gameweeks.indexOf(gw) + 1 : 0;
    }
    /**
     * The set and its keys. They stay put while pages change: swapping them out, or a page of a different
     * height, makes Safari lose its place and jump up the page.
     */
    function buildTelly(m) {
      const key = (action, label) => h("button", { type: "button", class: `tt-key ${action}`, "data-tt": action }, label);
      return h("div", { class: "tv" },
        h("div", { class: "tv-screen" }, h("div", { class: "tt", style: `min-height:${(teletextLines(m, format) + .9).toFixed(1)}em` })),   // the title is 1.9 lines tall
        h("div", { class: "tt-keys" }, key("previous", "Previous"), key("next", "Next"), key("latest", "Latest"), key("table", "Table")));
    }
    /** What's on the screen. */
    function buildTeletext(m, page) {
      const n = 300 + page;
      return [
        h("div", { class: "tt-line" }, `P${n}   NBKFAX `, h("span", { class: "tt-num", "data-n": n }, n), "  ", h("span", { "data-clock": true, "aria-hidden": "true" })),
        planTeletext(m, page, format).map(parts => h("div", { class: `tt-line${parts[0][0] === "title" ? " title" : ""}` },
          parts[0][0] === "title" ? h("h3", {}, parts[0][1]) : parts.map(([cls, text]) => cls ? h("span", { class: cls }, text) : text))),
      ];
    }
    function teletextKeys(box, m, page) {
      box.querySelector(".previous").disabled = page <= 1;
      box.querySelector(".next").disabled = page >= LAST(m);
    }
    /** The page number spins, as it did, then the new page appears. */
    let spinning;
    function spinPage(box, to, show) {
      clearInterval(spinning);
      const num = box.querySelector(".tt-num");
      if (still() || !num) return show();
      let left = 5;
      spinning = setInterval(() => {
        if (left--) { num.textContent = 300 + to - left; return; }
        clearInterval(spinning);
        num.textContent = num.dataset.n;
        show();
      }, 70);
    }

    // --- pinball ---
    const SPOTS = [[92, 150], [262, 138], [112, 274], [244, 280]];
    const FLIPPER = { l: '<path d="M112 423q6-2 48 24-2 7-9 5l-41-11q-9-10 2-18z"', r: '<path d="M244 423q-6-2-48 24 2 7 9 5l41-11q9-10-2-18z"' };
    function buildPinball(m, gw) {
      const { tilt } = planPinball(m, gw);
      const field = '<rect width="360" height="500" fill="#123A6B"/><path d="M0 0h360v120Q300 26 180 26T0 120z" fill="#0C2A50"/><circle cx="178" cy="210" r="150" fill="#1B4F8F"/><circle cx="178" cy="210" r="96" fill="#123A6B"/>' +
        '<path d="M178 122l15 58 59-10-46 38 46 40-59-10-15 58-15-58-59 10 46-40-46-38 59 10z" fill="#E9B52C"/>' +
        [70, 130, 190, 250].map(x => `<rect x="${x - 3}" y="44" width="6" height="34" rx="3" fill="#FF5964"/>`).join("") + [100, 160, 220].map(x => `<circle cx="${x}" cy="60" r="8" fill="#FFD23F"/>`).join("") +
        `<path d="M0 340L62 402 112 424 100 446 0 408zM322 340L294 402 244 424 256 446 322 412z" fill="#FF5964" ${line}/><path d="M322 110V500" stroke="#F4EEE0" stroke-width="6"/><rect x="332" y="452" width="20" height="48" fill="#C9C3CF" ${line}/>` +
        `<path d="M110 500V470h136v30z" fill="${INK}"/><text x="178" y="492" text-anchor="middle" font-size="20">NBK</text>` +
        `<g class="flip l">${FLIPPER.l} fill="#FFD23F" ${line}/></g><g class="flip r">${FLIPPER.r} fill="#FFD23F" ${line}/></g>` +
        m.players.slice(0, 4).map((p, i) => {
          const [x, y] = SPOTS[i], out = tilt.includes(p);
          return `<g class="bump${out ? " tilt" : ""}"><circle cx="${x}" cy="${y + 5}" r="40" fill="${INK}"/><circle cx="${x}" cy="${y}" r="39" fill="#fff" ${line}/><circle cx="${x}" cy="${y}" r="32" fill="#FFE9A8"/>${faceIn(p, out ? "dizzy" : "ok", x - 26, y - 26, 1.08)}</g><text class="bump-score" x="${x}" y="${y + 62}" text-anchor="middle" font-size="19">${out ? "TILT" : 0}</text>`;
        }).join("") +
        '<g class="ball" transform="translate(342 440)"><circle r="10" fill="#D9DCE3" stroke="#14221B" stroke-width="2.5"/><circle cx="-3" cy="-3" r="3.4" fill="#fff"/></g>';
      return h("div", { class: "cab", "data-cab": gw.key },
        h("canvas", { class: "dmd", width: 768, height: 192, "aria-hidden": "true" }),
        art("0 0 360 500", field, { class: "playfield" }),
        h("button", { type: "button", class: "btn small", "data-launch": gw.key }, "Launch"));
    }

    const buffer = document.createElement("canvas");
    buffer.width = 128; buffer.height = 32;
    /** The orange dot display: draws text small, then shows each pixel as a dot. */
    function dots(cab, top, bottom) {
      cab.__dots = [top, bottom];
      const b = buffer.getContext("2d", { willReadFrequently: true }), out = cab.querySelector(".dmd").getContext("2d");
      b.fillStyle = "#000"; b.fillRect(0, 0, 128, 32);
      b.fillStyle = "#fff"; b.font = "20px VT323, monospace";
      [[top, 14], [bottom, 30]].forEach(([text, y]) => b.fillText(text.slice(0, 16), Math.round(64 - Math.min(16, text.length) * 4), y));
      const data = b.getImageData(0, 0, 128, 32).data;
      out.fillStyle = "#160A04"; out.fillRect(0, 0, 768, 192);
      for (const on of [false, true]) {
        out.fillStyle = on ? "#FFA21F" : "#38190A";
        out.beginPath();
        for (let y = 0; y < 32; y++) for (let x = 0; x < 128; x++) {
          if ((data[(y * 128 + x) * 4] > 110) !== on) continue;
          out.moveTo(x * 6 + 5.4, y * 6 + 3);
          out.arc(x * 6 + 3, y * 6 + 3, 2.4, 0, 7);
        }
        out.fill();
      }
    }
    /** A freshly built table has a blank display: put its attract message up. */
    function readyPinball(cab, label) {
      if (cab.__dots) return;
      dots(cab, label.toUpperCase(), "PRESS LAUNCH");
      if (document.fonts && document.fonts.load) document.fonts.load("20px VT323").then(() => { if (cab.isConnected) dots(cab, ...cab.__dots); }, () => {});
    }

    /** Plays the week back. Pressing the button again while it runs skips to the end. */
    async function playPinball(cab, m, gw) {
      if (cab.__run) { cab.__run.skip = true; return; }
      const run = cab.__run = { skip: still() };
      const plan = planPinball(m, gw), players = m.players.slice(0, 4);
      const ball = cab.querySelector(".ball"), scores = [...cab.querySelectorAll(".bump-score")], bumps = [...cab.querySelectorAll(".bump")];
      const button = cab.querySelector("[data-launch]");
      const over = () => run.skip || !cab.isConnected;
      const put = (x, y) => ball.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
      const wait = ms => new Promise(done => { const end = performance.now() + ms; (function check() { if (over() || performance.now() >= end) done(); else setTimeout(check, 40); })(); });
      let at = [342, 440];
      const move = (to, ms, arc) => new Promise(done => {
        const from = at; let start;
        at = to;
        requestAnimationFrame(function step(now) {
          start ??= now;
          const k = over() ? 1 : Math.min(1, (now - start) / ms);
          put(from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k - arc * 4 * k * (1 - k));
          if (k < 1) requestAnimationFrame(step); else done();
        });
      });
      const flick = side => {
        const el = cab.querySelector(`.flip.${side}`);
        el.classList.add("up");
        setTimeout(() => el.classList.remove("up"), 150);
      };
      const tally = players.map(() => 0);
      const show = i => { if (!plan.tilt.includes(players[i])) scores[i].textContent = tally[i]; };
      const short = p => code(nameOf(p));

      players.forEach((_, i) => show(i));
      button.textContent = "Skip";
      if (plan.tilt.length) { dots(cab, "TILT!", plan.tilt.map(short).join(" + ")); await wait(1100); }
      await move([342, 90], 420, 0);
      await move([160, 60], 420, 36);
      for (const [n, game] of plan.games.entries()) {
        if (over()) break;
        dots(cab, game.home.toUpperCase().slice(0, 16), `${game.score} ${game.away.toUpperCase()}`);
        await wait(300);
        for (const hit of game.hits) {
          const i = players.indexOf(hit.player);
          if (i < 0) continue;
          for (let k = 0; k < hit.points && !over(); k++) {
            await move([SPOTS[i][0] + (k % 2 ? -34 : 30), SPOTS[i][1] - 36], k ? 300 : 620, k ? 34 : 28);
            bumps[i].classList.remove("hit"); void bumps[i].getBoundingClientRect(); bumps[i].classList.add("hit");
            tally[i]++; show(i);
            dots(cab, `${short(hit.player)} +${hit.points}`, hit.points === plan.exact ? "EXACT SCORE!" : "RIGHT RESULT");
          }
        }
        if (!game.hits.length) { await move([178, 210], 500, 30); if (!over()) dots(cab, "NOBODY", "GOT THAT ONE"); }
        await wait(300);
        if (n < plan.games.length - 1) {
          const left = at[0] < 178;
          await move([left ? 146 : 210, 428], 600, 20);
          if (!over()) flick(left ? "l" : "r");
          await move([left ? 205 : 150, 170], 480, 30);
        }
      }
      if (plan.finished) await move([178, 520], 900, 10);
      players.forEach((p, i) => { tally[i] = gw.points[p]; show(i); });
      if (cab.isConnected) {
        if (!plan.finished) dots(cab, "MORE GAMES", "TO COME");
        else dots(cab, "DOWN THE DRAIN", plan.bottom.length === m.players.length ? "EVERYONE" : plan.bottom.map(short).join(" + "));
        run.skip = false;
        if (!still()) await wait(700);
        put(342, 440);
        button.textContent = "Launch again";
      }
      cab.__run = null;
    }

    // --- vidiprinter ---
    const pause = ms => new Promise(done => setTimeout(done, ms));
    const TAPE_LINES = 8;   // about what fits before it scrolls
    /** Keeps the printer up to date: types whatever has changed since last time, and hides it when no games are on. */
    function syncPrinter(box, m) {
      const plan = m && planVidiprinter(m, box.__printer ? box.__printer.seen : {}, format);
      if (!plan || !plan.games.length) {
        if (box.__printer) { box.__printer.queue.length = 0; box.__printer = null; box.replaceChildren(); }
        box.hidden = true;
        return false;
      }
      const week = m.inPlay.filter(g => g.fixtures.some(f => plan.games.includes(f))).map(g => g.label).join(" + ");
      const fresh = !box.__printer;
      if (fresh) {
        box.replaceChildren(h("div", { class: "vidi-head" }, h("h3", {}), h("span", {})),
          h("div", { class: "vidi-tape" }, h("div", { class: "vidi-lines", tabindex: "0", role: "group", "aria-label": "Everything typed so far" }), h("i", { class: "vidi-bar", "aria-hidden": "true" })),
          h("div", { class: "vidi-table" }), h("p", { class: "sr-only", role: "status" }));
        box.__printer = { queue: [], busy: false, follow: true };
        box.hidden = false;
        scrollTape(box, box.__printer);
        stand(box, plan.start);
      }
      if (fresh || plan.live) box.querySelector(".vidi-table").hidden = !plan.live;
      const p = box.__printer, [title, pill] = box.querySelector(".vidi-head").children;
      if (title.textContent !== week) title.textContent = week;
      pill.className = plan.live ? "live-pill" : "badge complete";
      const status = plan.live ? "Live" : "Full time";
      if (pill.textContent !== status) pill.replaceChildren(...(plan.live ? [h("span", { class: "dot pulse", "aria-hidden": "true" }), status] : [status]));
      Object.assign(p, { seen: plan.seen, rows: plan.rows, live: plan.live });
      if (plan.lines.length) box.querySelector("[role=status]").textContent = plan.lines.map(x => x.text.trim()).join(". ");
      p.queue.push(...plan.lines);
      print(box, p);
      return true;
    }
    /** The table if everything ended like this. Only while something's still being played. */
    function stand(box, rows) {
      flipMount(box.querySelector(".vidi-table"), () => [
        h("p", {}, "If it ends like this"),
        h("ol", {}, rows.map(r => h("li", { "data-flip": r.player },
          h("span", { class: "vidi-rank" }, r.rank), token(r.player, "ok"), h("span", {}, nameOf(r.player)),
          r.live > 0 && h("span", { class: "pts p1" }, `+${r.live}`), h("b", {}, r.points, h("span", { class: "sr-only" }, r.points === 1 ? " point" : " points"))))),
      ]);
    }
    /** Stays on the newest line until someone scrolls up to read back, then waits for them to return to the bottom. */
    function scrollTape(box, p) {
      const tape = box.querySelector(".vidi-lines"), bar = box.querySelector(".vidi-bar");
      // iPhones hide scrollbars until you scroll, so touch screens get one of our own
      const drawBar = () => {
        const { scrollTop, scrollHeight, clientHeight } = tape, spare = scrollHeight - clientHeight;
        bar.hidden = spare < 2;
        if (bar.hidden) return;
        const track = clientHeight - 12, size = Math.max(28, track * clientHeight / scrollHeight);
        bar.style.height = `${size}px`;
        bar.style.transform = `translateY(${(track - size) * Math.min(1, Math.max(0, scrollTop / spare))}px)`;
      };
      p.stick = () => { if (p.follow) tape.scrollTop = tape.scrollHeight; drawBar(); };
      tape.addEventListener("scroll", () => {
        if (!tape.clientHeight) return;   // on another tab
        p.follow = tape.scrollHeight - tape.clientHeight - tape.scrollTop < 12;
        drawBar();
      }, { passive: true });
      new ResizeObserver(p.stick).observe(tape);   // turning the phone, or coming back to this tab
    }
    async function print(box, p) {
      if (p.busy) return;
      p.busy = true;
      const tape = box.querySelector(".vidi-lines");
      while (p.queue.length && box.__printer === p) {
        const { kind, text, rows } = p.queue.shift(), line = h("div", { class: `vidi-${kind}` });
        // off screen, or a long backlog: only the end of it gets typed out
        const instant = still() || document.hidden || !box.offsetParent || p.queue.length >= TAPE_LINES - 1;
        tape.append(line);
        if (instant) line.textContent = text;
        else {
          const typed = document.createTextNode("");
          line.append(typed, h("i"));
          for (let n = 1; n <= text.length && box.__printer === p; n++) { typed.data = text.slice(0, n); p.stick(); if (text[n - 1] !== " ") await pause(24); }
          line.textContent = text;
        }
        p.stick();
        if (rows && box.__printer === p) stand(box, rows);
        if (!instant) await pause(rows ? 500 : 220);
      }
      p.busy = false;
      if (box.__printer !== p) return;
      stand(box, p.rows);
      box.querySelector(".vidi-table").hidden = !p.live;
    }

    // --- versus ---
    const limb = (d, w, colour) => [[w + 6, INK], [w, colour]].map(([width, stroke]) => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`).join("");
    const glove = (x, y) => `<circle cx="${x}" cy="${y}" r="13" fill="#E5232F" stroke="${INK}" stroke-width="3"/><path d="M${x - 6} ${y - 5}q5-4 10 0" fill="none" stroke="#FF9A9F" stroke-width="3" stroke-linecap="round"/>`;
    /** Facing right; the right-hand fighter is mirrored in CSS. */
    function fighter(player) {
      const kit = lookOf(player).colour;
      return art("0 0 130 172", `<ellipse cx="62" cy="166" rx="46" ry="6" fill="#0004"/><g class="vs-body">` +
        limb("M54 112L40 134 34 156", 12, "#fff") + limb("M72 112L90 132 88 156", 12, "#fff") +
        `<path d="M26 164v-8h14l8 8zM80 164v-8h14l10 8z" fill="${INK}" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>` +
        limb("M50 78L62 98 80 88", 11, kit) + glove(84, 84) +
        `<path d="M44 68q20-8 38 0l2 34H42z" fill="${kit}" ${line}/><path d="M42 100h42l4 22H66l-3-8-4 8H38z" fill="#fff" ${line}/>` +
        faceIn(player, "ok", 32, 4, 1.32) +
        `<g class="vs-arm">${limb("M76 80L90 100 102 88", 11, kit)}${glove(107, 83)}</g></g>`);
    }
    /** A back street at sunset, with a goal painted on the wall. */
    const STREET = (() => {
      const houses = range(8).map(i => {
        const x = i * 104 - 12, lit = on => (on ? "#FFD98A" : "#4A2446");
        return `<path d="M${x} 190l52-38 52 38v110H${x}z" fill="${i % 2 ? "#7A2F4A" : "#8D3A4F"}"/><path d="M${x + 66} 140h14v30h-14z" fill="#5C2440"/><path d="M${x + 20} 204h24v28h-24z" fill="${lit(i % 3)}"/><path d="M${x + 62} 204h24v28h-24z" fill="${lit(i % 3 !== 1)}"/>`;
      }).join("");
      const bricks = range(5).map(y => `<path d="M${(y % 2) * 31 - 20} ${262 + y * 18}h840" stroke="#B5543A" stroke-width="3" stroke-dasharray="56 6"/>`).join("");
      const lamp = x => `<path d="M${x} 262V84" stroke="${INK}" stroke-width="7"/><path d="M${x - 34} 62h68v28h-68z" fill="${INK}"/>` + [-22, 0, 22].map(dx => `<circle cx="${x + dx}" cy="76" r="8" fill="#FFF6C8"/>`).join("");
      return `<defs><linearGradient id="vs-sky" x2="0" y2="1"><stop stop-color="#E2553D"/><stop offset="1" stop-color="#FFC45C"/></linearGradient></defs><path fill="url(#vs-sky)" d="M0 0h800v300H0z"/><circle cx="400" cy="150" r="74" fill="#FFE9A0"/>${houses}${lamp(150)}${lamp(650)}` +
        `<path d="M0 252h800v98H0z" fill="#CF6A48"/>${bricks}<path d="M0 246h800v9H0z" fill="#8C3A2B"/><path d="M286 350v-82h228v82" fill="none" stroke="#fff" stroke-width="7"/><path d="M0 346h800v94H0z" fill="#59606B"/><path d="M0 346h800v8H0z" fill="#3D434D"/><path d="M0 398h800" stroke="#757D89" stroke-width="4" stroke-dasharray="70 40"/>`;
    })();
    const BALL = `<circle cx="20" cy="20" r="17" fill="#fff" ${line}/><path d="M20 12l8 6-3 9H15l-3-9z" fill="${INK}"/><path d="M20 12V4M28 18l7-3M25 27l5 7M15 27l-5 7M12 18l-7-3" stroke="${INK}" stroke-width="2.5"/>`;
    const POW = `<path d="M45 2l9 22 21-12-8 23 21 10-22 8 9 23-22-10-8 22-9-22-22 11 9-23L2 45l22-9-9-23 21 11z" fill="#FFE600" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/><circle cx="45" cy="45" r="13" fill="#fff"/>`;

    function buildVersus(m, pair) {
      const plan = planVersus(m, ...pair);
      const same = m.stats.pairs.find(x => pair.includes(x.a) && pair.includes(x.b));
      const corner = i => h("div", { class: "vs-corner" }, h("div", { class: "vs-bar" }, h("i")), h("div", { class: "vs-name" }, nameOf(pair[i])), h("div", { class: "vs-won" }));
      return h("section", { class: "stats-block versus", "aria-labelledby": "st-versus" },
        h("h3", { id: "st-versus" }, "Versus"),
        h("div", { class: "vs-pick", role: "group", "aria-label": "Pick two players" }, m.players.map((p, i) => {
          const at = pair.indexOf(p);
          return h("button", { type: "button", id: `fighter-${i}`, "data-fighter": p, "aria-pressed": String(at >= 0) }, token(p, "ok"), nameOf(p), at >= 0 && h("span", { class: "vs-slot", "aria-hidden": "true" }, `${at + 1}P`));
        })),
        h("div", { class: "vs-stage", "aria-hidden": "true" },
          art("0 0 800 440", STREET, { class: "vs-street", preserveAspectRatio: "xMidYMax slice" }),
          h("div", { class: "vs-hud" }, corner(0), h("div", { class: "vs-week" }, "Week", h("b", {}, plan.rounds[0].label.replace(/\D+/g, ""))), corner(1)),
          pair.map((p, i) => h("div", { class: `vs-fighter ${i ? "right" : "left"}` }, fighter(p))),
          art("0 0 40 40", BALL, { class: "vs-ball" }), art("0 0 90 90", POW, { class: "vs-pow" }),
          h("div", { class: "vs-msg" })),
        h("p", { class: "sr-only", role: "status" }),
        h("button", { type: "button", class: "btn small", id: "vs-fight", "data-fight": "" }, "Fight"),
        h("ol", { class: "vs-rounds", "aria-label": `Points each week, ${nameOf(pair[0])} then ${nameOf(pair[1])}` }, plan.rounds.map(r =>
          h("li", {}, h("span", {}, r.label), h("b", {}, `${r.points[0]}–${r.points[1]}`), h("span", {}, r.winner == null ? "Draw" : nameOf(pair[r.winner]))))),
        same && same.games > 0 && h("p", { class: "vs-same" }, `Picked the same result ${same.sameResultPct}% of the time (${same.sameResult} of ${same.games}), and the same score ${same.sameScorePct}% (${same.sameScore} of ${same.games}).`));
    }

    /** Handles on one drawn fight, and the few things that change on it. */
    function ring(box, m, pair) {
      const all = s => [...box.querySelectorAll(s)], msg = box.querySelector(".vs-msg");
      const men = all(".vs-fighter"), bars = all(".vs-bar i"), won = all(".vs-won"), plan = planVersus(m, ...pair);
      const mood = (i, x) => men[i].querySelector("[data-mood]").setAttribute("data-mood", x);
      return {
        men, plan, mood, stage: box.querySelector(".vs-stage"), ball: box.querySelector(".vs-ball"), pow: box.querySelector(".vs-pow"),
        say(text, small) {
          msg.replaceChildren(text, ...(small ? [h("small", {}, small)] : []));
          msg.classList.remove("pop"); void msg.offsetWidth; msg.classList.add("pop");
        },
        health: taken => bars.forEach((bar, i) => { bar.style.transform = `scaleX(${1 - taken[i] / plan.health})`; }),
        week: r => { box.querySelector(".vs-week b").textContent = r.label.replace(/\D+/g, ""); },
        /** Rounds won: a dot each, or a count once there are too many to fit. */
        wins: n => won.forEach((el, i) => el.replaceChildren(...(n[i] > 5 ? [h("i"), `×${n[i]}`] : range(n[i]).map(() => h("i"))))),
        reset() { men.forEach((el, i) => { el.className = `vs-fighter ${i ? "right" : "left"}`; mood(i, "ok"); }); },
      };
    }
    /** Straight to the result. */
    function settleVersus(box, m, pair) {
      const r = ring(box, m, pair), { plan } = r, names = pair.map(nameOf);
      r.reset();
      r.health(plan.taken);
      r.week(plan.rounds[plan.rounds.length - 1]);
      r.wins([0, 1].map(i => plan.rounds.filter(x => x.winner === i).length));
      plan.down.forEach((out, i) => { if (out) { r.men[i].classList.add("ko"); r.mood(i, "dizzy"); } });
      if (plan.winner != null) { r.men[plan.winner].classList.add("won"); r.mood(plan.winner, "happy"); }
      const small = plan.winner != null ? `${names[plan.winner]} wins` : plan.down[0] ? "All square" : "Nobody landed a hit";
      r.say(plan.headline, small);
      box.querySelector("[role=status]").textContent = `${names.join(" v ")}: ${plan.headline} ${small}`;
      box.querySelector("[data-fight]").textContent = "Rematch";
    }
    /** Plays every week as a round. Pressing the button again while it runs skips to the result. */
    async function playVersus(box, m, pair) {
      const stage = box.querySelector(".vs-stage");
      if (!stage) return;
      if (stage.__run) { stage.__run.skip = true; return; }
      if (still() || typeof stage.animate !== "function") { settleVersus(box, m, pair); return; }
      const run = stage.__run = { skip: false };
      stage.classList.add("on");
      const r = ring(box, m, pair), { plan, men } = r;
      const over = () => run.skip || !stage.isConnected;
      const pace = Math.max(.4, Math.min(1, 5 / plan.rounds.length));   // a long season fights faster
      const wait = async ms => { for (const end = performance.now() + ms * pace; !over() && performance.now() < end;) await pause(Math.min(40, Math.max(0, end - performance.now()))); };
      const taken = [0, 0], wins = [0, 0];
      const hit = (who, n) => {
        taken[who] += n;
        men[who].classList.remove("ouch"); void men[who].offsetWidth; men[who].classList.add("ouch");
        r.mood(who, "shock");
        r.pow.style.left = who ? "64%" : "11%";
        r.pow.classList.remove("on"); void r.pow.getBoundingClientRect(); r.pow.classList.add("on");
        r.health(taken);
      };
      box.querySelector("[data-fight]").textContent = "Skip";
      r.reset(); r.health(taken); r.wins(wins); r.week(plan.rounds[0]);
      r.say(pair.map(nameOf).join(" v "));
      await wait(1000);
      for (const round of plan.rounds) {
        if (over()) break;
        r.week(round);
        r.say(round.label, round.points.join("–"));
        await wait(900);
        if (over()) break;
        if (round.winner == null) {
          men.forEach(el => el.classList.add("clash"));
          await wait(240);
          r.say("Blocked!");
          await wait(450);
          men.forEach(el => el.classList.remove("clash"));
          await wait(350);
          continue;
        }
        const att = men[round.winner], other = 1 - round.winner;
        let left = round.hits;
        if (round.exact) {
          r.say("Exact score!");
          att.classList.add("kick");
          const w = stage.clientWidth, from = round.winner ? .66 : .24, to = round.winner ? .16 : .7;
          const at = (x, s, turn) => ({ opacity: 1, transform: `translateX(${x * w}px) scale(${s}) rotate(${turn}deg)` });
          const shot = r.ball.animate([at(from, .5, 0), at(to, 1.5, round.winner ? -720 : 720)], { duration: 520 * Math.max(.6, pace), easing: "ease-in" });
          await shot.finished.catch(() => {});
          if (over()) break;
          const n = Math.min(m.season.scoring.exact, left);
          left -= n;
          hit(other, n);
          await wait(600);
          att.classList.remove("kick");
        }
        r.say("");
        while (left-- > 0 && !over()) {
          att.classList.add("go");
          await wait(210);
          if (over()) break;
          hit(other, 1);
          await wait(260);
          att.classList.remove("go");
          await wait(230);
        }
        if (over()) break;
        wins[round.winner]++;
        r.wins(wins);
        men[other].classList.remove("ouch");
        r.mood(other, "ok");
        await wait(250);
      }
      stage.__run = null;
      stage.classList.remove("on");
      if (stage.isConnected) settleVersus(box, m, pair);
    }

    return { syncPrinter, buildVersus, settleVersus, playVersus, car, carName, buildRace, driveIn, dropBananas, backfire, buildTelly, buildTeletext, teletextKeys, latestPage, spinPage, buildPinball, readyPinball, playPinball };
  };
  window.NBKRetro.planBananas = planBananas;
})();
