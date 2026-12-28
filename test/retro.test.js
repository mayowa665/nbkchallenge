// Tests for what the 90s views show (not how they're drawn): node --test test/retro.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const L = require("../logic.js");
const { planRace, planBananas, planPinball, planTeletext } = require("../retro.js");

const NAMES = { "Harris (NBK)": "NBK" };
const PLAYERS = ["Mayowa", "Harris (NBK)", "Con", "Sam"];
const format = {
  name: p => NAMES[p] || p, when: () => "Sat 3 Apr, 12:30",
  live: (pick, f) => L.pointsFor([pick.home, pick.away], [f.homeScore, f.awayScore], { exact: 3, result: 1, miss: 0 }),
};
const text = lines => lines.map(parts => parts.map(p => p[1]).join(""));

/** One gameweek, two games. Con never submits. */
function model(second = {}, now = "2027-04-10T12:00:00Z") {
  const picks = { Mayowa: [[2, 1], [0, 0]], "Harris (NBK)": [[1, 0], [1, 1]], Sam: [[0, 1], [0, 2]] };
  return L.buildModel({
    server_time: now,
    season: { scoring: { exact: 3, result: 1, miss: 0 }, tracked_tlas: ["ARS"] },
    players: PLAYERS.map((name, i) => ({ name, has_pin: true, sort_order: i + 1 })),
    gameweeks: [{ key: "A", label: "Week 1", first_kickoff_utc: "2027-04-03T11:30:00Z", deadline_utc: "2027-04-02T16:00:00Z", last_submitters_override: null }],
    fixtures: [
      { id: 1, gameweek_key: "A", home: "Arsenal", away: "Spurs", home_tla: "ARS", away_tla: "TOT", kickoff_utc: "2027-04-03T11:30:00Z", status: "FINISHED", home_score: 2, away_score: 1 },
      { id: 2, gameweek_key: "A", home: "Queens Park Rangers", away: "Arsenal", home_tla: null, away_tla: "ARS", kickoff_utc: "2027-04-04T11:30:00Z", status: "FINISHED", home_score: 1, away_score: 1, ...second },
    ],
    submissions: Object.keys(picks).map((player, i) => ({ player, gameweek_key: "A", submitted_at: `2027-04-01T1${i}:00:00Z`, confirmed: true, has_draft: false })),
    picks: Object.entries(picks).flatMap(([player, two]) => two.map(([home_pred, away_pred], i) => ({ player, fixture_id: i + 1, home_pred, away_pred, kind: "confirmed", updated_at: "2027-04-01T10:00:00Z" }))),
  }, Date.parse(now));
}

test("pinball hits add up to the week's points, and the bottom score drains", () => {
  const m = model(), gw = m.gameweeks[0], plan = planPinball(m, gw);
  for (const p of PLAYERS) {
    const hits = plan.games.flatMap(g => g.hits).filter(x => x.player === p).reduce((s, x) => s + x.points, 0);
    assert.equal(hits, gw.points[p], p);
  }
  assert.deepEqual(plan.bottom, ["Con", "Sam"]);
  assert.deepEqual(plan.tilt, ["Con"]);
  assert.equal(plan.finished, true);
});

test("pinball leaves out a game that's still being played", () => {
  const m = model({ status: "IN_PLAY" }, "2027-04-04T12:00:00Z"), plan = planPinball(m, m.gameweeks[0]);
  assert.equal(plan.games.length, 1);
  assert.equal(plan.finished, false);
});

test("teletext results page: scores, picks, points and tags", () => {
  const page = text(planTeletext(model(), 1, format));
  assert.ok(page.includes("         Arsenal 2-1 Spurs"));
  assert.ok(page.includes("Queens Park Rang 1-1 Arsenal"));
  assert.ok(page.includes("MAY 2-1+3 NBK 1-0+1 CON  -    SAM 0-1   "));
  assert.ok(page.includes("MAY 4     NBK 4     CON 0     SAM 0     "));
  assert.ok(page.includes("                    MISSED              "));
  assert.ok(page.includes("NBK THIS WEEK: CON AND SAM"));
});

test("every teletext line fits 40 columns", () => {
  const views = [model(), model({ status: "IN_PLAY" }, "2027-04-04T12:00:00Z"), model({}, "2027-04-01T12:00:00Z"),
    L.buildModel(JSON.parse(fs.readFileSync(path.join(__dirname, "sample-board.json"), "utf8")), Date.parse("2027-01-20T12:00:00Z"))];
  for (const m of views) for (let page = 0; page <= m.gameweeks.length; page++) {
    for (const line of text(planTeletext(m, page, format))) assert.ok(line.length <= 40, `page ${page}: "${line}"`);
  }
});

test("teletext keeps picks hidden until the deadline", () => {
  const page = text(planTeletext(model({}, "2027-04-01T12:00:00Z"), 1, format)).join("\n");
  assert.ok(!page.includes("MAY "));
  assert.match(page, /IN {7}MAYOWA NBK SAM/);
  assert.match(page, /WAITING {2}CON/);
});

test("teletext marks live points as provisional", () => {
  const page = text(planTeletext(model({ status: "IN_PLAY" }, "2027-04-04T12:00:00Z"), 1, format)).join("\n");
  assert.match(page, /NBK 1-1\+3/);
  assert.match(page, /LIVE POINTS IF IT ENDS LIKE THIS/);
  assert.ok(!page.includes("NBK THIS WEEK"));
});

test("race: level players sit level, more points is further on, and nobody leads a dead heat", () => {
  const rows = points => points.map((p, i) => ({ player: PLAYERS[i], points: p }));
  const close = planRace(rows([4, 5, 4, 4])), wide = planRace(rows([40, 22, 31, 10]));
  assert.equal(close.Mayowa.left, close.Sam.left);
  assert.ok(close["Harris (NBK)"].left > close.Con.left && close["Harris (NBK)"].leader);
  assert.ok(wide.Mayowa.left - wide.Sam.left > close["Harris (NBK)"].left - close.Con.left);
  for (const plan of [close, wide]) for (const x of Object.values(plan)) assert.ok(x.left >= 2 && x.left <= 48);
  assert.ok(Object.values(planRace(rows([3, 3, 3, 3]))).every(x => !x.leader));
});

test("bananas: you hit everyone behind you, but NBK's always backfire", () => {
  const rows = points => points.map((p, i) => ({ player: PLAYERS[i], points: p, nbk: p === Math.min(...points) }));
  const table = rows([5, 8, 4, 4]);
  assert.deepEqual(planBananas(table, "Harris (NBK)"), { from: "Harris (NBK)", targets: ["Mayowa", "Con", "Sam"], backfires: false });
  assert.deepEqual(planBananas(table, "Mayowa"), { from: "Mayowa", targets: ["Con", "Sam"], backfires: false });
  assert.deepEqual(planBananas(table, "Con"), { from: "Con", targets: ["Mayowa", "Harris (NBK)"], backfires: true });
  assert.equal(planBananas(table, null).from, "Harris (NBK)");
  for (const viewer of [null, "Sam"]) assert.equal(planBananas(rows([3, 3, 3, 3]), viewer), null);
});
