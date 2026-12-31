// Rules-engine tests: node --test test/logic.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const L = require("../logic.js");

const sample = () => JSON.parse(fs.readFileSync(path.join(__dirname, "sample-board.json"), "utf8"));
const PLAYERS = ["Mayowa", "Harris (NBK)", "Con", "Sam"];

// Two gameweeks, one fixture each. GW A finished 2-1; GW B finished 1-1.
function board({ subsA = [], subsB = [], picks = [], override = null, deadlineB = "2027-04-02T16:00:00Z" } = {}) {
  return {
    server_time: "2027-04-10T12:00:00Z",
    season: { scoring: { exact: 3, result: 1, miss: 0 }, tracked_tlas: ["ARS"] },
    players: PLAYERS.map((name, i) => ({ name, has_pin: true, sort_order: i + 1 })),
    gameweeks: [
      { key: "A", label: "A", first_kickoff_utc: "2027-03-20T15:00:00Z", deadline_utc: "2027-03-19T17:00:00Z", last_submitters_override: override },
      { key: "B", label: "B", first_kickoff_utc: "2027-04-03T11:30:00Z", deadline_utc: deadlineB, last_submitters_override: null },
    ],
    fixtures: [
      { id: 1, gameweek_key: "A", home: "Arsenal", away: "Spurs", home_tla: "ARS", away_tla: "TOT", kickoff_utc: "2027-03-20T15:00:00Z", status: "FINISHED", home_score: 2, away_score: 1 },
      { id: 2, gameweek_key: "B", home: "Arsenal", away: "Brentford", home_tla: "ARS", away_tla: "BRE", kickoff_utc: "2027-04-03T11:30:00Z", status: "FINISHED", home_score: 1, away_score: 1 },
    ],
    submissions: [
      ...subsA.map(([player, at]) => ({ player, gameweek_key: "A", submitted_at: at, confirmed: true, has_draft: false })),
      ...subsB.map(([player, at, confirmed = true]) => ({ player, gameweek_key: "B", submitted_at: at, confirmed, has_draft: !confirmed })),
    ],
    picks,
  };
}
const pick = (player, fixture_id, h, a, kind = "confirmed", reason = null) =>
  ({ player, fixture_id, home_pred: h, away_pred: a, kind, reason, updated_at: null });
const allSubmitA = [["Mayowa", "2027-03-15T10:00:00Z"], ["Harris (NBK)", "2027-03-16T10:00:00Z"], ["Con", "2027-03-17T10:00:00Z"], ["Sam", "2027-03-18T10:00:00Z"]];
const gw = (m, key) => m.gameweeks.find(g => g.key === key);
const row = (m, p) => m.table.find(r => r.player === p);

test("scores the real Week 1 and Week 2 picks", () => {
  const m = L.buildModel(sample(), Date.parse("2026-12-20T15:50:00Z"));
  assert.deepEqual(m.table.map(r => [r.player, r.points]), [["Con", 3], ["Sam", 3], ["Mayowa", 2], ["Harris (NBK)", 1]]);
  assert.deepEqual(m.table.filter(r => r.nbk).map(r => r.player), ["Harris (NBK)"]);
  assert.deepEqual(m.table.filter(r => r.crown).map(r => r.player), ["Con", "Sam", "Mayowa"]);
  assert.deepEqual(m.table.map(r => r.rank), [1, 1, 3, 4]);
  assert.equal(row(m, "Mayowa").movement, -2);
  assert.deepEqual(row(m, "Mayowa").form, [{ label: "Week 1", points: 2 }]);
  assert.equal(m.currentGameweek.label, "Week 3");
  assert.deepEqual(m.currentGameweek.restriction, { players: ["Mayowa"], known: true, fromKey: "PL-16" });
  assert.deepEqual(gw(m, "PL-15").lastSubmitters, ["Harris (NBK)"]);
  assert.deepEqual(gw(m, "PL-16").restriction.players, ["Harris (NBK)"]);
  assert.equal(gw(m, "PL-16").compliance["Harris (NBK)"].counted, true);
  assert.equal(m.stats.perPlayer["Harris (NBK)"].submittedLast, 1);
  assert.equal(m.stats.perPlayer["Harris (NBK)"].avgHoursEarly, null);
  assert.equal(m.stats.perPlayer.Mayowa.submittedLast, 1);
  assert.equal(m.currentGameweek.submissions.Con.status, "draft");
  assert.equal(m.currentGameweek.submissions.Sam.status, "submitted");
});

test("open gameweeks keep confirmed and fun scores visible without exposing drafts or awarding points", () => {
  const b = board({ subsA: allSubmitA, picks: [
    pick("Mayowa", 2, 1, 1),
    pick("Mayowa", 2, 2, 0, "fun", "late"),
    pick("Con", 2, 4, 4, "draft"),
  ] });
  Object.assign(b.fixtures[1], { status: "SCHEDULED", home_score: null, away_score: null });
  const m = L.buildModel(b, "2027-04-02T10:00:00Z");
  const week = m.currentGameweek;
  assert.equal(week.key, "B");
  assert.deepEqual(week.fixtures[0].picks.Mayowa.confirmed.home, 1);
  assert.equal(week.fixtures[0].picks.Mayowa.fun.home, 2);
  assert.equal(week.fixtures[0].picks.Con.shown, null);
  assert.equal(week.fixtures[0].picks.Mayowa.counted, false);
  assert.equal(week.points.Mayowa, 0);
});

test("points: exact 3, result 1, wrong 0", () => {
  assert.equal(L.pointsFor([2, 1], [2, 1]), 3);
  assert.equal(L.pointsFor([3, 0], [2, 1]), 1);
  assert.equal(L.pointsFor([1, 1], [2, 2]), 1);
  assert.equal(L.pointsFor([0, 1], [2, 1]), 0);
});

test("missing a week doesn't count as going last: it's the last of those who submitted", () => {
  const m = L.buildModel(board({ subsA: allSubmitA.slice(0, 2) }), Date.parse("2027-03-25T12:00:00Z"));
  assert.deepEqual(gw(m, "A").lastSubmitters, ["Harris (NBK)"]);
  assert.deepEqual(gw(m, "B").restriction.players, ["Harris (NBK)"]);
  assert.equal(m.stats.perPlayer.Con.submittedLast, 0);
  assert.equal(m.stats.perPlayer["Harris (NBK)"].submittedLast, 1);
  const none = L.buildModel(board(), Date.parse("2027-03-25T12:00:00Z"));
  assert.deepEqual(gw(none, "B").restriction, { players: [], known: true, fromKey: "A" });
});

test("when everyone submitted, the latest submission is last", () => {
  const m = L.buildModel(board({ subsA: allSubmitA }), Date.parse("2027-03-25T12:00:00Z"));
  assert.deepEqual(gw(m, "B").restriction.players, ["Sam"]);
});

test("override wins and restriction is unknown until the previous deadline passes", () => {
  const before = L.buildModel(board({ subsA: allSubmitA }), Date.parse("2027-03-19T16:59:00Z"));
  assert.deepEqual(gw(before, "B").restriction, { players: [], known: false, fromKey: "A" });
  const m = L.buildModel(board({ subsA: allSubmitA, override: [] }), Date.parse("2027-03-25T12:00:00Z"));
  assert.deepEqual(gw(m, "B").restriction.players, []);
});

test("restricted player submitting on deadline day (UK date, BST) scores 0 for the week", () => {
  // 23:30 UTC on 1 April is 00:30 BST on Fri 2 April = deadline day.
  const b = board({
    subsA: allSubmitA,
    subsB: [["Sam", "2027-04-01T23:30:00Z"], ["Mayowa", "2027-04-02T08:00:00Z"], ["Con", "2027-03-30T10:00:00Z"], ["Harris (NBK)", "2027-03-31T10:00:00Z"]],
    picks: [pick("Sam", 2, 1, 1), pick("Mayowa", 2, 1, 1)],
  });
  const m = L.buildModel(b, Date.parse("2027-04-10T12:00:00Z"));
  const B = gw(m, "B");
  assert.deepEqual(B.compliance.Sam, { state: "void", counted: false, reason: "restricted_deadline_day" });
  assert.equal(B.points.Sam, 0);
  assert.equal(B.rawPoints.Sam, 3);
  assert.equal(B.compliance.Mayowa.state, "ok");
  assert.equal(B.points.Mayowa, 3);
  assert.equal(B.fixtures[0].picks.Sam.counted, false);
});

test("counting all scores lifts the last-submitter rule for that week only", () => {
  const b = board({
    subsA: allSubmitA,
    subsB: [["Mayowa", "2027-03-29T10:00:00Z"], ["Harris (NBK)", "2027-03-29T11:00:00Z"], ["Con", "2027-03-30T10:00:00Z"], ["Sam", "2027-04-02T10:00:00Z"]],
    picks: [pick("Sam", 2, 1, 1)],
  });
  const at = Date.parse("2027-04-10T12:00:00Z");
  assert.equal(gw(L.buildModel(b, at), "B").countAll, null);
  assert.equal(gw(L.buildModel(b, at), "B").points.Sam, 0);
  b.gameweeks[1].count_all = true;
  const m = L.buildModel(b, at);
  assert.deepEqual(gw(m, "B").restriction, { players: [], known: true, fromKey: "A" });
  assert.equal(gw(m, "B").compliance.Sam.state, "ok");
  assert.equal(gw(m, "B").points.Sam, 3);
  assert.deepEqual(gw(m, "B").lastSubmitters, ["Sam"]);
  assert.deepEqual(L.submissionAdvice(m, "B", "Sam", "2027-04-02T09:00:00Z"), { blocked: false, level: "ok", reason: null, messages: [] });
});

test("restricted player who is last again scores 0; the day before deadline day is fine", () => {
  const b = board({
    subsA: allSubmitA,
    subsB: [["Mayowa", "2027-03-29T10:00:00Z"], ["Harris (NBK)", "2027-03-29T11:00:00Z"], ["Con", "2027-03-30T10:00:00Z"], ["Sam", "2027-04-01T22:59:00Z"]],
    picks: [pick("Sam", 2, 2, 2)],
  });
  const m = L.buildModel(b, Date.parse("2027-04-10T12:00:00Z"));
  assert.deepEqual(gw(m, "B").compliance.Sam, { state: "void", counted: false, reason: "restricted_last" });
  assert.equal(row(m, "Sam").voidWeeks, 1);
});

test("missing the deadline means the week doesn't count; fun picks only feed the fun table", () => {
  const b = board({
    subsA: allSubmitA,
    subsB: [["Mayowa", "2027-03-29T10:00:00Z"]],
    picks: [pick("Mayowa", 2, 1, 1), pick("Con", 2, 1, 1, "fun", "late")],
  });
  const m = L.buildModel(b, Date.parse("2027-04-10T12:00:00Z"));
  const B = gw(m, "B");
  assert.equal(B.compliance.Con.state, "missed");
  assert.equal(B.points.Con, 0);
  assert.equal(B.funPoints.Con, 3);
  assert.equal(B.fixtures[0].picks.Con.shownKind, "fun");
  assert.equal(m.funTable.find(r => r.player === "Con").delta, 3);
  assert.equal(row(m, "Con").nbk, true);
  assert.equal(m.funTable.find(r => r.player === "Con").crown, true);
});

test("deadline under 48h after the previous gameweek's last kick-off lifts the deadline-day ban only", () => {
  // A's last kick-off 20 Mar 15:00 UTC; B's deadline 21 Mar 17:00 UTC is 26h later.
  const quick = deadlineB => {
    const b = board({
      subsA: allSubmitA, deadlineB,
      subsB: [["Mayowa", "2027-03-20T10:00:00Z"], ["Harris (NBK)", "2027-03-20T11:00:00Z"], ["Sam", "2027-03-21T09:00:00Z"], ["Con", "2027-03-21T10:00:00Z"]],
      picks: [pick("Sam", 2, 1, 1)],
    });
    b.gameweeks[1].first_kickoff_utc = b.fixtures[1].kickoff_utc = "2027-03-22T19:00:00Z";
    return b;
  };
  const m = L.buildModel(quick("2027-03-21T17:00:00Z"), Date.parse("2027-04-10T12:00:00Z"));
  assert.equal(gw(m, "A").quickTurnaround, false);
  assert.equal(gw(m, "B").quickTurnaround, true);
  assert.equal(gw(m, "B").compliance.Sam.counted, true);

  const open = L.buildModel(quick("2027-03-21T17:00:00Z"), Date.parse("2027-03-20T20:00:00Z"));
  assert.equal(L.submissionAdvice(open, "B", "Sam", "2027-03-21T09:00:00Z").blocked, false);

  // Exactly 48h is not a quick turnaround.
  const slow = L.buildModel(quick("2027-03-22T15:00:00Z"), Date.parse("2027-04-10T12:00:00Z"));
  assert.equal(gw(slow, "B").quickTurnaround, false);
});

test("submission advice blocks a restricted player on deadline day and warns them otherwise", () => {
  const b = board({ subsA: allSubmitA, deadlineB: "2027-04-02T16:00:00Z" });
  b.fixtures[1].status = "TIMED";
  const m = L.buildModel(b, Date.parse("2027-03-25T12:00:00Z"));
  assert.equal(L.submissionAdvice(m, "B", "Sam").level, "warn");
  assert.equal(L.submissionAdvice(m, "B", "Mayowa").level, "ok");
  assert.equal(L.submissionAdvice(m, "B", "Sam", "2027-04-01T23:30:00Z").reason, "restricted_deadline_day");
  assert.equal(L.submissionAdvice(m, "B", "Sam", "2027-04-02T16:00:00Z").reason, "late");

  const others = board({ subsA: allSubmitA, subsB: [["Mayowa", "x"], ["Harris (NBK)", "x"], ["Con", "x"]] });
  others.fixtures[1].status = "TIMED";
  const m2 = L.buildModel(others, Date.parse("2027-03-25T12:00:00Z"));
  assert.equal(L.submissionAdvice(m2, "B", "Sam").level, "error");
});

test("NBK is whoever is last; joint last is joint NBK and newcomers are flagged", () => {
  const b = sample();
  Object.assign(b.fixtures.find(f => f.home_tla === "ARS" && f.away_tla === "MUN"), { status: "FINISHED", home_score: 1, away_score: 1 });
  const m = L.buildModel(b, Date.parse("2026-12-20T19:00:00Z"));
  assert.deepEqual(m.nbkChange.current.sort(), ["Harris (NBK)", "Mayowa"]);
  assert.equal(m.nbkChange.joint, true);
  assert.deepEqual(m.nbkChange.newcomers, ["Mayowa"]);
  assert.deepEqual(m.table.filter(r => r.crown).map(r => r.player).sort(), ["Con", "Sam"]);

  const b2 = sample();
  Object.assign(b2.fixtures.find(f => f.home_tla === "ARS" && f.away_tla === "MUN"), { status: "FINISHED", home_score: 2, away_score: 2 });
  const m2 = L.buildModel(b2, Date.parse("2026-12-20T19:00:00Z"));
  assert.deepEqual(m2.nbkChange.escaped, ["Harris (NBK)"]);
  assert.deepEqual(m2.nbkChange.newcomers, ["Mayowa"]);
  assert.equal(row(m2, "Harris (NBK)").crown, true);
  assert.equal(row(m2, "Harris (NBK)").movement, 3);
  assert.equal(row(m2, "Mayowa").movement, -1);
  assert.deepEqual(row(m2, "Mayowa").form.map(f => f.points), [2, 0]);
  assert.deepEqual(m2.table.map(r => r.rank), [1, 2, 2, 4]);
  assert.equal(row(m2, "Harris (NBK)").wasCrowned, false);
  assert.equal(row(m2, "Mayowa").wasCrowned, true);
  assert.equal(row(m2, "Mayowa").crown, false);
});

test("movement follows individual results but form keeps only three completed weekly totals", () => {
  const b = sample();
  const now = "2027-01-04T19:00:00Z";
  for (const f of b.fixtures) {
    if (["PL-16", "PL-17", "PL-18"].includes(f.gameweek_key)) {
      Object.assign(f, { status: "FINISHED", home_score: 2, away_score: 2 });
    }
  }
  b.gameweeks.find(g => g.key === "PL-18").last_submitters_override = [];
  const before = L.buildModel(b, now);
  const f = b.fixtures.find(f => f.gameweek_key === "PL-19");
  Object.assign(f, { status: "FINISHED", home_score: 2, away_score: 1 });
  b.picks.push(pick("Mayowa", f.id, 2, 1));
  b.submissions.push({ player: "Mayowa", gameweek_key: "PL-19", confirmed: true });
  const after = L.buildModel(b, now);
  const mayowa = row(after, "Mayowa");
  assert.equal(mayowa.points, row(before, "Mayowa").points + 3);
  assert.equal(row(before, "Mayowa").rank, 2);
  assert.equal(mayowa.rank, 1);
  assert.equal(mayowa.movement, 1);
  assert.deepEqual(mayowa.form, [
    { label: "Week 2", points: 0 }, { label: "Week 3", points: 0 }, { label: "Week 4", points: 0 },
  ]);
});

test("everyone is NBK when level, at zero or after scoring", () => {
  const b = board({ subsA: allSubmitA, picks: PLAYERS.map(p => pick(p, 1, 2, 1)) });
  for (const [when, points] of [["2027-03-15T10:00:00Z", 0], ["2027-03-25T12:00:00Z", 3]]) {
    const m = L.buildModel(b, when);
    assert.equal(m.nbkChange.everyone, true);
    assert.equal(m.nbkChange.current.length, PLAYERS.length);
    for (const r of [...m.table, ...m.funTable]) {
      assert.equal(r.points, points);
      assert.equal(r.rank, 1);
      assert.equal(r.nbk, true);
      assert.equal(r.crown, false);
    }
  }
});

test("londonDate follows UK time across the clocks changing", () => {
  assert.equal(L.londonDate("2027-03-27T23:30:00Z"), "2027-03-27"); // GMT
  assert.equal(L.londonDate("2027-03-28T23:30:00Z"), "2027-03-29"); // BST
});

test("timestamps Safari can't parse natively give the same instant", () => {
  const instant = Date.parse("2026-12-20T15:50:00Z");
  for (const text of [
    "2026-12-20T15:50:00Z",
    "2026-12-20T15:50:00+00:00",
    "2026-12-20 15:50:00+00",
    "2026-12-20 15:50:00+0000",
    "2026-12-20T16:50:00+01:00",
    "2026-12-20T15:50:00",
    "2026-12-20T15:50",
  ]) assert.equal(L.toMs(text), instant, text);
  assert.equal(L.toMs("2026-12-20T15:50:00.123456+00:00"), instant + 123);
  assert.equal(L.toMs("not a date"), null);
  assert.equal(L.toMs(null), null);
  assert.equal(L.londonDate("garbage"), null);
});

test("a week is in play from its deadline until the end of its last day", () => {
  const at = (iso, status = "FINISHED", deadlineB) => {
    const b = board({ deadlineB });
    if (status !== "FINISHED") Object.assign(b.fixtures[1], { status, home_score: null, away_score: null });
    return L.buildModel(b, Date.parse(iso)).inPlay.map(g => `${g.key} ${g.status}`);
  };
  assert.deepEqual(at("2027-04-02T15:59:00Z", "TIMED"), []);                  // still open
  assert.deepEqual(at("2027-04-02T16:00:00Z", "TIMED"), ["B locked"]);        // deadline, no game yet
  assert.deepEqual(at("2027-04-03T12:00:00Z", "IN_PLAY"), ["B live"]);
  assert.deepEqual(at("2027-04-03T14:00:00Z"), ["B complete"]);
  assert.deepEqual(at("2027-04-03T22:59:00Z"), ["B complete"]);               // 23:59 in London
  assert.deepEqual(at("2027-04-03T23:01:00Z"), []);                           // the next day
  // a deadline before the previous week's last game: both, the older one first
  assert.deepEqual(at("2027-03-20T18:00:00Z", "TIMED", "2027-03-20T17:00:00Z"), ["A complete", "B locked"]);
});

const headline = (m, id) => (m.stats.headlines.find(x => x.id === id) || {}).text;

test("the Goldfish says 2-1 every game and is compared with the leader", () => {
  const now = Date.parse("2027-04-10T12:00:00Z");
  const fish = picks => headline(L.buildModel(board({ subsA: allSubmitA, picks }), now), "goldfish");
  // results are 2-1 and 1-1, so it has 3
  assert.match(fish([pick("Mayowa", 1, 1, 0)]), /It would have 3 points\. Mayowa leads the table with 1\.$/);
  assert.match(fish([pick("Mayowa", 1, 2, 1)]), /Mayowa is level with it\.$/);
  const both = board({ subsA: allSubmitA, subsB: allSubmitA.map(([p], i) => [p, `2027-03-2${i + 2}T10:00:00Z`]), picks: [pick("Mayowa", 1, 2, 1), pick("Mayowa", 2, 1, 1)] });
  assert.match(headline(L.buildModel(both, now), "goldfish"), /Mayowa is beating it with 6\.$/);
  assert.equal(headline(L.buildModel(both, Date.parse("2027-03-01T12:00:00Z")), "goldfish"), undefined);   // nothing revealed yet
});

test("kiss of death needs a club that keeps letting someone down", () => {
  const now = Date.parse("2027-04-10T12:00:00Z");
  const kiss = (a, b, scoreA) => {
    const raw = board({ subsA: allSubmitA, subsB: allSubmitA.map(([p], i) => [p, `2027-03-2${i + 2}T10:00:00Z`]), picks: [pick("Con", 1, ...a), pick("Con", 2, ...b)] });
    Object.assign(raw.fixtures[0], { home_score: scoreA[0], away_score: scoreA[1] });
    return headline(L.buildModel(raw, now), "kiss");
  };
  assert.equal(kiss([1, 0], [2, 0], [0, 1]), "Con backed Arsenal 2 times. They won none of them.");
  assert.equal(kiss([1, 0], [2, 0], [2, 1]), undefined);   // won one of two
  assert.equal(kiss([1, 1], [2, 0], [0, 1]), undefined);   // a draw isn't backing anyone
});
