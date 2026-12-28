"""FA Cup and Carabao Cup ties involving the tracked clubs, from BBC Sport's scores feed.

Two jobs use this file:
  * every morning, .github/workflows/cups.yml runs it to keep data/manual_fixtures.json up to
    date: new ties, changed kick-offs and final 90-minute scores. It commits the file if it changed.
  * every 15 minutes, scripts/sync.py calls add_live_scores() so cup scores move during the game,
    just like league ones.

  python scripts/find_cups.py             # update data/manual_fixtures.json
  python scripts/find_cups.py --dry-run   # print what would change, write nothing

The feed is free and needs no key, but it's undocumented, so anything that doesn't add up is
reported and left alone rather than guessed.

What it never touches:
  * a tie that's already FINISHED (so a hand-corrected score sticks)
  * an entry with "_by_hand": true

Exits with an error (after saving everything else) when something needs a person, because
GitHub only sends an email when a run fails.
"""

from __future__ import annotations

import argparse
import calendar
import json
import sys
import zlib
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

import requests

if __package__ in (None, ""):
    sys.path.append(str(Path(__file__).resolve().parents[1]))

from scripts.fetch_results import DISPLAY_NAMES
from scripts.gameweeks import iso, london_date, parse_utc

ROOT = Path(__file__).resolve().parents[1]
CUP_FILE = ROOT / "data" / "manual_fixtures.json"
API = "https://web-cdn.api.bbci.co.uk/wc-poll-data/container/sport-data-scores-fixtures"
CUPS = {"FA Cup": "fa-cup", "Carabao Cup": "league-cup"}

# BBC team name -> the club codes football-data.org uses. A tracked club must be listed here.
# Other clubs only need listing to get their short name; the rest keep BBC's name and no code.
CLUBS = {
    "afc-bournemouth": "BOU", "arsenal": "ARS", "aston-villa": "AVL", "brentford": "BRE",
    "brighton-and-hove-albion": "BHA", "chelsea": "CHE", "coventry-city": "COV", "crystal-palace": "CRY",
    "everton": "EVE", "fulham": "FUL", "hull-city": "HUL", "ipswich-town": "IPS", "leeds-united": "LEE",
    "liverpool": "LIV", "manchester-city": "MCI", "manchester-united": "MUN", "newcastle-united": "NEW",
    "nottingham-forest": "NOT", "sunderland": "SUN", "tottenham-hotspur": "TOT",
}
ROUNDS = {"1st": "First", "2nd": "Second", "3rd": "Third", "4th": "Fourth", "5th": "Fifth"}
FINAL = {"FT", "AET", "PENS"}
CALLED_OFF = {"postponed": "POSTPONED", "cancelled": "CANCELLED", "abandoned": "SUSPENDED", "suspended": "SUSPENDED"}
LIVE = {"IN_PLAY", "EXTRA_TIME"}
STUCK_AFTER = timedelta(hours=6)   # the feed sometimes leaves a finished game "in play"
SAME_TIE_DAYS = 4                  # a club can't play two ties in one cup this close together


# ---------- reading the feed ----------
def months(start: datetime, end: datetime) -> list[tuple[date, date]]:
    """Whole calendar months: the feed rejects most other ranges (single days are fine)."""
    out, year, month = [], start.year, start.month
    while (year, month) <= (end.year, end.month):
        out.append((date(year, month, 1), date(year, month, calendar.monthrange(year, month)[1])))
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    return out


def fetch_events(cup: str, first: date, last: date) -> list[dict[str, Any]]:
    response = requests.get(API, timeout=30, params={
        "selectedStartDate": first.isoformat(), "selectedEndDate": last.isoformat(),
        "todayDate": london_date(datetime.now(timezone.utc)).isoformat(),
        "urn": f"urn:bbc:sportsdata:football:tournament:{CUPS[cup]}",
    })
    response.raise_for_status()
    return [
        event
        for day in response.json().get("eventGroups") or []
        for group in day.get("secondaryGroups") or []
        for event in group.get("events") or []
    ]


def fixture_id(feed_id: str) -> int:
    """A stable number for BBC's text id, well clear of football-data.org's and hand-entered ones."""
    return 100_000_000 + zlib.crc32(feed_id.encode()) % 800_000_000


def round_name(event: dict[str, Any]) -> str:
    words = ((event.get("stage") or {}).get("name") or "").split()
    return " ".join(ROUNDS.get(w, w) for w in words)


def score_at_90(event: dict[str, Any]) -> Optional[tuple[int, int]]:
    """The 90-minute score. While a game is in play it's the score so far, and it stops at 90."""
    scores = [str((event[side].get("runningScores") or {}).get("fulltime", "")) for side in ("home", "away")]
    return (int(scores[0]), int(scores[1])) if all(s.isdigit() for s in scores) else None


def read_tie(cup: str, event: dict[str, Any], tracked: set[str], now: datetime) -> Optional[dict[str, Any]]:
    """One cup game in the shape of a manual_fixtures.json entry, or None if no tracked club is in it."""
    codes = [CLUBS.get((event[side].get("urn") or "").rsplit(":", 1)[-1]) for side in ("home", "away")]
    if not set(codes) & tracked:
        return None
    names = [DISPLAY_NAMES.get(code) or event[side]["fullName"] for side, code in zip(("home", "away"), codes)]
    kickoff = parse_utc(event["startDateTime"])
    label = round_name(event)
    tie = {
        "id": fixture_id(event["id"]),
        "competition": cup,
        "group_label": f"{cup} - {label}" if label else cup,
        "home": names[0],
        "away": names[1],
        "home_tla": codes[0],
        "away_tla": codes[1],
        "kickoff_utc": iso(kickoff),
        "status": "SCHEDULED",
        "home_score": None,
        "away_score": None,
        "_bbc": event["id"],
    }
    state, period = event.get("status"), (event.get("periodLabel") or {}).get("value") or ""
    called_off = next((ours for word, ours in CALLED_OFF.items() if word in f"{state} {period}".lower()), None)
    problem = None
    if called_off:
        tie["status"] = called_off
    elif state == "MidEvent":
        score = score_at_90(event)
        if now - kickoff > STUCK_AFTER:
            problem = "should be over but the feed still shows it in play. Enter the score by hand if it stays like this"
        elif score:
            extra_time = "extratime" in (event["home"].get("runningScores") or {})
            tie.update(status="EXTRA_TIME" if extra_time else "IN_PLAY", home_score=score[0], away_score=score[1])
    elif state == "PostEvent":
        score = score_at_90(event)
        if period in FINAL and score:
            tie.update(status="FINISHED", home_score=score[0], away_score=score[1])
        else:
            problem = f"is over, but the 90-minute score is unclear ({period or 'no result'}). Enter it by hand"
    elif state != "PreEvent":
        problem = f"has a status this doesn't recognise ({state}). Check it by hand"
    ready = (event.get("time") or {}).get("timeCertainty") is not False and "TBC" not in names
    return {"tie": tie, "ready": ready, "problem": problem}


# ---------- updating the file ----------
def _tracked_sides(entry: dict[str, Any], tracked: set[str]) -> list[Optional[str]]:
    """[home, away] codes, with untracked clubs as None (their codes are optional in the file)."""
    return [tla if tla in tracked else None for tla in (entry.get("home_tla"), entry.get("away_tla"))]


def find_entry(
    tie: dict[str, Any], entries: list[dict[str, Any]], tracked: set[str], in_feed: set[str]
) -> Optional[dict[str, Any]]:
    """The file's entry for this tie: by feed id, else the same club in the same cup a few days either
    side. An entry linked to an id that has left the feed can match again (the feed reissued it)."""
    for e in entries:
        if e.get("_bbc") == tie["_bbc"]:
            return e
    kickoff = parse_utc(tie["kickoff_utc"])
    for e in entries:
        if e.get("_bbc") in in_feed or e.get("competition") != tie["competition"] or not e.get("kickoff_utc"):
            continue
        close = abs(parse_utc(e["kickoff_utc"]) - kickoff) <= timedelta(days=SAME_TIE_DAYS)
        if close and set(_tracked_sides(e, tracked)) & set(_tracked_sides(tie, tracked)) - {None}:
            return e
    return None


def update_entries(
    entries: list[dict[str, Any]], found: list[dict[str, Any]], tracked: set[str],
    start: datetime, end: datetime, now: datetime,
) -> tuple[list[dict[str, Any]], list[str], list[str]]:
    """(new entries, what changed, warnings). Pure: no network, and `entries` isn't modified."""
    entries = [dict(e) for e in entries]
    changes, warnings = [], []
    in_feed = {item["tie"]["_bbc"] for item in found}
    for item in sorted(found, key=lambda x: (x["tie"]["kickoff_utc"], x["tie"]["id"])):
        tie = item["tie"]
        title = f"{tie['competition']}: {tie['home']} v {tie['away']}"
        kickoff = parse_utc(tie["kickoff_utc"])
        entry = find_entry(tie, entries, tracked, in_feed)

        if entry is None:
            if not start <= kickoff <= end or tie["status"] != "SCHEDULED":
                continue
            if kickoff <= now:
                warnings.append(f"{title} has already kicked off and was never added, so nobody could pick it")
            elif not item["ready"]:
                changes.append(f"Waiting for the kick-off time or opponent: {title}")
            elif tie["id"] in {e["id"] for e in entries}:
                warnings.append(f"{title} has the same id as another entry. Add it by hand")
            else:
                entries.append(tie)
                changes.append(f"Added {title}, {tie['kickoff_utc']}")
            continue

        if entry.get("_by_hand") or entry.get("status") == "FINISHED":
            continue
        if _tracked_sides(entry, tracked) != _tracked_sides(tie, tracked):
            warnings.append(f"{title} doesn't match the entry {entry.get('home')} v {entry.get('away')}. Check it by hand")
            continue
        if item["problem"]:
            warnings.append(f"{title} {item['problem']}")
            continue
        new = {}
        if tie["status"] not in LIVE:   # the file records results; scripts/sync.py shows live scores
            new = {k: tie[k] for k in ("status", "home_score", "away_score")}
        if item["ready"]:
            new["kickoff_utc"] = tie["kickoff_utc"]
        if entry.get("_bbc") != tie["_bbc"]:
            changes.append(f"{title}: linked to the feed")
            entry["_bbc"] = tie["_bbc"]
        for key, value in new.items():
            if key == "kickoff_utc" and parse_utc(entry[key]) == parse_utc(value):
                continue
            if entry.get(key) != value:
                changes.append(f"{title}: {key} {entry.get(key)} -> {value}")
                entry[key] = value

    for e in entries:
        if e.get("_bbc") and e["_bbc"] not in in_feed and e.get("status") != "FINISHED" and not e.get("_by_hand"):
            warnings.append(f"{e['competition']}: {e['home']} v {e['away']} has disappeared from the feed. Check it by hand")
    return entries, changes, warnings


def add_live_scores(entries: list[dict[str, Any]], tracked: set[str], now: datetime) -> list[dict[str, Any]]:
    """The file's entries with the current score on any tie that has kicked off but isn't recorded
    as finished yet. Only asks the feed when there is one. If the feed is down, the entries come
    back unchanged and the sync carries on."""
    entries = [dict(e) for e in entries]
    days: dict[tuple[str, date], list[dict[str, Any]]] = {}
    for e in entries:
        if e.get("competition") not in CUPS or e.get("_by_hand") or e.get("status") != "SCHEDULED":
            continue
        kickoff = parse_utc(e["kickoff_utc"])
        if kickoff <= now:
            days.setdefault((e["competition"], london_date(kickoff)), []).append(e)
    for (cup, day), started in days.items():
        try:
            found = [t for event in fetch_events(cup, day, day) if (t := read_tie(cup, event, tracked, now))]
        except (requests.RequestException, ValueError, KeyError, TypeError) as error:
            print(f"::warning title=Cup scores::{cup} scores for {day} not available: {error}")
            continue
        in_feed = {item["tie"]["_bbc"] for item in found}
        for item in found:
            tie = item["tie"]
            entry = find_entry(tie, started, tracked, in_feed)
            if entry and not item["problem"] and _tracked_sides(entry, tracked) == _tracked_sides(tie, tracked):
                entry.update({k: tie[k] for k in ("status", "home_score", "away_score")})
    return entries


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true", help="print the changes, write nothing")
    args = parser.parse_args()

    config = json.loads((ROOT / "data" / "competition.json").read_text(encoding="utf-8"))
    doc = json.loads(CUP_FILE.read_text(encoding="utf-8"))
    tracked = {t.upper() for t in config["tracked_tlas"]}
    unknown = tracked - set(CLUBS.values())
    if unknown:
        raise SystemExit(f"Add the BBC team name for {', '.join(sorted(unknown))} to CLUBS in scripts/find_cups.py")
    start, end = parse_utc(config["window_start"]), parse_utc(config["window_end"])

    now = datetime.now(timezone.utc)

    events = [(cup, event) for cup in CUPS for first, last in months(start, end) for event in fetch_events(cup, first, last)]
    if not events:
        raise SystemExit("The cup feed returned no games at all. Nothing was changed.")
    found = [tie for cup, event in events if (tie := read_tie(cup, event, tracked, now))]
    entries, changes, warnings = update_entries(doc["fixtures"], found, tracked, start, end, now)

    print(f"Checked {len(events)} cup games; {len(found)} involve {', '.join(sorted(tracked))}.")
    print("\n".join(changes) if changes else "No changes.")
    for text in warnings:
        print(f"::warning title=Cup ties::{text}")   # shown on the run's page in GitHub
    if not args.dry_run and entries != doc["fixtures"]:
        doc["fixtures"] = entries
        CUP_FILE.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    if warnings:
        raise SystemExit(f"{len(warnings)} cup tie(s) need checking by hand. See the warnings above.")


if __name__ == "__main__":
    main()
