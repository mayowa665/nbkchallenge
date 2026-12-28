"""Find FA Cup and Carabao Cup ties involving the tracked clubs and keep
data/manual_fixtures.json up to date: new ties, changed kick-offs and 90-minute scores.

Run every morning by .github/workflows/cups.yml, which commits the file if it changed.
scripts/sync.py then puts each tie in its gameweek, exactly as if it had been typed in.

  python scripts/find_cups.py             # update data/manual_fixtures.json
  python scripts/find_cups.py --dry-run   # print what would change, write nothing

The source is ESPN's public scoreboard. It's free and needs no key, but it's undocumented,
so anything that doesn't add up is reported and left alone rather than guessed.

What it never touches:
  * a tie that's already FINISHED (so a hand-corrected score sticks)
  * an entry with "_by_hand": true

Exits with an error (after saving everything else) when something needs a person, because
GitHub only sends an email when a run fails.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

import requests

if __package__ in (None, ""):
    sys.path.append(str(Path(__file__).resolve().parents[1]))

from scripts.fetch_results import DISPLAY_NAMES
from scripts.gameweeks import iso, parse_utc

ROOT = Path(__file__).resolve().parents[1]
CUP_FILE = ROOT / "data" / "manual_fixtures.json"
API = "https://site.api.espn.com/apis/site/v2/sports/soccer/{league}/scoreboard"
CUPS = {"eng.fa": "FA Cup", "eng.league_cup": "Carabao Cup"}

# ESPN team id -> the club codes football-data.org uses. A tracked club must be listed here.
# Other clubs only need listing to get their short name; the rest keep ESPN's name and no code.
CLUBS = {
    "349": "BOU", "359": "ARS", "362": "AVL", "337": "BRE", "331": "BHA", "363": "CHE", "388": "COV",
    "384": "CRY", "368": "EVE", "370": "FUL", "306": "HUL", "373": "IPS", "357": "LEE", "364": "LIV",
    "382": "MCI", "360": "MUN", "361": "NEW", "393": "NOT", "366": "SUN", "367": "TOT",
}
ROUNDS = {"quarterfinals": "Quarter-finals", "semifinals": "Semi-finals", "final": "Final"}
FINAL = {"STATUS_FULL_TIME", "STATUS_FINAL_AET", "STATUS_FINAL_PEN"}
CALLED_OFF = {
    "STATUS_POSTPONED": "POSTPONED", "STATUS_CANCELED": "CANCELLED",
    "STATUS_ABANDONED": "SUSPENDED", "STATUS_SUSPENDED": "SUSPENDED",
}
NINETY_MINUTES = 90 * 60
SAME_TIE_DAYS = 4   # a club can't play two ties in one cup this close together
MIN_ID = 9_000_000  # below this, ids belong to football-data.org


# ---------- reading the feed ----------
def months(start: datetime, end: datetime) -> list[str]:
    out, year, month = [], start.year, start.month
    while (year, month) <= (end.year, end.month):
        out.append(f"{year}{month:02d}")
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    return out


def fetch_events(start: datetime, end: datetime) -> list[tuple[str, dict[str, Any]]]:
    """[(cup name, raw event)] for every cup game in the window."""
    events: dict[str, tuple[str, dict[str, Any]]] = {}
    for league, cup in CUPS.items():
        for month in months(start, end):
            response = requests.get(API.format(league=league), params={"dates": month, "limit": 300}, timeout=30)
            response.raise_for_status()
            for event in response.json().get("events") or []:
                events[event["id"]] = (cup, event)
    return list(events.values())


def score_at_90(competition: dict[str, Any], home_id: str, away_id: str, final: tuple[int, int]) -> Optional[tuple[int, int]]:
    """The score after 90 minutes (plus stoppage time), or None if the feed doesn't add up."""
    status = competition["status"]["type"]["name"]
    if status == "STATUS_FULL_TIME":
        return final
    # Extra time or penalties: count the goals. Stoppage-time goals carry the clock at 90:00.
    counted, at_90 = {home_id: 0, away_id: 0}, {home_id: 0, away_id: 0}
    for d in competition.get("details") or []:
        if not d.get("scoringPlay") or d.get("shootout"):
            continue
        team = str((d.get("team") or {}).get("id"))
        clock = (d.get("clock") or {}).get("value")
        if team not in counted or clock is None:
            return None
        counted[team] += 1
        if clock <= NINETY_MINUTES:
            at_90[team] += 1
    if (counted[home_id], counted[away_id]) != final:
        return None
    # Ties only go past 90 minutes when level, except the second leg of a two-legged tie.
    if not competition.get("leg") and at_90[home_id] != at_90[away_id]:
        return None
    return at_90[home_id], at_90[away_id]


def round_name(event: dict[str, Any], competition: dict[str, Any]) -> str:
    slug = (event.get("season") or {}).get("slug") or ""
    name = ROUNDS.get(slug) or slug.replace("-", " ").title()
    leg = (competition.get("leg") or {}).get("displayValue")
    return " - ".join(part for part in (name, leg) if part)


def read_tie(cup: str, event: dict[str, Any], tracked: set[str]) -> Optional[dict[str, Any]]:
    """One cup game in the shape of a manual_fixtures.json entry, or None if no tracked club is in it."""
    competition = event["competitions"][0]
    sides = {c["homeAway"]: c for c in competition["competitors"]}
    home, away = sides["home"], sides["away"]
    home_id, away_id = str(home["team"]["id"]), str(away["team"]["id"])
    home_tla, away_tla = CLUBS.get(home_id), CLUBS.get(away_id)
    if home_tla not in tracked and away_tla not in tracked:
        return None

    def name(side: dict[str, Any], tla: Optional[str]) -> str:
        return DISPLAY_NAMES.get(tla) or side["team"]["displayName"]

    label = round_name(event, competition)
    state = competition["status"]["type"]["name"]
    tie = {
        "id": int(event["id"]),
        "competition": cup,
        "group_label": f"{cup} - {label}" if label else cup,
        "home": name(home, home_tla),
        "away": name(away, away_tla),
        "home_tla": home_tla,
        "away_tla": away_tla,
        "kickoff_utc": iso(parse_utc(event["date"])),
        "status": CALLED_OFF.get(state, "SCHEDULED"),
        "home_score": None,
        "away_score": None,
        "_espn": str(event["id"]),
    }
    problem = None
    if state in FINAL:
        score = score_at_90(competition, home_id, away_id, (int(home["score"]), int(away["score"])))
        if score is None:
            problem = "finished, but the 90-minute score is unclear. Enter it by hand"
        else:
            tie.update(status="FINISHED", home_score=score[0], away_score=score[1])
    return {"tie": tie, "time_confirmed": competition.get("timeValid", True) is not False, "problem": problem}


# ---------- updating the file ----------
def _tracked_sides(entry: dict[str, Any], tracked: set[str]) -> list[Optional[str]]:
    """[home, away] codes, with untracked clubs as None (their codes are optional in the file)."""
    return [tla if tla in tracked else None for tla in (entry.get("home_tla"), entry.get("away_tla"))]


def find_entry(
    tie: dict[str, Any], entries: list[dict[str, Any]], tracked: set[str], in_feed: set[str]
) -> Optional[dict[str, Any]]:
    """The file's entry for this tie: by ESPN id, else the same club in the same cup a few days either
    side. An entry linked to an id that has left the feed can match again (the feed reissued it)."""
    for e in entries:
        if e.get("_espn") == tie["_espn"]:
            return e
    kickoff = parse_utc(tie["kickoff_utc"])
    for e in entries:
        if e.get("_espn") in in_feed or e.get("competition") != tie["competition"] or not e.get("kickoff_utc"):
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
    in_feed = {item["tie"]["_espn"] for item in found}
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
            elif tie["id"] < MIN_ID:
                warnings.append(f"{title} has an id that could clash with a league game. Add it by hand")
            elif not item["time_confirmed"]:
                changes.append(f"Waiting for a kick-off time: {title}")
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
        new = {"status": tie["status"], "home_score": tie["home_score"], "away_score": tie["away_score"]}
        if item["time_confirmed"]:
            new["kickoff_utc"] = tie["kickoff_utc"]
        if entry.get("_espn") != tie["_espn"]:
            changes.append(f"{title}: linked to the feed")
            entry["_espn"] = tie["_espn"]
        for key, value in new.items():
            if key == "kickoff_utc" and parse_utc(entry[key]) == parse_utc(value):
                continue
            if entry.get(key) != value:
                changes.append(f"{title}: {key} {entry.get(key)} -> {value}")
                entry[key] = value

    for e in entries:
        if e.get("_espn") and e["_espn"] not in in_feed and e.get("status") != "FINISHED" and not e.get("_by_hand"):
            warnings.append(f"{e['competition']}: {e['home']} v {e['away']} has disappeared from the feed. Check it by hand")
    return entries, changes, warnings


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true", help="print the changes, write nothing")
    args = parser.parse_args()

    config = json.loads((ROOT / "data" / "competition.json").read_text(encoding="utf-8"))
    doc = json.loads(CUP_FILE.read_text(encoding="utf-8"))
    tracked = {t.upper() for t in config["tracked_tlas"]}
    unknown = tracked - set(CLUBS.values())
    if unknown:
        raise SystemExit(f"Add the ESPN team id for {', '.join(sorted(unknown))} to CLUBS in scripts/find_cups.py")
    start, end = parse_utc(config["window_start"]), parse_utc(config["window_end"])

    events = fetch_events(start, end)
    if not events:
        raise SystemExit("The cup feed returned no games at all. Nothing was changed.")
    found = [tie for cup, event in events if (tie := read_tie(cup, event, tracked))]
    entries, changes, warnings = update_entries(doc["fixtures"], found, tracked, start, end, datetime.now(timezone.utc))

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
