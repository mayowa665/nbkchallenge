"""Pull fixtures from football-data.org.

Competition code is read from data/competition.json ("PL" for the Premier League).
Teams are tracked by their `tla`. Cup ties aren't on the free tier, so
scripts/find_cups.py puts them in data/manual_fixtures.json (merged in scripts/sync.py).
"""

import json
import os
from datetime import datetime
from typing import Any

import requests

# Preferred display names by tla (edit data/display_names.json). Most football-data
# names are already clean, so this only overrides the awkward ones.
_NAMES_PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "display_names.json")
try:
    with open(_NAMES_PATH, "r", encoding="utf-8") as _fh:
        DISPLAY_NAMES = json.load(_fh)
except Exception:  # noqa: BLE001
    DISPLAY_NAMES = {}

_STAGE_LABELS = {
    "LAST_32": "Round of 32",
    "LAST_16": "Round of 16",
    "QUARTER_FINALS": "Quarter-finals",
    "QUARTER_FINAL": "Quarter-finals",
    "SEMI_FINALS": "Semi-finals",
    "SEMI_FINAL": "Semi-finals",
    "THIRD_PLACE": "Third place",
    "FINAL": "Final",
}


def _parse_iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _display_name(team: dict[str, Any]) -> str:
    tla = (team.get("tla") or "").upper()
    if tla in DISPLAY_NAMES:
        return DISPLAY_NAMES[tla]
    return team.get("shortName") or team.get("name") or tla or "?"


def _group_label(stage: Any, matchday: Any) -> str:
    s = str(stage or "").upper()
    if s in _STAGE_LABELS:
        return _STAGE_LABELS[s]
    if matchday:
        return f"Matchday {matchday}"
    return s.replace("_", " ").title() if s else "Fixtures"


def fetch_competition_matches(competition_code: str) -> list[dict[str, Any]]:
    """Every match in the competition's current season (raw football-data shape)."""
    token = os.getenv("FOOTBALL_DATA_API_KEY")
    if not token:
        raise RuntimeError("FOOTBALL_DATA_API_KEY is not set")
    response = requests.get(
        f"https://api.football-data.org/v4/competitions/{competition_code}/matches",
        headers={"X-Auth-Token": token},
        timeout=30,
    )
    response.raise_for_status()
    return response.json().get("matches", [])


_LIVE_OR_DONE = {"IN_PLAY", "PAUSED", "EXTRA_TIME", "PENALTY_SHOOTOUT", "FINISHED", "AWARDED"}


def tracked_fixtures(
    matches: list[dict[str, Any]],
    competition_label: str,
    tracked_tlas: list[str],
    window_start: str,
    window_end: str,
) -> list[dict[str, Any]]:
    """Matches involving a tracked club that kick off inside the window.

    Scores are included while a match is live (for display); only FINISHED ones score.
    """
    tracked = {t.upper() for t in tracked_tlas}
    start, end = _parse_iso(window_start), _parse_iso(window_end)

    fixtures = []
    for match in matches:
        home, away = match.get("homeTeam") or {}, match.get("awayTeam") or {}
        home_tla = (home.get("tla") or "").upper()
        away_tla = (away.get("tla") or "").upper()
        if home_tla not in tracked and away_tla not in tracked:
            continue
        if not home.get("name") or not away.get("name"):
            continue  # knockout slot not assigned yet (TBD)

        utc_date = match.get("utcDate")
        if not utc_date:
            continue
        kickoff = _parse_iso(utc_date)
        if not (start <= kickoff <= end):
            continue

        status = match.get("status", "SCHEDULED")
        full_time = (match.get("score") or {}).get("fullTime") or {}
        has_score = status in _LIVE_OR_DONE
        matchday = match.get("matchday")
        fixtures.append(
            {
                "id": int(match["id"]),
                "competition": competition_label,
                "matchday": matchday,
                "group_label": _group_label(match.get("stage"), matchday),
                "home": _display_name(home),
                "away": _display_name(away),
                "home_tla": home_tla or None,
                "away_tla": away_tla or None,
                "kickoff_utc": utc_date,
                "status": status,
                "home_score": full_time.get("home") if has_score else None,
                "away_score": full_time.get("away") if has_score else None,
            }
        )

    fixtures.sort(key=lambda f: (f["kickoff_utc"], f["id"]))
    return fixtures
