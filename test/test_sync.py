"""Tests for the gameweek mapping and sync planning (no network).

  python -m unittest discover -s test -p "test_*.py"
"""

import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.gameweeks import build_gameweeks, deadline_for, parse_utc  # noqa: E402
from scripts.sync import follow, follow_times, game_on, merge_manual, plan_sync  # noqa: E402

CONFIG = {
    "name": "NBK League",
    "season_label": "2026/27",
    "competition_label": "Premier League",
    "window_start": "2026-12-10T00:00:00Z",
    "window_end": "2027-05-02T22:59:59Z",
    "tracked_tlas": ["MUN", "ARS", "BRE", "TOT"],
    "scoring": {"exact": 3, "result": 1, "miss": 0},
}
NOW = datetime(2026, 12, 20, 15, 50, tzinfo=timezone.utc)
_ids = iter(range(500000, 600000))


def match(md, home, away, utc, status="TIMED", score=None):
    return {
        "id": next(_ids), "matchday": md, "utcDate": utc, "status": status, "stage": "REGULAR_SEASON",
        "homeTeam": {"tla": home, "name": home, "shortName": home},
        "awayTeam": {"tla": away, "name": away, "shortName": away},
        "score": {"fullTime": {"home": score[0] if score else None, "away": score[1] if score else None}},
    }


def season_matches():
    """MW15-MW20 for the tracked clubs plus filler games so each round has a shape."""
    return [
        match(15, "FUL", "BRE", "2026-12-12T15:00:00Z", "FINISHED", (0, 2)),
        match(15, "ARS", "BOU", "2026-12-13T14:00:00Z", "FINISHED", (4, 1)),
        match(15, "CRY", "MUN", "2026-12-13T19:00:00Z", "FINISHED", (2, 1)),
        match(15, "HUL", "TOT", "2026-12-14T20:00:00Z", "FINISHED", (2, 0)),
        match(15, "LIV", "EVE", "2026-12-12T12:30:00Z", "FINISHED", (1, 1)),
        match(16, "BRE", "NEW", "2026-12-19T12:30:00Z", "FINISHED", (1, 4)),
        match(16, "LIV", "TOT", "2026-12-19T17:30:00Z", "FINISHED", (2, 1)),
        match(16, "ARS", "MUN", "2026-12-20T16:30:00Z", "TIMED"),
        match(17, "IPS", "BRE", "2026-12-26T15:00:00Z"),
        match(17, "TOT", "BOU", "2026-12-26T15:00:00Z"),
        match(17, "MUN", "NOT", "2026-12-27T16:30:00Z"),
        match(17, "CRY", "ARS", "2026-12-27T19:00:00Z"),
        match(18, "TOT", "BHA", "2026-12-29T19:30:00Z"),
        match(18, "COV", "BRE", "2026-12-30T19:30:00Z"),
        match(18, "FUL", "ARS", "2026-12-30T19:30:00Z"),
        match(18, "MUN", "SUN", "2026-12-30T19:30:00Z"),
        match(19, "BHA", "MUN", "2027-01-02T12:30:00Z"),
        match(19, "ARS", "IPS", "2027-01-02T15:00:00Z"),
        match(19, "BRE", "CRY", "2027-01-02T15:00:00Z"),
        match(19, "MCI", "TOT", "2027-01-03T16:30:00Z"),
        match(20, "ARS", "BRE", "2027-01-05T19:30:00Z"),
        match(20, "FUL", "TOT", "2027-01-06T19:30:00Z"),
        match(20, "MUN", "NEW", "2027-01-07T20:00:00Z"),
        match(21, "TOT", "WHU", "2027-01-16T15:00:00Z"),
        match(21, "MUN", "LIV", "2027-01-17T16:30:00Z"),
    ]


FA_CUP = [
    {"id": 9262701, "competition": "FA Cup", "group_label": "FA Cup - Third Round", "home": "Bradford City",
     "away": "Arsenal", "home_tla": None, "away_tla": "ARS", "kickoff_utc": "2027-01-08T19:45:00Z",
     "status": "SCHEDULED", "home_score": None, "away_score": None},
    {"id": 9262704, "competition": "FA Cup", "group_label": "FA Cup - Third Round", "home": "Chelsea",
     "away": "Man Utd", "home_tla": "CHE", "away_tla": "MUN", "kickoff_utc": "2027-01-10T16:30:00Z",
     "status": "SCHEDULED", "home_score": None, "away_score": None},
]


def plan(matches=None, manual=None, legacy=None, gws=None, fx=None, now=NOW):
    return plan_sync(CONFIG, matches or season_matches(), FA_CUP if manual is None else manual,
                     legacy or {}, gws or {}, fx or {}, now)


def by_key(p):
    return {g["key"]: g for g in p["gameweeks"]}


def fixture(p, home, away):
    return next(f for f in p["fixtures"] if f["home_tla"] == home and f["away_tla"] == away)


class DeadlineTests(unittest.TestCase):
    def test_day_before_at_five_pm_uk(self):
        self.assertEqual(deadline_for(parse_utc("2026-12-26T15:00:00Z")), parse_utc("2026-12-25T17:00:00Z"))

    def test_british_summer_time(self):
        # 12:30 BST Saturday 3 April 2027 -> Friday 17:00 BST = 16:00 UTC
        self.assertEqual(deadline_for(parse_utc("2027-04-03T11:30:00Z")), parse_utc("2027-04-02T16:00:00Z"))

    def test_kickoff_just_after_midnight_uk_uses_uk_date(self):
        # 00:30 BST on Sun 2 May is still Sat 1 May in UTC; deadline is Sat 1 May 17:00 BST.
        self.assertEqual(deadline_for(parse_utc("2027-05-01T23:30:00Z")), parse_utc("2027-05-01T16:00:00Z"))


class MappingTests(unittest.TestCase):
    def test_season_gameweeks_and_deadlines(self):
        p = plan()
        expected = [
            ("2026-27-PL-15", "2026-12-11T17:00:00Z"),
            ("2026-27-PL-16", "2026-12-18T17:00:00Z"),
            ("2026-27-PL-17", "2026-12-25T17:00:00Z"),
            ("2026-27-PL-18", "2026-12-28T17:00:00Z"),
            ("2026-27-PL-19", "2027-01-01T17:00:00Z"),
            ("2026-27-PL-20", "2027-01-04T17:00:00Z"),
            ("2026-27-CUP-2027-01-09", "2027-01-07T17:00:00Z"),
            ("2026-27-PL-21", "2027-01-15T17:00:00Z"),
        ]
        self.assertEqual([(g["key"], g["deadline_utc"]) for g in p["gameweeks"]], expected)
        cup = by_key(p)["2026-27-CUP-2027-01-09"]
        self.assertEqual((cup["kind"], cup["label"]), ("CUP", "FA Cup · Third Round"))
        self.assertEqual(fixture(p, "MUN", "NEW")["gameweek_key"], "2026-27-PL-20")
        self.assertEqual(fixture(p, None, "ARS")["gameweek_key"], "2026-27-CUP-2027-01-09")
        self.assertEqual(fixture(p, "CRY", "ARS")["lock_utc"], "2026-12-25T17:00:00Z")

    def test_untracked_games_are_ignored(self):
        p = plan()
        self.assertFalse(any(f["home_tla"] == "LIV" and f["away_tla"] == "EVE" for f in p["fixtures"]))
        self.assertEqual(fixture(p, "BRE", "NEW")["home_score"], 1)
        self.assertIsNone(fixture(p, "ARS", "MUN")["home_score"])

    def test_midweek_cup_tie_joins_the_previous_gameweek(self):
        tie = dict(FA_CUP[0], id=9000010, group_label="Carabao Cup - Quarter-final",
                   competition="Carabao Cup", kickoff_utc="2026-12-22T19:45:00Z")
        p = plan(manual=[tie])
        self.assertEqual(next(f for f in p["fixtures"] if f["id"] == 9000010)["gameweek_key"], "2026-27-PL-16")

    def test_cup_tie_on_a_pl_weekend_joins_that_round(self):
        tie = dict(FA_CUP[0], id=9000011, kickoff_utc="2027-01-16T12:30:00Z")
        p = plan(manual=[tie])
        self.assertEqual(next(f for f in p["fixtures"] if f["id"] == 9000011)["gameweek_key"], "2026-27-PL-21")
        self.assertNotIn("2026-27-CUP-2027-01-16", by_key(p))
        self.assertEqual(by_key(p)["2026-27-PL-21"]["deadline_utc"], "2027-01-15T17:00:00Z")

    def test_rearranged_pl_match_counts_where_played_and_keeps_cup_weekend(self):
        matches = season_matches()
        moved = next(m for m in matches if m["homeTeam"]["tla"] == "MCI")
        moved["utcDate"] = "2027-01-09T17:30:00Z"  # MW19 game moved onto the FA Cup weekend
        p = plan(matches=matches)
        self.assertEqual(fixture(p, "MCI", "TOT")["gameweek_key"], "2026-27-CUP-2027-01-09")
        self.assertIn("2026-27-CUP-2027-01-09", by_key(p))

    def test_postponed_match_has_no_gameweek(self):
        matches = season_matches()
        next(m for m in matches if m["homeTeam"]["tla"] == "COV")["status"] = "POSTPONED"
        p = plan(matches=matches)
        f = fixture(p, "COV", "BRE")
        self.assertIsNone(f["gameweek_key"])
        self.assertIsNone(f["lock_utc"])

    def test_passed_deadline_is_frozen_and_moved_in_match_gets_its_own_lock(self):
        first = plan(now=datetime(2026, 12, 1, tzinfo=timezone.utc))
        gws = {g["key"]: g for g in first["gameweeks"]}
        fx = {f["id"]: f for f in first["fixtures"]}
        matches = season_matches()
        # The Spurs game is brought forward and a postponed Arsenal game is slotted into MW17's
        # weekend after MW17's deadline (Fri 25 Dec 17:00) has passed.
        next(m for m in matches if m["homeTeam"]["tla"] == "TOT" and m["matchday"] == 17)["utcDate"] = "2026-12-26T12:30:00Z"
        next(m for m in matches if m["homeTeam"]["tla"] == "FUL" and m["matchday"] == 18)["utcDate"] = "2026-12-27T12:00:00Z"
        p = plan(matches=matches, gws=gws, fx=fx, now=datetime(2026, 12, 26, 9, tzinfo=timezone.utc))
        self.assertEqual(by_key(p)["2026-27-PL-17"]["deadline_utc"], "2026-12-25T17:00:00Z")
        self.assertEqual(by_key(p)["2026-27-PL-17"]["first_kickoff_utc"], "2026-12-26T15:00:00Z")
        moved = fixture(p, "FUL", "ARS")
        self.assertEqual(moved["gameweek_key"], "2026-27-PL-17")
        self.assertEqual(moved["lock_utc"], "2026-12-26T17:00:00Z")
        self.assertEqual(fixture(p, "TOT", "BOU")["lock_utc"], "2026-12-25T17:00:00Z")
        self.assertEqual(by_key(p)["2026-27-PL-18"]["deadline_utc"], "2026-12-28T17:00:00Z")

    def test_round_moved_to_start_on_a_monday_does_not_swallow_the_weekend(self):
        matches = season_matches()
        next(m for m in matches if m["homeTeam"]["tla"] == "FUL" and m["matchday"] == 18)["utcDate"] = "2026-12-28T20:00:00Z"
        p = plan(matches=matches)
        self.assertEqual(sum(f["gameweek_key"] == "2026-27-PL-17" for f in p["fixtures"]), 4)
        self.assertEqual(fixture(p, "FUL", "ARS")["gameweek_key"], "2026-27-PL-18")
        self.assertEqual(by_key(p)["2026-27-PL-18"]["deadline_utc"], "2026-12-27T17:00:00Z")

    def test_open_deadline_follows_fixture_changes(self):
        matches = season_matches()
        next(m for m in matches if m["homeTeam"]["tla"] == "BHA")["utcDate"] = "2027-01-02T17:30:00Z"
        self.assertEqual(by_key(plan(matches=matches))["2026-27-PL-19"]["deadline_utc"], "2027-01-01T17:00:00Z")
        next(m for m in matches if m["homeTeam"]["tla"] == "BHA")["utcDate"] = "2027-01-01T20:00:00Z"
        self.assertEqual(by_key(plan(matches=matches))["2026-27-PL-19"]["deadline_utc"], "2026-12-31T17:00:00Z")


class LegacyAndManualTests(unittest.TestCase):
    LEGACY = {
        "gameweeks": {"PL-15": {"last_submitters": []}, "PL-16": {"last_submitters": ["Mayowa"]}},
        "matches": [
            {"matchday": 15, "home": "FUL", "away": "BRE", "picks": {"Mayowa": "1-1", "Sam": "1-2"}},
            {"matchday": 16, "home": "ARS", "away": "MUN", "picks": {"Con": "8-2"}},
            {"matchday": 16, "home": "XXX", "away": "MUN", "picks": {"Con": "1-0"}},
        ],
    }

    def test_legacy_picks_overrides_and_submissions(self):
        p = plan(legacy=self.LEGACY)
        self.assertEqual(p["overrides"], {"2026-27-PL-15": [], "2026-27-PL-16": ["Mayowa"]})
        ars_mun = fixture(p, "ARS", "MUN")["id"]
        self.assertIn({"player": "Con", "fixture_id": ars_mun, "kind": "confirmed", "home_pred": 8, "away_pred": 2},
                      p["picks"])
        self.assertEqual(len(p["picks"]), 3)
        self.assertIn({"player": "Sam", "gameweek_key": "2026-27-PL-15", "confirmed": True}, p["submissions"])
        self.assertEqual(p["unresolved_legacy"], ["MW16 XXX v MUN"])

    def test_manual_entry_corrects_a_feed_result(self):
        feed = [{"id": 1, "kickoff_utc": "2026-12-20T16:30:00Z", "status": "TIMED", "home_score": None,
                 "away_score": None, "home": "Arsenal", "away": "Man Utd", "home_tla": "ARS", "away_tla": "MUN"}]
        merged = merge_manual(feed, [{"id": 1, "status": "FINISHED", "home_score": 2, "away_score": 2}],
                              CONFIG["window_start"], CONFIG["window_end"])
        self.assertEqual((merged[0]["status"], merged[0]["home_score"], merged[0]["home_tla"]), ("FINISHED", 2, "ARS"))

    def test_manual_entry_outside_window_is_ignored(self):
        early = dict(FA_CUP[0], id=9000020, kickoff_utc="2026-11-01T15:00:00Z")
        self.assertEqual(merge_manual([], [early], CONFIG["window_start"], CONFIG["window_end"]), [])

    def test_rows_have_identical_columns_for_bulk_upsert(self):
        p = plan(legacy=self.LEGACY)
        for name in ("fixtures", "gameweeks", "picks", "submissions"):
            self.assertEqual(len({tuple(sorted(r)) for r in p[name]}), 1, name)


class StaleFeedTests(unittest.TestCase):
    def test_stale_feed_cannot_undo_a_stored_result(self):
        matches = season_matches()
        fid = fixture(plan(matches), "ARS", "MUN")["id"]
        stored = {fid: {"id": fid, "status": "FINISHED", "home_score": 3, "away_score": 2}}
        p = plan(matches, fx=stored)
        f = fixture(p, "ARS", "MUN")
        self.assertEqual((f["status"], f["home_score"], f["away_score"]), ("FINISHED", 3, 2))
        self.assertEqual(p["held_stale"], ["Arsenal v Man Utd"])

    def test_feed_can_still_move_forward_or_call_off(self):
        matches = season_matches()
        ars_mun = next(m for m in matches if m["homeTeam"]["tla"] == "ARS" and m["awayTeam"]["tla"] == "MUN")
        ars_mun.update(status="FINISHED", score={"fullTime": {"home": 1, "away": 0}})
        live = {ars_mun["id"]: {"status": "IN_PLAY", "home_score": 0, "away_score": 0}}
        self.assertEqual(fixture(plan(matches, fx=live), "ARS", "MUN")["home_score"], 1)
        ars_mun.update(status="POSTPONED")
        self.assertEqual(fixture(plan(matches, fx=live), "ARS", "MUN")["status"], "POSTPONED")


def at(text):
    return parse_utc(f"2027-01-02T{text}Z")


def game(kickoff="15:00:00", status="TIMED"):
    return {"kickoff_utc": f"2027-01-02T{kickoff}Z", "status": status}


class FollowTests(unittest.TestCase):
    def run_follow(self, started, fixtures, results=()):
        """Follow on a pretend clock. Each result is what a sync returns, or an error it raises.
        Returns the times of the syncs after the first one."""
        clock, synced, results = [at(started)], [], list(results)

        def sleep(seconds):
            clock[0] += timedelta(seconds=seconds)

        def sync(first):
            self.assertEqual(first, not synced)
            synced.append(f"{clock[0]:%H:%M}")
            clock[0] += timedelta(seconds=20)
            result = results.pop(0) if results else fixtures
            if isinstance(result, Exception):
                raise result
            return result

        error = None
        try:
            follow(sync, clock[0], lambda: clock[0], sleep)
        except RuntimeError as caught:
            error = caught
        return synced[1:], error

    def test_game_on_from_kickoff_until_the_result(self):
        self.assertFalse(game_on(game(), at("14:59:00")))
        self.assertTrue(game_on(game(), at("15:00:00")))   # the feed may not say it's live yet
        self.assertTrue(game_on(game(status="PAUSED"), at("15:50:00")))
        self.assertFalse(game_on(game(status="FINISHED"), at("16:55:00")))
        self.assertFalse(game_on(game(status="POSTPONED"), at("15:10:00")))
        self.assertFalse(game_on(game(status="IN_PLAY"), at("21:00:00")))   # stuck feed

    def test_nothing_extra_without_a_game(self):
        self.assertEqual(self.run_follow("13:24:08", [game(), game(status="FINISHED")]), ([], None))

    def test_every_five_minutes_during_a_game(self):
        self.assertEqual(self.run_follow("15:24:08", [game()]), (["15:27", "15:32", "15:37", "15:42"], None))

    def test_starts_at_kickoff_and_stops_at_the_result(self):
        self.assertEqual(self.run_follow("14:53:20", [game()])[0], ["15:02", "15:07", "15:12"])
        self.assertEqual(self.run_follow("16:38:10", [game()], [[game()], [game()], [game(status="FINISHED")]])[0], ["16:42", "16:47"])

    def test_runs_hand_over_without_gaps_or_a_queue(self):
        for late in range(0, 11):   # how late GitHub starts the next run
            last = follow_times(at("15:24:08"))[-1]
            self.assertLessEqual(at("15:37:00") + timedelta(minutes=late) - last, timedelta(minutes=5))
        self.assertEqual(follow_times(at("15:42:40"))[-1], at("15:57:00"))   # one that had to wait still ends on time

    def test_crosses_the_hour_and_midnight(self):
        self.assertEqual([f"{t:%d %H:%M}" for t in follow_times(at("23:53:30"))], ["02 23:57", "03 00:02", "03 00:07", "03 00:12"])

    def test_one_failure_waits_for_the_next_try(self):
        down = RuntimeError("down")
        self.assertEqual(self.run_follow("15:24:08", [game()], [[game()], down]), (["15:27", "15:32", "15:37", "15:42"], None))
        self.assertEqual(self.run_follow("15:24:08", [game()], [[game()]] * 4 + [down]), (["15:27", "15:32", "15:37", "15:42"], down))

    def test_failing_first_sync_is_tried_again(self):
        down = RuntimeError("down")
        self.assertEqual(self.run_follow("15:24:08", [game()], [down]), (["15:27", "15:32", "15:37", "15:42"], None))
        self.assertEqual(self.run_follow("10:24:08", [game()], [down]), (["10:27"], None))   # no game on: done once it works
        self.assertEqual(self.run_follow("10:24:08", [game()], [down] * 5), (["10:27", "10:32", "10:37", "10:42"], down))


if __name__ == "__main__":
    unittest.main()
