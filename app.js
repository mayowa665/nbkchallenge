/*
 * NBK Challenge front-end. Vanilla JS, no build step, everything renders from
 * NBKLogic.buildModel(board, now).
 *
 *  1 helpers        DOM builders, icons, mount-if-changed, FLIP
 *  2 time           Europe/London formatting, countdowns
 *  3 storage        localStorage wrapper
 *  4 api            Supabase RPCs
 *  5 state + clock  server-skewed clock, loading, refresh
 *  6 table tab      visual scene, classic table, NBK animations, alternate table
 *  7 deadline info  slim strip (always visible) + week card (Table tab)
 *  8 predict        name, PIN, score entry, submit
 *  9 gameweeks      accordion + picks grid, teletext view, reveal
 * 10 stats
 * 11 rules example, tabs, toasts, confetti
 * 12 boot
 *
 * The 90s views (wacky race, vidiprinter, teletext, pinball, versus, trump card art) are drawn by retro.js.
 *
 * Rendering rule: build*() functions are pure (model + identity in, DOM out) and are
 * only swapped into the page when their markup changes. Anything the user is in the
 * middle of (typed scores, PIN, open accordions) is applied afterwards by sync*().
 */
(function () {
  "use strict";

  /*
   * PLAYER AVATARS: edit this map to change how a player looks everywhere on the page.
   *   colour  #RRGGBB. Text and features on it switch to dark or white automatically for contrast.
   *   shape   "circle" | "square" | "hex" | "diamond". One each, so players never differ by colour alone.
   *   face    "smiley" | "cool" | "wink"
   *   car     "bathtub" | "football boot" | "rocket trolley" | "toaster". Used in the race and on the trump cards.
   *   label   optional display name, when it should differ from the name stored in the database
   */
  const PLAYER_LOOK = {
    "Mayowa":       { colour: "#A374FF", shape: "circle",  face: "smiley", faceInk: "#FFFFFF", car: "bathtub" },   // purple
    "Sam":          { colour: "#F26522", shape: "square",  face: "smiley", car: "toaster" },   // orange
    "Con":          { colour: "#A8163A", shape: "hex",     face: "smiley", car: "rocket trolley" },   // red (deep crimson)
    "Harris (NBK)": { colour: "#1D56B8", shape: "diamond", face: "smiley", car: "football boot", label: "NBK" },   // blue; shown as NBK because he finished NBK last year
  };
  const DEFAULT_LOOK = { colour: "#CFC9BA", shape: "circle", face: "smiley" };   // only for a name not listed above

  const L = window.NBKLogic;
  const ADMIN = "Mayowa";
  const COMMISSIONER = "Sam";   // can count all scores for a week; set_count_all() in schema.sql checks it too
  const TZ = "Europe/London";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const still = () => motionQuery.matches;

  // ---------- 1. helpers ----------
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  function append(el, kids) {
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false || kid === "") continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  /** Element builder. Strings always become text nodes, so player names can't inject markup. */
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value == null || value === false) continue;
      if (key === "class") el.className = value;
      else if (value === true) el.setAttribute(key, "");
      else el.setAttribute(key, String(value));
    }
    return append(el, kids);
  }

  /** Inline SVG from static, trusted markup only. */
  function art(viewBox, markup, attrs) {
    const el = document.createElementNS(SVG_NS, "svg");
    el.setAttribute("viewBox", viewBox);
    el.setAttribute("aria-hidden", "true");
    el.setAttribute("focusable", "false");
    for (const [key, value] of Object.entries(attrs || {})) el.setAttribute(key, value);
    el.innerHTML = markup;
    return el;
  }

  const ICONS = {
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    pencil: '<path d="M4 20h4L19.5 8.5l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    hourglass: '<path d="M7 3h10M7 21h10M8 3v4l4 5 4-5V3M8 21v-4l4-5 4 5v4"/>',
    lock: '<rect x="5.5" y="11" width="13" height="9.5" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.4v.2"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.4v.2"/>',
    ban: '<circle cx="12" cy="12" r="9"/><path d="M5.7 5.7l12.6 12.6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    left: '<path d="M14.5 5.5L8 12l6.5 6.5"/>',
    right: '<path d="M9.5 5.5L16 12l-6.5 6.5"/>',
    down: '<path d="M5.5 9.5L12 16l6.5-6.5"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v5h-5"/>',
    skip: '<path d="M5 5l9 7-9 7z"/><path d="M18 5v14"/>',
    play: '<path d="M7 5l12 7-12 7z"/>',
    up: '<path d="M12 5l8 13H4z"/>',
    dn: '<path d="M12 19l8-13H4z"/>',
    dash: '<path d="M6 12h12"/>',
  };
  function icon(name, cls) {
    return art("0 0 24 24", ICONS[name] || "", { class: "ico" + (cls ? " " + cls : "") });
  }

  /** Swap `build()` into `el` only when its markup differs from the last build. */
  function mount(el, build) {
    const holder = document.createElement("div");
    append(holder, [build()]);
    const html = holder.innerHTML;
    if (el.__html === html) return false;
    el.__html = html;
    el.replaceChildren(...holder.childNodes);
    return true;
  }

  /** mount(), then slide every [data-flip] element from where it was to where it is now. */
  function flipMount(el, build) {
    const before = new Map();
    for (const node of $$("[data-flip]", el)) before.set(node.dataset.flip, node.getBoundingClientRect());
    const changed = mount(el, build);
    if (!changed || still() || !before.size) return changed;
    for (const node of $$("[data-flip]", el)) {
      const was = before.get(node.dataset.flip);
      if (!was || typeof node.animate !== "function") continue;
      const is = node.getBoundingClientRect();
      const dx = was.left - is.left, dy = was.top - is.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      node.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
        { duration: 700, easing: "cubic-bezier(.2,.8,.2,1)" },
      );
    }
    return changed;
  }

  /** Run a DOM update and put keyboard focus back on the same id if it got replaced. */
  function keepFocus(fn) {
    const active = document.activeElement;
    const id = active && active !== document.body && active.id ? active.id : null;
    let range = null;
    if (id) {
      try {
        if (typeof active.selectionStart === "number") range = [active.selectionStart, active.selectionEnd];
      } catch (_) { /* some input types don't expose a selection */ }
    }
    const out = fn();
    if (id && (!document.activeElement || document.activeElement.id !== id)) {
      const el = document.getElementById(id);
      if (el && !el.disabled) {
        el.focus({ preventScroll: true });
        if (range && el.setSelectionRange) {
          try { el.setSelectionRange(range[0], range[1]); } catch (_) { /* ignore */ }
        }
      }
    }
    return out;
  }

  /** Display name for a player. The database name stays the key everywhere else. */
  const nameOf = player => (PLAYER_LOOK[player] && PLAYER_LOOK[player].label) || player;
  /** Swap database names for display names inside text built by the rules engine. */
  function relabel(text) {
    let out = String(text);
    for (const [key, look] of Object.entries(PLAYER_LOOK)) if (look.label) out = out.split(key).join(look.label);
    return out;
  }
  function listNames(players) {
    const names = players.map(nameOf);
    if (names.length <= 1) return names[0] || "";
    return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  }
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;
  const safeId = value => String(value).replace(/[^\w-]/g, "_");
  const scoreText = (a, b) => `${a}–${b}`;

  // ---------- 2. time (always Europe/London) ----------
  /**
   * Timestamp -> ms, or null. Safari's Date.parse only accepts full ISO-8601, so anything looser
   * ("2027-01-09 15:00", a "+00" offset, no zone at all) is normalised first. No zone means UTC.
   */
  function toMs(value) {
    if (value == null || value === "") return null;
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::(\d{2})(\.\d+)?)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i.exec(String(value).trim());
    if (!m) return null;
    let zone = "Z";
    if (m[5] && m[5].toUpperCase() !== "Z") {
      const digits = m[5].slice(1).replace(":", "");
      zone = `${m[5][0]}${digits.slice(0, 2)}:${digits.slice(2, 4) || "00"}`;
    }
    const frac = m[4] ? `${m[4]}000`.slice(0, 4) : "";
    const t = Date.parse(`${m[1]}T${m[2] || "00:00"}:${m[3] || "00"}${frac}${zone}`);
    return Number.isNaN(t) ? null : t;
  }

  /** Rewrite every timestamp in the board as strict ISO, so the rules engine never sees a loose one. */
  function normaliseBoard(board) {
    const iso = value => {
      const t = toMs(value);
      return t == null ? null : new Date(t).toISOString();
    };
    const fix = (obj, keys) => {
      if (obj) for (const key of keys) if (key in obj) obj[key] = iso(obj[key]);
    };
    fix(board, ["server_time", "synced_at"]);
    fix(board.season, ["window_start", "window_end"]);
    for (const gw of board.gameweeks) fix(gw, ["first_kickoff_utc", "deadline_utc"]);
    board.gameweeks = board.gameweeks.filter(gw => gw.first_kickoff_utc && gw.deadline_utc);
    for (const f of board.fixtures) {
      fix(f, ["kickoff_utc", "lock_utc"]);
      if (!f.kickoff_utc) f.gameweek_key = null;   // no usable kick-off time: treat as unscheduled
    }
    for (const sub of board.submissions || []) fix(sub, ["submitted_at"]);
    for (const pick of board.picks || []) fix(pick, ["updated_at"]);
    return board;
  }

  const dtf = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, weekday: "short", day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  function dateParts(value) {
    const t = toMs(value);
    if (t == null) return null;
    const out = {};
    for (const part of dtf.formatToParts(new Date(t))) out[part.type] = part.value;
    return out;
  }
  const fmtDay = value => { const p = dateParts(value); return p ? `${p.weekday} ${p.day} ${p.month}` : "TBC"; };
  const fmtTime = value => { const p = dateParts(value); return p ? `${p.hour}:${p.minute}` : "TBC"; };
  const fmtDateTime = value => (dateParts(value) ? `${fmtDay(value)}, ${fmtTime(value)}` : "TBC");
  function fmtRange(from, to) {
    const a = dateParts(from), b = dateParts(to);
    if (!a || !b) return "TBC";
    if (a.day === b.day && a.month === b.month) return fmtDay(from);
    if (a.month === b.month) return `${a.weekday} ${a.day} – ${b.weekday} ${b.day} ${b.month}`;
    return `${fmtDay(from)} – ${fmtDay(to)}`;
  }
  function fmtCountdown(ms) {
    if (!Number.isFinite(ms)) return "";
    if (ms <= 0) return "deadline passed";
    const s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400), hrs = Math.floor((s % 86400) / 3600), min = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, "0");
    if (d > 0) return `${d}d ${hrs}h ${min}m`;
    if (hrs > 0) return `${hrs}h ${min}m ${sec}s`;
    return `${min}m ${sec}s`;
  }
  function fmtAgo(ms) {
    if (!Number.isFinite(ms)) return "";
    const min = Math.floor(ms / 60000);
    if (min < 1) return "just now";
    if (min < 60) return `${min} min ago`;
    const hrs = Math.floor(min / 60);
    if (hrs < 24) return `${plural(hrs, "hr")} ago`;
    return `${plural(Math.floor(hrs / 24), "day")} ago`;
  }
  function timeEl(value, text) {
    const t = toMs(value);
    if (t == null) return h("span", {}, text || "TBC");
    return h("time", { datetime: new Date(t).toISOString() }, text || fmtDateTime(t));
  }

  // ---------- 3. storage ----------
  const NS = "nbk.";
  const store = {
    get(key, fallback = null) {
      try {
        const raw = localStorage.getItem(NS + key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch (_) { return fallback; }
    },
    set(key, value) {
      try {
        if (value == null) localStorage.removeItem(NS + key);
        else localStorage.setItem(NS + key, JSON.stringify(value));
      } catch (_) { /* private mode / full: the page still works, it just forgets */ }
    },
  };

  // ---------- 4. api ----------
  class AppError extends Error {
    constructor(kind, message) { super(message); this.kind = kind; }
  }

  function liveApi() {
    let db = null;
    function client() {
      if (db) return db;
      const cfg = window.NBK_CONFIG || {};
      if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) throw new AppError("config", "config.js is missing SUPABASE_URL or SUPABASE_ANON_KEY.");
      if (!window.supabase || typeof window.supabase.createClient !== "function") throw new AppError("library", "The Supabase library didn't load.");
      db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      return db;
    }
    async function rpc(name, args) {
      let res;
      try {
        res = await client().rpc(name, args);
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw new AppError("network", (err && err.message) || "Network error");
      }
      if (res.error) throw new AppError("rpc", res.error.message || "Something went wrong");
      return res.data;
    }
    return {
      getBoard: () => rpc("get_board"),
      setPin: (player, pin) => rpc("set_pin", { p_player: player, p_pin: pin }),
      submitPicks: (player, pin, picks) => rpc("submit_picks", { p_player: player, p_pin: pin, p_picks: picks }),
      myPicks: (player, pin) => rpc("my_picks", { p_player: player, p_pin: pin }),
      countAll: (player, pin, key, on) => rpc("set_count_all", { p_player: player, p_pin: pin, p_gameweek_key: key, p_on: on }),
    };
  }

  const api = liveApi();

  // ---------- 5. state, clock, loading ----------
  const state = {
    board: null,
    model: null,
    skew: 0,                  // server clock minus device clock
    status: "loading",        // loading | ready | error
    loadError: null,
    refreshError: false,
    loadedAt: null,           // server-clock time of the last successful fetch
    fetching: null,
    boundary: Infinity,       // next deadline / kick-off: rebuild the model when the clock passes it
    tab: "table",
    player: store.get("player"),
    predictGw: null,
    revealed: new Set(),
    seenReveal: new Set(store.get("seenReveal") || []),   // weeks whose reveal has played on the Table page
    entries: store.get("entries") || {},   // player -> fixture id -> { h, a }
    saved: {},                              // what we know is on the server, same shape + kind
    pin: "",
    count: { gw: null, pin: "" },   // the commissioner's "Count all scores" form
    busy: false,
    lastResult: null,
    openGw: null,
    wacky: false,
    alternate: false,
    teletext: false,
    page: null,               // teletext page: 0 the table, n the nth gameweek, null the latest
    pinball: new Set(),       // gameweeks whose Reveal shows the pinball table instead of the picks
    allHeadlines: false,      // every headline on Stats, not just the best few
    trump: "points",          // the stat being compared on the trump cards
    versus: null,             // the two players on the versus screen, 1P first
    versusNext: 1,            // which of them the next tap replaces
    fought: false,            // the fight has played, or been seen, since the page opened
    more: new Set(),          // trump cards with "More" open
  };
  const now = () => Date.now() + state.skew;

  function describeLoadError(err) {
    const detail = (err && err.message) || String(err || "Unknown error");
    const kind = err && err.kind;
    if (kind === "config") {
      return { title: "Not set up yet", text: "The database settings (config.js) are missing.", detail };
    }
    if (kind === "library" || kind === "network" || /failed to fetch|networkerror|load failed/i.test(detail)) {
      return { title: "Can't connect", text: "Check your connection and try again.", detail };
    }
    return { title: "Couldn't load the league", text: "Something went wrong loading the data. Try again in a moment.", detail };
  }

  function describeWriteError(err) {
    const raw = (err && err.message) || "Something went wrong";
    if (/wrong pin/i.test(raw)) return `Wrong PIN. Forgotten it? Ask ${ADMIN} to reset it.`;
    if (/set your pin first/i.test(raw)) return "Set a PIN before confirming picks.";
    if (/pin already set/i.test(raw)) return `This player already has a PIN. Ask ${ADMIN} to reset it if needed.`;
    if (/4-12/.test(raw)) return "PIN must be 4–12 digits.";
    if (/unknown player/i.test(raw)) return "Unknown player. Switch player and choose your name again.";
    if (/failed to fetch|networkerror|load failed/i.test(raw)) return "Couldn't reach the server. Check your connection and try again.";
    return raw;
  }

  /** A request iOS froze mid-flight can stay pending forever; give up on it so the next refresh runs. */
  const FETCH_TIMEOUT_MS = 15000;
  function withTimeout(promise) {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new AppError("network", "Timed out")), FETCH_TIMEOUT_MS); }),
    ]).finally(() => clearTimeout(timer));
  }

  function refresh() {
    if (state.fetching) return state.fetching;
    state.fetching = (async () => {
      try {
        const board = await withTimeout(api.getBoard());
        if (!board || !Array.isArray(board.players) || !Array.isArray(board.fixtures) || !Array.isArray(board.gameweeks)) {
          throw new AppError("shape", "The data came back in an unexpected shape.");
        }
        normaliseBoard(board);
        const server = toMs(board.server_time);
        state.skew = server == null ? 0 : server - Date.now();
        state.board = board;
        state.status = "ready";
        state.loadError = null;
        state.refreshError = false;
        state.loadedAt = now();
      } catch (err) {
        if (state.board) state.refreshError = true;
        else {
          state.status = "error";
          state.loadError = describeLoadError(err);
        }
      }
      state.fetching = null;
      rebuild();
    })();
    return state.fetching;
  }

  /** Back from the background (iOS suspends timers): recompute against the clock now, then refetch. */
  function wake() {
    if (state.board) rebuild();
    refresh();
  }

  function nextBoundary(model) {
    let next = Infinity;
    const consider = value => {
      const t = toMs(value);
      if (t != null && t > model.now && t < next) next = t;
    };
    for (const gw of model.gameweeks) {
      consider(gw.deadlineUtc);
      for (const f of gw.fixtures) { consider(f.kickoffUtc); consider(f.lockUtc); }
    }
    return next;
  }

  function rebuild() {
    if (state.board) {
      try {
        state.model = L.buildModel(state.board, now());
        state.boundary = nextBoundary(state.model);
      } catch (err) {
        state.model = null;
        state.board = null;
        state.status = "error";
        state.loadError = { title: "Couldn't read the league data", text: "The data loaded but couldn't be processed.", detail: (err && err.message) || String(err) };
      }
    }
    render();
  }

  function render() {
    keepFocus(() => {
      renderTable();
      renderAlternate();
      renderStrip();
      renderLoadError();
      renderPredict();
      renderGameweeks();
      renderStats();
      renderRulesExample();
    });
    tick();
    maybePlayMoment();
  }

  /** Every second: countdowns, "updated N min ago", and roll the model over when a deadline or kick-off passes. */
  function tick() {
    const t = now();
    for (const el of $$("[data-countdown]")) {
      const text = fmtCountdown(Number(el.dataset.countdown) - t);
      if (el.textContent !== text) el.textContent = text;
    }
    for (const el of $$("[data-ago]")) {
      const text = fmtAgo(t - Number(el.dataset.ago));
      if (el.textContent !== text) el.textContent = text;
    }
    for (const el of $$("[data-clock]")) {
      const p = dateParts(t);
      el.textContent = `${p.weekday} ${p.day.padStart(2)} ${p.month}  ${p.hour}:${p.minute}/${String(new Date(t).getSeconds()).padStart(2, "0")}`;
    }
    if (state.model && t >= state.boundary) rebuild();
  }

  function renderLoadError() {
    const e = state.status === "error" ? state.loadError : null;
    mount($("#load-error"), () => e && h("div", { class: "card load-error", role: "alert" },
      h("h2", {}, e.title),
      h("p", {}, e.text),
      h("p", { class: "detail" }, "Details: ", e.detail),
      h("button", { type: "button", class: "btn", id: "retry-btn" }, icon("refresh"), "Retry")));
  }

  function panelPlaceholder() {
    return state.status === "error"
      ? h("p", { class: "empty" }, "Unavailable until the data loads.")
      : h("p", { class: "placeholder", "aria-busy": "true" }, "Loading…");
  }

  // ---------- 6. table tab: scene, classic table, NBK animations, alternate table ----------
  const SC = { soil: 98, block: 78, hMin: 46, pit: 8 };   // px; soil and block mirror --soil-h / --block in styles.css
  const INK = "#14221B";
  /** Avatar outlines (48x48). `fit` shrinks the face to sit inside the narrower shapes. */
  const SHAPES = {
    circle: { body: '<circle class="body" cx="24" cy="24" r="20.5"/>', fit: 1 },
    square: { body: '<rect class="body" x="4.5" y="4.5" width="39" height="39" rx="10"/>', fit: 1 },
    hex: { body: '<path class="body" d="M24 2.5l18.6 10.75v21.5L24 45.5 5.4 34.75v-21.5z"/>', fit: 0.92 },
    diamond: { body: '<path class="body" d="M24 2.5L45.5 24 24 45.5 2.5 24z"/>', fit: 0.74 },
  };
  /** Resting faces. */
  const FACES = {
    smiley: '<ellipse cx="17" cy="21.5" rx="2.5" ry="3.3"/><ellipse cx="31" cy="21.5" rx="2.5" ry="3.3"/><path class="ln" d="M17 30q7 5.5 14 0"/>',
    cool: '<path d="M9.5 18h29v3a5.5 5.5 0 0 1-5.5 5.5h-2A5.5 5.5 0 0 1 25.5 21h-3a5.5 5.5 0 0 1-5.5 5.5h-2A5.5 5.5 0 0 1 9.5 21z"/><path class="ln" d="M17 31.5q7 5 14 0"/>',
    wink: '<ellipse cx="17" cy="21.5" rx="2.5" ry="3.3"/><path class="ln" d="M27.5 22.5q3.5-4.5 7 0"/><path class="ln" d="M17 30q7 5.5 14 0"/>',
  };
  /** Shape + resting face + the expressions the animations switch between (data-mood). */
  function faceMarkup(look) {
    const shape = SHAPES[look.shape] || SHAPES.circle;
    return shape.body + `<g transform="translate(24 24) scale(${shape.fit}) translate(-24 -24)">` +
      `<g class="f rest fl">${FACES[look.face] || FACES.smiley}</g>` +
      '<g class="f e-dot fl"><ellipse cx="17" cy="21.5" rx="2.5" ry="3.3"/><ellipse cx="31" cy="21.5" rx="2.5" ry="3.3"/></g>' +
      '<g class="f e-joy ln"><path d="M13.5 23q3.5-5.5 7 0"/><path d="M27.5 23q3.5-5.5 7 0"/></g>' +
      '<g class="f e-wide"><circle class="wh" cx="17" cy="20.5" r="4.2"/><circle class="wh" cx="31" cy="20.5" r="4.2"/>' +
      '<circle class="pupil" cx="17" cy="21.5" r="1.7"/><circle class="pupil" cx="31" cy="21.5" r="1.7"/></g>' +
      '<g class="f e-x ln"><path d="M14 18.5l6 6m0-6l-6 6"/><path d="M28 18.5l6 6m0-6l-6 6"/></g>' +
      '<path class="f m-grin fl" d="M15.5 28.5h17q-1 8-8.5 8t-8.5-8z"/>' +
      '<path class="f m-frown ln" d="M17.5 33.5q6.5-5.5 13 0"/>' +
      '<ellipse class="f m-o fl" cx="24" cy="32.5" rx="3.2" ry="4"/>' +
      '<path class="f m-wob ln" d="M16 32q2.7-3 5.3 0t5.4 0 5.3 0"/></g>';
  }
  const CROWN = '<path d="M3 17.5L1.5 5.5l7 5L14 2l5.5 8.5 7-5L25 17.5z" fill="#FFD23F" stroke="#14221B" stroke-width="2" stroke-linejoin="round"/>';

  function luminance(hex) {
    const n = parseInt(String(hex).replace("#", ""), 16) || 0;
    const lin = v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  }
  /** Dark ink or white: whichever has the higher contrast on the colour. */
  function inkOn(hex) {
    const l = luminance(hex);
    return (l + 0.05) / (luminance(INK) + 0.05) >= 1.05 / (l + 0.05) ? INK : "#FFFFFF";
  }
  const lookOf = player => PLAYER_LOOK[player] || DEFAULT_LOOK;
  const lookStyle = player => `--tok:${lookOf(player).colour};--tok-ink:${inkOn(lookOf(player).colour)}`;
  const face = player => {
    const look = lookOf(player);
    return art("0 0 48 48", faceMarkup(look), {
      class: "face", ...(look.faceInk && { style: `--face-ink:${look.faceInk}` }),
    });
  };
  function token(player, mood) {
    return h("span", { class: "tok", "data-mood": mood || "ok", style: lookStyle(player), "aria-hidden": "true" }, face(player));
  }
  const R = window.NBKRetro && window.NBKRetro({
    h, art, token, faceMarkup, lookOf, lookStyle, nameOf, still, flipMount,
    format: {
      name: nameOf, when: fmtDateTime,
      live: (pick, f) => L.pointsFor([pick.home, pick.away], [Number(f.homeScore), Number(f.awayScore)], state.model.season.scoring),
    },
  });

  function doorIcon(open) {
    return art("0 0 44 24", open
      ? '<ellipse cx="22" cy="16" rx="17" ry="6.5" fill="#1D130C" stroke="#14221B" stroke-width="2"/><path d="M7 13.5L4 2.5h17l-2 8.5" fill="#D9A05B" stroke="#14221B" stroke-width="2" stroke-linejoin="round"/>'
      : '<rect x="5" y="8" width="34" height="12" rx="2.5" fill="#D9A05B" stroke="#14221B" stroke-width="2"/><path d="M22 8v12" stroke="#14221B" stroke-width="2"/><circle cx="28" cy="14" r="1.8" fill="#14221B"/>');
  }

  function findFixture(m, id) {
    for (const gw of m.gameweeks) {
      const f = gw.fixtures.find(x => x.id === id);
      if (f) return f;
    }
    return null;
  }
  /** Two statuses only, straight from the model: row.nbk (bottom on points, ties share it) or row.crown (everyone else). */
  const crownMark = () => [art("0 0 28 20", CROWN, { class: "crown-ico" }), h("span", { class: "sr-only" }, "(crown)")];

  // --- the scene: persistent DOM. Every move is a transform (or opacity), so it stays cheap on a phone ---
  const scene = { key: null, el: null, spots: {}, tokens: {}, plinths: {}, doors: [], cavs: [], shown: false };
  const flag = (el, name, on) => { if (on) el.setAttribute(name, ""); else el.removeAttribute(name); };

  function ensureScene(m) {
    const key = m.players.join("\u0001");
    if (scene.key === key) return;
    Object.assign(scene, { key, el: $("#scene"), spots: {}, tokens: {}, plinths: {}, doors: [], cavs: [], shown: false });
    scene.signText = h("span");
    scene.sign = h("div", { class: "sc-sign" }, h("div", { class: "sc-sign-board" }, h("b", {}, "NBK ↓"), scene.signText));
    const kids = [h("div", { class: "sc-crowd" })];
    for (const player of m.players) {
      scene.plinths[player] = h("div", { class: "sc-plinth" }, h("div", { class: "sc-plinth-in" }, h("b"), h("small", {}, "pts")));
      kids.push(scene.plinths[player]);
    }
    kids.push(h("div", { class: "sc-soil" }));
    m.players.forEach((_, i) => {
      scene.cavs.push(h("div", { class: "sc-cav", style: `--x:${i}` }));
      kids.push(scene.cavs[i]);
    });
    kids.push(scene.sign, h("div", { class: "sc-grass" }));
    m.players.forEach((_, i) => {
      scene.doors.push(h("div", { class: "sc-door", style: `--x:${i}` }, h("i", { class: "sc-flap l" }), h("i", { class: "sc-flap r" })));
      kids.push(scene.doors[i]);
    });
    for (const player of m.players) {
      scene.tokens[player] = h("span", { class: "sc-token tok", "data-mood": "ok" },
        face(player), art("0 0 28 20", CROWN, { class: "sc-crown" }), h("span", { class: "sc-pts" }), h("span", { class: "sc-move" }));
      scene.spots[player] = h("div", { class: "sc-spot", style: lookStyle(player) },
        h("div", { class: "sc-lift" }, scene.tokens[player], h("span", { class: "sc-name" }, nameOf(player)), h("span", { class: "sc-dust" }, h("i"), h("i"))));
      kids.push(scene.spots[player]);
    }
    scene.el.replaceChildren(...kids);
  }

  /** Platform heights show points; the crown and trap door only depend on NBK status. */
  function layout(entries) {
    const sorted = entries.slice().sort((a, b) => a.order - b.order || a.player.localeCompare(b.player));
    const n = sorted.length;
    const standing = sorted.filter(e => e.crown).map(e => e.points);
    const high = Math.max(...standing);
    const range = Math.max(1, high - Math.min(...standing));
    const items = {};
    const low = new Array(n).fill(false);
    sorted.forEach((e, col) => {
      const down = !!(e.pit || e.stand);
      const height = down ? 0 : SC.block - Math.round((high - e.points) / range * (SC.block - SC.hMin));
      low[col] = down;
      items[e.player] = {
        col, height, lift: e.pit ? SC.pit : SC.soil + height, pit: !!e.pit,
        door: e.pit ? "open" : e.stand ? "closed" : "none",
        crown: !!e.crown && !down, mood: e.pit ? "sad" : "ok", points: e.points,
        top: !down && e.order === 1, move: e.move || 0,
      };
    });
    const first = low.indexOf(true);
    return {
      n, items, low, signFrom: first < 0 ? n - 1 : first, signSpan: low.filter(Boolean).length,
    };
  }
  const finalEntry = r => ({ player: r.player, order: r.rank, points: r.points, pit: r.nbk, crown: r.crown, move: r.movement });
  const finalLayout = m => layout(m.table.map(finalEntry));
  const prevLayout = m => layout(m.table.map(r => ({
    player: r.player, order: r.previousRank, points: r.previousPoints, pit: r.wasNbk, crown: r.wasCrowned,
  })));
  /** Final positions, except `fallers` are still standing on a shut trap door. */
  const standLayout = (m, fallers) => layout(m.table.map(r => {
    const falling = fallers.includes(r.player);
    return { ...finalEntry(r), pit: r.nbk && !falling, stand: falling };
  }));

  function applyScene(lay, instant) {
    const el = scene.el;
    if (instant) el.classList.add("no-anim");
    el.style.setProperty("--n", lay.n);
    const doors = new Array(lay.n).fill("none");
    for (const [player, it] of Object.entries(lay.items)) {
      const spot = scene.spots[player], plinth = scene.plinths[player];
      if (!spot) continue;
      spot.style.setProperty("--x", it.col);
      spot.style.setProperty("--lift", `${it.lift}px`);
      flag(spot, "data-pit", it.pit);
      flag(spot, "data-crown", it.crown);
      scene.tokens[player].dataset.mood = it.mood;
      $(".sc-pts", spot).textContent = it.points;
      const move = $(".sc-move", spot);
      move.hidden = !it.move;
      if (it.move) move.replaceChildren(moveChip(it.move));
      plinth.style.setProperty("--x", it.col);
      plinth.style.setProperty("--drop", `${SC.block - it.height}px`);
      flag(plinth, "data-top", it.top);
      $("b", plinth).textContent = it.points;
      doors[it.col] = it.door;
    }
    scene.doors.forEach((door, i) => { door.dataset.state = doors[i] || "none"; });
    scene.cavs.forEach((cav, i) => {
      flag(cav, "data-on", lay.low[i]);
      flag(cav, "data-l", lay.low[i] && !lay.low[i - 1]);
      flag(cav, "data-r", lay.low[i] && !lay.low[i + 1]);
    });
    scene.sign.style.setProperty("--from", lay.signFrom);
    scene.sign.style.setProperty("--span", Math.max(1, lay.signSpan));
    flag(scene.sign, "data-off", lay.signSpan === 0);
    if (instant) {
      void el.offsetWidth;
      el.classList.remove("no-anim");
    }
  }
  const setMood = (player, mood) => { scene.tokens[player].dataset.mood = mood; };

  // --- NBK animations: drop through the trap door, climb out ---
  const moment = { playing: false, timers: [], cancelWait: null, autoDone: false };
  const at = (ms, fn) => moment.timers.push(setTimeout(fn, ms));
  const nbkKey = m => `${m.nbkChange.fixtureId}:${m.nbkChange.current.slice().sort().join("|")}`;

  /** Text equivalent of the scene, for the live region. */
  function nbkAnnouncement(m) {
    const names = m.nbkChange.current;
    return `NBK: ${listNames(names)}`;
  }
  function announce(text) {
    const el = $("#live");
    el.textContent = "";
    setTimeout(() => { el.textContent = text; }, 80);
  }

  /** Hold the animation until the scene is actually on screen (Table tab open, browser tab visible). */
  function whenSceneVisible(fn) {
    let io = null, done = false, onScreen = !("IntersectionObserver" in window);
    const stop = () => {
      done = true;
      if (io) io.disconnect();
      document.removeEventListener("visibilitychange", check);
    };
    function check() {
      if (done || !onScreen || document.visibilityState !== "visible") return;
      stop();
      fn();
    }
    if (!onScreen) {
      io = new IntersectionObserver(entries => {
        if (entries.some(e => e.isIntersecting)) { onScreen = true; check(); }
      }, { threshold: 0.4 });
      io.observe($("#scene-wrap"));
    }
    document.addEventListener("visibilitychange", check);
    check();
    return stop;
  }

  function settleTable(instant) {
    const m = state.model;
    if (!m) return;
    applyScene(finalLayout(m), instant);
    keepFocus(() => mount($("#classic"), () => buildClassic(m, "current")));
    syncReplay();
  }

  function stopMoment(skipped) {
    moment.timers.forEach(clearTimeout);
    moment.timers = [];
    if (moment.cancelWait) { moment.cancelWait(); moment.cancelWait = null; }
    if (!moment.playing) return;
    moment.playing = false;
    for (const spot of Object.values(scene.spots)) spot.classList.remove("spring", "wobble", "falling", "landed");
    scene.el.classList.remove("bump");
    settleTable(!!skipped);
  }

  function rowEffect(players, cls) {
    for (const row of $$("#classic tr[data-flip]")) {
      if (players.includes(row.dataset.flip.slice(4))) row.classList.add(cls);
    }
  }

  function momentPlan(m) {
    const c = m.nbkChange;
    const changed = c.newcomers.length > 0 || c.escaped.length > 0;
    const fallers = changed ? c.newcomers.slice() : c.current.slice();
    return { changed, fallers, escapees: changed ? c.escaped.slice() : [], final: finalLayout(m), mid: standLayout(m, fallers) };
  }
  /** First frame: the standings before the latest result (or, with no change to show, NBK stood on a shut trap door). */
  function showStartFrame(m, plan) {
    applyScene(plan.changed ? prevLayout(m) : plan.mid, true);
    keepFocus(() => mount($("#classic"), () => buildClassic(m, plan.changed ? "previous" : "current")));
    syncReplay();
  }

  /**
   * Plays the latest NBK change: everyone starts where they were before the last result and
   * slides to where they are now; whoever escaped springs out of the hole, whoever is newly NBK
   * drops through the trap door. `auto` marks the one-off automatic play.
   */
  function startMoment(auto) {
    const first = state.model;
    if (!first || !scene.el || !first.nbkChange || !first.nbkChange.current.length) return;
    stopMoment(true);
    if (still()) {
      if (auto) store.set("seenNbk", nbkKey(first));
      settleTable(true);
      return;
    }
    moment.playing = true;
    showStartFrame(first, momentPlan(first));
    moment.cancelWait = whenSceneVisible(() => {
      const m = state.model;
      if (!m || !m.nbkChange || !m.nbkChange.current.length) { stopMoment(true); return; }
      const plan = momentPlan(m);
      const { fallers, escapees, final, mid } = plan;
      showStartFrame(m, plan);
      if (auto) store.set("seenNbk", nbkKey(m));
      const drop = plan.changed ? 1150 : 500;
      at(350, () => {
        for (const p of escapees) scene.spots[p].classList.add("spring");
        applyScene(mid);
        flipMount($("#classic"), () => buildClassic(m, "current"));
      });
      at(drop, () => {
        for (const p of fallers) {
          scene.doors[final.items[p].col].dataset.state = "open";
          scene.spots[p].classList.add("wobble");
          setMood(p, "shock");
        }
      });
      at(drop + 340, () => {
        for (const p of fallers) {
          scene.spots[p].classList.remove("wobble");
          scene.spots[p].classList.add("falling");
        }
        applyScene(final);
        for (const p of fallers) setMood(p, "shock");
      });
      at(drop + 800, () => {
        for (const p of fallers) {
          scene.spots[p].classList.remove("falling");
          scene.spots[p].classList.add("landed");
        }
        applyScene(final);
        for (const p of fallers) setMood(p, "dizzy");
        if (fallers.length) scene.el.classList.add("bump");
        rowEffect(fallers, "thud");
        rowEffect(escapees, "hop");
      });
      at(drop + 1750, () => stopMoment(false));
    });
  }

  /** Auto-play once per NBK change per device (and once on a first visit). */
  function maybePlayMoment() {
    const m = state.model;
    if (!m || !m.nbkChange || moment.playing || state.wacky) return;
    const c = m.nbkChange;
    if (c.fixtureId == null || !c.current.length) return;
    const key = nbkKey(m);
    const seen = store.get("seenNbk");
    if (seen === key) return;
    moment.autoDone = true;
    if (c.newcomers.length || c.escaped.length || seen == null) {
      announce(nbkAnnouncement(m));
      startMoment(true);
    } else store.set("seenNbk", key);
  }

  // --- classic table ---
  function moveChip(n) {
    if (!n) return h("span", { class: "mv" }, icon("dash"), h("span", { class: "sr-only" }, "No change"));
    const dir = n > 0 ? "up" : "down";
    return h("span", { class: `mv ${dir}` }, icon(n > 0 ? "up" : "dn", "solid"),
      h("span", { class: "sr-only" }, `${dir} `), Math.abs(n));
  }

  function formChips(row) {
    if (!row.form.length) return null;
    return h("ul", { class: "form" }, row.form.map(f =>
      h("li", { class: f.points > 0 ? "up" : null },
        h("span", { "aria-hidden": "true" }, f.points),
        h("span", { class: "sr-only" }, `${f.label}: ${plural(f.points, "point")}`))));
  }

  function nbkBadge() {
    return h("span", { class: "nbk-badge" }, doorIcon(true), "NBK");
  }

  function colHead(cls, short, long) {
    return h("th", { role: "columnheader", scope: "col", class: cls },
      long ? [h("span", { "aria-hidden": "true" }, short), h("span", { class: "sr-only" }, long)] : short);
  }

  /** mode "previous" = the standings before the latest result (used as the start frame of a moment). */
  function buildClassic(m, mode) {
    const prev = mode === "previous";
    const rows = prev ? m.table.slice().sort((a, b) => a.previousRank - b.previousRank || a.player.localeCompare(b.player)) : m.table;
    return h("table", { class: "lt", role: "table" },
      h("caption", { class: "sr-only" }, "League table"),
      h("thead", { role: "rowgroup" }, h("tr", { role: "row" },
        colHead("c-rank", "#", "Position"), colHead("c-name", "Player"), colHead("c-pts", "Pts", "Points"),
        colHead("c-ex", "Exact", "Exact scores"), colHead("c-res", "Result", "Correct results"), colHead("c-form", "Form"))),
      h("tbody", { role: "rowgroup" }, rows.map(r => {
        const isNbk = prev ? r.wasNbk : r.nbk;
        const rank = prev ? r.previousRank : r.rank;
        return h("tr", { role: "row", class: isNbk ? "is-nbk" : rank === 1 ? "is-top" : null, "data-flip": `row:${r.player}` },
          h("td", { role: "cell", class: "c-rank" }, h("span", { class: "rank" }, rank), !prev && moveChip(r.movement)),
          h("th", { role: "rowheader", scope: "row", class: "c-name" },
            token(r.player, isNbk ? "sad" : "ok"),
            h("span", { class: "c-name-main" },
              h("span", { class: "pname" }, nameOf(r.player)),
              isNbk ? nbkBadge() : (prev ? r.wasCrowned : r.crown) && crownMark())),
          h("td", { role: "cell", class: "c-pts" }, prev ? r.previousPoints : r.points),
          h("td", { role: "cell", class: "c-ex" }, r.exact),
          h("td", { role: "cell", class: "c-res" }, r.results),
          h("td", { role: "cell", class: "c-form" }, r.form.length > 0 && h("span", { class: "form-label", "aria-hidden": "true" }, "Form"), formChips(r)));
      })));
  }

  /** The Replay button doubles as Skip while an animation is running. */
  function syncReplay() {
    const button = $("#nbk-action");
    const m = state.model;
    button.hidden = !m || !!state.alternate || (state.wacky
      ? typeof Element.prototype.animate !== "function"
      : !m.nbkChange || !m.nbkChange.current.length);
    mount(button, () => [icon(moment.playing ? "skip" : "play"), h("span", { class: "replay-word" }, moment.playing ? "Skip" : "Replay")]);
    button.setAttribute("aria-label", moment.playing ? "Skip animation" : "Replay animation");
  }

  function buildLeagueFoot(m) {
    const { finished, total } = m.progress;
    const share = total ? finished / total : 0;
    const synced = toMs(m.syncedAt);
    return h("div", { class: "progress" },
      h("div", { class: "progress-row" }, h("span", {}, `${finished} of ${plural(total, "game")} played`),
        h("span", {}, synced != null ? ["Updated ", h("span", { "data-ago": synced })] : "Not synced yet")),
      h("div", { class: "progress-bar", "aria-hidden": "true" }, h("i", { style: `--p:${share.toFixed(3)}` })));
  }

  /**
   * The alternate table only exists once someone has a fun pick, or has missed or voided a gameweek.
   * Nothing on the page opens it at the moment. To bring it back, add this to #table-actions in index.html:
   * <button type="button" class="btn small quiet" id="alt-toggle" aria-controls="alternate-body" aria-pressed="false" hidden></button>
   */
  function hasAlternate(m) {
    return m.gameweeks.some(gw =>
      gw.fixtures.some(f => m.players.some(p => f.picks[p].fun)) ||
      (gw.deadlinePassed && m.players.some(p => ["missed", "void"].includes(gw.compliance[p].state))));
  }

  function renderAlternate() {
    const m = state.model;
    const on = !!m && hasAlternate(m);
    if (!on) state.alternate = false;
    const show = on && state.alternate;
    const btn = $("#alt-toggle");
    if (btn) {
      btn.hidden = !on;
      btn.textContent = show ? "Show Table" : "Show Alternate";
      btn.setAttribute("aria-pressed", String(show));
    }
    $("#alternate-body").hidden = !show;
    $("#table-grid").hidden = show;
    mount($("#alternate-body"), () => {
      if (!on) return null;
      return h("div", { class: "card table-card" }, h("table", { class: "plain-table" },
        h("caption", { class: "sr-only" }, "Alternate table"),
        h("thead", {}, h("tr", {}, colHead("c-rank", "#", "Position"), h("th", { scope: "col" }, "Player"), h("th", { scope: "col" }, "Pts"), h("th", { scope: "col" }, "vs table"))),
        h("tbody", {}, m.funTable.map(r => h("tr", {},
          h("td", {}, r.rank),
          h("th", { scope: "row" }, h("span", { class: "who-cell" },
            token(r.player, r.nbk ? "sad" : "ok"), nameOf(r.player), r.nbk ? nbkBadge() : r.crown && crownMark())),
          h("td", {}, r.points),
          h("td", {}, r.delta > 0 ? `+${r.delta}` : String(r.delta)))))));
    });
  }

  /** The race from the start: everyone drives in, then the leader litters. */
  function startRace() {
    const box = $("#wacky-track");
    clearTimeout(state.bananas);
    R.driveIn(box).then(() => {
      state.bananas = setTimeout(() => { if (state.wacky && !box.hidden && state.tab === "table" && !$(".race-skin", box)) R.dropBananas(box, window.NBKRetro.planBananas(state.model.table)); }, 500);
    }, () => {});   // restarted or reduced motion: nothing to follow up
  }

  /** View buttons: mark the one that's showing. */
  function pressed(group, view) {
    for (const b of $$("[data-view]", $(group))) b.setAttribute("aria-pressed", String(b.dataset.view === view));
  }

  function renderTable() {
    const m = state.model;
    $("#scene-wrap").hidden = !m || !!state.wacky;
    $("#wacky-track").hidden = !m || !state.wacky;
    $("#table-actions").hidden = !m;
    $("#table-view").hidden = !m || !!state.alternate;
    pressed("#table-view", state.wacky ? "wacky" : "podium");
    if (m && state.wacky) flipMount($("#wacky-track"), () => R.buildRace(m, state.player));
    const printing = !!R && R.syncPrinter($("#printer"), m);
    // while the vidiprinter's on, everyone's picks go right under it
    const above = printing ? $("#printer") : $("#classic");
    if (above.nextElementSibling !== $("#week-card")) above.after($("#week-card"));
    if (!m) {
      mount($("#live-slot"), () => null);
      mount($("#classic"), () => state.status === "error"
        ? h("p", { class: "empty" }, "Table unavailable.")
        : h("p", { class: "placeholder", "aria-busy": "true" }, "Loading…"));
      for (const id of ["league-foot", "week-card"]) mount($(`#${id}`), () => null);
      return;
    }
    mount($("#live-slot"), () => m.liveGameweek && !printing && h("span", { class: "live-pill" },
      h("span", { class: "dot pulse", "aria-hidden": "true" }), `Live · ${m.liveGameweek.label}`));
    ensureScene(m);
    const gap = (m.table.find(r => r.nbk) || {}).gapToSafety || 0;
    scene.signText.textContent = gap ? `${plural(gap, "pt")} behind` : "";
    if (!moment.playing) {
      applyScene(finalLayout(m), !scene.shown);
      scene.shown = true;
      flipMount($("#classic"), () => buildClassic(m, "current"));
    }
    mount($("#league-foot"), () => buildLeagueFoot(m));
    syncReplay();
    mount($("#week-card"), () => m.inPlay.length ? m.inPlay.map(gw => buildPlayCard(m, gw, printing)) : buildWeekCard(m));
    syncPinball();
    awaitReveals();
  }

  /**
   * A week from its deadline to the end of its last day. Before the first game: the reveal. After that:
   * the picks with live points, and the reveal underneath, open if it hasn't been seen on this phone yet.
   * Under the vidiprinter, which already names the week and says it's live, the heading is just "Picks".
   */
  function buildPlayCard(m, gw, printing) {
    const waiting = gw.status === "locked", id = `play-${safeId(gw.key)}`;
    const first = gw.fixtures[0];
    const revealed = hasPicks(m, gw);
    return h("section", { class: "card week-card play-card", "aria-labelledby": id },
      h("div", { class: "play-head" },
        h("h3", { id }, printing && !waiting ? `${gw.label} picks` : gw.label, waiting ? h("span", { class: "badge locked" }, icon("lock"), revealed ? "Picks are in" : "Locked") : !printing && statusBadge(gw)),
        waiting && revealed && replayReveal(gw)),
      waiting && h("p", { class: "play-first" }, "First game ", timeEl(first.kickoffUtc), " ",
        h("span", { class: "countdown", "data-countdown": toMs(first.kickoffUtc) })),
      waiting
        ? [revealed && h("div", { class: "reveal", "data-reveal": gw.key }, buildRevealList(m, gw)), buildGwNotes(m, gw)]
        : [buildGrid(m, gw), revealed && buildReveal(m, gw, !state.seenReveal.has(gw.key))]);
  }

  // ---------- 7. deadline + restrictions: slim strip (always visible) and week card (Table tab) ----------
  const STATUS = {
    submitted: { icon: "check", text: "Submitted" },
    draft: { icon: "pencil", text: "Draft" },
    missing: { icon: "hourglass", text: "Waiting" },
  };

  /** Who is restricted in a gameweek, as short text. */
  function cantGoLastText(m, gw) {
    const r = gw.restriction;
    const prev = m.gameweeks.find(g => g.key === r.fromKey);
    if (!prev) return "nobody";
    if (gw.countAll) return "nobody, all scores count";
    if (!r.known) return `decided when ${prev.label}'s deadline passes`;
    return r.players.length ? listNames(r.players) : "nobody";
  }

  function buildStrip(m) {
    const gw = m.currentGameweek;
    const nudge = gw && reminder(m, gw);
    return [
      h("div", { class: "strip-info" },
        gw
          ? [
            h("p", { class: "strip-main" },
              h("strong", {}, `${gw.label} deadline`),
              h("span", { class: "countdown", "data-countdown": toMs(gw.deadlineUtc) })),
            h("div", { class: "strip-when" }, timeEl(gw.deadlineUtc), whosIn(m, gw)),
          ]
          : h("p", { class: "strip-main" }, h("strong", {}, m.gameweeks.length ? "Season complete" : "No fixtures yet")),
        state.refreshError && h("p", { class: "strip-status warn" }, icon("alert"), h("span", {}, `Can't refresh. Last loaded ${state.loadedAt ? fmtTime(state.loadedAt) : "earlier"}.`))),
      h("button", { type: "button", class: "btn icon strip-refresh", id: "refresh-btn", "aria-label": "Refresh" }, icon("refresh")),
      nudge && h("button", { type: "button", class: "strip-nudge", id: "strip-predict", "data-predict": gw.key },
        h("span", {}, h("strong", {}, nudge[0]), nudge[1] && h("small", {}, nudge[1])), h("span", { class: "strip-go" }, "Predict", icon("right"))),
    ];
  }

  /** Four small faces: ticked if they've confirmed their picks, faded if not. */
  function whosIn(m, gw) {
    const isIn = p => gw.submissions[p].status === "submitted";
    const list = on => listNames(m.players.filter(p => isIn(p) === on)) || "nobody";
    return h("span", { class: "whos-in" },
      m.players.map(p => h("span", { class: isIn(p) ? "in" : "out", "aria-hidden": "true" }, token(p, "ok"), isIn(p) && icon("check"))),
      h("span", { class: "sr-only" }, `Submitted: ${list(true)}. Waiting for: ${list(false)}.`));
  }

  /** What to tell whoever uses this phone if their picks for the next deadline aren't in. Null when there's nothing to do. */
  function reminder(m, gw) {
    const player = state.player;
    if (!m.players.includes(player) || weekDone(gw, player)) return null;
    const advice = L.submissionAdvice(m, gw.key, player, now());
    // confirmed, then a cup tie or a rearranged game joined the week
    if (gw.submissions[player].status === "submitted") return advice.blocked || gw.fixtures.every(f => f.locked || pickedIn(f, player)) ? null : [`${gw.label} has a new game`, "You haven't picked it yet"];
    if (advice.blocked) return [`Your ${gw.label} picks won't count`, "You can still make fun picks"];
    if (advice.level === "error") return [`Your ${gw.label} picks won't count`, "Everyone else is already in"];
    return [gw.submissions[player].status === "draft" ? `Your ${gw.label} picks aren't confirmed` : `You haven't picked ${gw.label}`,
      advice.reason === "restricted" && (gw.quickTurnaround ? "You can't go last" : `Submit before ${fmtDay(gw.deadlineUtc)}, and don't go last`)];
  }

  function buildWeekCard(m) {
    const gw = m.currentGameweek;
    if (!gw) {
      if (!m.gameweeks.length) return null;
      const nbk = m.table.filter(r => r.nbk).map(r => r.player);
      return h("section", { class: "card week-card" },
        h("h3", {}, "Season complete"),
        nbk.length > 0 && h("p", {}, `NBK: ${listNames(nbk)}`));
    }
    const r = gw.restriction;
    const prev = m.gameweeks.find(g => g.key === r.fromKey);
    const pending = prev ? `Decided when ${prev.label}'s deadline passes` : "";
    const lastText = !prev ? "n/a" : !prev.lastSubmitters ? pending
      : prev.lastSubmitters.length ? listNames(prev.lastSubmitters) : "None recorded";
    return h("section", { class: "card week-card", "aria-labelledby": "week-title" },
      h("h3", { id: "week-title" }, gw.label, h("span", { class: "week-sub" }, gw.title)),
      h("p", { class: "deadline" },
        h("span", { class: "deadline-label" }, "Deadline (UK time)"),
        h("span", { class: "deadline-when" }, timeEl(gw.deadlineUtc)),
        h("span", { class: "countdown", "data-countdown": toMs(gw.deadlineUtc) })),
      gw.isDeadlineDay && h("div", { class: "alert warn" }, icon("alert"), h("div", {},
        h("strong", {}, "Deadline day"),
        h("p", {}, `Picks lock at ${fmtTime(gw.deadlineUtc)} today.`))),
      prev && h("dl", { class: "facts" },
        h("dt", {}, `Last to submit in ${prev.label}`), h("dd", {}, lastText),
        r.players.length > 0 && h("dd", {}, gw.quickTurnaround
          ? `${listNames(r.players)} can't go last.`
          : `${listNames(r.players)} can't submit on deadline day (${fmtDay(gw.deadlineUtc)}) or go last.`)),
      h("ul", { class: "status-list", "aria-label": `${gw.label} submissions` }, m.players.map(p => {
        const sub = gw.submissions[p];
        const s = STATUS[sub.status];
        return h("li", { class: sub.status },
          h("span", { class: "st-ico" }, icon(s.icon)),
          h("span", { class: "st-name" }, nameOf(p)),
          h("span", { class: "st-state" }, s.text, sub.submittedAt ? [" · ", timeEl(sub.submittedAt)] : null));
      })),
      h("button", { type: "button", class: "btn small", id: "week-predict", "data-predict": gw.key }, `Predict ${gw.label}`));
  }

  function renderStrip() {
    const m = state.model;
    mount($("#strip"), () => m ? buildStrip(m)
      : state.status === "error" ? h("p", { class: "strip-main" }, "Unavailable")
        : h("p", { class: "placeholder", "aria-busy": "true" }, "Loading…"));
  }

  // ---------- 8. predict ----------
  const CLUB_HUES = {
    ARS: [2, 78], MUN: [356, 72], TOT: [228, 35], BRE: [10, 82], LIV: [350, 70], MCI: [200, 75], CHE: [222, 75],
    NEW: [0, 0], FUL: [0, 0], CRY: [268, 55], BOU: [348, 60], BHA: [208, 80], IPS: [224, 70], NOT: [355, 65],
    SUN: [3, 70], COV: [198, 70], HUL: [36, 90], AVL: [330, 45], WHU: [340, 45], EVE: [220, 70], WOL: [40, 90],
    LEE: [52, 80], BUR: [335, 50], LEI: [215, 75], SOU: [0, 70],
  };
  function crestStyle(tla) {
    let [hue, sat] = CLUB_HUES[tla] || [null, 60];
    if (hue == null) {
      hue = 0;
      for (const ch of String(tla || "?")) hue = (hue * 31 + ch.charCodeAt(0)) % 360;
    }
    return `--crest:hsl(${hue}, ${sat}%, 88%);--crest-dark:hsl(${hue}, ${Math.round(sat * 0.6)}%, 26%)`;
  }
  function compLabel(f) {
    if (!f.label) return f.competition;
    return f.label.toLowerCase().includes(f.competition.toLowerCase()) ? f.label : `${f.competition} · ${f.label}`;
  }

  const entriesFor = player => (state.entries[player] ||= {});
  function getEntry(fid) {
    return (state.player && entriesFor(state.player)[fid]) || { h: null, a: null };
  }
  function setEntry(fid, side, value, fillOther) {
    const all = entriesFor(state.player);
    const entry = all[fid] || { h: null, a: null };
    entry[side] = value;
    const other = side === "h" ? "a" : "h";
    if (fillOther && value != null && entry[other] == null) entry[other] = 0;
    if (entry.h == null && entry.a == null) delete all[fid];
    else all[fid] = entry;
    store.set("entries", state.entries);
  }
  function setPlayer(name) {
    state.player = name || null;
    store.set("player", state.player);
    state.pin = "";
    state.count = { gw: null, pin: "" };
    state.lastResult = null;
    state.predictGw = null;
  }

  /** Open gameweeks, plus any past-deadline one that still has an unlocked fixture (late picks = fun picks). */
  const predictGws = m => m.gameweeks.filter(g => !g.deadlinePassed || g.fixtures.some(f => !f.locked));
  function selectedGw(m) {
    const list = predictGws(m);
    return list.find(g => g.key === state.predictGw)
      || (m.currentGameweek && list.find(g => g.key === m.currentGameweek.key))
      || list[0] || null;
  }

  function buildWho(m) {
    const player = state.player;
    if (!player) {
      return h("div", { class: "card who" },
        h("h3", { id: "who-title", tabindex: "-1" }, "Who are you?"),
        h("p", { class: "muted" }, "Your name is remembered on this device."),
        h("div", { class: "who-grid", role: "group", "aria-labelledby": "who-title" }, m.players.map((name, i) =>
          h("button", { type: "button", class: "who-btn", id: `who-${i}`, "data-player": name },
            token(name, "ok"),
            h("span", { class: "who-name" }, nameOf(name)),
            h("span", { class: "who-sub" }, m.hasPin[name] ? "PIN set" : "No PIN yet")))));
    }
    if (!m.hasPin[player]) {
      return h("form", { class: "card pin-setup", id: "pin-setup", novalidate: true },
        h("h3", { id: "pin-setup-title", tabindex: "-1" }, `Set a PIN for ${nameOf(player)}`),
        h("p", {}, "You need it to confirm picks. It only stops others submitting for you."),
        h("div", { class: "field" },
          h("label", { for: "new-pin" }, "PIN ", h("span", { class: "hint" }, "(4–12 digits)")),
          h("input", { id: "new-pin", type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: "12", autocomplete: "new-password", enterkeyhint: "next",
            passwordrules: "required: digit; allowed: digit; minlength: 4; maxlength: 12;", "aria-describedby": "new-pin-error" }),
          h("p", { class: "field-error", id: "new-pin-error", hidden: true })),
        h("div", { class: "field" },
          h("label", { for: "new-pin2" }, "Repeat PIN"),
          h("input", { id: "new-pin2", type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: "12", autocomplete: "new-password", enterkeyhint: "done",
            passwordrules: "required: digit; allowed: digit; minlength: 4; maxlength: 12;", "aria-describedby": "new-pin2-error" }),
          h("p", { class: "field-error", id: "new-pin2-error", hidden: true })),
        h("button", { type: "submit", class: "btn primary", id: "pin-setup-btn" }, "Set PIN"),
        h("p", { class: "help" }, `Forgotten PIN: ask ${ADMIN} to reset it. `,
          h("button", { type: "button", class: "btn quiet", id: "switch-player" }, "Not you? Switch player")));
    }
    return h("div", { class: "whoami" },
      token(player, "ok"),
      h("p", {}, "Playing as ", h("strong", {}, nameOf(player))),
      h("button", { type: "button", class: "btn quiet", id: "switch-player" }, "Not you? Switch player"));
  }

  function buildGwPicker(m) {
    const list = predictGws(m);
    const current = m.currentGameweek && m.currentGameweek.key;
    return h("div", { class: "gw-pick" },
      h("label", { for: "gw-select" }, "Gameweek"),
      h("div", { class: "gw-pick-row" },
        h("button", { type: "button", class: "btn icon", id: "gw-prev", "aria-label": "Previous gameweek" }, icon("left")),
        h("select", { id: "gw-select" }, list.map(g => h("option", { value: g.key },
          `${g.label}: ${g.title}${g.key === current ? " (current)" : g.deadlinePassed ? " (late: fun picks only)" : " (provisional)"}`))),
        h("button", { type: "button", class: "btn icon", id: "gw-next", "aria-label": "Next gameweek" }, icon("right"))));
  }

  const ADVICE_ICON = { ok: "check", info: "info", warn: "alert", error: "ban" };

  /** A score that's in (confirmed or fun) is final. */
  const pickedIn = (f, player) => !!f.picks[player].shown;
  const weekDone = (gw, player) =>
    gw.fixtures.some(f => pickedIn(f, player)) && gw.fixtures.every(f => f.locked || pickedIn(f, player));

  function buildPredictStatus(m, gw) {
    const player = state.player;
    const sub = gw.submissions[player];
    const done = weekDone(gw, player);
    const advice = L.submissionAdvice(m, gw.key, player, now());
    const isCurrent = !!m.currentGameweek && m.currentGameweek.key === gw.key;
    const mine = sub.status === "submitted"
      ? ["check", "Submitted", sub.submittedAt ? [timeEl(sub.submittedAt), "."] : null]
      : done ? ["ban", "Fun picks in", "Not counted."]
      : sub.status === "draft" ? ["pencil", "Draft", "Not counted until you confirm with your PIN."]
      : ["hourglass", "Not submitted", null];
    return [
      h("div", { class: "gw-brief" },
        h("h3", {}, gw.label, h("span", { class: "gw-brief-title" }, gw.title),
          !gw.deadlinePassed && !isCurrent && h("span", { class: "tag provisional" }, "Provisional")),
        h("p", { class: "deadline-line" }, icon("clock"), "Deadline ", timeEl(gw.deadlineUtc), " UK ·",
          h("span", { class: "countdown", "data-countdown": toMs(gw.deadlineUtc) })),
        h("p", { class: "deadline-line" }, icon("ban"), `Can't go last: ${cantGoLastText(m, gw)}`)),
      h("p", { class: `mine ${done && sub.status !== "submitted" ? "draft" : sub.status}` }, icon(mine[0]), h("span", {}, h("strong", {}, mine[1]), mine[2] && h("small", {}, mine[2]))),
      !done && (advice.blocked || advice.messages.length > 0) && h("div", { class: `alert ${advice.blocked ? "error" : advice.level}` },
        icon(advice.blocked ? "ban" : ADVICE_ICON[advice.level] || "info"),
        h("div", {}, advice.blocked && h("strong", {}, "These picks won't count"), advice.messages.map(text => h("p", {}, text)))),
    ];
  }

  /** Weeks the commissioner can count all scores for, newest first: every one up to the next deadline. */
  const countWeeks = m => m.gameweeks.slice(0, m.currentGameweek ? m.currentGameweek.number : undefined).reverse();
  const countWeek = m => { const list = countWeeks(m); return list.find(g => g.key === state.count.gw) || list[0]; };

  /** Only the commissioner sees this, and it needs their PIN. */
  function buildCommissioner(m) {
    const gw = countWeek(m);
    if (state.player !== COMMISSIONER || !m.hasPin[COMMISSIONER] || !gw || gw.countAll == null) return null;
    const out = m.players.filter(p => gw.compliance[p].state === "void"
      || gw.fixtures.some(f => f.picks[p].fun && f.picks[p].fun.reason === "restricted_deadline_day"));
    const status = gw.countAll ? `All scores count in ${gw.label}. The last-submitter rule is off.`
      : out.length ? `${listNames(out)} broke the last-submitter rule in ${gw.label}, so ${out.length > 1 ? "their" : "those"} scores don't count.`
      : gw.deadlinePassed ? `Nobody broke the last-submitter rule in ${gw.label}.`
      : gw.restriction.players.length ? `${listNames(gw.restriction.players)} can't go last in ${gw.label}.`
      : `Nobody is held back by the last-submitter rule in ${gw.label}.`;
    return h("form", { class: "card submit-box", id: "count-form", novalidate: true },
      h("h3", {}, "Count all scores"),
      h("p", { class: "muted" }, "Switches off the last-submitter rule for one week, for everyone. Late picks still don't count."),
      h("div", { class: "field" },
        h("label", { for: "count-gw" }, "Gameweek"),
        h("select", { id: "count-gw" }, countWeeks(m).map(g => h("option", { value: g.key }, `${g.label}: ${g.title}${g.countAll ? " (all scores count)" : ""}`)))),
      h("p", { id: "count-status" }, h("strong", {}, status)),
      h("div", { class: "field" },
        h("label", { for: "count-pin" }, `${nameOf(COMMISSIONER)}'s PIN`),
        h("input", { id: "count-pin", type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: "12", autocomplete: "current-password", enterkeyhint: "go", "aria-describedby": "count-pin-error" }),
        h("p", { class: "field-error", id: "count-pin-error", hidden: true })),
      h("div", { class: "submit-actions" },
        h("button", { type: "submit", class: "btn primary big", id: "count-btn" }, gw.countAll ? "Undo" : "Count all scores")));
  }
  function renderCommissioner(m) {
    mount($("#predict-commissioner"), () => buildCommissioner(m));
    if (!$("#count-form")) return;
    $("#count-gw").value = countWeek(m).key;
    if ($("#count-pin").value !== state.count.pin) $("#count-pin").value = state.count.pin;
    $("#count-btn").disabled = state.busy;
  }
  function onCountInput(e) {
    if (e.target.id === "count-pin") {
      state.count.pin = digitsOnly(e.target);
      fieldError(e.target, null);
    } else if (e.target.id === "count-gw") {
      state.count.gw = e.target.value;
      renderCommissioner(state.model);
      $("#count-gw").focus();
    }
  }
  async function onCountAll(e) {
    e.preventDefault();
    const m = state.model, pin = state.count.pin;
    if (state.busy || !m) return;
    const gw = countWeek(m), on = !gw.countAll;
    if (!pin) {
      fieldError($("#count-pin"), "Enter your PIN.");
      $("#count-pin").focus();
      return;
    }
    setBusy(true);
    $("#count-btn").disabled = true;
    try {
      await api.countAll(state.player, pin, gw.key, on);
      state.count = { gw: gw.key, pin: "" };
      state.busy = false;
      toast(on ? `All scores count in ${gw.label}.` : `The last-submitter rule is back on for ${gw.label}.`, "ok");
      await refresh();
      render();
    } catch (err) {
      setBusy(false);
      const button = $("#count-btn"), input = $("#count-pin");
      if (button) button.disabled = false;
      if (input) { fieldError(input, describeWriteError(err)); input.focus(); }
    }
  }

  function savedTag(saved) {
    const kinds = { confirmed: ["check", "confirmed"], draft: ["pencil", "draft"], fun: ["ban", "fun pick"] };
    const [ico, label] = kinds[saved.kind] || kinds.draft;
    return h("span", { class: "tag" + (saved.kind === "confirmed" ? "" : " fun") }, icon(ico), `Saved: ${scoreText(saved.h, saved.a)} (${label})`);
  }

  function buildFixtures(m, gw) {
    const saved = state.saved[state.player] || {};
    const fixed = f => f.locked || pickedIn(f, state.player);
    const open = gw.fixtures.filter(f => !fixed(f));
    const lastId = open.length ? `s-${open[open.length - 1].id}-a` : null;
    const side = (f, key) => {
      const name = key === "h" ? f.home : f.away;
      const tla = key === "h" ? f.homeTla : f.awayTla;
      const id = `s-${f.id}-${key}`;
      return h("div", { class: "fx-row" },
        h("label", { class: "club", for: id },
          h("span", { class: "crest", style: crestStyle(tla), "aria-hidden": "true" }, tla || name.slice(0, 3).toUpperCase()),
          h("span", {}, name),
          h("span", { class: "sr-only" }, key === "h" ? " goals (home)" : " goals (away)")),
        h("div", { class: "stepper" + (fixed(f) ? " locked" : "") },
          h("button", { type: "button", class: "step", "data-step": "-1", "data-for": id, "aria-label": `Decrease ${name} score`, disabled: fixed(f) }, icon("minus")),
          h("input", {
            class: "score", id, type: "text", inputmode: "numeric", pattern: "[0-9]*", maxlength: "2", autocomplete: "off",
            enterkeyhint: id === lastId ? "done" : "next", placeholder: "–", "data-fid": f.id, "data-side": key, disabled: fixed(f),
          }),
          h("button", { type: "button", class: "step", "data-step": "1", "data-for": id, "aria-label": `Increase ${name} score`, disabled: fixed(f) }, icon("plus"))));
    };
    return h("ul", { class: "fx-list" }, gw.fixtures.map(f => h("li", { class: "fx", "data-fid": f.id },
      h("div", { class: "fx-meta" },
        h("span", {}, compLabel(f)),
        h("span", { class: "fx-done" }, icon("check"), "Picked"),
        timeEl(f.kickoffUtc)),
      side(f, "h"),
      side(f, "a"),
      (fixed(f) || saved[f.id]) && h("p", { class: "fx-note" },
        fixed(f) && [icon("lock"), pickedIn(f, state.player) ? "In" : "Locked"],
        saved[f.id] && savedTag(saved[f.id])))));
  }

  function buildSubmit() {
    return h("div", { class: "card submit-box" },
      h("p", { class: "fill-count", id: "fill-count" }),
      h("div", { class: "field" },
        h("label", { for: "pin" }, "PIN"),
        h("div", { class: "pin-wrap" },
          h("input", { id: "pin", type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: "12", autocomplete: "current-password", enterkeyhint: "go", "aria-describedby": "pin-help pin-error" }),
          h("button", { type: "button", class: "btn small", id: "pin-toggle", "aria-pressed": "false" }, "Show")),
        h("p", { class: "help", id: "pin-help" }, "Enter your PIN to confirm. No PIN = saved as a draft (won't count)."),
        h("p", { class: "field-error", id: "pin-error", hidden: true })),
      h("div", { class: "alert error", id: "form-error", role: "alert", hidden: true }, icon("alert"), h("p", { id: "form-error-text" })),
      h("div", { class: "submit-actions" },
        h("button", { type: "submit", class: "btn primary big", id: "submit-btn" }, "Save draft"),
        h("button", { type: "button", class: "btn quiet", id: "load-btn" }, "Load my saved picks")),
      h("p", { class: "help" }, `Forgotten PIN? Ask ${ADMIN} to reset it.`));
  }

  const FUN_REASON = {
    late: "deadline passed",
    restricted_deadline_day: "submitted on deadline day under the last-submitter rule",
  };

  function buildResult(gw) {
    const r = state.lastResult;
    if (!r || r.player !== state.player || r.gwKey !== gw.key) return null;
    const name = id => {
      const f = gw.fixtures.find(x => x.id === Number(id));
      return f ? `${f.home} v ${f.away}` : `Fixture ${id}`;
    };
    let title, body;
    if (r.confirmed > 0) {
      title = `Confirmed: ${plural(r.confirmed, "pick")} for ${gw.label}`;
      body = r.submittedAt ? ["Submitted ", timeEl(r.submittedAt), "."] : null;
    } else if (r.mode === "confirmed") {
      title = "Saved as fun picks";
      body = "Not counted.";
    } else {
      title = `Draft saved: ${plural(r.drafts, "pick")}`;
      body = "Not counted until you confirm with your PIN.";
    }
    return h("div", { class: "card result-card" + (r.confirmed > 0 ? " confirmed" : ""), id: "result-card" },
      h("h3", { id: "result-title", tabindex: "-1" }, icon(r.confirmed > 0 ? "check" : "pencil"), title),
      body && h("p", {}, body),
      r.fun.length > 0 && [
        h("p", {}, h("strong", {}, "Fun picks (not counted):")),
        h("ul", {}, r.fun.map(x => h("li", {}, `${name(x.fixture_id)}: ${FUN_REASON[x.reason] || x.reason}`))),
      ],
      h("button", { type: "button", class: "btn small", id: "result-dismiss" }, "Dismiss"));
  }

  function renderPredict() {
    const m = state.model;
    const body = $("#predict-body");
    if (!m) {
      mount($("#predict-who"), () => panelPlaceholder());
      mount($("#predict-commissioner"), () => null);
      body.hidden = true;
      return;
    }
    if (state.player && !m.players.includes(state.player)) setPlayer(null);
    mount($("#predict-who"), () => buildWho(m));
    renderCommissioner(m);
    const ready = !!state.player && !!m.hasPin[state.player];
    const list = predictGws(m);
    if (state.predictGw && !list.some(g => g.key === state.predictGw)) {
      state.predictGw = null;
      if (ready) toast("The deadline for that gameweek has passed.");
    }
    const gw = ready ? selectedGw(m) : m.currentGameweek;
    body.hidden = !ready && !gw;
    const done = ready && !!gw && weekDone(gw, state.player);
    $("#predict-form").hidden = !ready || done;
    const predictions = $("#predictions");
    predictions.hidden = !gw;
    if (predictions.dataset.week !== gw?.key) {
      predictions.open = false;
      predictions.dataset.week = gw?.key || "";
    }
    mount($("#prediction-grid"), () => gw && [buildGrid(m, gw, true), buildReveal(m, gw)]);
    syncPinball();
    if (!ready) {
      for (const id of ["predict-gw", "predict-status", "predict-result"]) mount($(`#${id}`), () => null);
      return;
    }
    if (!gw) {
      mount($("#predict-gw"), () => h("p", { class: "empty" }, "No open gameweeks."));
      for (const id of ["predict-status", "predict-fixtures", "predict-submit", "predict-result"]) mount($(`#${id}`), () => null);
      return;
    }
    mount($("#predict-gw"), () => buildGwPicker(m));
    mount($("#predict-status"), () => buildPredictStatus(m, gw));
    mount($("#predict-fixtures"), () => done ? null : buildFixtures(m, gw));
    mount($("#predict-submit"), () => done ? null : buildSubmit());
    mount($("#predict-result"), () => buildResult(gw));
    syncPredict();
  }

  /** Push the user's in-progress state (scores, PIN, selected week, button copy) onto the freshly built DOM. */
  function syncPredict() {
    const m = state.model;
    if (!m || !state.player) return;
    const gw = selectedGw(m);
    if (!gw) return;
    const select = $("#gw-select");
    if (select) {
      const list = predictGws(m);
      const i = list.findIndex(g => g.key === gw.key);
      if (select.value !== gw.key) select.value = gw.key;
      $("#gw-prev").disabled = i <= 0;
      $("#gw-next").disabled = i >= list.length - 1;
    }
    let open = 0, filled = 0;
    for (const card of $$("#predict-fixtures .fx")) {
      const entry = getEntry(Number(card.dataset.fid));
      let locked = false;
      for (const input of $$(".score", card)) {
        const value = entry[input.dataset.side];
        const text = value == null ? "" : String(value);
        if (input.value !== text) input.value = text;
        if (input.disabled) locked = true;
      }
      const done = entry.h != null && entry.a != null;
      card.classList.toggle("is-filled", done);
      if (!locked) { open++; if (done) filled++; }
    }
    const count = $("#fill-count");
    if (count) count.textContent = open ? `${filled} of ${open} picked` : "All fixtures locked.";
    const pin = $("#pin");
    if (pin && pin.value !== state.pin) pin.value = state.pin;
    const button = $("#submit-btn");
    if (button) {
      const advice = L.submissionAdvice(m, gw.key, state.player, now());
      const hasPin = state.pin.trim().length > 0;
      let label = "Confirm picks";
      if (state.busy) label = "Saving…";
      else if (!hasPin) label = "Save draft";
      else if (advice.blocked) label = "Save as fun picks (won't count)";
      if (button.textContent !== label) button.textContent = label;
      button.disabled = state.busy || open === 0;
      $("#load-btn").disabled = state.busy;
    }
    const setup = $("#pin-setup-btn");
    if (setup) setup.disabled = state.busy;
  }

  function setBusy(on) {
    state.busy = on;
    syncPredict();
    const setup = $("#pin-setup-btn");
    if (setup) {
      setup.disabled = on;
      setup.textContent = on ? "Saving…" : "Set PIN";
    }
  }

  function fieldError(input, message) {
    const box = input && document.getElementById(`${input.id}-error`);
    if (!box) return;
    box.textContent = message || "";
    box.hidden = !message;
    if (message) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  }
  function showFormError(message, ids) {
    const box = $("#form-error");
    if (!box) return;
    $("#form-error-text").textContent = message;
    box.hidden = false;
    const inputs = (ids || []).map(id => document.getElementById(id)).filter(Boolean);
    for (const input of inputs) {
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", "form-error-text");
    }
    if (inputs[0]) inputs[0].focus();
  }
  function clearFormError() {
    const box = $("#form-error");
    if (box) box.hidden = true;
    for (const input of $$("#predict-fixtures .score[aria-invalid]")) {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    }
    fieldError($("#pin"), null);
  }

  // --- predict: events ---
  function onWhoClick(e) {
    const pick = e.target.closest("[data-player]");
    if (pick) {
      setPlayer(pick.dataset.player);
      render();
      const m = state.model;
      const next = m && m.hasPin[state.player] ? $("#gw-select") : $("#new-pin");
      if (next) next.focus();
      return;
    }
    if (e.target.closest("#switch-player")) {
      setPlayer(null);
      render();
      const title = $("#who-title");
      if (title) title.focus();
    }
  }

  async function onPinSetup(e) {
    e.preventDefault();
    if (state.busy || !state.player) return;
    const first = $("#new-pin"), second = $("#new-pin2");
    fieldError(first, null);
    fieldError(second, null);
    const pin = first.value;
    if (!/^\d{4,12}$/.test(pin)) {
      fieldError(first, "PIN must be 4–12 digits.");
      first.focus();
      return;
    }
    if (second.value !== pin) {
      fieldError(second, "PINs don't match.");
      second.focus();
      return;
    }
    setBusy(true);
    try {
      await api.setPin(state.player, pin);
      const row = state.board && state.board.players.find(p => p.name === state.player);
      if (row) row.has_pin = true;
      state.pin = pin;
      state.busy = false;
      toast("PIN set.", "ok");
      rebuild();
      const select = $("#gw-select");
      if (select) select.focus();
      refresh();
    } catch (err) {
      setBusy(false);
      fieldError(first, describeWriteError(err));
      first.focus();
      if (/already set/i.test((err && err.message) || "")) refresh();
    }
  }

  function chooseGw(key) {
    state.predictGw = key;
    state.lastResult = null;
    clearFormError();
    render();
  }
  function onGwNav(e) {
    const step = e.target.closest("#gw-prev") ? -1 : e.target.closest("#gw-next") ? 1 : 0;
    const m = state.model;
    if (!step || !m) return;
    const list = predictGws(m);
    const current = selectedGw(m);
    const next = list[list.findIndex(g => g.key === (current && current.key)) + step];
    if (next) chooseGw(next.key);
  }

  function bump(input) {
    if (still()) return;
    input.classList.remove("bump");
    void input.offsetWidth;
    input.classList.add("bump");
  }
  function stepScore(input, delta) {
    const fid = Number(input.dataset.fid), side = input.dataset.side;
    const current = getEntry(fid)[side];
    const next = current == null ? (delta > 0 ? 1 : 0) : Math.max(0, Math.min(20, current + delta));
    setEntry(fid, side, next, true);
    clearFormError();
    syncPredict();
    bump(input);
  }
  function onFixtureClick(e) {
    const button = e.target.closest(".step");
    if (!button || button.disabled) return;
    const input = document.getElementById(button.dataset.for);
    if (input) stepScore(input, Number(button.dataset.step));
  }
  const isScore = el => !!el && el.classList && el.classList.contains("score");
  function onScoreInput(e) {
    const input = e.target;
    if (!isScore(input)) return;
    const digits = input.value.replace(/\D/g, "").slice(0, 2);
    setEntry(Number(input.dataset.fid), input.dataset.side, digits === "" ? null : Math.min(20, parseInt(digits, 10)), false);
    clearFormError();
    syncPredict();
  }
  function onScoreChange(e) {
    const input = e.target;
    if (!isScore(input)) return;
    const fid = Number(input.dataset.fid), side = input.dataset.side;
    const entry = getEntry(fid);
    if (entry[side] != null && entry[side === "h" ? "a" : "h"] == null) {
      setEntry(fid, side, entry[side], true);   // a score needs both sides: default the other to 0
      syncPredict();
    }
  }
  function onScoreKey(e) {
    const input = e.target;
    if (!isScore(input)) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      stepScore(input, e.key === "ArrowUp" ? 1 : -1);
    } else if (e.key === "Enter") {
      e.preventDefault();   // Next / Done on the keypad moves on; it never submits half a form
      const fields = $$("#predict-fixtures .score:not(:disabled)");
      const next = fields[fields.indexOf(input) + 1];
      if (next) next.focus();
      else input.blur();
    }
  }
  function onScoreFocus(e) {
    if (isScore(e.target)) { try { e.target.select(); } catch (_) { /* ignore */ } }
  }

  const digitsOnly = input => {
    const clean = input.value.replace(/\D/g, "").slice(0, 12);
    if (input.value !== clean) input.value = clean;
    return clean;
  };
  function onSubmitBoxInput(e) {
    if (e.target.id !== "pin") return;
    state.pin = digitsOnly(e.target);
    fieldError(e.target, null);
    syncPredict();
  }
  function onSubmitBoxClick(e) {
    const toggle = e.target.closest("#pin-toggle");
    if (toggle) {
      const pin = $("#pin");
      const show = pin.type === "password";
      pin.type = show ? "text" : "password";
      toggle.setAttribute("aria-pressed", String(show));
      toggle.textContent = show ? "Hide" : "Show";
      return;
    }
    if (e.target.closest("#load-btn")) loadSavedPicks();
  }

  async function loadSavedPicks() {
    if (state.busy || !state.player) return;
    clearFormError();
    const pinInput = $("#pin");
    const pin = state.pin.trim();
    if (!pin) {
      fieldError(pinInput, "Enter your PIN to load saved picks.");
      pinInput.focus();
      return;
    }
    const player = state.player;
    setBusy(true);
    try {
      const res = await api.myPicks(player, pin);
      const weight = { confirmed: 3, draft: 2, fun: 1 };
      const newer = (a, b) => {
        const ta = toMs(a.updated_at) || 0, tb = toMs(b.updated_at) || 0;
        return ta !== tb ? ta > tb : (weight[a.kind] || 0) > (weight[b.kind] || 0);
      };
      const best = new Map();
      for (const row of (res && res.picks) || []) {
        const held = best.get(row.fixture_id);
        if (!held || newer(row, held)) best.set(row.fixture_id, row);
      }
      const mine = entriesFor(player);
      const saved = (state.saved[player] = {});
      for (const [fid, row] of best) {
        mine[fid] = { h: Number(row.home_pred), a: Number(row.away_pred) };
        saved[fid] = { h: Number(row.home_pred), a: Number(row.away_pred), kind: row.kind };
      }
      store.set("entries", state.entries);
      state.busy = false;
      const gw = state.model && selectedGw(state.model);
      const count = gw ? gw.fixtures.filter(f => best.has(f.id)).length : best.size;
      const where = gw ? ` for ${gw.label}` : "";
      toast(count ? `Loaded ${plural(count, "saved pick")}${where}.` : `No saved picks${where}.`, "ok");
      render();
    } catch (err) {
      setBusy(false);
      const message = describeWriteError(err);
      if (/pin/i.test((err && err.message) || "")) {
        fieldError(pinInput, message);
        pinInput.focus();
      } else showFormError(message);
    }
  }

  async function onSubmit(e) {
    e.preventDefault();
    const m = state.model;
    if (state.busy || !m || !state.player) return;
    const gw = selectedGw(m);
    if (!gw) return;
    clearFormError();
    const player = state.player;
    const pin = state.pin.trim();
    const confirming = pin.length > 0;
    const open = gw.fixtures.filter(f => !f.locked && !pickedIn(f, player));
    const picks = [], half = [], empty = [];
    for (const f of open) {
      const entry = getEntry(f.id);
      if (entry.h != null && entry.a != null) picks.push({ fixture_id: f.id, home: entry.h, away: entry.a });
      else if (entry.h != null || entry.a != null) half.push(f);
      else empty.push(f);
    }
    const vs = f => `${f.home} v ${f.away}`;
    const blanks = list => list.flatMap(f => {
      const entry = getEntry(f.id);
      return [entry.h == null ? `s-${f.id}-h` : null, entry.a == null ? `s-${f.id}-a` : null].filter(Boolean);
    });
    if (!open.length) return showFormError("All fixtures are locked.");
    if (half.length) return showFormError(`Incomplete score: ${half.map(vs).join(", ")}.`, blanks(half));
    if (confirming && empty.length) {
      return showFormError(`To confirm, enter a score for every fixture. Missing: ${empty.map(vs).join(", ")}.`, blanks(empty));
    }
    if (!picks.length) return showFormError("Enter at least one score.", blanks(open).slice(0, 1));

    setBusy(true);
    try {
      const res = (await api.submitPicks(player, confirming ? pin : null, picks)) || {};
      const fun = Array.isArray(res.fun) ? res.fun : [];
      const funIds = new Set(fun.map(x => Number(x.fixture_id)));
      const saved = (state.saved[player] ||= {});
      for (const pick of picks) {
        saved[pick.fixture_id] = {
          h: pick.home, a: pick.away,
          kind: funIds.has(pick.fixture_id) ? "fun" : res.mode === "confirmed" ? "confirmed" : "draft",
        };
      }
      const confirmed = Number(res.confirmed) || 0;
      state.lastResult = {
        player, gwKey: gw.key, mode: res.mode === "confirmed" ? "confirmed" : "draft",
        confirmed, drafts: Number(res.drafts) || 0, fun, submittedAt: res.submitted_at || null,
      };
      if (res.mode === "confirmed") state.pin = "";
      state.busy = false;
      if (confirmed > 0 && fun.length) toast(`${plural(confirmed, "pick")} confirmed, ${fun.length} saved as fun picks (not counted).`, "ok");
      else if (confirmed > 0) toast(`${plural(confirmed, "pick")} confirmed for ${gw.label}.`, "ok");
      else if (res.mode === "confirmed") toast("Saved as fun picks (not counted).");
      else toast("Draft saved (not counted).");
      if (confirmed > 0) celebrate();
      await refresh();
      const title = $("#result-title");
      if (title) {
        title.focus({ preventScroll: true });
        $("#result-card").scrollIntoView({ block: "nearest", behavior: still() ? "auto" : "smooth" });
      }
    } catch (err) {
      setBusy(false);
      const message = describeWriteError(err);
      const pinInput = $("#pin");
      if (/pin/i.test((err && err.message) || "") && pinInput) {
        fieldError(pinInput, message);
        pinInput.focus();
      } else showFormError(message);
      toast(message, "error");
    }
  }

  // ---------- 9. gameweeks ----------
  const GW_STATUS = { open: ["pencil", "Open"], locked: ["lock", "Locked"], live: [null, "Live"], complete: ["check", "Complete"] };
  function statusBadge(gw) {
    const [ico, label] = GW_STATUS[gw.status] || GW_STATUS.open;
    return h("span", { class: `badge ${gw.status}` }, ico ? icon(ico) : h("span", { class: "dot pulse", "aria-hidden": "true" }), label);
  }

  function fixtureHead(f, split) {
    const when = f.finished ? `${fmtDay(f.kickoffUtc)} · FT` : f.live ? `Live · KO ${fmtTime(f.kickoffUtc)}` : fmtDateTime(f.kickoffUtc);
    return h("th", { scope: "row" },
      h("span", { class: "gx" }, h("span", {}, f.home), h("span", {}, f.away)),
      h("span", { class: "gx-when" + (f.live ? " live" : "") }, when),
      split && h("span", { class: "gx-split" }, split));
  }

  function scoreCell(f) {
    const scored = f.homeScore != null && f.awayScore != null;
    return h("td", { class: "gx-score" + (f.live ? " live" : "") },
      scored ? h("b", {}, scoreText(f.homeScore, f.awayScore)) : h("span", { "aria-label": "Not played" }, "–"));
  }

  function pickCell(f, player, scoring) {
    const slot = f.picks[player];
    const pick = slot.shown;
    if (!pick) return h("span", { class: "pick none" }, h("span", { "aria-hidden": "true" }, "—"), h("span", { class: "sr-only" }, "no pick"));
    const score = scoreText(pick.home, pick.away);
    const inPlay = f.live && f.homeScore != null && f.awayScore != null;
    const pts = pick.points ?? (inPlay ? L.pointsFor([pick.home, pick.away], [Number(f.homeScore), Number(f.awayScore)], scoring) : null);
    if (slot.shownKind !== "confirmed") {
      const why = pick.reason === "restricted_deadline_day" ? "submitted on deadline day under the last-submitter rule" : "late pick";
      return h("span", { class: "pick fun" },
        h("span", { class: "pick-score" }, score),
        h("span", { class: "tag fun" }, "fun"),
        h("span", { class: "sr-only" }, `${why}, not counted${pts != null ? `, would have scored ${pts}` : ""}`));
    }
    if (!slot.counted) {
      return h("span", { class: "pick void" },
        h("span", { class: "pick-score" }, score),
        h("span", { class: "tag fun" }, "void"),
        h("span", { class: "sr-only" }, `week void, not counted${pts != null ? `, would have scored ${pts}` : ""}`));
    }
    const cls = pts === scoring.exact ? "p3" : pts === scoring.result ? "p1" : "p0";
    const spoken = pts === scoring.exact ? `exact score, ${plural(pts, "point")}` : pts === scoring.result ? `right result, ${plural(pts, "point")}` : "0 points";
    return h("span", { class: "pick" },
      h("span", { class: "pick-score" }, score),
      pts != null && [h("span", { class: `pts ${cls}${inPlay ? " provisional" : ""}`, "aria-hidden": "true" }, pts > 0 ? `+${pts}` : "0"), h("span", { class: "sr-only" }, inPlay ? `${spoken} if it ends like this` : spoken)]);
  }

  function predictionCell(slot) {
    const pick = slot.shown;
    if (!pick) return h("span", { class: "pick none", "aria-label": "No pick" }, "—");
    return h("span", { class: "pick" },
      h("span", { class: "pick-score" }, scoreText(pick.home, pick.away)),
      slot.shownKind === "fun" && [
        pick.reason === "late" && h("span", { class: "tag fun" }, "Late"),
        h("span", { class: "sr-only" }, "Doesn't count"),
      ]);
  }

  const sideOf = pick => pick.home > pick.away ? "h" : pick.home < pick.away ? "a" : "d";

  /** "3 back Ipswich · 1 draw" */
  function splitText(m, f) {
    const n = { h: 0, d: 0, a: 0 };
    for (const p of m.players) if (f.picks[p].shown) n[sideOf(f.picks[p].shown)]++;
    return [
      n.h && `${n.h} back ${f.home}`,
      n.d && `${n.d} ${n.d === 1 ? "draw" : "draws"}`,
      n.a && `${n.a} back ${f.away}`,
    ].filter(Boolean).join(" · ");
  }

  const hasPicks = (m, gw) => gw.fixtures.some(f => m.players.some(p => f.picks[p].shown));

  /** The same replay icon as the one above the podium. */
  function replayReveal(gw) {
    return h("button", { type: "button", class: "btn small quiet replay", "data-replay-btn": gw.key, "aria-label": `Replay ${gw.label} reveal` },
      icon("play"), h("span", { class: "replay-word" }, "Replay"));
  }

  function buildReveal(m, gw, open = false) {
    if (!gw.deadlinePassed || !hasPicks(m, gw)) return null;
    const pinball = state.pinball.has(gw.key);
    const shown = (open || state.revealed.has(gw.key)) && !pinball;
    return h("div", { class: "reveal", "data-reveal": gw.key },
      h("div", { class: "reveal-bar" },
        h("div", { class: "seg", role: "group", "aria-label": `Reveal ${gw.label}` },
          h("button", { type: "button", "data-reveal-btn": gw.key, "aria-pressed": String(shown) }, "Reveal"),
          gw.fixtures.some(f => f.finished) && h("button", { type: "button", "data-pinball-btn": gw.key, "aria-pressed": String(pinball) }, "Pinball")),
        shown && replayReveal(gw)),
      pinball && R.buildPinball(m, gw),
      shown && buildRevealList(m, gw));
  }

  function buildRevealList(m, gw) {
    const label = pick => scoreText(pick.home, pick.away);
    return h("ol", { class: "reveal-list" }, gw.fixtures.map(f => h("li", { class: "reveal-fx" },
        h("div", { class: "reveal-lanes" }, [["h", f.home], ["d", "Draw"], ["a", f.away]].map(([side, name]) =>
          h("div", { class: "reveal-lane" },
            h("span", { class: "reveal-label" }, name),
            h("span", { class: "reveal-tokens" }, m.players.filter(p => f.picks[p].shown && sideOf(f.picks[p].shown) === side)
              .map(p => h("span", { class: "reveal-token", title: `${nameOf(p)} ${label(f.picks[p].shown)}` },
                token(p, "ok"), h("small", {}, label(f.picks[p].shown)))))))))));
  }

  /**
   * On the Table page a reveal plays by itself once, the first time it's scrolled into view. Until then its
   * picks stay hidden, so they aren't given away first. Later visits, and phones set to reduce motion, just show them.
   */
  const revealWatch = "IntersectionObserver" in window && new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) playFirstReveal(e.target);
  }, { threshold: .4 });
  function awaitReveals() {
    if (!revealWatch || still()) return;
    for (const list of $$("#week-card .reveal-list")) {
      const { reveal } = list.closest("[data-reveal]").dataset;
      if (state.seenReveal.has(reveal) || list.classList.contains("waiting")) continue;
      list.classList.add("waiting");
      revealWatch.observe(list);
    }
  }
  function playFirstReveal(list) {
    const { reveal } = list.closest("[data-reveal]").dataset;
    revealWatch.unobserve(list);
    list.classList.remove("waiting");
    state.revealed.add(reveal);
    state.seenReveal.add(reveal);
    store.set("seenReveal", [...state.seenReveal]);
    playReveal(list);
  }

  function playReveal(list) {
    if (!list || still()) return;
    $$(".reveal-fx", list).forEach((row, i) => {
      const box = row.getBoundingClientRect();
      const centre = box.left + box.width / 2;
      for (const tok of $$(".reveal-token", row)) {
        if (typeof tok.animate !== "function") continue;
        for (const a of tok.getAnimations()) a.cancel();
        const r = tok.getBoundingClientRect();
        const dx = centre - (r.left + r.width / 2);
        tok.animate([
          { transform: `translateX(${dx}px) scale(.4)`, opacity: 0 },
          { transform: `translateX(${dx}px) scale(1.15)`, opacity: 1, offset: .3 },
          { transform: "none", opacity: 1 },
        ], { duration: 900, delay: 250 + i * 450, easing: "cubic-bezier(.3,.1,.2,1)", fill: "backwards" });
      }
    });
  }

  function onRevealClick(e) {
    const button = e.target.closest("[data-reveal-btn], [data-pinball-btn], [data-launch], [data-replay-btn]");
    if (!button) return;
    const { revealBtn, pinballBtn, launch, replayBtn } = button.dataset;
    if (replayBtn) {
      const list = $$("[data-reveal]", e.currentTarget).filter(el => el.dataset.reveal === replayBtn).map(el => $(".reveal-list", el))[0];
      if (list && list.classList.contains("waiting")) playFirstReveal(list);
      else playReveal(list);
      return;
    }
    const key = revealBtn || pinballBtn || launch;
    const host = e.currentTarget;
    // a second tap puts it away, unless it's a reveal that hasn't played yet
    if (!launch && button.getAttribute("aria-pressed") === "true" && !$(".reveal-list.waiting", button.closest("[data-reveal]"))) {
      const focused = document.activeElement === button;
      state.revealed.delete(key);
      state.pinball.delete(key);
      if (host.id === "week-card") {   // or the Table page would open it again as unseen
        state.seenReveal.add(key);
        store.set("seenReveal", [...state.seenReveal]);
      }
      render();
      const again = $$("[data-reveal]", host).find(el => el.dataset.reveal === key);
      if (again && focused) $(revealBtn ? "[data-reveal-btn]" : "[data-pinball-btn]", again).focus({ preventScroll: true });
      return;
    }
    if (revealBtn) { state.revealed.add(key); state.pinball.delete(key); }
    else state.pinball.add(key);
    render();
    const box = $$("[data-reveal]", host).find(el => el.dataset.reveal === key);
    if (!box) return;
    if (revealBtn) {
      const list = $(".reveal-list", box);
      if (list.classList.contains("waiting")) playFirstReveal(list);
      else playReveal(list);
      return;
    }
    const cab = $(".cab", box);
    if (pinballBtn) cab.scrollIntoView({ block: "start", behavior: still() ? "auto" : "smooth" });
    R.playPinball(cab, state.model, state.model.gameweeks.find(g => g.key === key));
  }
  function syncPinball() {
    for (const cab of $$(".cab")) {
      const gw = state.model && state.model.gameweeks.find(g => g.key === cab.dataset.cab);
      if (gw) R.readyPinball(cab, gw.label);
    }
  }
  function buildGrid(m, gw, predictionsOnly = false) {
    const uncounted = p => ["void", "missed"].includes(gw.compliance[p].state);
    return h("div", { class: "grid-wrap" }, h("table", { class: "grid" },
      h("caption", { class: "sr-only" }, `${gw.label}: ${predictionsOnly ? "predictions" : "everyone's picks and points"}`),
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Fixture"), h("th", { scope: "col", class: "gx-score" }, "Score"), m.players.map(p => h("th", { scope: "col" }, token(p, "ok"), nameOf(p))))),
      h("tbody", {}, gw.fixtures.map(f => h("tr", {}, fixtureHead(f, splitText(m, f)), scoreCell(f), m.players.map(p => h("td", {},
        predictionsOnly ? predictionCell(f.picks[p]) : pickCell(f, p, m.season.scoring)))))),
      !predictionsOnly && h("tfoot", {},
        h("tr", {}, h("th", { scope: "row" }, "Week total"), h("td", {}), m.players.map(p => h("td", {}, h("b", {}, gw.points[p])))),
        m.players.some(uncounted) && h("tr", { class: "grid-tags" }, h("th", { scope: "row" }, h("span", { class: "sr-only" }, "Not counted")), h("td", {}),
          m.players.map(p => h("td", {}, uncounted(p) && h("span", { class: "cell-note" }, gw.compliance[p].state)))))));
  }

  function buildGwNotes(m, gw) {
    const notes = [];
    for (const p of m.players) {
      const c = gw.compliance[p];
      if (c.state === "missed") notes.push(h("li", { class: "missed" }, icon("x"), h("span", {}, h("strong", {}, nameOf(p)), ": Missed")));
      else if (c.state === "void") {
        const why = c.reason === "restricted_deadline_day" ? "submitted on deadline day under the last-submitter rule" : "went last two weeks in a row";
        notes.push(h("li", { class: "void" }, icon("ban"), h("span", {}, h("strong", {}, nameOf(p)), `: Void — ${why}`)));
      }
    }
    return notes.length ? h("ul", { class: "gw-notes" }, notes) : null;
  }

  function buildGwBody(m, gw, index, isCurrent) {
    const prev = m.gameweeks[index - 1], next = m.gameweeks[index + 1];
    const r = gw.restriction;
    const last = gw.lastSubmitters || [];
    const restricted = !prev ? null
      : gw.countAll ? `nobody, ${nameOf(COMMISSIONER)} is counting all scores`
      : !r.known ? `decided when ${prev.label}'s deadline passes`
        : r.players.length ? `${listNames(r.players)} (last to submit in ${prev.label})` : "nobody";
    const meta = h("div", { class: "gw-meta" },
      h("p", {}, icon("clock"), h("strong", {}, "Deadline:"), timeEl(gw.deadlineUtc), "UK",
        !gw.deadlinePassed && ["·", h("span", { class: "countdown", "data-countdown": toMs(gw.deadlineUtc) })]),
      restricted && h("p", {}, icon("ban"), h("strong", {}, "Can't go last:"), restricted),
      gw.deadlinePassed && h("p", {}, icon("hourglass"), h("strong", {}, "Last to submit:"),
        last.length ? listNames(last) : "none recorded", last.length && next ? ` (can't go last in ${next.label})` : null));

    if (gw.deadlinePassed) {
      return [meta, buildGrid(m, gw), buildReveal(m, gw), buildGwNotes(m, gw),
        h("p", { class: "legend" },
          h("span", {}, h("span", { class: "pts p3" }, "+3"), "exact"),
          h("span", {}, h("span", { class: "pts p1" }, "+1"), "result"),
          h("span", {}, h("span", { class: "pts p0" }, "0"), "miss"),
          h("span", {}, h("span", { class: "tag fun" }, "fun"), "not counted"))];
    }
    return [
      meta,
      h("ul", { class: "gw-status", "aria-label": `Who's in for ${gw.label}` }, m.players.map(p => {
        const status = gw.submissions[p].status;
        return h("li", { class: status }, icon(STATUS[status].icon), `${nameOf(p)}: ${STATUS[status].text}`);
      })),
      h("ul", { class: "fixture-list" }, gw.fixtures.map(f => h("li", {},
        h("span", { class: "fl-teams" }, `${f.home} v ${f.away}`),
        h("span", { class: "fl-when" }, timeEl(f.kickoffUtc)),
        h("span", { class: "fl-comp" }, compLabel(f))))),
      h("button", { type: "button", class: "btn small", id: `gwp-${safeId(gw.key)}`, "data-predict": gw.key }, `Predict ${gw.label}`),
    ];
  }

  function buildGw(m, gw, index) {
    const isCurrent = !!m.currentGameweek && m.currentGameweek.key === gw.key;
    const first = gw.fixtures[0], last = gw.fixtures[gw.fixtures.length - 1];
    const id = safeId(gw.key);
    return h("details", { class: "card gw" + (isCurrent ? " is-current" : ""), "data-key": gw.key, id: `gw-${id}` },
      h("summary", { id: `gws-${id}` },
        h("h3", { class: "gw-head" },
          h("span", { class: "gw-num" }, gw.label, statusBadge(gw),
            isCurrent && h("span", { class: "tag" }, m.inPlay.length ? "Next" : "Current"),
            !gw.deadlinePassed && !isCurrent && h("span", { class: "tag provisional" }, "Provisional")),
          h("span", { class: "gw-sub" }, `${gw.title} · ${fmtRange(first.kickoffUtc, last.kickoffUtc)}`)),
        h("span", { class: "gw-side" }, icon("down", "chev"))),
      h("div", { class: "gw-body" }, buildGwBody(m, gw, index, isCurrent)));
  }

  /** The teletext page on show. Weeks can't disappear, but a page number is still checked. */
  const teletextPage = m => Math.min(state.page ?? R.latestPage(m), m.gameweeks.length);

  function onTeletextKey(e) {
    const button = e.target.closest("[data-tt]");
    const m = state.model;
    if (!button || !m) return;
    const page = teletextPage(m), action = button.dataset.tt;
    const to = action === "table" ? 0 : action === "latest" ? R.latestPage(m) : Math.max(1, Math.min(m.gameweeks.length, page + (action === "next" ? 1 : -1)));
    state.page = action === "latest" ? null : to;
    R.spinPage($("#gw-teletext"), to, () => keepFocus(renderGameweeks));
  }

  /** Finished weeks fold away, latest first, so the list starts at the week being played, the next one, or the season's last. */
  function buildGwList(m) {
    const cards = m.gameweeks.map((gw, i) => ({ gw, card: buildGw(m, gw, i), over: gw.status === "complete" && !m.inPlay.includes(gw) }));
    const over = cards.filter(x => x.over), rest = cards.filter(x => !x.over);
    if (!rest.length) rest.push(over.pop());   // season over: the last week stays out
    if (!over.length) return h("div", { class: "gw-list" }, cards.map(x => x.card));
    const first = over[0].gw, last = over[over.length - 1].gw;
    return h("div", { class: "gw-list" },
      h("details", { class: "card gw gw-earlier", "data-key": "earlier" },
        h("summary", { id: "gws-earlier" },
          h("h3", { class: "gw-head" }, h("span", { class: "gw-num" }, "Earlier weeks"),
            h("span", { class: "gw-sub" }, first === last ? first.label : `${first.label} to ${last.label}`)),
          h("span", { class: "gw-side" }, icon("down", "chev"))),
        h("div", { class: "gw-list" }, over.reverse().map(x => x.card))),
      rest.map(x => x.card));
  }

  function renderGameweeks() {
    const m = state.model;
    const teletext = !!m && m.gameweeks.length > 0 && state.teletext;
    $("#gw-view").hidden = !m || !m.gameweeks.length;
    pressed("#gw-view", teletext ? "teletext" : "list");
    for (const id of ["gw-list", "gw-postponed"]) $(`#${id}`).hidden = teletext;
    $("#gw-teletext").hidden = !teletext;
    mount($("#gw-teletext"), () => teletext && R.buildTelly(m));
    if (teletext) {
      mount($("#gw-teletext .tt"), () => R.buildTeletext(m, teletextPage(m)));
      R.teletextKeys($("#gw-teletext"), m, teletextPage(m));
      tick();
    }
    if (!m) {
      mount($("#gw-list"), () => panelPlaceholder());
      mount($("#gw-postponed"), () => null);
      return;
    }
    if (!state.openGw) state.openGw = new Set([...m.inPlay, m.currentGameweek || m.gameweeks[m.gameweeks.length - 1]].filter(Boolean).map(g => g.key));
    mount($("#gw-list"), () => m.gameweeks.length ? buildGwList(m) : h("p", { class: "empty" }, "No gameweeks yet."));
    mount($("#gw-postponed"), () => m.postponed.length > 0 && h("section", { class: "card postponed", "aria-labelledby": "pp-title" },
      h("h3", { id: "pp-title" }, "Postponed / unscheduled"),
      h("ul", { class: "fixture-list" }, m.postponed.map(f => h("li", {},
        h("span", { class: "fl-teams" }, `${f.home} v ${f.away}`),
        h("span", { class: "fl-when" }, "Date to be confirmed"),
        h("span", { class: "fl-comp" }, f.group_label || f.competition || ""))))));
    syncGameweeks();
  }
  function syncGameweeks() {
    for (const details of $$("#gw-list details")) {
      const want = state.openGw.has(details.dataset.key);
      if (details.open !== want) details.open = want;
    }
    syncPinball();
  }

  // ---------- 10. stats ----------
  /** What the trump cards compare. The highest wins unless `low`. */
  const TRUMPS = [
    { key: "points", label: "Points", value: (m, row) => row.points },
    { key: "exact", label: "Exact scores", value: (m, row) => row.exact },
    { key: "results", label: "Right results", value: (m, row) => row.results },
    { key: "week", label: "Best week", value: (m, row) => Math.max(0, ...m.gameweeks.map(g => g.points[row.player])) },
    { key: "streak", label: "Best streak", value: (m, row) => m.stats.perPlayer[row.player].longestStreak },
    { key: "missed", label: "Weeks missed", low: true, value: (m, row) => m.gameweeks.filter(g => g.compliance[row.player].state === "missed").length },
  ];
  function trumpWinners(m, trump) {
    const values = m.table.map(row => trump.value(m, row));
    const best = trump.low ? Math.min(...values) : Math.max(...values);
    return { best, winners: m.table.filter((row, i) => values[i] === best).map(row => row.player) };
  }
  function onTrumpClick(e) {
    const button = e.target.closest("[data-trump]");
    if (!button) return;
    state.trump = button.dataset.trump;
    keepFocus(renderStats);
  }

  function buildPlayerCard(m, row) {
    const s = m.stats.perPlayer[row.player];
    const dash = "—";
    const nice = text => String(text).replace("-", "–");
    const pair = (label, value, wide) => [h("dt", { class: wide ? "wide" : null }, label), h("dd", { class: wide ? "wide" : null }, value)];
    const on = TRUMPS.find(t => t.key === state.trump);
    const { winners } = trumpWinners(m, on);
    const wins = winners.includes(row.player);
    return h("li", { class: `card pcard${wins ? winners.length > 1 ? " draws" : " wins" : ""}` },
      h("div", { class: "pcard-head" }, h("h4", {}, nameOf(row.player)), row.nbk ? nbkBadge() : row.crown && crownMark()),
      h("div", { class: "pcard-pic", style: lookStyle(row.player), "aria-hidden": "true" }, R.car(row.player, row.nbk ? "sad" : "ok")),
      h("p", { class: "pcard-car" }, `Drives a ${R.carName(row.player)}`),
      h("div", { class: "trumps" }, TRUMPS.map(t => h("button", {
        type: "button", id: `tr-${t.key}-${safeId(row.player)}`, "data-trump": t.key, "aria-pressed": String(t === on),
      }, h("span", {}, t.label), h("b", {}, t.value(m, row))))),
      h("details", { "data-more": row.player }, h("summary", {}, "More", icon("down", "chev")), h("dl", {},
        pair("Correct result", s.finishedPicks ? `${s.accuracyPct}% (${s.correctResults} of ${s.finishedPicks})` : dash),
        pair("Avg goals predicted", s.avgGoalsPredicted != null ? `${s.avgGoalsPredicted}${m.stats.actualAvgGoals != null ? ` (actual ${m.stats.actualAvgGoals})` : ""}` : dash),
        pair("Draws predicted", s.picks ? `${s.drawPct}%` : dash),
        pair("Most picked score", s.favouriteScore ? `${nice(s.favouriteScore.score)} ×${s.favouriteScore.times}` : dash),
        pair("Against the majority", s.picks ? `${s.contrarianPct}%` : dash),
        pair("Scoring streak now", s.currentStreak),
        pair("Times submitted last", s.submittedLast),
        pair("Avg time before deadline", s.avgHoursEarly != null ? `${s.avgHoursEarly}h` : dash),
        s.bestClub && pair("Best club", `${s.bestClub.name} (${s.bestClub.ppg} pts/game)`),
        s.worstClub && pair("Worst club", `${s.worstClub.name} (${s.worstClub.ppg} pts/game)`),
        s.biggestMiss && pair("Biggest miss", `${nice(s.biggestMiss.pick)} for ${s.biggestMiss.home} v ${s.biggestMiss.away} (finished ${nice(s.biggestMiss.actual)})`, true))));
  }

  function buildTrumps(m) {
    const on = TRUMPS.find(t => t.key === state.trump);
    const { best, winners } = trumpWinners(m, on);
    return [
      h("p", { class: "sr-only", "aria-live": "polite" }, h("strong", {}, `${on.label}: `),
        winners.length === m.players.length ? `all level on ${best}` : winners.length > 1 ? `${listNames(winners)} draw with ${best}` : `${nameOf(winners[0])} wins with ${best}`),
      h("p", { class: "help" }, "Tap a stat to see who wins it."),
      h("ul", { class: "pcards" }, m.table.map(row => buildPlayerCard(m, row))),
    ];
  }

  function buildStats(m) {
    const s = m.stats;
    if (!s.sampleSize && !s.headlines.length) return h("p", { class: "empty" }, "No stats yet. They appear after the first result.");
    const small = s.sampleSize < m.players.length * 4;
    return [
      small && h("p", { class: "alert info" }, icon("info"),
        h("span", {}, s.sampleSize ? `Small sample: ${plural(s.sampleSize, "scored pick")} so far.` : "Small sample: no results yet.")),
      h("section", { class: "stats-block", "aria-labelledby": "st-players" }, h("h3", { id: "st-players" }, "Trump cards"), buildTrumps(m)),
    ];
  }

  /** Headline ids, the most fun first. Anything not listed follows in the order logic.js gives it. */
  const BEST_HEADLINES = ["goldfish", "kiss", "howler", "contrarian", "streak", "cold", "twins", "nbkweeks"];
  const HEADLINES_SHOWN = 6;
  function buildStatsMore(m) {
    const s = m.stats;
    if (!s.sampleSize && !s.headlines.length) return null;
    const place = x => (BEST_HEADLINES.indexOf(x.id) + 1) || BEST_HEADLINES.length + 1;
    // the same headline for several players is one card with a line each
    const cards = new Map();
    for (const x of s.headlines) {
      if (cards.has(x.title)) cards.get(x.title).lines.push(x.text);
      else cards.set(x.title, { ...x, lines: [x.text] });
    }
    const sorted = [...cards.values()].sort((a, b) => place(a) - place(b));
    const headlines = state.allHeadlines ? sorted : sorted.slice(0, HEADLINES_SHOWN);
    const block = (id, title, ...kids) => h("section", { class: "stats-block", "aria-labelledby": id }, h("h3", { id }, title), kids);
    return [
      headlines.length > 0 && block("st-head", "Headlines",
        h("ul", { class: "headlines" }, headlines.map(x => h("li", { class: `card headline ${x.tone || ""}`.trim() },
          h("span", { class: "h-emoji", "aria-hidden": "true" }, x.emoji),
          h("span", { class: "h-title" }, x.title),
          h("div", { class: "h-text" }, x.lines.map(text => h("p", {}, relabel(text))))))),
        sorted.length > HEADLINES_SHOWN && h("button", { type: "button", class: "btn small", id: "all-headlines", "aria-expanded": String(!!state.allHeadlines) },
          state.allHeadlines ? "Show fewer" : `Show all ${sorted.length}`)),
      block("st-clubs", "Club backing",
        h("div", { class: "card table-card" }, h("table", { class: "matrix" },
          h("caption", {}, "Share of confirmed picks backing each club to win."),
          h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Player"), m.season.tracked.map(tla => h("th", { scope: "col" }, m.clubNames[tla] || tla)))),
          h("tbody", {}, m.players.map(p => h("tr", {}, h("th", { scope: "row" }, h("span", { class: "who-cell" }, token(p, "ok"), nameOf(p))), m.season.tracked.map(tla => {
            const t = (s.clubBacking[p] || {})[tla];
            if (!t || !t.picks) return h("td", {}, h("span", { "aria-hidden": "true" }, "—"), h("span", { class: "sr-only" }, "no picks"));
            return h("td", {}, h("b", {}, `${t.winPct}%`), h("span", { class: "of" }, `${t.win} of ${t.picks}`),
              h("span", { class: "meter", "aria-hidden": "true" }, h("i", { style: `width:${t.winPct}%` })));
          }))))))),
    ];
  }
  function renderStats() {
    const m = state.model;
    mount($("#stats-body"), () => m ? buildStats(m) : panelPlaceholder());
    for (const el of $$("[data-more]", $("#stats-body"))) if (state.more.has(el.dataset.more)) el.open = true;
    renderVersus(m);
    mount($("#stats-more"), () => m && buildStatsMore(m));
  }

  /** The versus screen starts as you against the best of the rest, or the top two if there's no name on this phone. */
  function versusPair(m) {
    if (state.versus && state.versus.every(p => m.players.includes(p))) return state.versus;
    const order = m.table.map(r => r.player);
    const first = order.includes(state.player) ? state.player : order[0];
    return [first, order.find(p => p !== first)];
  }
  function renderVersus(m) {
    const box = $("#versus-body");
    const on = !!m && m.players.length > 1 && m.stats.sampleSize > 0;
    const changed = mount(box, () => on && R.buildVersus(m, versusPair(m)));
    if (!on || !changed) return;
    if (state.fought || still() || !versusWatch) R.settleVersus(box, m, versusPair(m));
    else versusWatch.observe($(".vs-stage", box));
  }
  /** The first fight starts by itself when the ring comes into view. */
  const versusWatch = "IntersectionObserver" in window && new IntersectionObserver(entries => {
    if (!state.model || !entries.some(e => e.isIntersecting && e.target.isConnected)) return;
    fight();
  }, { threshold: .6 });
  function fight() {
    if (versusWatch) versusWatch.disconnect();
    state.fought = true;
    state.versus = versusPair(state.model);   // a new result mustn't swap the fighters
    R.playVersus($("#versus-body"), state.model, state.versus);
  }
  function onVersusClick(e) {
    const button = e.target.closest("[data-fighter], [data-fight]");
    if (!button || !state.model) return;
    if (button.dataset.fighter) {
      const pair = versusPair(state.model).slice(), player = button.dataset.fighter;
      if (pair.includes(player)) return;
      pair[state.versusNext] = player;
      state.versusNext = 1 - state.versusNext;
      state.versus = pair;
      state.fought = false;
      keepFocus(() => renderVersus(state.model));
    }
    fight();
  }

  // ---------- 11. rules example, tabs, toasts, confetti ----------
  function renderRulesExample() {
    const m = state.model;
    if (!m) return;
    const squad = listNames(m.players);
    if ($("#rules-players").textContent !== squad) $("#rules-players").textContent = squad;
    const gw = m.currentGameweek;
    if (!gw || gw.number < 2) return;
    const before = `Week ${gw.number - 1}`;
    const r = gw.restriction;
    const day = fmtDay(gw.deadlineUtc);
    const tail = `in ${gw.label} (deadline ${fmtDateTime(gw.deadlineUtc)})`;
    const text = r.known && r.players.length
      ? `${listNames(r.players)} submitted last in ${before}, so ${tail} ${r.players.length > 1 ? "they" : nameOf(r.players[0])} can't submit on ${day} and can't be the last to submit.`
      : `If ${nameOf(m.players[0])} submits last in ${before}, then ${tail} ${nameOf(m.players[0])} can't submit on ${day} and can't be the last to submit.`;
    if ($("#rules-example").textContent !== text) $("#rules-example").textContent = text;
  }

  const TABS = ["table", "predict", "gameweeks", "stats", "rules"];
  const tabFromHash = () => location.hash.replace(/^#/, "").toLowerCase();
  const tabAvailable = name => TABS.includes(name) && !$(`#tab-${name}`).hidden;
  function showTab(name, focus) {
    const tab = tabAvailable(name) ? name : "table";
    const changed = tab !== state.tab;
    state.tab = tab;
    document.body.dataset.tab = tab;   // Predict hides the reminder to predict
    for (const t of TABS) {
      const on = t === tab;
      const button = $(`#tab-${t}`);
      button.setAttribute("aria-selected", String(on));
      button.tabIndex = on ? 0 : -1;
      $(`#panel-${t}`).hidden = !on;
    }
    if (focus) $(`#tab-${tab}`).focus();
    revealTab(tab);
    if (!changed) return;
    // if the tab bar is stuck to the top, bring the new panel's start up underneath it
    const bar = $("#tabs");
    if (bar.getBoundingClientRect().top <= 1) {
      const top = $(`#panel-${tab}`).getBoundingClientRect().top + window.scrollY - bar.offsetHeight - 4;
      if (window.scrollY > top) window.scrollTo(0, Math.max(0, top));
    }
  }
  /** Keep the selected tab in view when the tab row scrolls sideways, and show which edges have more. */
  function syncTabEdges() {
    const list = $("#tabs [role='tablist']");
    const more = list.scrollWidth - list.clientWidth;
    list.parentElement.classList.toggle("can-left", list.scrollLeft > 2);
    list.parentElement.classList.toggle("can-right", list.scrollLeft < more - 2);
  }
  function revealTab(name) {
    const list = $("#tabs [role='tablist']");
    const button = $(`#tab-${name}`);
    const left = button.offsetLeft, right = left + button.offsetWidth;
    if (left < list.scrollLeft + 28) list.scrollLeft = Math.max(0, left - 28);
    else if (right > list.scrollLeft + list.clientWidth - 28) list.scrollLeft = right - list.clientWidth + 28;
    syncTabEdges();
  }
  function goTab(name) {
    showTab(name);
    if (tabFromHash() !== state.tab) location.hash = state.tab;
  }
  function goPredict(gwKey) {
    state.predictGw = gwKey;
    state.lastResult = null;
    render();
    goTab("predict");
    $("#panel-predict").focus({ preventScroll: true });
  }
  function onTabKey(e) {
    const list = TABS.filter(tabAvailable);
    const i = list.indexOf(state.tab);
    const next = e.key === "ArrowRight" ? list[(i + 1) % list.length]
      : e.key === "ArrowLeft" ? list[(i + list.length - 1) % list.length]
        : e.key === "Home" ? list[0] : e.key === "End" ? list[list.length - 1] : null;
    if (!next) return;
    e.preventDefault();
    history.replaceState(null, "", `#${next}`);
    showTab(next, true);
  }

  function toast(message, tone) {
    const box = $("#toasts");
    const close = h("button", { type: "button", class: "toast-close", "aria-label": "Dismiss" }, icon("x"));
    const el = h("div", { class: "toast" + (tone ? ` ${tone}` : ""), role: tone === "error" ? "alert" : null }, h("span", {}, message), close);
    close.addEventListener("click", () => el.remove());
    box.append(el);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => el.remove(), tone === "error" ? 9000 : 6000);
  }

  function celebrate() {
    if (still()) return;
    const colours = ["#FFD23F", "#A374FF", "#F26522", "#E0435F", "#4D86E8", "#FFFFFF"];
    const layer = h("div", { class: "confetti", "aria-hidden": "true" });
    const rand = (min, max) => min + Math.random() * (max - min);
    for (let i = 0; i < 44; i++) {
      layer.append(h("i", {
        style: `--x:${rand(0, 100).toFixed(1)}%;--c:${colours[i % colours.length]};--d:${rand(1.6, 2.8).toFixed(2)}s;` +
          `--w:${rand(0, 0.35).toFixed(2)}s;--sx:${rand(-80, 80).toFixed(0)}px;--r:${rand(-450, 450).toFixed(0)}deg`,
      }));
    }
    document.body.append(layer);
    setTimeout(() => layer.remove(), 3600);
  }

  // ---------- 12. boot ----------
  function retry() {
    state.status = "loading";
    state.loadError = null;
    render();
    refresh();
  }
  async function manualRefresh() {
    await refresh();
    if (state.status !== "ready") return;
    toast(state.refreshError ? "Refresh failed." : "Up to date.", state.refreshError ? "error" : "ok");
  }

  function onTableClick(e) {
    if (e.target.closest("#alt-toggle")) {
      state.alternate = !state.alternate;
      stopMoment(true);
      renderTable();
      renderAlternate();
      if (!state.alternate && state.wacky) startRace();
      return;
    }
    const view = e.target.closest("[data-view]");
    if (view) {
      if (state.wacky === (view.dataset.view === "wacky")) return;
      state.wacky = !state.wacky;
      stopMoment(true);
      renderTable();
      if (state.wacky) startRace();
      return;
    }
    const banana = e.target.closest("[data-banana]");
    if (banana) {
      const plan = window.NBKRetro.planBananas(state.model.table, state.player);
      if (plan && plan.backfires) R.backfire($("#wacky-track"), plan, banana.dataset.banana);
      else R.dropBananas($("#wacky-track"), plan);
      return;
    }
    if (e.target.closest("#nbk-action")) {
      if (state.wacky) startRace();
      else if (moment.playing) stopMoment(true);
      else startMoment(false);
      return;
    }
    const predict = e.target.closest("[data-predict]");
    if (predict) goPredict(predict.dataset.predict);
  }

  function bind() {
    $("#panel-table").addEventListener("click", onTableClick);
    $("#strip").addEventListener("click", e => {
      if (e.target.closest("#refresh-btn")) manualRefresh();
      const nudge = e.target.closest("[data-predict]");
      if (nudge) goPredict(nudge.dataset.predict);
    });
    $("#load-error").addEventListener("click", e => { if (e.target.closest("#retry-btn")) retry(); });

    const who = $("#predict-who");
    who.addEventListener("click", onWhoClick);
    who.addEventListener("submit", onPinSetup);
    who.addEventListener("input", e => {
      if (e.target.id !== "new-pin" && e.target.id !== "new-pin2") return;
      digitsOnly(e.target);
      fieldError(e.target, null);
    });
    $("#predict-gw").addEventListener("change", e => { if (e.target.id === "gw-select") chooseGw(e.target.value); });
    $("#predict-gw").addEventListener("click", onGwNav);
    const fixtures = $("#predict-fixtures");
    fixtures.addEventListener("click", onFixtureClick);
    fixtures.addEventListener("input", onScoreInput);
    fixtures.addEventListener("change", onScoreChange);
    fixtures.addEventListener("keydown", onScoreKey);
    fixtures.addEventListener("focusin", onScoreFocus);
    $("#predict-form").addEventListener("submit", onSubmit);
    $("#predict-submit").addEventListener("input", onSubmitBoxInput);
    $("#prediction-grid").addEventListener("click", onRevealClick);
    $("#gw-list").addEventListener("click", onRevealClick);
    $("#week-card").addEventListener("click", onRevealClick);
    $("#predict-submit").addEventListener("click", onSubmitBoxClick);
    $("#predict-commissioner").addEventListener("input", onCountInput);
    $("#predict-commissioner").addEventListener("submit", onCountAll);
    $("#predict-result").addEventListener("click", e => {
      if (!e.target.closest("#result-dismiss")) return;
      state.lastResult = null;
      render();
      const button = $("#submit-btn");
      if (button) button.focus();
    });

    $("#gw-view").addEventListener("click", e => {
      const view = e.target.closest("[data-view]");
      if (!view) return;
      state.teletext = view.dataset.view === "teletext";
      renderGameweeks();
    });
    $("#gw-teletext").addEventListener("click", onTeletextKey);
    $("#stats-body").addEventListener("click", onTrumpClick);
    $("#versus-body").addEventListener("click", onVersusClick);
    $("#stats-more").addEventListener("click", e => {
      if (!e.target.closest("#all-headlines")) return;
      state.allHeadlines = !state.allHeadlines;
      keepFocus(renderStats);
    });
    $("#stats-body").addEventListener("toggle", e => {
      const player = e.target.dataset && e.target.dataset.more;
      if (player) state.more[e.target.open ? "add" : "delete"](player);
    }, true);
    // the race only moves while it's on screen, to save battery
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(entries => $("#wacky-track").classList.toggle("asleep", !entries[entries.length - 1].isIntersecting)).observe($("#wacky-track"));
    }
    $("#gw-list").addEventListener("toggle", e => {
      const details = e.target;
      if (!state.openGw || !details.dataset || !details.dataset.key) return;
      if (details.open) state.openGw.add(details.dataset.key);
      else state.openGw.delete(details.dataset.key);
    }, true);
    $("#gw-list").addEventListener("click", e => {
      const button = e.target.closest("[data-predict]");
      if (button) goPredict(button.dataset.predict);
    });

    const tablist = $("#tabs [role='tablist']");
    tablist.addEventListener("click", e => {
      const tab = e.target.closest("[role='tab']");
      if (tab) goTab(tab.dataset.tab);
    });
    tablist.addEventListener("keydown", onTabKey);
    tablist.addEventListener("scroll", syncTabEdges, { passive: true });
    window.addEventListener("resize", syncTabEdges);
    window.addEventListener("hashchange", () => {
      const name = tabFromHash();
      if (tabAvailable(name)) showTab(name);
    });

    // iOS freezes timers in the background and restores pages from the back/forward cache
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") wake(); });
    window.addEventListener("pageshow", e => { if (e.persisted) wake(); });
    window.addEventListener("online", () => refresh());
  }

  function boot() {
    bind();
    showTab(tabFromHash());
    if (!L || !R) {
      state.status = "error";
      state.loadError = { title: "The page didn't load fully", text: "Check your connection and reload.", detail: `${L ? "retro.js" : "logic.js"} is missing.` };
      render();
      return;
    }
    render();
    refresh();
    setInterval(tick, 1000);
    setInterval(() => { if (state.board) rebuild(); }, 30000);
    setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 60000);
  }

  boot();
})();
