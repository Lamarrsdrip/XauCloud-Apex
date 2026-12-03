#!/usr/bin/env python3
"""Fidelity check: production Apex-V4.ex5 tester journal vs the shadow LIVE book.

  python3 research/shadow/fidelity.py --journal <tester agent log> --shadow <run dir> \
      --deposit 1000 [--from 2026-06-15T00:00] [--warmup-minutes 60] [--leverage 500]

The journal is the Strategy Tester agent log (UTF-16LE or UTF-8) of a normal
production backtest. It must contain the APEX_NATIVE_PLAN, APEX_NATIVE_FILL,
APEX_NATIVE_DEAL and APEX_NATIVE_BASKET_END lines the EA prints.

Pass criteria per basket, up to the shadow's first RUIN (or from --from after
one): same start time (within 1 s of tester time), side, anchor and source;
same result; fill counts within +/-1; end equity within 1%. Mismatches inside
the warm-up window after --from are listed but not counted.
Results may not be used for blocking decisions until this check passes.
"""
from __future__ import annotations

import argparse
import csv
import re
import sys
from datetime import datetime, timedelta

TS = r"(?P<ts>\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{3})?)"
PLAN = re.compile(TS + r".*?APEX_NATIVE_PLAN (?P<source>\S+) dir=(?P<dir>-?1) anchor=(?P<anchor>[\d.]+) target=(?P<target>[\d.]+)")
FILL = re.compile(TS + r".*?APEX_NATIVE_FILL #(?P<n>\d+) vol=(?P<vol>[\d.]+) price=(?P<price>[\d.]+)")
DEAL = re.compile(TS + r".*?APEX_NATIVE_DEAL ticket=\d+ position=\d+ entry=(?P<entry>\d+) reason=(?P<reason>\d+) price=[\d.]+ volume=[\d.]+ profit=(?P<profit>-?[\d.]+)")
END = re.compile(TS + r".*?APEX_NATIVE_BASKET_END (?P<rest>.*)")
DEAL_REASON_SO = 6


def ts(s: str) -> datetime:
    return datetime.strptime(s[:19], "%Y.%m.%d %H:%M:%S")


def read_text(path: str) -> str:
    raw = open(path, "rb").read()
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff") or raw[1:2] == b"\x00":
        return raw.decode("utf-16", errors="replace")
    return raw.decode("utf-8", errors="replace")


def parse_journal(path: str, deposit: float) -> list[dict]:
    baskets, cur, equity = [], None, deposit
    for line in read_text(path).splitlines():
        if (m := PLAN.search(line)):
            cur = {"start": ts(m["ts"]), "side": "BUY" if m["dir"] == "1" else "SELL", "anchor": float(m["anchor"]),
                   "source": m["source"], "fills": 0, "profit": 0.0, "stopouts": 0, "start_equity": equity}
        elif cur and (m := FILL.search(line)):
            cur["fills"] = int(m["n"])
        elif cur and (m := DEAL.search(line)):
            if m["entry"] != "0":
                cur["profit"] += float(m["profit"])
            if int(m["reason"]) == DEAL_REASON_SO:
                cur["stopouts"] += 1
        elif cur and (m := END.search(line)):
            gone = "positions gone" in m["rest"]
            cur["end"] = ts(m["ts"])
            cur["result"] = "BLOWN" if gone else ("WIN_AFTER_STOPOUT" if cur["stopouts"] else "WIN")
            equity = cur["start_equity"] + cur["profit"]
            cur["end_equity"] = equity
            baskets.append(cur)
            cur = None
    return baskets


def parse_shadow(run: str, leverage: int | None) -> tuple[list[dict], datetime | None]:
    sig = {r["signal_id"]: r for r in csv.DictReader(open(f"{run}/signals.csv"))}
    rows = [r for r in csv.DictReader(open(f"{run}/outcomes.csv")) if r["book"] == "LIVE" and r["taken"] == "1"]
    if leverage is None and rows:
        leverage = int(rows[0]["leverage"])
    out = []
    for r in rows:
        if int(r["leverage"]) != leverage:
            continue
        s = sig[r["signal_id"]]
        out.append({"start": datetime.fromisoformat(s["broker_time_iso"][:19]), "side": r["side"], "anchor": float(r["anchor"]),
                    "source": s["source_detail"], "fills": int(r["fills"]), "result": r["result"],
                    "end_equity": float(r["end_equity"]), "start_equity": float(r["start_equity"]), "signal_id": r["signal_id"]})
    out.sort(key=lambda b: b["start"])
    ruin = None
    for e in csv.DictReader(open(f"{run}/events.csv")):
        if e["type"] == "RUIN" and (leverage is None or e["leverage"] == str(leverage)):
            ruin = datetime.fromisoformat(e["time_iso"][:19])
            break
    return out, ruin


def compare(prod: list[dict], shadow: list[dict], start: datetime | None, stop: datetime | None, warmup: timedelta) -> int:
    prod = [b for b in prod if (start is None or b["start"] >= start) and (stop is None or b["start"] <= stop)]
    shadow = [b for b in shadow if (start is None or b["start"] >= start) and (stop is None or b["start"] <= stop)]
    failures = 0
    print(f"{'#':>3} {'prod start':19} {'shadow start':19} side anchor(p/s) result(p/s) fills(p/s) end equity(p/s) verdict")
    for i in range(max(len(prod), len(shadow))):
        p = prod[i] if i < len(prod) else None
        s = shadow[i] if i < len(shadow) else None
        problems = []
        if not p or not s:
            problems.append("missing in " + ("production" if not p else "shadow"))
        else:
            if abs((p["start"] - s["start"]).total_seconds()) > 1:
                problems.append("start time")
            if p["side"] != s["side"]:
                problems.append("side")
            if abs(p["anchor"] - s["anchor"]) > 1e-6:
                problems.append("anchor")
            if p["source"] != s["source"]:
                problems.append("source")
            if p["result"] != s["result"]:
                problems.append("result")
            if abs(p["fills"] - s["fills"]) > 1:
                problems.append("fills")
            if abs(p["end_equity"] - s["end_equity"]) > 0.01 * max(abs(p["end_equity"]), 1.0):
                problems.append("end equity")
        when = (p or s)["start"]
        in_warmup = start is not None and when < start + warmup
        verdict = "OK" if not problems else ("WARMUP " if in_warmup else "MISMATCH ") + ",".join(problems)
        if problems and not in_warmup:
            failures += 1
        f = lambda b, k, fmt="{}": fmt.format(b[k]) if b else "-"
        print(f"{i+1:>3} {f(p,'start'):19} {f(s,'start'):19} {f(p or s,'side'):4} {f(p,'anchor')}/{f(s,'anchor')} "
              f"{f(p,'result')}/{f(s,'result')} {f(p,'fills')}/{f(s,'fills')} {f(p,'end_equity','{:.2f}')}/{f(s,'end_equity','{:.2f}')} {verdict}")
    print(f"\nproduction baskets {len(prod)}, shadow LIVE baskets {len(shadow)}, mismatches {failures}")
    print("FIDELITY PASS" if failures == 0 and prod else "FIDELITY FAIL: explain every mismatch before using results")
    return failures


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--journal", required=True)
    ap.add_argument("--shadow", required=True)
    ap.add_argument("--deposit", type=float, required=True)
    ap.add_argument("--leverage", type=int)
    ap.add_argument("--from", dest="start", help="compare from this broker time (after a RUIN), ISO")
    ap.add_argument("--warmup-minutes", type=int, default=60)
    a = ap.parse_args()
    prod = parse_journal(a.journal, a.deposit)
    shadow, ruin = parse_shadow(a.shadow, a.leverage)
    start = datetime.fromisoformat(a.start) if a.start else None
    stop = None if start else ruin
    if stop:
        print(f"Comparing up to the shadow's first RUIN at {stop}")
    sys.exit(1 if compare(prod, shadow, start, stop, timedelta(minutes=a.warmup_minutes)) else 0)


if __name__ == "__main__":
    main()
