// Notification planner tests: node --test test/notify.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const L = require("../logic.js");
const { plan } = require("../scripts/notify.js");

const board = JSON.parse(fs.readFileSync(path.join(__dirname, "sample-board.json"), "utf8"));
const DEADLINE = Date.parse("2026-12-25T17:00:00Z"); // Week 3 (PL-17)
const HOUR = 3600e3;
const at = ms => L.buildModel(board, ms);
const keys = (model, nbk = "") => plan(model, nbk).messages.map(m => m.key).sort();

test("24h reminder goes only to unrestricted players who haven't submitted", () => {
  const got = keys(at(DEADLINE - 20 * HOUR));
  assert.ok(got.includes("remind24:PL-17:Con"));
  assert.ok(got.includes("remind24:PL-17:Harris (NBK)"));
  assert.ok(!got.some(k => k.endsWith(":Sam")), "Sam already submitted");
  assert.ok(!got.some(k => k.startsWith("remind") && k.endsWith(":Mayowa")), "Mayowa is restricted");
});

test("restricted player is warned the day before deadline day, not on it", () => {
  assert.ok(keys(at(DEADLINE - 28 * HOUR)).includes("restricted:PL-17:Mayowa"));
  assert.ok(!keys(at(DEADLINE - 30 * HOUR)).some(k => k.startsWith("restricted:")));
  assert.ok(!keys(at(DEADLINE - 3 * HOUR)).some(k => k.startsWith("restricted:")));
});

test("2h reminder replaces the 24h one in the last two hours", () => {
  const got = keys(at(DEADLINE - 1 * HOUR));
  assert.ok(got.includes("remind2:PL-17:Con"));
  assert.ok(!got.some(k => k.startsWith("remind24:")));
  assert.ok(!keys(at(DEADLINE + HOUR)).some(k => k.startsWith("remind")), "nothing after the deadline");
});

test("picks-revealed goes to everyone just after the lock, once window passes it stops", () => {
  const msg = plan(at(DEADLINE + HOUR), "").messages.find(m => m.key === "locked:PL-17");
  assert.ok(msg);
  assert.equal(msg.to.length, 4);
  assert.ok(!keys(at(DEADLINE + 7 * HOUR)).includes("locked:PL-17"));
});

test("NBK change is announced only when the line-up changes", () => {
  const model = at(DEADLINE - 30 * HOUR);
  const { nbkNow } = plan(model, null);
  assert.ok(nbkNow);
  assert.ok(!keys(model, null).some(k => k.startsWith("nbk:")), "first run only records the baseline");
  assert.ok(!keys(model, nbkNow).some(k => k.startsWith("nbk:")));
  const changed = plan(model, "Con").messages.find(m => m.key.startsWith("nbk:"));
  assert.ok(changed);
  assert.match(changed.body, /NBK/);
  assert.ok(!changed.body.includes("Harris"));
});
