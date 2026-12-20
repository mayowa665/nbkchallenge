// Sends NBK phone notifications (Web Push). Runs after each sync in GitHub Actions.
// Uses the same rules engine as the page (logic.js), so reminders and NBK changes
// always match what the site shows.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_KEY, VAPID_PRIVATE_KEY (GitHub secrets).
// The matching public key is read from config.js.
"use strict";

const fs = require("fs");
const path = require("path");
const L = require("../logic.js");

const HOUR = 3600e3;
const LABELS = { "Harris (NBK)": "NBK" };
const PUSH_HOSTS = [/\.googleapis\.com$/, /\.push\.apple\.com$/, /\.mozilla\.com$/, /\.mozaws\.net$/, /\.notify\.windows\.com$/];

const nameOf = p => LABELS[p] || p;
function listNames(players) {
  const names = players.map(nameOf);
  return names.length <= 1 ? names[0] || "" : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
const ukTime = ms => new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", weekday: "short", hour: "2-digit", minute: "2-digit",
}).format(ms);

/**
 * Work out which notifications are due. Pure: the caller sends each message once
 * (by key). `nbkBefore` is the NBK line-up last time ("" or null if unknown).
 * Returns { messages: [{ key, to: players[], title, body, url, tag }], nbkNow }.
 */
function plan(model, nbkBefore) {
  const now = model.now;
  const all = model.players.slice();
  const messages = [];

  const gw = model.currentGameweek;
  if (gw) {
    const deadline = L.toMs(gw.deadlineUtc);
    const when = ukTime(deadline);
    for (const p of all) {
      if (gw.submissions[p].status === "submitted") continue;
      if (gw.restriction.players.includes(p)) {
        // Restricted players can't count on deadline day, so warn them the day before.
        if (now >= deadline - 29 * HOUR && !gw.isDeadlineDay) {
          messages.push({
            key: `restricted:${gw.key}:${p}`, to: [p], tag: `remind-${gw.key}`, url: "#predict",
            title: `${gw.label}: submit by midnight`,
            body: "You're restricted. Picks made on deadline day won't count, and don't be last.",
          });
        }
        continue;
      }
      if (now >= deadline - 24 * HOUR && now < deadline - 2 * HOUR) {
        messages.push({
          key: `remind24:${gw.key}:${p}`, to: [p], tag: `remind-${gw.key}`, url: "#predict",
          title: `${gw.label} deadline ${when}`, body: "You haven't submitted yet.",
        });
      }
      if (now >= deadline - 2 * HOUR) {
        messages.push({
          key: `remind2:${gw.key}:${p}`, to: [p], tag: `remind-${gw.key}`, url: "#predict",
          title: `${gw.label}: 2 hours left`, body: `Deadline ${when}. You haven't submitted yet.`,
        });
      }
    }
  }

  const prev = model.previousGameweek;
  if (prev && now < L.toMs(prev.deadlineUtc) + 6 * HOUR) {
    const last = prev.lastSubmitters || [];
    messages.push({
      key: `locked:${prev.key}`, to: all, tag: `locked-${prev.key}`, url: "#gameweeks",
      title: `${prev.label} picks are in`,
      body: last.length ? `Last to submit: ${listNames(last)}.` : "Everyone's picks are now visible.",
    });
  }

  const nbkPlayers = model.table.filter(r => r.nbk).map(r => r.player).sort();
  const nbkNow = nbkPlayers.join("|");
  if (nbkBefore != null && nbkNow && nbkNow !== nbkBefore) {
    const everyone = nbkPlayers.length === all.length;
    messages.push({
      key: `nbk:${model.progress.finished}:${nbkNow}`, to: all, tag: "nbk", url: "#table",
      title: "NBK has changed",
      body: everyone ? "Everyone's level. Everyone's NBK."
        : `${listNames(nbkPlayers)} ${nbkPlayers.length > 1 ? "are" : "is"} NBK.`,
    });
  }
  return { messages, nbkNow };
}

// ---------- I/O ----------
function db() {
  const url = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_KEY || "";
  if (!url || !key) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_KEY must be set");
  const headers = { apikey: key, "Content-Type": "application/json" };
  if (!key.startsWith("sb_")) headers.Authorization = `Bearer ${key}`;
  return async function call(method, route, body, extra) {
    const res = await fetch(`${url}/rest/v1/${route}`, {
      method, headers: { ...headers, ...extra }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 409) return { conflict: true };
    if (!res.ok) throw new Error(`Supabase ${method} ${route} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  };
}

function publicKey() {
  const cfg = fs.readFileSync(path.join(__dirname, "..", "config.js"), "utf8");
  const m = cfg.match(/VAPID_PUBLIC_KEY:\s*"([^"]+)"/);
  if (!m) throw new Error("config.js has no VAPID_PUBLIC_KEY");
  return m[1];
}

const allowedEndpoint = endpoint => {
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && PUSH_HOSTS.some(re => re.test(u.hostname));
  } catch { return false; }
};

async function main() {
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!privateKey) {
    console.log("VAPID_PRIVATE_KEY isn't set: notifications are off.");
    return;
  }
  const webpush = require("web-push");
  webpush.setVapidDetails("https://mayowa665.github.io/nbkchallenge/", publicKey(), privateKey);
  const call = db();

  const board = await call("POST", "rpc/get_board", {});
  const model = L.buildModel(board, Date.now());
  const subs = await call("GET", "push_subs?select=endpoint,player,p256dh,auth");
  const log = await call("GET", "push_log?select=key,value");
  const sent = new Set(log.map(r => r.key));
  const nbkRow = log.find(r => r.key === "nbk-state");

  const { messages, nbkNow } = plan(model, nbkRow ? nbkRow.value || "" : null);
  let delivered = 0, failed = 0;
  for (const msg of messages) {
    if (sent.has(msg.key)) continue;
    // Claim the key first so a message is never sent twice.
    const claim = await call("POST", "push_log", { key: msg.key }, { Prefer: "return=minimal" });
    if (claim && claim.conflict) continue;
    const payload = JSON.stringify({ title: msg.title, body: msg.body, url: msg.url, tag: msg.tag });
    for (const s of subs.filter(s => msg.to.includes(s.player))) {
      if (!allowedEndpoint(s.endpoint)) { console.warn(`Skipping unknown push host for ${s.player}`); continue; }
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload,
          { TTL: 6 * 3600, urgency: "high" });
        delivered++;
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) {
          await call("DELETE", `push_subs?endpoint=eq.${encodeURIComponent(s.endpoint)}`, undefined, { Prefer: "return=minimal" });
          console.log(`Removed an expired device for ${s.player}`);
        } else {
          failed++;
          console.warn(`Push to ${s.player} failed: ${err.statusCode || ""} ${err.body || err.message}`);
        }
      }
    }
    console.log(`Sent "${msg.title}" (${msg.key})`);
  }
  if (!nbkRow || (nbkRow.value || "") !== nbkNow) {
    await call("POST", "push_log?on_conflict=key", { key: "nbk-state", value: nbkNow },
      { Prefer: "resolution=merge-duplicates,return=minimal" });
  }
  console.log(`Notifications: ${delivered} delivered, ${failed} failed, ${subs.length} device(s) registered.`);
}

module.exports = { plan };

if (require.main === module) {
  main().catch(err => { console.error(err); process.exit(1); });
}
