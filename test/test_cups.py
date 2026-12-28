"""Tests for the cup finder and live cup scores (no network). Event shapes are copied from the live feed."""

import json
import sys
import unittest
from datetime import date, datetime, timezone
from pathlib import Path
from unittest import mock

import requests

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts import find_cups  # noqa: E402
from scripts.find_cups import CLUBS, add_live_scores, fixture_id, months, read_tie, update_entries  # noqa: E402
from scripts.sync import merge_manual  # noqa: E402
from scripts.gameweeks import build_gameweeks  # noqa: E402

TRACKED = {"MUN", "ARS", "BRE", "TOT"}
START = datetime(2026, 12, 10, tzinfo=timezone.utc)
END = datetime(2027, 5, 2, 22, 59, 59, tzinfo=timezone.utc)
NOW = datetime(2027, 1, 20, 6, tzinfo=timezone.utc)
ARS, BRE, WHU, WIG = "Arsenal", "Brentford", "West Ham United", "Wigan Athletic"
TIE_ID = "s-aaaa"


def event(home, away, date="2027-02-13T15:00:00Z", state="PreEvent", period="Scheduled", score=None, extra=None,
          eid=TIE_ID, stage="4th Round", certain=True):
    def side(name, n):
        out = {"fullName": name, "urn": "urn:bbc:sportsdata:football:team:" + name.lower().replace(" ", "-")}
        if score:
            out["runningScores"] = {"halftime": "0", "fulltime": str(score[n])}
            if extra:
                out["runningScores"]["extratime"] = str(extra[n])
            out["score"] = str((extra or score)[n])
        return out
    return {"id": eid, "startDateTime": date, "status": state, "periodLabel": {"value": period},
            "time": {"timeCertainty": certain}, "stage": {"name": stage}, "home": side(home, 0), "away": side(away, 1)}


def read(*args, cup="FA Cup", now=NOW, **kwargs):
    return read_tie(cup, event(*args, **kwargs), TRACKED, now)


def over(home, away, score, period="FT", **kwargs):
    return read(home, away, state="PostEvent", period=period, score=score, **kwargs)


def update(entries, *found, now=NOW):
    return update_entries(entries, list(found), TRACKED, START, END, now)


class ReadTests(unittest.TestCase):
    def test_only_tracked_clubs_and_short_names(self):
        self.assertIsNone(read(WHU, WIG))
        tie = read(ARS, WIG)["tie"]
        self.assertEqual((tie["home"], tie["home_tla"], tie["away"], tie["away_tla"]), ("Arsenal", "ARS", "Wigan Athletic", None))
        self.assertEqual((tie["group_label"], tie["kickoff_utc"]), ("FA Cup - Fourth Round", "2027-02-13T15:00:00Z"))
        self.assertEqual(read("Manchester United", WIG)["tie"]["home"], "Man Utd")

    def test_round_names(self):
        self.assertEqual(read(ARS, WIG, stage="Quarter-finals")["tie"]["group_label"], "FA Cup - Quarter-finals")
        self.assertEqual(read(ARS, WIG, stage="Last 16", cup="Carabao Cup")["tie"]["group_label"], "Carabao Cup - Last 16")

    def test_only_the_90_minute_score_counts(self):
        for period in ("AET", "PENS"):
            tie = over(ARS, WIG, (1, 1), period, extra=(2, 1))["tie"]
            self.assertEqual((tie["status"], tie["home_score"], tie["away_score"]), ("FINISHED", 1, 1))

    def test_live_game(self):
        during = datetime(2027, 2, 13, 16, tzinfo=timezone.utc)
        tie = read(ARS, WIG, state="MidEvent", period="38'", score=(1, 0), now=during)["tie"]
        self.assertEqual((tie["status"], tie["home_score"], tie["away_score"]), ("IN_PLAY", 1, 0))
        tie = read(ARS, WIG, state="MidEvent", period="105'", score=(1, 1), extra=(2, 1), now=during)["tie"]
        self.assertEqual((tie["status"], tie["home_score"], tie["away_score"]), ("EXTRA_TIME", 1, 1))

    def test_anything_unclear_is_flagged_not_guessed(self):
        next_day = datetime(2027, 2, 14, 6, tzinfo=timezone.utc)
        for item in (
            over(ARS, WIG, None), over(ARS, WIG, (3, 3), "Match awarded to Wigan Athletic"),
            read(ARS, WIG, state="MidEvent", period="90'+6", score=(1, 2), now=next_day), read(ARS, WIG, state="Surprise"),
        ):
            self.assertIsNotNone(item["problem"])
            self.assertEqual((item["tie"]["status"], item["tie"]["home_score"]), ("SCHEDULED", None))

    def test_called_off(self):
        self.assertEqual(read(ARS, WIG, state="Cancelled", period="Match Cancelled")["tie"]["status"], "CANCELLED")
        self.assertEqual(read(ARS, WIG, state="Postponed", period="Match Postponed")["tie"]["status"], "POSTPONED")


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
        entries, _, warnings = update(original, read(ARS, WIG, date="2027-02-14T16:30:00Z"))
        self.assertEqual((len(entries), entries[0]["id"], warnings), (1, 9262701, []))
        self.assertEqual(entries[0]["kickoff_utc"], "2027-02-14T16:30:00Z")
        self.assertEqual(original, [self.BY_HAND])

    def test_result_is_filled_in_then_left_alone(self):
        entries, _, _ = update([], read(ARS, WIG))
        after = datetime(2027, 2, 14, 6, tzinfo=timezone.utc)
        entries, _, _ = update(entries, read(ARS, WIG, state="PostEvent", period="FT", score=(3, 0)), now=after)
        self.assertEqual((entries[0]["status"], entries[0]["home_score"]), ("FINISHED", 3))
        entries[0]["home_score"] = 2   # corrected by hand
        self.assertEqual(update(entries, read(ARS, WIG, state="PostEvent", period="FT", score=(3, 0)), now=after)[0], entries)

    def test_by_hand_entry_is_never_touched(self):
        mine = [dict(self.BY_HAND, _by_hand=True)]
        self.assertEqual(update(mine, read(ARS, WIG, date="2027-02-14T16:30:00Z")), (mine, [], []))

    def test_swapped_sides_are_flagged_not_overwritten(self):
        entries, _, warnings = update([dict(self.BY_HAND)], read(WIG, ARS, state="PostEvent", period="FT", score=(0, 3)))
        self.assertEqual((entries, len(warnings)), ([self.BY_HAND], 1))

    def test_blank_opponent_code_still_matches(self):
        entries, _, warnings = update([dict(self.BY_HAND)], read(ARS, "Hull City", state="PostEvent", period="FT", score=(3, 0)))
        self.assertEqual((len(entries), entries[0]["status"], entries[0]["home_score"], warnings), (1, "FINISHED", 3, []))

    def test_tie_reissued_under_a_new_feed_id_is_not_duplicated(self):
        entries, _, _ = update([], read(ARS, WIG))
        entries, _, warnings = update(entries, read(ARS, WIG, eid="s-bbbb", date="2027-02-14T16:30:00Z"))
        self.assertEqual((len(entries), entries[0]["id"], entries[0]["_bbc"], warnings), (1, fixture_id(TIE_ID), "s-bbbb", []))
        self.assertEqual(entries[0]["kickoff_utc"], "2027-02-14T16:30:00Z")

    def test_not_added_without_a_time_after_kickoff_or_outside_the_season(self):
        self.assertEqual(update([], read(ARS, WIG, certain=False))[0], [])
        entries, _, warnings = update([], read(ARS, WIG, date="2027-01-19T19:45:00Z"))
        self.assertEqual((entries, len(warnings)), ([], 1))
        self.assertEqual(update([], read(ARS, WIG, date="2027-05-15T14:00:00Z")), ([], [], []))

    def test_postponed_and_vanished_ties(self):
        entries, _, _ = update([], read(ARS, WIG))
        postponed, _, _ = update(entries, read(ARS, WIG, state="Postponed"))
        self.assertEqual(postponed[0]["status"], "POSTPONED")
        self.assertEqual(len(update(entries)[2]), 1)

    def test_live_score_is_not_saved_to_the_file(self):
        entries, _, _ = update([], read(ARS, WIG))
        during = datetime(2027, 2, 13, 16, tzinfo=timezone.utc)
        live = read(ARS, WIG, state="MidEvent", period="38'", score=(1, 0), now=during)
        self.assertEqual(update(entries, live, now=during)[0], entries)

    def test_two_legs_are_two_ties(self):
        first = read(ARS, WHU, date="2027-01-26T20:00:00Z", eid="s-leg1", cup="Carabao Cup")
        second = read(WHU, ARS, date="2027-02-02T20:00:00Z", eid="s-leg2", cup="Carabao Cup")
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
        self.assertEqual(where[fixture_id(TIE_ID)]["gameweek_key"], "2026-27-CUP-2027-02-13")
        self.assertEqual((weeks[0]["label"], weeks[0]["deadline_utc"]), ("FA Cup · Fourth Round", "2027-02-12T17:00:00Z"))


class LiveScoreTests(unittest.TestCase):
    DURING = datetime(2027, 2, 13, 16, tzinfo=timezone.utc)

    def setUp(self):
        self.entries = [{"id": 560703, "status": "FINISHED", "home_score": 2, "away_score": 0}, *update([], read(ARS, WIG))[0]]

    def live(self, now=DURING, entries=None, **feed):
        with mock.patch.object(find_cups, "fetch_events", **feed) as fetch:
            return add_live_scores(entries or self.entries, TRACKED, now), fetch

    def test_score_moves_during_the_game_then_finishes(self):
        playing = event(ARS, WIG, state="MidEvent", period="38'", score=(1, 0))
        out, fetch = self.live(return_value=[playing])
        self.assertEqual((out[1]["status"], out[1]["home_score"], out[1]["away_score"]), ("IN_PLAY", 1, 0))
        fetch.assert_called_once_with("FA Cup", date(2027, 2, 13), date(2027, 2, 13))
        self.assertEqual((out[0], self.entries[1]["status"]), (self.entries[0], "SCHEDULED"))
        out, _ = self.live(return_value=[event(ARS, WIG, state="PostEvent", period="PENS", score=(1, 1), extra=(2, 2))])
        self.assertEqual((out[1]["status"], out[1]["home_score"], out[1]["away_score"]), ("FINISHED", 1, 1))

    def test_feed_is_only_asked_when_a_tie_has_started(self):
        out, fetch = self.live(now=NOW)
        fetch.assert_not_called()
        self.assertEqual(out, self.entries)

    def test_finished_and_by_hand_ties_are_left_alone(self):
        for change in ({"status": "FINISHED", "home_score": 4}, {"_by_hand": True}):
            entries = [dict(self.entries[1], **change)]
            out, fetch = self.live(entries=entries)
            fetch.assert_not_called()
            self.assertEqual(out, entries)

    def test_feed_trouble_never_stops_the_sync(self):
        for trouble in ({"side_effect": requests.ConnectionError("down")}, {"side_effect": ValueError("not JSON")},
                        {"return_value": [{"unexpected": True}]}, {"return_value": []}):
            self.assertEqual(self.live(**trouble)[0], self.entries)


class SetupTests(unittest.TestCase):
    def test_months_cross_the_year(self):
        self.assertEqual(months(START, datetime(2027, 2, 3)), [(date(2026, 12, 1), date(2026, 12, 31)), (date(2027, 1, 1), date(2027, 1, 31)),
                                              (date(2027, 2, 1), date(2027, 2, 28))])

    def test_every_tracked_club_can_be_found(self):
        config = json.loads((ROOT / "data" / "competition.json").read_text(encoding="utf-8"))
        self.assertLessEqual(set(config["tracked_tlas"]), set(CLUBS.values()))


if __name__ == "__main__":
    unittest.main()
