"""python3 -m unittest research/shadow/test_analyze.py"""
import json
import math
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import analyze  # noqa: E402
from fixtures.make_fixture import TRAIN_UNTIL, make  # noqa: E402

import pandas as pd  # noqa: E402


class StatsTests(unittest.TestCase):
    def test_wilson_interval(self):
        lo, hi = analyze.wilson(8, 10)
        self.assertAlmostEqual(lo, 0.4902, places=3)
        self.assertAlmostEqual(hi, 0.9433, places=3)
        self.assertTrue(all(math.isnan(v) for v in analyze.wilson(0, 0)))

    def test_break_even(self):
        pnl = pd.Series([60.0, 60.0, -100.0])
        wins = pd.Series([True, True, False])
        self.assertAlmostEqual(analyze.break_even(pnl, wins), 100 / 160)

    def test_grouping_counts(self):
        df = pd.DataFrame({"result": ["WIN", "BLOWN", "WIN_AFTER_STOPOUT", "OPEN_AT_END"], "pnl_pct": [60, -100, 40, 5],
                           "seconds_to_result": [10, 20, 30, 40]})
        st = analyze.group_stats(df)
        self.assertEqual((st["n"], st["wins"], st["blowups"], st["open_at_end"]), (3, 2, 1, 1))
        self.assertAlmostEqual(st["break_even_wr"], 100 / 150)


class FixtureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        run = make(os.path.join(cls.tmp.name, "FIX"))
        cls.out = os.path.join(cls.tmp.name, "report")
        cls.r = analyze.analyze([run], "UTC", TRAIN_UNTIL, 30, None, cls.out)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def rules(self, kind):
        return [r for r in self.r["rules"] if r["type"] == kind]

    def test_live_excludes_research_extras(self):
        live = self.r["live"]
        self.assertTrue((live["live"] == 1).all())
        self.assertFalse(live["signal_id"].isin([i for i in range(25, 1801, 25)]).any())

    def test_chronological_split(self):
        cutoff = pd.Timestamp(TRAIN_UNTIL, tz="UTC") + pd.Timedelta(days=1)
        self.assertTrue((self.r["train"]["time_utc"] < cutoff).all())
        self.assertTrue((self.r["test"]["time_utc"] >= cutoff).all())
        self.assertGreater(len(self.r["test"]), 300)

    def test_truly_bad_hour_becomes_block_rule(self):
        blocks = [r["conditions"] for r in self.rules("BLOCK")]
        self.assertIn({"utc_hour": "14"}, blocks)

    def test_train_only_bad_hour_is_not_a_block_rule(self):
        blocks = [r["conditions"] for r in self.rules("BLOCK")]
        self.assertNotIn({"utc_hour": "9"}, blocks)
        self.assertFalse(any(c.get("utc_hour") == "9" for c in blocks))

    def test_resequence_improves_test_period(self):
        rs = self.r["resequence"]
        self.assertGreater(rs["after"]["removed"], 0)
        self.assertLessEqual(rs["after"]["ruins"], rs["before"]["ruins"])
        self.assertLess(rs["after"]["trades"], rs["before"]["trades"])

    def test_outputs_written(self):
        for name in ("report.md", "block_rules.json", "headline_by_book.csv", "heatmap_utc_blow_rate.csv", "heatmap_wat_win_rate.csv",
                     "conditions_single.csv", "blowup_anatomy.csv", "target_whatifs.csv"):
            self.assertTrue(os.path.exists(os.path.join(self.out, name)), name)
        with open(os.path.join(self.out, "block_rules.json")) as fh:
            self.assertIn("rules", json.load(fh))
        with open(os.path.join(self.out, "report.md")) as fh:
            self.assertIn("WARNING", fh.read())


if __name__ == "__main__":
    unittest.main()
