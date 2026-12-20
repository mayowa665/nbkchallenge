"""Map the tracked clubs' fixtures onto NBK gameweeks.

Rules (agreed with the players):
  * Gameweeks follow Premier League matchweeks.
  * A weekend (Fri-Mon) with cup ties but no Premier League games at all becomes its
    own gameweek (e.g. FA Cup third round).
  * Any other cup tie joins the gameweek it's played in (midweek ties join the
    surrounding/previous gameweek).
  * A rearranged PL match counts in the gameweek in which it's actually played.
  * Deadline = 17:00 UK time on the day before the gameweek's first tracked match.
  * Once a deadline has passed it never moves. A match moved into a gameweek after its
    deadline gets its own lock: 17:00 UK the day before that match.

Pure functions only; scripts/sync.py does the I/O.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Iterable, Optional
from zoneinfo import ZoneInfo

LONDON = ZoneInfo("Europe/London")
UNPLAYABLE = {"POSTPONED", "CANCELLED", "CANCELED", "SUSPENDED"}
CLUSTER_GAP_HOURS = 36


def parse_utc(value: str | datetime) -> datetime:
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc)
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def london_date(dt: datetime) -> date:
    return dt.astimezone(LONDON).date()


def london_midnight(d: date) -> datetime:
    return datetime.combine(d, time(0, 0), tzinfo=LONDON).astimezone(timezone.utc)


def deadline_for(first_kickoff: datetime) -> datetime:
    """17:00 UK time on the day before the given kickoff."""
    day_before = london_date(first_kickoff) - timedelta(days=1)
    return datetime.combine(day_before, time(17, 0), tzinfo=LONDON).astimezone(timezone.utc)


def weekend_friday(d: date) -> Optional[date]:
    """The Friday of the Fri-Mon weekend containing d, or None for Tue-Thu."""
    wd = d.weekday()  # Mon=0 .. Sun=6
    if wd == 0:
        return d - timedelta(days=3)
    if wd >= 4:
        return d - timedelta(days=wd - 4)
    return None


def window_start_for(start: datetime, previous_end: Optional[datetime]) -> datetime:
    """Where a round starting at `start` begins for assigning games by date.

    A Fri/Sat/Sun start opens on that Friday, so a Friday/Saturday cup tie joins that
    weekend's round. Windows never reach back over the previous round's games.
    """
    d = london_date(start)
    candidates = []
    if d.weekday() >= 4:
        candidates.append(london_midnight(d - timedelta(days=d.weekday() - 4)))
    candidates += [london_midnight(d), start]
    for candidate in candidates:
        if previous_end is None or candidate > previous_end:
            return candidate
    return start


def season_slug(season_label: str) -> str:
    return season_label.strip().replace("/", "-").replace(" ", "-")


@dataclass
class Block:
    key: str
    kind: str  # "PL" | "CUP"
    window_start: datetime
    pl_matchweek: Optional[int] = None
    labels: list[str] = field(default_factory=list)
    fixtures: list[dict[str, Any]] = field(default_factory=list)


def pl_rounds(pl_matches: Iterable[dict[str, Any]]) -> tuple[list[tuple[int, datetime, datetime]], set[date]]:
    """([(matchday, main-block start, main-block end)], UK dates of main-block games).

    A round's main block is its biggest run of games with no gap over CLUSTER_GAP_HOURS.
    Rearranged games away from it are ignored here (they're assigned by the date they're
    played), so a one-off rearranged game can't swallow a cup weekend or overlap rounds.
    """
    by_md: dict[int, list[datetime]] = {}
    for m in pl_matches:
        md = m.get("matchday")
        if md is None or not m.get("utcDate") or m.get("status") in UNPLAYABLE:
            continue
        by_md.setdefault(int(md), []).append(parse_utc(m["utcDate"]))
    rounds = []
    dates: set[date] = set()
    for md, kickoffs in by_md.items():
        kickoffs.sort()
        clusters = [[kickoffs[0]]]
        for k in kickoffs[1:]:
            if k - clusters[-1][-1] > timedelta(hours=CLUSTER_GAP_HOURS):
                clusters.append([k])
            else:
                clusters[-1].append(k)
        core = max(clusters, key=len)
        rounds.append((md, core[0], core[-1]))
        dates.update(london_date(k) for k in core)
    rounds.sort(key=lambda r: (r[1], r[0]))
    return rounds, dates


def _nice_label(label: str) -> str:
    return " · ".join(part.strip() for part in label.split(" - ")) if label else label


def build_gameweeks(
    tracked: list[dict[str, Any]],
    pl_matches: list[dict[str, Any]],
    season_label: str,
    existing_gameweeks: Optional[dict[str, dict[str, Any]]] = None,
    existing_fixtures: Optional[dict[int, dict[str, Any]]] = None,
    now: Optional[datetime] = None,
) -> tuple[list[dict[str, Any]], dict[int, dict[str, Any]]]:
    """Return (gameweek rows, {fixture_id: {"gameweek_key", "lock_utc"}}).

    tracked: fixtures involving a tracked club: {id, kickoff_utc, status, competition,
             matchday (PL only), group_label}.
    pl_matches: every Premier League match (raw football-data shape: utcDate, matchday, status).
    existing_*: what's already in Supabase, used to freeze passed deadlines.
    """
    now = now or datetime.now(timezone.utc)
    existing_gameweeks = existing_gameweeks or {}
    existing_fixtures = existing_fixtures or {}
    slug = season_slug(season_label)

    blocks: dict[str, Block] = {}
    rounds, played_pl_dates = pl_rounds(pl_matches)
    previous_end: Optional[datetime] = None
    for md, start, end in rounds:
        key = f"{slug}-PL-{md}"
        blocks[key] = Block(key=key, kind="PL", window_start=window_start_for(start, previous_end),
                            pl_matchweek=md, labels=[f"Premier League · Matchweek {md}"])
        previous_end = end if previous_end is None else max(previous_end, end)

    for f in tracked:
        if f.get("competition") == "Premier League" or f.get("status") in UNPLAYABLE:
            continue
        kickoff = parse_utc(f["kickoff_utc"])
        friday = weekend_friday(london_date(kickoff))
        if friday is None:
            continue
        weekend = {friday + timedelta(days=i) for i in range(4)}
        if weekend & played_pl_dates:
            continue
        saturday = friday + timedelta(days=1)
        key = f"{slug}-CUP-{saturday.isoformat()}"
        block = blocks.setdefault(key, Block(key=key, kind="CUP", window_start=london_midnight(friday)))
        label = _nice_label(f.get("group_label") or f.get("competition") or "Cup")
        if label not in block.labels:
            block.labels.append(label)

    ordered = sorted(blocks.values(), key=lambda b: (b.window_start, b.key))
    assignments: dict[int, dict[str, Any]] = {}
    for f in sorted(tracked, key=lambda x: (x["kickoff_utc"], x["id"])):
        if f.get("status") in UNPLAYABLE or not ordered:
            assignments[f["id"]] = {"gameweek_key": None, "lock_utc": None}
            continue
        kickoff = parse_utc(f["kickoff_utc"])
        target = ordered[0]
        for b in ordered:
            if b.window_start <= kickoff:
                target = b
            else:
                break
        target.fixtures.append(f)

    gameweeks = []
    for b in ordered:
        if not b.fixtures:
            continue
        first = min(parse_utc(f["kickoff_utc"]) for f in b.fixtures)
        deadline = deadline_for(first)
        prior = existing_gameweeks.get(b.key)
        frozen = prior is not None and now >= parse_utc(prior["deadline_utc"])
        if frozen:
            first = parse_utc(prior["first_kickoff_utc"])
            deadline = parse_utc(prior["deadline_utc"])
        gameweeks.append({
            "key": b.key,
            "season": season_label,
            "label": " + ".join(b.labels) if b.kind == "CUP" else b.labels[0],
            "kind": b.kind,
            "pl_matchweek": b.pl_matchweek,
            "first_kickoff_utc": iso(first),
            "deadline_utc": iso(deadline),
        })
        for f in b.fixtures:
            kickoff = parse_utc(f["kickoff_utc"])
            lock = deadline
            if frozen:
                before = existing_fixtures.get(f["id"]) or {}
                if before.get("gameweek_key") == b.key and before.get("lock_utc"):
                    lock = parse_utc(before["lock_utc"])
                else:
                    lock = max(deadline, deadline_for(kickoff))
            lock = min(lock, kickoff)
            assignments[f["id"]] = {"gameweek_key": b.key, "lock_utc": iso(lock)}

    for f in tracked:
        assignments.setdefault(f["id"], {"gameweek_key": None, "lock_utc": None})
    return gameweeks, assignments
