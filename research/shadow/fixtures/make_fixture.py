"""Deterministic synthetic shadow run for research/shadow/test_analyze.py.

Planted facts (both are known in advance so the tests can check them):
  * 14:00-14:59 UTC blows 80% of the time in BOTH halves (Jun-Aug train, Sep-Nov test).
  * 09:00-09:59 UTC blows 80% of the time in the TRAIN half only; normal in test.
Every other hour blows 20% of the time. Wins pay +60%, blowups -100%.
A block of research-mode extras (live=0) has a LIVE outcome that must never
reach the LIVE results.
"""
import csv
import os
import random
from datetime import datetime, timedelta, timezone

TRAIN_UNTIL = "2026-08-31"


def make(folder: str, n: int = 1800, seed: int = 7) -> str:
    rnd = random.Random(seed)
    os.makedirs(folder, exist_ok=True)
    start = datetime(2026, 6, 1, tzinfo=timezone.utc)
    sig_rows, out_rows, path_rows = [], [], []
    for i in range(1, n + 1):
        t = start + timedelta(minutes=rnd.randrange(0, 182 * 24 * 60))
        hour = rnd.choice([1, 3, 5, 8, 9, 10, 11, 13, 14, 15, 17, 19])
        t = t.replace(hour=hour)
        train = t < datetime(2026, 9, 1, tzinfo=timezone.utc)
        p_blow = 0.8 if hour == 14 or (hour == 9 and train) else 0.2
        blown = rnd.random() < p_blow
        live = 0 if i % 25 == 0 else 1
        side = rnd.choice(["BUY", "SELL"])
        ms = int(t.timestamp() * 1000)
        sig_rows.append({"signal_id": i, "run_tag": "FIX", "source": "PULLBACK", "broker_time_ms": ms, "side": side,
                         "anchor": 4000.0, "stage": rnd.choice(["STRUCTURE_RECLAIM", "SWEEP_RECOVERY", "REJECTION"]),
                         "chosen_score": rnd.choice([6, 7, 8, 9]), "atr_m5": round(rnd.uniform(1, 5), 3),
                         "spread_now": round(rnd.uniform(0.1, 0.4), 3), "live": live, "m10_pref_dir": rnd.choice([1, -1]),
                         "h4_trend": rnd.choice([1, -1]), "d1_trend": rnd.choice([1, -1]), "price_vs_asia": rnd.choice(["ABOVE", "INSIDE", "BELOW"])})
        res = "BLOWN" if blown else "WIN"
        pnl = -100.0 if blown else 60.0
        for book in ("LIVE", "IND", "MIRROR"):
            r, p = (res, pnl) if book != "MIRROR" else (("WIN", 60.0) if blown else ("BLOWN", -100.0))
            if book == "LIVE" and live == 0:
                r, p = "WIN", 60.0   # a research extra that looks great: must be excluded from LIVE
            out_rows.append({"signal_id": i, "leverage": 500, "book": book, "taken": 1, "result": r, "pnl_pct": p,
                             "seconds_to_result": rnd.randint(60, 9000), "t_adv_2_s": rnd.randint(5, 900)})
        fav5 = None if blown else rnd.randint(30, 3000)
        path_rows.append({"signal_id": i, "side": side, **{f"t_fav_{k}": (fav5 // (6 - k) if fav5 and k <= 5 else (fav5 * 2 if fav5 else None)) for k in (1, 2, 3, 4, 5, 6, 8, 10)},
                          **{f"t_adv_{k}": (rnd.randint(10, 600) if blown or rnd.random() < 0.3 else None) for k in (1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30)}})
    for name, rows in (("signals.csv", sig_rows), ("outcomes.csv", out_rows), ("paths.csv", path_rows)):
        with open(os.path.join(folder, name), "w", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
            w.writeheader()
            w.writerows(rows)
    with open(os.path.join(folder, "events.csv"), "w") as fh:
        fh.write("time_ms,time_iso,type,leverage,book,signal_id,detail\n")
    with open(os.path.join(folder, "run.json"), "w") as fh:
        fh.write('{"runTag": "FIX"}\n')
    return folder
