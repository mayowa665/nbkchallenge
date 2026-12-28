/*
 * NBK Challenge: the 90s views. Wacky race (Table), teletext (Gameweeks), pinball (Reveal) and
 * the vehicles on the trump cards (Stats). app.js decides when each one shows; nothing here
 * loads data or works out points. The three plan*() functions are pure, so Node can test them.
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

  if (typeof module !== "undefined" && module.exports) { module.exports = { planRace, planBananas, planPinball, planTeletext, teletextLines }; return; }

  // ---------- drawing ----------
  window.NBKRetro = function ({ h, art, token, faceMarkup, lookOf, lookStyle, nameOf, still, format }) {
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
        bananas && !still() && (bananas.backfires
          ? h("div", { class: "race-banana aim", role: "group", "aria-label": "Drop a banana on" }, h("span", { "aria-hidden": "true" }, "Drop a banana on"),
            bananas.targets.map(p => h("button", { type: "button", "data-banana": p, "aria-label": nameOf(p) }, token(p, "ok"))))
          : h("button", { type: "button", class: "btn small race-banana", "data-banana": "" }, "Drop a banana")));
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

    return { car, carName, buildRace, driveIn, dropBananas, backfire, buildTelly, buildTeletext, teletextKeys, latestPage, spinPage, buildPinball, readyPinball, playPinball };
  };
  window.NBKRetro.planBananas = planBananas;
})();
