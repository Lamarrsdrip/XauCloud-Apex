#!/usr/bin/env python3
"""Apex V4 Shadow analyzer.

Turns one or more shadow run folders (Common/Files/ApexShadow/<tag>) into a
report that answers one question: when, and under what conditions, is the
bot bad, and when is it good?

  python3 research/shadow/analyze.py <run dir> [<run dir> ...] \
      --server-tz UTC --train-until 2026-09-30 --min-n 30 \
      [--news news.csv] [--leverage 500] --out <report dir>

LIVE results (live=1, LIVE book, primary leverage) are the main result.
Research-mode extras (live=0), other leverages and the mirror are reported in
their own tables and never mixed into the LIVE results. The analyzer never
changes the EA; block_rules.json is input for a later, separate decision.
"""
from __future__ import annotations

import argparse
import itertools
import json
import math
import os
import sys
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

WIN_RESULTS = {"WIN", "WIN_AFTER_STOPOUT"}
RESOLVED = {"WIN", "WIN_AFTER_STOPOUT", "BLOWN"}
WEEKDAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]
SESSIONS = [(0, 7, "ASIA"), (7, 12, "LONDON"), (12, 16, "LDN_NY_OVERLAP"), (16, 21, "NEW_YORK"), (21, 24, "CLOSED")]

CATEGORICAL = [
    "side", "source", "stage", "setup_type", "continuation", "m10_decision_type", "m10_timing_state",
    "m10_pref_agrees", "snap_trend_state", "snap_structure_state", "snap_pullback_state", "snap_location_state",
    "snap_volatility_state", "snap_news_state", "trade_with_h4", "trade_with_d1", "h4_trend_side", "d1_trend_side",
    "price_vs_asia", "above_prev_high", "below_prev_low", "session", "weekday", "utc_hour", "news_within_30m",
    "old_trend_bias", "fresh_structure_bias", "reversal_hits", "chosen_score",
]
NUMERIC = [
    "chosen_score", "score_gap", "depth", "recovery", "room", "m10_atr", "m10_confidence", "m10_buy_case", "m10_sell_case",
    "atr_m1", "atr_m5", "atr_h1", "atr_d1", "atr_m5_pct20d", "day_range", "day_range_vs_adr20", "dist_to_day_high",
    "dist_to_day_low", "day_change", "dist_to_prev_high", "dist_to_prev_low", "asia_size", "h1_ema_gap", "h4_ema_gap",
    "range_last_15m", "range_last_60m", "chg_5m", "chg_15m", "chg_60m", "m1_closes_with_trade_15", "ticks_last_1m",
    "ticks_last_5m", "tickvol_5m_vs_20d", "spread_now", "spread_avg_60m", "spread_max_60m", "spread_vs_avg",
    "dist_round_10", "dist_round_50", "dist_round_100", "minutes_since_prev_signal", "minutes_since_prev_live_end",
    "mins_to_next_news", "mins_since_last_news", "mins_since_london_open", "mins_since_ny_open",
]
MULTIPLE_TESTING_WARNING = (
    "WARNING: this report tests many groups. Some will look bad (or good) purely by chance. "
    "That is why every rule must be found on the train months and must hold again on the later test months "
    "before it is trusted, and why block_rules.json is only input for a separate decision."
)


# ----------------------------------------------------------------------------- statistics
def wilson(k: float, n: float, z: float = 1.96) -> tuple[float, float]:
    if n <= 0:
        return (float("nan"), float("nan"))
    p = k / n
    den = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / den
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return (max(0.0, centre - half), min(1.0, centre + half))


def break_even(pnl: pd.Series, wins: pd.Series) -> float:
    """Win rate needed to break even from this group's own realized results:
    mean loss / (mean gain + mean loss)."""
    gains = pnl[wins]
    losses = -pnl[~wins]
    if len(gains) == 0 or len(losses) == 0:
        return float("nan")
    g, l = gains.mean(), losses.mean()
    if g + l <= 0:
        return float("nan")
    return float(l / (g + l))


def group_stats(df: pd.DataFrame, fallback_be: float = float("nan")) -> dict:
    res = df[df["result"].isin(RESOLVED)]
    n = len(res)
    wins = res["result"].isin(WIN_RESULTS)
    k = int(wins.sum())
    blown = int((res["result"] == "BLOWN").sum())
    lo, hi = wilson(k, n)
    be = break_even(res["pnl_pct"], wins) if n else float("nan")
    if math.isnan(be):
        be = fallback_be
    wr = k / n if n else float("nan")
    out = {
        "n": n, "wins": k, "blowups": blown, "win_rate": wr, "wr_lo95": lo, "wr_hi95": hi,
        "blow_rate": blown / n if n else float("nan"),
        "mean_pnl_pct": float(res["pnl_pct"].mean()) if n else float("nan"),
        "total_pnl_pct": float(res["pnl_pct"].sum()) if n else 0.0,
        "break_even_wr": be, "edge": wr - be if n and not math.isnan(be) else float("nan"),
        "median_s_to_result": float(res["seconds_to_result"].median()) if n else float("nan"),
        "open_at_end": int((df["result"] == "OPEN_AT_END").sum()),
    }
    if "mirror_win" in df.columns:
        m = df["mirror_win"].dropna()
        out["mirror_n"] = int(len(m))
        out["mirror_win_rate"] = float(m.mean()) if len(m) else float("nan")
    return out


# ----------------------------------------------------------------------------- loading
@dataclass
class Data:
    signals: pd.DataFrame
    outcomes: pd.DataFrame
    paths: pd.DataFrame
    events: pd.DataFrame
    runs: list = field(default_factory=list)


def _read(path: str) -> pd.DataFrame:
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        return pd.DataFrame()
    return pd.read_csv(path, low_memory=False)


def load_runs(dirs: list[str]) -> Data:
    sig, out, pth, evt, runs = [], [], [], [], []
    for i, d in enumerate(dirs):
        run = {}
        if os.path.exists(os.path.join(d, "run.json")):
            with open(os.path.join(d, "run.json"), encoding="utf-8", errors="replace") as fh:
                run = json.load(fh)
        tag = run.get("runTag") or os.path.basename(os.path.normpath(d))
        run["_dir"] = d
        runs.append(run)
        for name, bucket in (("signals.csv", sig), ("outcomes.csv", out), ("paths.csv", pth), ("events.csv", evt)):
            frame = _read(os.path.join(d, name))
            if frame.empty:
                continue
            frame["run"] = f"{i}:{tag}"
            if "signal_id" in frame.columns:
                frame["uid"] = frame["run"] + ":" + frame["signal_id"].astype("Int64").astype(str)
            bucket.append(frame)
    cat = lambda xs: pd.concat(xs, ignore_index=True) if xs else pd.DataFrame()
    return Data(cat(sig), cat(out), cat(pth), cat(evt), runs)


# ----------------------------------------------------------------------------- derived fields
def ny_open_utc(day_utc: pd.Timestamp) -> pd.Timestamp:
    local = pd.Timestamp(year=day_utc.year, month=day_utc.month, day=day_utc.day, hour=9, minute=30, tz="America/New_York")
    return local.tz_convert("UTC")


def session_of(hour: int) -> str:
    for a, b, name in SESSIONS:
        if a <= hour < b:
            return name
    return "CLOSED"


def enrich_signals(sig: pd.DataFrame, server_tz: str) -> pd.DataFrame:
    s = sig.copy()
    broker = pd.to_datetime(s["broker_time_ms"], unit="ms")
    utc = broker.dt.tz_localize(server_tz, ambiguous="NaT", nonexistent="shift_forward").dt.tz_convert("UTC")
    s["time_utc"] = utc
    s["time_wat"] = utc + pd.Timedelta(hours=1)
    s["utc_hour"] = utc.dt.hour
    s["wat_hour"] = s["time_wat"].dt.hour
    s["weekday"] = utc.dt.day_of_week.map(lambda d: WEEKDAYS[int(d)] if pd.notna(d) else None)
    s["wat_weekday"] = s["time_wat"].dt.day_of_week.map(lambda d: WEEKDAYS[int(d)] if pd.notna(d) else None)
    s["session"] = s["utc_hour"].map(lambda h: session_of(int(h)) if pd.notna(h) else None)
    s["month"] = utc.dt.strftime("%Y-%m")
    s["week_of_month"] = ((utc.dt.day - 1) // 7 + 1).astype("Int64")
    s["days_to_month_end_true"] = (utc.dt.days_in_month - utc.dt.day).astype("Int64")
    minutes = utc.dt.hour * 60 + utc.dt.minute
    s["mins_since_london_open"] = minutes - 7 * 60
    ny = utc.map(lambda t: ny_open_utc(t) if pd.notna(t) else pd.NaT)
    s["mins_since_ny_open"] = (utc - ny).dt.total_seconds() / 60.0
    s["side_sign"] = np.where(s["side"] == "BUY", 1, -1)
    if "m10_pref_dir" in s.columns:
        s["m10_pref_agrees"] = (s["m10_pref_dir"] == s["side_sign"]).astype(int)
    for tf in ("h4", "d1"):
        if f"{tf}_trend" in s.columns:
            s[f"{tf}_trend_side"] = np.where(s[f"{tf}_trend"] == 0, "FLAT", np.where(s[f"{tf}_trend"] == s["side_sign"], "WITH", "AGAINST"))
    return s


def join_news(s: pd.DataFrame, news_path: str | None) -> pd.DataFrame:
    if not news_path:
        return s
    news = pd.read_csv(news_path)
    news = news[(news["currency"].str.upper() == "USD") & (news["importance"].astype(str).str.upper().isin(["HIGH", "3"]))]
    times = pd.to_datetime(news["time_utc"], utc=True).sort_values()
    events = news.loc[times.index, "event"].astype(str).to_numpy()
    tv = times.to_numpy(dtype="datetime64[ns]")
    sv = s["time_utc"].dt.tz_convert("UTC").dt.tz_localize(None).to_numpy(dtype="datetime64[ns]")
    idx = np.searchsorted(tv, sv, side="left")
    nxt = np.where(idx < len(tv), (tv[np.minimum(idx, len(tv) - 1)] - sv) / np.timedelta64(1, "m"), np.nan)
    prev = np.where(idx > 0, (sv - tv[np.maximum(idx - 1, 0)]) / np.timedelta64(1, "m"), np.nan)
    s = s.copy()
    s["mins_to_next_news"] = nxt
    s["mins_since_last_news"] = prev
    s["news_within_30m"] = ((np.nan_to_num(nxt, nan=1e9) <= 30) | (np.nan_to_num(prev, nan=1e9) <= 30)).astype(int)
    nearest = np.where(np.nan_to_num(nxt, nan=1e9) <= np.nan_to_num(prev, nan=1e9), np.minimum(idx, len(tv) - 1), np.maximum(idx - 1, 0))
    s["news_event"] = np.where(s["news_within_30m"] == 1, events[nearest] if len(events) else "", "")
    return s


# ----------------------------------------------------------------------------- datasets
def build_live(data: Data, leverage: int | None, server_tz: str, news: str | None) -> tuple[pd.DataFrame, int]:
    sig = join_news(enrich_signals(data.signals, server_tz), news)
    out = data.outcomes
    if leverage is None:
        leverage = int(out[out["book"] == "LIVE"]["leverage"].mode().iloc[0])
    live_out = out[(out["book"] == "LIVE") & (out["leverage"] == leverage) & (out["taken"] == 1)]
    keep = ["uid", "result", "pnl_pct", "pnl_usd", "seconds_to_result", "fills", "lots_peak", "stopout_events",
            "t_adv_2_s", "t_adv_5_s", "peak_profit_usd", "gave_back_from_peak_usd", "so_spread", "so_ticks_last_1m",
            "so_move_last_60s", "max_spread_during", "held_through_rollover", "held_through_weekend", "min_margin_level"]
    df = sig[sig["live"] == 1].merge(live_out[[c for c in keep if c in live_out.columns]], on="uid", how="inner")
    mir = out[(out["book"] == "MIRROR") & (out["leverage"] == leverage) & (out["result"].isin(RESOLVED))]
    df = df.merge(mir.assign(mirror_win=mir["result"].isin(WIN_RESULTS).astype(float))[["uid", "mirror_win"]], on="uid", how="left")
    ind = out[(out["book"] == "IND") & (out["leverage"] == leverage)][["uid", "result", "pnl_pct"]]
    df = df.merge(ind.rename(columns={"result": "ind_result", "pnl_pct": "ind_pnl_pct"}), on="uid", how="left")
    df["win"] = df["result"].isin(WIN_RESULTS)
    df["blown"] = df["result"] == "BLOWN"
    return df.sort_values("time_utc").reset_index(drop=True), leverage


# ----------------------------------------------------------------------------- conditions
@dataclass
class Condition:
    field: str
    kind: str            # eq | in | range
    value: object = None
    lo: float | None = None
    hi: float | None = None

    def mask(self, df: pd.DataFrame) -> pd.Series:
        col = df[self.field]
        if self.kind == "eq":
            return col.astype(str) == str(self.value)
        if self.kind == "in":
            return col.isin(self.value)
        m = pd.Series(True, index=df.index)
        if self.lo is not None:
            m &= col >= self.lo
        if self.hi is not None:
            m &= col < self.hi
        return m & col.notna()

    def json(self) -> dict:
        if self.kind == "eq":
            v = self.value
            return {self.field: int(v) if isinstance(v, (np.integer,)) else v}
        if self.kind == "in":
            return {self.field + "_in": list(self.value)}
        out = {}
        if self.lo is not None:
            out[self.field + "_gte"] = round(float(self.lo), 6)
        if self.hi is not None:
            out[self.field + "_lt"] = round(float(self.hi), 6)
        return out

    def words(self) -> str:
        if self.kind == "eq":
            return f"{self.field} = {self.value}"
        if self.kind == "in":
            return f"{self.field} in {list(self.value)}"
        if self.lo is not None and self.hi is not None:
            return f"{self.lo:.4g} <= {self.field} < {self.hi:.4g}"
        return f"{self.field} >= {self.lo:.4g}" if self.lo is not None else f"{self.field} < {self.hi:.4g}"


def quintile_edges(series: pd.Series) -> list[float]:
    vals = series.dropna()
    if vals.nunique() < 5:
        return []
    edges = sorted(set(np.quantile(vals, [0.2, 0.4, 0.6, 0.8]).tolist()))
    return edges


def single_conditions(train: pd.DataFrame) -> list[Condition]:
    conds: list[Condition] = []
    for f in CATEGORICAL:
        if f not in train.columns:
            continue
        for v in train[f].dropna().astype(str).unique():
            conds.append(Condition(f, "eq", v))
    for f in NUMERIC:
        if f not in train.columns:
            continue
        edges = quintile_edges(pd.to_numeric(train[f], errors="coerce"))
        if not edges:
            continue
        bounds = [None] + edges + [None]
        for lo, hi in zip(bounds[:-1], bounds[1:]):
            conds.append(Condition(f, "range", lo=lo, hi=hi))
    return conds


def numeric_frame(df: pd.DataFrame) -> pd.DataFrame:
    out = df.copy()
    for f in NUMERIC:
        if f in out.columns:
            out[f] = pd.to_numeric(out[f], errors="coerce")
    return out


# ----------------------------------------------------------------------------- tables
def stats_table(df: pd.DataFrame, by: list[str], fallback_be: float) -> pd.DataFrame:
    rows = []
    for key, g in df.groupby(by, dropna=False):
        key = key if isinstance(key, tuple) else (key,)
        rows.append({**dict(zip(by, key)), **group_stats(g, fallback_be)})
    return pd.DataFrame(rows)


def heatmap(df: pd.DataFrame, row: str, col: str, value: str) -> pd.DataFrame:
    res = df[df["result"].isin(RESOLVED)]
    if res.empty:
        return pd.DataFrame()
    agg = {"n": ("win", "size"), "win_rate": ("win", "mean"), "blow_rate": ("blown", "mean"), "mean_pnl_pct": ("pnl_pct", "mean")}[value]
    t = res.groupby([row, col]).agg(v=agg).reset_index().pivot(index=row, columns=col, values="v")
    if row in ("weekday", "wat_weekday"):
        t = t.reindex([d for d in WEEKDAYS if d in t.index])
    return t


def md_table(df: pd.DataFrame, floatfmt: int = 3, max_rows: int = 60) -> str:
    if df is None or df.empty:
        return "_no data_\n"
    d = df.head(max_rows).copy()
    def fmt(v):
        if isinstance(v, float):
            return "" if math.isnan(v) else f"{v:.{floatfmt}f}"
        return str(v)
    cols = [str(c) for c in d.columns]
    if d.index.name or not isinstance(d.index, pd.RangeIndex):
        cols = [str(d.index.name or "")] + cols
        rows = [[fmt(i)] + [fmt(v) for v in r] for i, r in zip(d.index, d.itertuples(index=False))]
    else:
        rows = [[fmt(v) for v in r] for r in d.itertuples(index=False)]
    lines = ["| " + " | ".join(cols) + " |", "|" + "---|" * len(cols)]
    lines += ["| " + " | ".join(r) + " |" for r in rows]
    return "\n".join(lines) + "\n"


# ----------------------------------------------------------------------------- rules
def evaluate(cond_list: list[Condition], train: pd.DataFrame, test: pd.DataFrame, fb_train: float, fb_test: float) -> dict:
    mt = pd.Series(True, index=train.index)
    me = pd.Series(True, index=test.index)
    for c in cond_list:
        mt &= c.mask(train)
        me &= c.mask(test)
    return {"train": group_stats(train[mt], fb_train), "test": group_stats(test[me], fb_test)}


def classify_rule(ev: dict, min_n: int, overall_be: float) -> str | None:
    tr, te = ev["train"], ev["test"]
    be = tr["break_even_wr"] if not math.isnan(tr["break_even_wr"]) else overall_be
    if tr["n"] < min_n or math.isnan(be):
        return None
    if tr["wr_hi95"] < be and te["n"] >= min_n / 2 and te["mean_pnl_pct"] < 0:
        return "BLOCK"
    if tr["wr_lo95"] > be and te["n"] >= min_n / 2 and te["mean_pnl_pct"] > 0:
        return "KEEP"
    return None


def resequence(test: pd.DataFrame, block_masks: list[pd.Series], start: float = 1000.0) -> dict:
    """Approximation: replays the LIVE signal list in time order with IND
    outcomes, one basket at a time, compounding pnl_pct. Real lot caps change
    with account size, and removing a basket can free the real bot to take a
    signal that gating suppressed, which this replay cannot see."""
    def run(rows: pd.DataFrame) -> dict:
        eq, peak, dd, ruins = start, start, 0.0, 0
        for p in rows["ind_pnl_pct"].fillna(rows["pnl_pct"]).astype(float):
            eq *= 1 + p / 100.0
            dd = max(dd, (peak - max(eq, 0)) / peak * 100 if peak > 0 else 0)
            peak = max(peak, eq)
            if eq < 20:
                ruins += 1
                eq, peak = start, start
        return {"trades": len(rows), "end_equity": eq, "max_dd_pct": dd, "ruins": ruins}
    res = test[test["ind_result"].isin(RESOLVED) | test["result"].isin(RESOLVED)]
    blocked = pd.Series(False, index=res.index)
    for m in block_masks:
        blocked |= m.reindex(res.index, fill_value=False)
    before, after = run(res), run(res[~blocked])
    after["removed"] = int(blocked.sum())
    return {"before": before, "after": after}


def tree_rules(train: pd.DataFrame, test: pd.DataFrame, min_n: int) -> tuple[str, list[dict]]:
    try:
        from sklearn.tree import DecisionTreeClassifier
    except ImportError:
        return "_scikit-learn not installed; decision tree skipped_\n", []
    feats = [f for f in NUMERIC if f in train.columns and train[f].notna().mean() > 0.5]
    cats = [f for f in ("session", "weekday", "side", "stage", "setup_type", "price_vs_asia") if f in train.columns]
    def matrix(df):
        x = df[feats].astype(float).fillna(-1e9)
        for c in cats:
            for v in sorted(train[c].dropna().astype(str).unique()):
                x[f"{c}=={v}"] = (df[c].astype(str) == v).astype(float)
        return x
    tr = train[train["result"].isin(RESOLVED)]
    te = test[test["result"].isin(RESOLVED)]
    if len(tr) < 2 * min_n or tr["blown"].nunique() < 2:
        return "_not enough resolved train baskets for a tree_\n", []
    xt = matrix(tr)
    clf = DecisionTreeClassifier(max_depth=3, min_samples_leaf=min_n, random_state=0).fit(xt, tr["blown"])
    t = clf.tree_
    names = list(xt.columns)
    rules: list[dict] = []
    def walk(node, conds):
        if t.children_left[node] == -1:
            rules.append({"conditions": conds})
            return
        f, thr = names[t.feature[node]], t.threshold[node]
        walk(t.children_left[node], conds + [(f, "<=", thr)])
        walk(t.children_right[node], conds + [(f, ">", thr)])
    walk(0, [])
    xe = matrix(te) if len(te) else None
    lines = []
    for r in rules:
        def m(x):
            mask = pd.Series(True, index=x.index)
            for f, op, thr in r["conditions"]:
                mask &= (x[f] <= thr) if op == "<=" else (x[f] > thr)
            return mask
        a = tr[m(xt)]
        b = te[m(xe)] if xe is not None else te.iloc[0:0]
        words = " AND ".join(
            (f"{f.split('==')[0]} is {'not ' if op == '<=' else ''}{f.split('==')[1]}" if "==" in f else f"{f} {op} {thr:.4g}")
            for f, op, thr in r["conditions"]) or "(all)"
        r.update(words=words, train_n=len(a), train_blow=float(a["blown"].mean()) if len(a) else float("nan"),
                 test_n=len(b), test_blow=float(b["blown"].mean()) if len(b) else float("nan"))
        lines.append(f"- IF {words} -> blow rate train {r['train_blow']:.1%} (n={r['train_n']}), "
                     f"test {r['test_blow']:.1%} (n={r['test_n']})")
    return "\n".join(lines) + "\n", rules


def target_whatifs(paths: pd.DataFrame, live: pd.DataFrame) -> pd.DataFrame:
    if paths.empty:
        return pd.DataFrame()
    p = paths.merge(live[["uid", "side", "session"]], on=["uid", "side"], how="inner")
    rows = []
    for scope, g in [("ALL", p)] + [(s, g) for s, g in p.groupby("session")]:
        for t in (2, 3, 4, 5, 6):
            for a in (2, 3, 5, 8, 10, 15, 20, 30):
                fav, adv = g[f"t_fav_{t}"], g[f"t_adv_{a}"]
                ok = fav.notna() & (adv.isna() | (fav < adv))
                rows.append({"scope": scope, "target": t, "before_adverse": a, "n": len(g), "share": float(ok.mean()) if len(g) else float("nan")})
    return pd.DataFrame(rows)


# ----------------------------------------------------------------------------- report
def analyze(dirs: list[str], server_tz: str, train_until: str, min_n: int, news: str | None, out_dir: str,
            leverage: int | None = None) -> dict:
    os.makedirs(out_dir, exist_ok=True)
    data = load_runs(dirs)
    if data.signals.empty or data.outcomes.empty:
        raise SystemExit("No signals/outcomes found in the given run folders")
    live, lev = build_live(data, leverage, server_tz, news)
    live = numeric_frame(live)
    cutoff = pd.Timestamp(train_until, tz="UTC") + pd.Timedelta(days=1)
    train, test = live[live["time_utc"] < cutoff], live[live["time_utc"] >= cutoff]
    overall = group_stats(live)
    be_all = overall["break_even_wr"]
    be_train = group_stats(train)["break_even_wr"] if len(train) else be_all
    be_test = group_stats(test)["break_even_wr"] if len(test) else be_all
    tables: dict[str, pd.DataFrame] = {}
    save = lambda name, df: (tables.__setitem__(name, df), df.to_csv(os.path.join(out_dir, name + ".csv"), index=not isinstance(df.index, pd.RangeIndex)))

    # Headline per book and leverage (never mixed).
    o = data.outcomes.copy()
    sig_live = data.signals[["uid", "live"]]
    o = o.merge(sig_live, on="uid", how="left")
    o["book_view"] = np.where((o["book"] == "LIVE") & (o["live"] == 0), "LIVE_research_extra", o["book"])
    head = []
    for (book, l), g in o[o["taken"] == 1].groupby(["book_view", "leverage"]):
        head.append({"book": book, "leverage": l, **group_stats(g)})
    save("headline_by_book", pd.DataFrame(head))
    ruins = data.events[data.events.get("type", pd.Series(dtype=str)) == "RUIN"] if not data.events.empty else pd.DataFrame()

    # Time tables (UTC and WAT).
    for tz, wd, hr in (("utc", "weekday", "utc_hour"), ("wat", "wat_weekday", "wat_hour")):
        for v in ("n", "win_rate", "blow_rate", "mean_pnl_pct"):
            save(f"heatmap_{tz}_{v}", heatmap(live, wd, hr, v))
    save("session_x_weekday", stats_table(live, ["session", "weekday"], be_all))
    save("by_session", stats_table(live, ["session"], be_all))
    save("by_month", stats_table(live, ["month"], be_all))
    save("by_week_of_month", stats_table(live, ["week_of_month"], be_all))
    save("by_days_to_month_end", stats_table(live, ["days_to_month_end_true"], be_all))
    for col, name in (("mins_since_london_open", "london"), ("mins_since_ny_open", "ny")):
        x = live[(live[col] >= 0) & (live[col] < 120)].copy()
        x["bucket_15m"] = (x[col] // 15 * 15).astype(int)
        save(f"since_{name}_open_15m", stats_table(x, ["bucket_15m"], be_all))

    # Single conditions over all data, plus train/test validation.
    conds = single_conditions(train if len(train) else live)
    singles = []
    for c in conds:
        st = group_stats(live[c.mask(live)], be_all)
        if st["n"] == 0:
            continue
        ev = evaluate([c], train, test, be_train, be_test)
        singles.append({"condition": c.words(), "field": c.field, **st,
                        "train_n": ev["train"]["n"], "train_wr": ev["train"]["win_rate"], "train_wr_hi95": ev["train"]["wr_hi95"],
                        "train_wr_lo95": ev["train"]["wr_lo95"], "train_be": ev["train"]["break_even_wr"],
                        "test_n": ev["test"]["n"], "test_wr": ev["test"]["win_rate"], "test_mean_pnl_pct": ev["test"]["mean_pnl_pct"],
                        "verdict": classify_rule(ev, min_n, be_train) or "", "_cond": c})
    sdf = pd.DataFrame(singles)
    if not sdf.empty:
        save("conditions_single", sdf.drop(columns=["_cond"]).sort_values(["field", "condition"]))

    # Combinations among the 15 strongest single factors (by |edge| with n >= min_n).
    combos = []
    strong = []
    if not sdf.empty:
        cand = sdf[(sdf["n"] >= min_n) & sdf["edge"].notna()].copy()
        cand["strength"] = cand["edge"].abs() * np.sqrt(cand["n"])
        strong = list(cand.sort_values("strength", ascending=False).head(15)["_cond"])
        for a, b in itertools.combinations(strong, 2):
            if a.field == b.field:
                continue
            m = a.mask(live) & b.mask(live)
            st = group_stats(live[m], be_all)
            if st["n"] < min_n or (live[a.mask(live)]["result"].isin(RESOLVED).sum() < min_n) or (live[b.mask(live)]["result"].isin(RESOLVED).sum() < min_n):
                continue
            ev = evaluate([a, b], train, test, be_train, be_test)
            combos.append({"condition": a.words() + " AND " + b.words(), **st, "train_n": ev["train"]["n"],
                           "train_wr_hi95": ev["train"]["wr_hi95"], "test_n": ev["test"]["n"],
                           "test_mean_pnl_pct": ev["test"]["mean_pnl_pct"], "verdict": classify_rule(ev, min_n, be_train) or "",
                           "_conds": [a, b]})
    cdf = pd.DataFrame(combos)
    if not cdf.empty:
        save("conditions_pairs", cdf.drop(columns=["_conds"]).sort_values("edge"))

    tree_md, tree = tree_rules(train, test, min_n)

    # Blowup anatomy.
    res = live[live["result"].isin(RESOLVED)]
    anat_fields = [f for f in NUMERIC + ["t_adv_2_s", "t_adv_5_s", "peak_profit_usd", "gave_back_from_peak_usd", "so_spread",
                                          "so_ticks_last_1m", "so_move_last_60s", "max_spread_during", "held_through_rollover",
                                          "held_through_weekend", "fills", "lots_peak", "seconds_to_result"] if f in res.columns]
    anat = pd.DataFrame({"blown_median": res[res["blown"]][anat_fields].apply(pd.to_numeric, errors="coerce").median(),
                         "won_median": res[res["win"]][anat_fields].apply(pd.to_numeric, errors="coerce").median()})
    save("blowup_anatomy", anat)

    # Rules.
    rules = []
    for item in singles:
        if item["verdict"]:
            rules.append((item["verdict"], [item["_cond"]]))
    for item in combos:
        if item["verdict"]:
            rules.append((item["verdict"], item["_conds"]))
    rule_json, block_masks = [], []
    for verdict, cl in rules:
        ev = evaluate(cl, train, test, be_train, be_test)
        cond = {}
        for c in cl:
            cond.update(c.json())
        rule_json.append({"type": verdict, "conditions": cond, "description": " AND ".join(c.words() for c in cl),
                          "train": ev["train"], "test": ev["test"]})
        if verdict == "BLOCK":
            m = pd.Series(True, index=test.index)
            for c in cl:
                m &= c.mask(test)
            block_masks.append(m)
    with open(os.path.join(out_dir, "block_rules.json"), "w") as fh:
        json.dump({"note": "Input for a later decision; the analyzer never changes the EA. " + MULTIPLE_TESTING_WARNING,
                   "train_until": train_until, "min_n": min_n, "leverage": lev, "rules": rule_json}, fh, indent=2, default=float)
    reseq = resequence(test, block_masks) if len(test) else {}

    targets = target_whatifs(data.paths, live)
    if not targets.empty:
        save("target_whatifs", targets)

    # Other views, never mixed into LIVE.
    other = []
    for (book, l), g in o[(o["taken"] == 1) & ~((o["book_view"] == "LIVE") & (o["leverage"] == lev))].groupby(["book_view", "leverage"]):
        other.append({"book": book, "leverage": l, **group_stats(g)})
    save("other_books", pd.DataFrame(other))

    # report.md
    validated = [r for r in rule_json]
    worst = sorted([r for r in validated if r["type"] == "BLOCK"], key=lambda r: r["test"]["mean_pnl_pct"])[:10]
    best = sorted([r for r in validated if r["type"] == "KEEP"], key=lambda r: -r["test"]["mean_pnl_pct"])[:10]
    L = []
    L.append(f"# Apex V4 Shadow report\n\nRuns: {', '.join(r.get('runTag', '?') for r in data.runs)} | primary leverage 1:{lev} | "
             f"server tz {server_tz} | train until {train_until} | min n {min_n}\n")
    L.append(f"> {MULTIPLE_TESTING_WARNING}\n")
    L.append("## When the bot is bad (held up in the test months)\n")
    L += [f"{i+1}. **{r['description']}**: train win {r['train']['win_rate']:.0%} (n={r['train']['n']}, upper 95% {r['train']['wr_hi95']:.0%} "
          f"< break-even {r['train']['break_even_wr']:.0%}); test mean {r['test']['mean_pnl_pct']:.1f}% per basket (n={r['test']['n']})"
          for i, r in enumerate(worst)] or ["_No condition passed both the train and test checks._"]
    L.append("\n## When the bot is good (held up in the test months)\n")
    L += [f"{i+1}. **{r['description']}**: train win {r['train']['win_rate']:.0%} (n={r['train']['n']}, lower 95% {r['train']['wr_lo95']:.0%}); "
          f"test mean +{r['test']['mean_pnl_pct']:.1f}% per basket (n={r['test']['n']})" for i, r in enumerate(best)] or ["_No condition passed both checks._"]
    L.append("\n## Headline per book (LIVE is the real trade list; others are what-ifs)\n")
    L.append(md_table(tables["headline_by_book"]))
    L.append(f"LIVE ruins (refills after equity fell under $20): {len(ruins[ruins['leverage'] == lev]) if not ruins.empty else 0}\n")
    L.append("\n## Overall LIVE\n")
    L.append(md_table(pd.DataFrame([overall])))
    for tz in ("utc", "wat"):
        for v in ("n", "win_rate", "blow_rate", "mean_pnl_pct"):
            L.append(f"\n### Weekday x hour ({tz.upper()}): {v}\n")
            L.append(md_table(tables[f"heatmap_{tz}_{v}"], 2))
    for name in ("by_session", "session_x_weekday", "by_month", "by_week_of_month", "by_days_to_month_end",
                 "since_london_open_15m", "since_ny_open_15m"):
        L.append(f"\n### {name.replace('_', ' ')}\n")
        L.append(md_table(tables.get(name)))
    L.append("\n## Conditions (single), worst edge first\n")
    if not sdf.empty:
        L.append(md_table(sdf[sdf["n"] >= min_n].drop(columns=["_cond"]).sort_values("edge")[
            ["condition", "n", "win_rate", "wr_lo95", "wr_hi95", "blow_rate", "mean_pnl_pct", "break_even_wr", "edge", "mirror_win_rate", "verdict"]], 3, 80))
    L.append("\n## Two-condition combinations\n")
    L.append(md_table(cdf.drop(columns=["_conds"]) if not cdf.empty else cdf, 3, 60))
    L.append("\n## Decision tree for blowups (depth <= 3, trained on train months)\n")
    L.append(tree_md)
    L.append("\n## Anatomy of a blowup (medians)\n")
    L.append(md_table(anat))
    L.append("\n## Block rules and re-sequenced test period (approximation)\n")
    L.append("Approximation: IND outcomes compounded one basket at a time in time order; real lot caps change with account size, "
             "and a removed basket could free the real bot for a signal that gating suppressed.\n")
    if reseq:
        L.append(md_table(pd.DataFrame([{"scenario": k, **v} for k, v in reseq.items()])))
    L.append(md_table(pd.DataFrame([{"type": r["type"], "rule": r["description"], "train_n": r["train"]["n"], "test_n": r["test"]["n"],
                                     "test_mean_pnl_pct": r["test"]["mean_pnl_pct"]} for r in rule_json])))
    L.append("\n## Target what-ifs (share of LIVE signals touching +T before -A)\n")
    if not targets.empty:
        L.append(md_table(targets[targets["scope"] == "ALL"].pivot(index="target", columns="before_adverse", values="share"), 3))
    L.append("\n## Other books (never mixed into LIVE)\n")
    L.append(md_table(tables["other_books"]))
    with open(os.path.join(out_dir, "report.md"), "w") as fh:
        fh.write("\n".join(L))
    return {"live": live, "train": train, "test": test, "rules": rule_json, "resequence": reseq, "overall": overall, "leverage": lev}


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("runs", nargs="+")
    ap.add_argument("--server-tz", default="UTC", help="IANA zone of the broker server clock, e.g. UTC or Europe/Athens")
    ap.add_argument("--train-until", required=True, help="last day (UTC) of the train period, YYYY-MM-DD")
    ap.add_argument("--min-n", type=int, default=30)
    ap.add_argument("--news")
    ap.add_argument("--leverage", type=int, help="primary leverage (default: the LIVE book's)")
    ap.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    r = analyze(a.runs, a.server_tz, a.train_until, a.min_n, a.news, a.out, a.leverage)
    print(f"Report: {os.path.join(a.out, 'report.md')} | LIVE baskets {len(r['live'])} | rules {len(r['rules'])}")


if __name__ == "__main__":
    main()
