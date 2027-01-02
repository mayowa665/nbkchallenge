"""Sync the season into Supabase: fixtures, live scores/results, gameweeks, deadlines
and the picks made before the site went live (data/legacy_picks.json).

Run by .github/workflows/sync.yml every ~15 minutes. While a game is on, that run stays up and
syncs again every 5 minutes until the next one takes over. Needs FOOTBALL_DATA_API_KEY,
SUPABASE_URL and SUPABASE_SERVICE_KEY.

  python scripts/sync.py             # sync into Supabase
  python scripts/sync.py --follow    # the same, then every 5 minutes while a game is on
  python scripts/sync.py --dry-run   # fetch + map and print the gameweeks; writes nothing,
                                     # only needs FOOTBALL_DATA_API_KEY
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Optional

import requests

if __package__ in (None, ""):
    sys.path.append(str(Path(__file__).resolve().parents[1]))

from scripts import fetch_results
from scripts import supabase_client as sb
from scripts.find_cups import STUCK_AFTER, add_live_scores
from scripts.gameweeks import LONDON, build_gameweeks, parse_utc, season_slug

ROOT = Path(__file__).resolve().parents[1]
FIXTURE_COLUMNS = (
    "id", "season", "gameweek_key", "competition", "group_label", "matchday", "home", "away",
    "home_tla", "away_tla", "kickoff_utc", "lock_utc", "status", "home_score", "away_score",
)
SLOT_MINUTE, SLOT_EVERY = 7, 15     # sync.yml's schedule: 7, 22, 37 and 52 minutes past the hour
FOLLOW_EVERY = timedelta(minutes=5)


def load_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def merge_manual(
    fixtures: list[dict[str, Any]], manual: list[dict[str, Any]], window_start: str, window_end: str
) -> list[dict[str, Any]]:
    """Add the cup ties; an entry with an existing id corrects that fixture."""
    by_id = {f["id"]: dict(f) for f in fixtures}
    start, end = parse_utc(window_start), parse_utc(window_end)
    for entry in manual:
        fid = int(entry["id"])
        fields = {k: v for k, v in entry.items() if not k.startswith("_")}
        if fid in by_id:
            by_id[fid].update(fields)
            continue
        if not (start <= parse_utc(entry["kickoff_utc"]) <= end):
            continue
        competition = entry.get("competition") or "Cup"
        by_id[fid] = {
            "id": fid,
            "competition": competition,
            "matchday": None,
            "group_label": entry.get("group_label") or competition,
            "home": entry["home"],
            "away": entry["away"],
            "home_tla": (entry.get("home_tla") or None),
            "away_tla": (entry.get("away_tla") or None),
            "kickoff_utc": entry["kickoff_utc"],
            "status": entry.get("status") or "SCHEDULED",
            "home_score": entry.get("home_score"),
            "away_score": entry.get("away_score"),
        }
    return sorted(by_id.values(), key=lambda f: (f["kickoff_utc"], f["id"]))


_STAGE = {"IN_PLAY": 1, "PAUSED": 1, "EXTRA_TIME": 1, "PENALTY_SHOOTOUT": 1, "FINISHED": 2, "AWARDED": 2}
_CALLED_OFF = {"POSTPONED", "SUSPENDED", "CANCELLED"}


def keep_progress(fixture: dict[str, Any], stored: Optional[dict[str, Any]]) -> bool:
    """football-data.org sometimes serves a stale copy (e.g. a finished game back to TIMED with
    no score). Never let a match go backwards; keep what we already stored instead."""
    if not stored or fixture.get("status") in _CALLED_OFF:
        return False
    if _STAGE.get(stored.get("status"), 0) <= _STAGE.get(fixture.get("status"), 0):
        return False
    fixture.update(status=stored["status"], home_score=stored.get("home_score"), away_score=stored.get("away_score"))
    return True


def parse_score(text: str) -> tuple[int, int]:
    home, away = text.split("-")
    return int(home), int(away)


def plan_sync(
    config: dict[str, Any],
    pl_matches: list[dict[str, Any]],
    manual: list[dict[str, Any]],
    legacy: dict[str, Any],
    existing_gameweeks: dict[str, dict[str, Any]],
    existing_fixtures: dict[int, dict[str, Any]],
    now: datetime,
) -> dict[str, Any]:
    """Work out every row to write. Pure: no network."""
    season = config["season_label"]
    slug = season_slug(season)
    fixtures = fetch_results.tracked_fixtures(
        pl_matches, config["competition_label"], config["tracked_tlas"], config["window_start"], config["window_end"]
    )
    fixtures = merge_manual(fixtures, manual, config["window_start"], config["window_end"])
    gameweek_rows, assignments = build_gameweeks(
        fixtures, pl_matches, season, existing_gameweeks, existing_fixtures, now
    )

    fixture_rows, held = [], []
    for f in fixtures:
        if keep_progress(f, existing_fixtures.get(f["id"])):
            held.append(f"{f['home']} v {f['away']}")
        row = {**f, "season": season, **assignments[f["id"]]}
        fixture_rows.append({col: row.get(col) for col in FIXTURE_COLUMNS})

    fresh_ids = {f["id"] for f in fixtures}
    dropped = sorted(fid for fid in existing_fixtures if fid not in fresh_ids)

    gw_keys = {g["key"] for g in gameweek_rows}
    overrides = {}
    for short_key, info in (legacy.get("gameweeks") or {}).items():
        key = f"{slug}-{short_key}"
        if key in gw_keys and "last_submitters" in info:
            overrides[key] = list(info["last_submitters"])

    by_match = {
        (f.get("matchday"), f.get("home_tla"), f.get("away_tla")): f
        for f in fixtures
        if f.get("competition") == config["competition_label"]
    }
    pick_rows, submission_keys, unresolved = [], set(), []
    for m in legacy.get("matches") or []:
        f = by_match.get((m["matchday"], m["home"].upper(), m["away"].upper()))
        if f is None:
            unresolved.append(f"MW{m['matchday']} {m['home']} v {m['away']}")
            continue
        gw_key = assignments[f["id"]]["gameweek_key"]
        for player, score in m["picks"].items():
            home, away = parse_score(score)
            pick_rows.append({
                "player": player, "fixture_id": f["id"], "kind": "confirmed",
                "home_pred": home, "away_pred": away,
            })
            if gw_key:
                submission_keys.add((player, gw_key))
    submission_rows = [
        {"player": p, "gameweek_key": k, "confirmed": True} for p, k in sorted(submission_keys)
    ]

    season_info = {
        "name": config.get("name", "NBK Challenge"),
        "season_label": season,
        "competition_label": config["competition_label"],
        "window_start": config["window_start"],
        "window_end": config["window_end"],
        "scoring": config.get("scoring", {"exact": 3, "result": 1, "miss": 0}),
        "tracked_tlas": config["tracked_tlas"],
    }
    return {
        "gameweeks": gameweek_rows,
        "fixtures": fixture_rows,
        "dropped_fixture_ids": dropped,
        "overrides": overrides,
        "picks": pick_rows,
        "submissions": submission_rows,
        "unresolved_legacy": unresolved,
        "held_stale": held,
        "season": season_info,
    }


def describe(plan: dict[str, Any]) -> str:
    def uk(value: Optional[str]) -> str:
        return parse_utc(value).astimezone(LONDON).strftime("%a %d %b %H:%M") if value else "-"

    by_gw: dict[Optional[str], list[dict[str, Any]]] = {}
    for f in plan["fixtures"]:
        by_gw.setdefault(f["gameweek_key"], []).append(f)
    lines = []
    for n, g in enumerate(plan["gameweeks"], start=1):
        lines.append(f"Week {n}: {g['label']} [{g['key']}] deadline {uk(g['deadline_utc'])}")
        for f in by_gw.get(g["key"], []):
            score = f"{f['home_score']}-{f['away_score']}" if f["home_score"] is not None else ""
            lock = f" (own lock {uk(f['lock_utc'])})" if f["lock_utc"] != g["deadline_utc"] else ""
            lines.append(f"    {uk(f['kickoff_utc'])}  {f['home']} v {f['away']} {score} {f['status']}{lock}")
    for f in by_gw.get(None, []):
        lines.append(f"Unscheduled: {f['home']} v {f['away']} ({f['status']})")
    if plan.get("held_stale"):
        lines.append("Feed went backwards, kept stored result: " + ", ".join(plan["held_stale"]))
    if plan["unresolved_legacy"]:
        lines.append("WARNING legacy picks not matched: " + ", ".join(plan["unresolved_legacy"]))
    return "\n".join(lines)


# ---------- following a game ----------
def game_on(fixture: dict[str, Any], at: datetime) -> bool:
    """Kicked off by then, with no result yet. Goes by the kick-off time, as the feed can be slow to say it's live."""
    if _STAGE.get(fixture["status"]) == 2 or fixture["status"] in _CALLED_OFF:
        return False
    return timedelta(0) <= at - parse_utc(fixture["kickoff_utc"]) < STUCK_AFTER


def follow_times(started: datetime) -> list[datetime]:
    """Every 5 minutes, up to 5 minutes after the next run is due. GitHub starts runs a few minutes late, and
    one that's early waits for this one (see `concurrency` in sync.yml), so the two leave no gap. Counted from
    the schedule, not from when this run started, or runs that waited would each finish later than the last."""
    late = timedelta(minutes=(started.minute - SLOT_MINUTE) % SLOT_EVERY)
    slot = started.replace(second=0, microsecond=0) - late
    last = slot + timedelta(minutes=SLOT_EVERY) + FOLLOW_EVERY
    times, at = [], slot + FOLLOW_EVERY
    while at <= last:
        if at > started:
            times.append(at)
        at += FOLLOW_EVERY
    return times


def follow(
    sync: Callable[[bool], list[dict[str, Any]]], started: datetime,
    clock: Callable[[], datetime], sleep: Callable[[float], None],
) -> None:
    """Sync now (`sync(True)`), then again at each of those times that has a game on. One failure waits for the
    next try; the run only fails (which is what sends GitHub's email) if the last try did."""
    fixtures, failed = None, None   # no fixtures until a sync works, so keep trying
    for at in [started, *follow_times(started)]:
        if at != started:
            wait = (at - clock()).total_seconds()
            if wait < 0 or not (fixtures is None or any(game_on(f, at) for f in fixtures)):
                continue
            print(f"Next sync at {at:%H:%M} UTC", flush=True)
            sleep(wait)
        try:
            fixtures, failed = sync(at == started), None
        except (requests.RequestException, RuntimeError, ValueError) as error:
            print(f"::warning title=Live scores::Sync failed: {error}", flush=True)
            failed = error
    if failed:
        raise failed


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true", help="print the plan, write nothing")
    parser.add_argument("--follow", action="store_true", help="keep syncing every 5 minutes while a game is on")
    args = parser.parse_args()

    def clock() -> datetime:
        return datetime.now(timezone.utc)

    if args.follow and not args.dry_run:
        follow(lambda first: sync_once(quiet=not first)["fixtures"], clock(), clock, time.sleep)
    else:
        sync_once(dry_run=args.dry_run)


def sync_once(dry_run: bool = False, quiet: bool = False) -> dict[str, Any]:
    """One whole sync. Returns the plan it wrote."""

    config = load_json(ROOT / "data" / "competition.json")
    manual_doc = load_json(ROOT / "data" / "manual_fixtures.json", {})
    manual = manual_doc.get("fixtures", []) if isinstance(manual_doc, dict) else (manual_doc or [])
    legacy = load_json(ROOT / "data" / "legacy_picks.json", {})
    now = datetime.now(timezone.utc)

    pl_matches = fetch_results.fetch_competition_matches(config["football_data_competition"])
    manual = add_live_scores(manual, {t.upper() for t in config["tracked_tlas"]}, now)

    season = config["season_label"]
    if dry_run:
        existing_gws, existing_fx = {}, {}
    else:
        existing_gws = {
            g["key"]: g
            for g in sb.select("gameweeks", {"select": "key,deadline_utc,first_kickoff_utc", "season": f"eq.{season}"})
        }
        existing_fx = {
            int(f["id"]): f
            for f in sb.select("fixtures", {"select": "id,gameweek_key,lock_utc,status,home_score,away_score", "season": f"eq.{season}"})
        }

    plan = plan_sync(config, pl_matches, manual, legacy, existing_gws, existing_fx, now)
    if not quiet:
        print(describe(plan))
    if dry_run:
        return plan
    if not plan["fixtures"]:
        raise SystemExit("No fixtures found for the tracked clubs; refusing to touch Supabase.")

    sb.upsert("gameweeks", plan["gameweeks"], "key")
    sb.upsert("fixtures", plan["fixtures"], "id")
    if plan["dropped_fixture_ids"]:
        ids = ",".join(str(i) for i in plan["dropped_fixture_ids"])
        sb.patch("fixtures", {"id": f"in.({ids})"}, {"season": None, "gameweek_key": None})
        print(f"Removed from the season: {ids}")
    for key, players in plan["overrides"].items():
        sb.patch("gameweeks", {"key": f"eq.{key}"}, {"last_submitters_override": players})
    sb.upsert("picks", plan["picks"], "player,fixture_id,kind")
    sb.upsert("submissions", plan["submissions"], "player,gameweek_key")
    sb.upsert("app_config", [{"id": 1, "season": plan["season"], "synced_at": now.isoformat()}], "id")
    print(f"Synced {len(plan['fixtures'])} fixtures in {len(plan['gameweeks'])} gameweeks at {now.isoformat()}", flush=True)
    return plan


if __name__ == "__main__":
    main()
