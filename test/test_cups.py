"""Tests for the morning cup finder (no network). Event shapes are copied from the live feed."""

import json
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts.find_cups import CLUBS, months, read_tie, update_entries  # noqa: E402
from scripts.sync import merge_manual  # noqa: E402
from scripts.gameweeks import build_gameweeks  # noqa: E402

TRACKED = {"MUN", "ARS", "BRE", "TOT"}
START = datetime(2026, 12, 10, tzinfo=timezone.utc)
END = datetime(2027, 5, 2, 22, 59, 59, tzinfo=timezone.utc)
NOW = datetime(2027, 1, 20, 6, tzinfo=timezone.utc)
ARS, BRE, WHU, WIG = ("359", "Arsenal"), ("337", "Brentford"), ("371", "West Ham United"), ("350", "Wigan Athletic")


def goal(team, minute, shootout=False):
    return {"scoringPlay": True, "shootout": shootout, "team": {"id": team[0]}, "clock": {"value": minute * 60}}


def event(home, away, date="2027-02-13T15:00Z", state="STATUS_SCHEDULED", score=(0, 0), goals=(), eid="401950001",
          slug="fourth-round", leg=None, time_valid=True):
    competition = {
        "timeValid": time_valid, "status": {"type": {"name": state}}, "details": list(goals),
        "competitors": [
            {"homeAway": side, "score": str(n), "team": {"id": team[0], "displayName": team[1]}}
            for side, team, n in (("home", home, score[0]), ("away", away, score[1]))
        ],
    }
    if leg:
        competition["leg"] = {"displayValue": leg}
    return {"id": eid, "date": date, "season": {"slug": slug}, "competitions": [competition]}


def read(*args, cup="FA Cup", **kwargs):
    return read_tie(cup, event(*args, **kwargs), TRACKED)


def update(entries, *found, now=NOW):
    return update_entries(entries, list(found), TRACKED, START, END, now)


class ReadTests(unittest.TestCase):
    def test_only_tracked_clubs_and_short_names(self):
        self.assertIsNone(read(WHU, WIG))
        tie = read(ARS, WIG)["tie"]
        self.assertEqual((tie["home"], tie["home_tla"], tie["away"], tie["away_tla"]), ("Arsenal", "ARS", "Wigan Athletic", None))
        self.assertEqual((tie["group_label"], tie["kickoff_utc"]), ("FA Cup - Fourth Round", "2027-02-13T15:00:00Z"))
        self.assertEqual(read(("360", "Manchester United"), WIG)["tie"]["home"], "Man Utd")

    def test_round_names(self):
        self.assertEqual(read(ARS, WIG, slug="quarterfinals")["tie"]["group_label"], "FA Cup - Quarter-finals")
        self.assertEqual(read(ARS, WIG, slug="semifinals", leg="1st Leg", cup="Carabao Cup")["tie"]["group_label"],
                         "Carabao Cup - Semi-finals - 1st Leg")

    def test_extra_time_goals_do_not_count(self):
        tie = read(ARS, WIG, state="STATUS_FINAL_AET", score=(2, 1),
                   goals=[goal(ARS, 45), goal(WIG, 90), goal(ARS, 98)])["tie"]
        self.assertEqual((tie["status"], tie["home_score"], tie["away_score"]), ("FINISHED", 1, 1))

    def test_penalties_do_not_count(self):
        tie = read(WHU, BRE, state="STATUS_FINAL_PEN", score=(2, 2), goals=[
            goal(WHU, 19), goal(BRE, 28), goal(WHU, 34), goal(BRE, 81), goal(WHU, 120, True), goal(WHU, 120, True)])["tie"]
        self.assertEqual((tie["home_score"], tie["away_score"]), (2, 2))

    def test_unclear_score_is_flagged_not_guessed(self):
        missing_goal = read(ARS, WIG, state="STATUS_FINAL_AET", score=(2, 1), goals=[goal(ARS, 10)])
        not_level = read(ARS, WIG, state="STATUS_FINAL_AET", score=(2, 1), goals=[goal(ARS, 10), goal(ARS, 20), goal(WIG, 99)])
        for item in (missing_goal, not_level):
            self.assertIsNotNone(item["problem"])
            self.assertEqual((item["tie"]["status"], item["tie"]["home_score"]), ("SCHEDULED", None))

    def test_second_leg_can_go_to_extra_time_without_being_level(self):
        item = read(ARS, WIG, state="STATUS_FINAL_AET", score=(2, 0), leg="2nd Leg", goals=[goal(ARS, 10), goal(ARS, 99)])
        self.assertIsNone(item["problem"])
        self.assertEqual((item["tie"]["home_score"], item["tie"]["away_score"]), (1, 0))

    def test_live_game_has_no_score_yet(self):
        tie = read(ARS, WIG, state="STATUS_SECOND_HALF", score=(1, 0))["tie"]
        self.assertEqual((tie["status"], tie["home_score"]), ("SCHEDULED", None))


class UpdateTests(unittest.TestCase):
    BY_HAND = {"id": 9262701, "competition": "FA Cup", "group_label": "FA Cup - Fourth Round", "home": "Arsenal",
               "away": "Wigan", "home_tla": "ARS", "away_tla": None, "kickoff_utc": "2027-02-13T15:00:00Z",
               "status": "SCHEDULED", "home_score": None, "away_score": None}

    def test_new_tie_is_added_once(self):
        entries, changes, warnings = update([], read(ARS, WIG))
        self.assertEqual((len(entries), len(changes), warnings), (1, 1, []))
        again, changes, _ = update(entries, read(ARS, WIG))
        self.assertEqual((again, changes), (entries, []))

    def test_hand_entered_tie_keeps_its_id_so_picks_survive(self):
        original = [dict(self.BY_HAND)]
        entries, _, warnings = update(original, read(ARS, WIG, date="2027-02-14T16:30Z"))
        self.assertEqual((len(entries), entries[0]["id"], warnings), (1, 9262701, []))
        self.assertEqual(entries[0]["kickoff_utc"], "2027-02-14T16:30:00Z")
        self.assertEqual(original, [self.BY_HAND])

    def test_result_is_filled_in_then_left_alone(self):
        entries, _, _ = update([], read(ARS, WIG))
        after = datetime(2027, 2, 14, 6, tzinfo=timezone.utc)
        entries, _, _ = update(entries, read(ARS, WIG, state="STATUS_FULL_TIME", score=(3, 0)), now=after)
        self.assertEqual((entries[0]["status"], entries[0]["home_score"]), ("FINISHED", 3))
        entries[0]["home_score"] = 2   # corrected by hand
        self.assertEqual(update(entries, read(ARS, WIG, state="STATUS_FULL_TIME", score=(3, 0)), now=after)[0], entries)

    def test_by_hand_entry_is_never_touched(self):
        mine = [dict(self.BY_HAND, _by_hand=True)]
        self.assertEqual(update(mine, read(ARS, WIG, date="2027-02-14T16:30Z")), (mine, [], []))

    def test_swapped_sides_are_flagged_not_overwritten(self):
        entries, _, warnings = update([dict(self.BY_HAND)], read(WIG, ARS, state="STATUS_FULL_TIME", score=(0, 3)))
        self.assertEqual((entries, len(warnings)), ([self.BY_HAND], 1))

    def test_blank_opponent_code_still_matches(self):
        entries, _, warnings = update([dict(self.BY_HAND)], read(ARS, ("306", "Hull City"), state="STATUS_FULL_TIME", score=(3, 0)))
        self.assertEqual((len(entries), entries[0]["status"], entries[0]["home_score"], warnings), (1, "FINISHED", 3, []))

    def test_tie_reissued_under_a_new_feed_id_is_not_duplicated(self):
        entries, _, _ = update([], read(ARS, WIG))
        entries, _, warnings = update(entries, read(ARS, WIG, eid="401999999", date="2027-02-14T16:30Z"))
        self.assertEqual((len(entries), entries[0]["id"], entries[0]["_espn"], warnings), (1, 401950001, "401999999", []))
        self.assertEqual(entries[0]["kickoff_utc"], "2027-02-14T16:30:00Z")

    def test_not_added_without_a_time_after_kickoff_or_outside_the_season(self):
        self.assertEqual(update([], read(ARS, WIG, time_valid=False))[0], [])
        entries, _, warnings = update([], read(ARS, WIG, date="2027-01-19T19:45Z"))
        self.assertEqual((entries, len(warnings)), ([], 1))
        self.assertEqual(update([], read(ARS, WIG, date="2027-05-15T14:00Z")), ([], [], []))

    def test_postponed_and_vanished_ties(self):
        entries, _, _ = update([], read(ARS, WIG))
        postponed, _, _ = update(entries, read(ARS, WIG, state="STATUS_POSTPONED"))
        self.assertEqual(postponed[0]["status"], "POSTPONED")
        self.assertEqual(len(update(entries)[2]), 1)

    def test_two_legs_are_two_ties(self):
        first = read(ARS, WHU, date="2027-01-26T20:00Z", eid="401950002", leg="1st Leg", cup="Carabao Cup")
        second = read(WHU, ARS, date="2027-02-02T20:00Z", eid="401950003", leg="2nd Leg", cup="Carabao Cup")
        self.assertEqual(len(update([], first, second)[0]), 2)

    def test_league_corrections_in_the_same_file_are_ignored(self):
        correction = {"id": 560703, "status": "FINISHED", "home_score": 2, "away_score": 0}
        entries, _, warnings = update([correction], read(ARS, WIG))
        self.assertEqual((entries[0], len(entries), warnings), (correction, 2, []))

    def test_found_tie_reaches_its_own_gameweek_through_the_sync(self):
        entries, _, _ = update([], read(ARS, WIG))
        merged = merge_manual([], entries, "2026-12-10T00:00:00Z", "2027-05-02T22:59:59Z")
        self.assertFalse(any(k.startswith("_") for k in merged[0]))
        league = [{"matchday": 25, "utcDate": "2027-02-06T15:00:00Z", "status": "TIMED"},
                  {"matchday": 26, "utcDate": "2027-02-20T15:00:00Z", "status": "TIMED"}]
        weeks, where = build_gameweeks(merged, league, "2026/27", now=NOW)
        self.assertEqual(where[401950001]["gameweek_key"], "2026-27-CUP-2027-02-13")
        self.assertEqual((weeks[0]["label"], weeks[0]["deadline_utc"]), ("FA Cup · Fourth Round", "2027-02-12T17:00:00Z"))


class SetupTests(unittest.TestCase):
    def test_months_cross_the_year(self):
        self.assertEqual(months(START, END), ["202612", "202701", "202702", "202703", "202704", "202705"])

    def test_every_tracked_club_can_be_found(self):
        config = json.loads((ROOT / "data" / "competition.json").read_text(encoding="utf-8"))
        self.assertLessEqual(set(config["tracked_tlas"]), set(CLUBS.values()))


if __name__ == "__main__":
    unittest.main()
