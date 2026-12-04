# Apex V4 Shadow Mode

## What it is, and what it is not

Apex V4 Shadow (`Apex-V4-Shadow.ex5`) is a **Strategy-Tester-only** build of
Apex V4 4.115. It runs the exact production signal logic (the detector, the M10
evidence, the pullback scorer, the 100 ms fill-to-margin add rule and the fixed
$5 target), but **it never sends an order**. Every basket the real bot would open
is simulated on virtual accounts, and everything is logged to CSV files.

* It refuses to start outside the Strategy Tester (`MQL_TESTER`).
* `ea/Apex-V4-Shadow.mqh` and `ea/Apex-V4-Shadow-Core.mqh` contain no order,
  position or network calls (enforced by `tests/apex-v4-shadow-build.test.mjs`).
* It is generated from the production files, never forked. See
  [How it is built](#how-it-is-built).

Why it exists: a normal backtest stops measuring at the first blowup (under $20
the clip is 0 and every later start is rejected). In shadow mode the LIVE book
is refilled to the start balance after a ruin and keeps trading. Every ruin is
logged, so the full test period is measured.

## How it is built

```
bash scripts/build-apex-v4-shadow-mac.sh            # build + compile -> ~/Downloads
bash scripts/build-apex-v4-shadow-mac.sh --install  # also copy into MT5 MQL5/Experts
bash scripts/build-apex-v4-shadow-mac.sh --outlook-replay   # adds #property tester_file "Apex4StrongOutlook.csv"
```

1. The pinned XauCloud sources (XauAI-Sniper `fc91b97e`, `backend/ea_code`) are
   fetched (`XAUCLOUD_REPO` overrides the source repository).
2. `generateApexV4` regenerates production 4.115. Every file's SHA-256 must equal
   `productionSources` in `ea/releases/v4.115/Apex-V4.release.json`, or the build stops.
3. `applyShadowHooks` (in `scripts/build-apex-v4-shadow.mjs`) applies 12 exact-count
   substitutions (E1-E6 in the engine, M1-M6 in the main file; M4 exactly 4 times).
   A missing or miscounted anchor fails the build, naming the anchor.
4. Output: `Apex-V4-Shadow.mq5`, `Apex-V4-Shadow-Engine.mqh`, `Apex-V4-Evidence.mqh`
   (unchanged), `Apex-V4-Shadow.mqh`, `Apex-V4-Shadow-Core.mqh`,
   `Apex-V4-Shadow-Receipt.mqh` (generated `#define` hashes), `lease/`, and
   `Apex-V4-Shadow.source.json` (verified production hashes, shadow hashes, hooks).
5. `scripts/compile-apex4-mac.sh` compiles it with MetaEditor under Wine. The build
   only succeeds on `0 errors, 0 warnings`.

The hooks:

| Hook | Where | What it does |
|---|---|---|
| E1 | `ApexScorePullback` | captures the native setup classification for that side |
| E2 | `ApexScorePullback` | captures the 13 score components and the M1/M5/M15/H1 frames |
| E3 | `ApexBasketConsiderNative` | logs the assessment (candidates.csv, max one row per M1 bar) |
| E4 | `ApexBasketConsiderNative` | `ApexBasketStart` becomes `ApexShadowOnSignal` (records the signal, starts all books, returns true so production marks the episode as used) |
| E5 | `ApexBasketReplayTick` | same for replayed Outlook signals |
| E6 | `ApexBasketConsiderNative` | no scoring while the LIVE virtual basket is open |
| M1 | includes | shadow engine + shadow simulator |
| M2 | `OnInit` | `ApexShadowInit()` first (tester only, input checks) |
| M3 | `OnTick` | `ApexShadowTick()` first: manages every virtual basket on this tick |
| M4 (x4) | `OnTick` x3, `OnTimer` | the core pauses while the LIVE virtual basket is open, exactly as production pauses while its real basket is open |
| M5 | `OnDeinit` | `ApexShadowFinalize()`: OPEN_AT_END rows, paths, run.json |
| M6 | `#property description` | marks the build as tester-only |

## Strategy Tester settings

* Expert: `Apex-V4-Shadow`
* Symbol: `XAUUSD` or `XAUUSDm` (USD profit currency; Forex or CFD-Leverage margin mode)
* Period: `M1`
* Modelling: **Every tick based on real ticks**
* Account: USD, hedging. Any deposit (the tester account is never traded).
* Leverage: the highest the tester allows. It does not affect the virtual
  accounts, which use `InpShadowLeverages`.
* Optimization off, visual mode off (faster).

## Inputs

| Input | Default | Meaning |
|---|---|---|
| `InpShadowRunTag` | `""` | Folder under `ApexShadow\`. Empty: `<symbol>_<first tick date>`. Use a new tag per run. |
| `InpShadowLeverages` | `"500"` | 1-6 leverages. **The first is the primary (LIVE) profile: set it to the leverage you trade.** The others get SEQ/IND/MIRROR what-ifs only. Run again with another primary to get that leverage's live-identical trade list. |
| `InpShadowStartEquity` | `1000` | Start balance of the LIVE/SEQ accounts and of every IND/MIRROR basket; also the refill after a ruin. |
| `InpShadowStopOutLevel` | `-1` | Stop-out margin level %. -1 = the tester account's (must be percent mode). |
| `InpShadowCommissionPerLotSide` | `0` | USD per lot on each fill and each close. |
| `InpShadowSwap` | `true` | Symbol swap at each server rollover (triple on the broker's triple-swap day). |
| `InpShadowMirror` | `true` | Also simulate the opposite direction from the same tick (control). |
| `InpShadowLiveGating` | `true` | **Keep true.** The LIVE basket blocks scoring exactly as production does, so the LIVE trade list equals a normal backtest's. `false` = research mode: extra signals while a basket is open are tagged `live=0` and must never be mixed with LIVE results. |
| `InpShadowLogCandidates` | `true` | candidates.csv, max one row per closed M1 bar. |
| `InpShadowLogFills` | `false` | fills.csv (every simulated add/stop-out/close). Large. |
| `InpShadowPathHorizonMinutes` | `480` | How long each signal's price path is tracked. |
| `InpShadowMaxOpenBaskets` | `400` | Cap on concurrent IND/MIRROR baskets (dropped ones are counted in events.csv). LIVE/SEQ always have a slot. |
| `InpApexOrderGapMilliseconds` | `100` | Existing production input; the virtual add pacing uses it too. |
| `InpApexReplayBrokerUtcOffsetMinutes` | `0` | Existing production input: broker server clock minus UTC. **Set it to the broker's offset** (0 for Exness, which runs on UTC; 120/180 for UTC+2/+3 servers). It drives the 21:00-24:00 UTC entry window, exactly as in production. |

Daylight saving: this offset is fixed for the whole run. For a UTC+2/+3 server,
part of the period will be off by an hour in the bot's own UTC (the same thing
production does in the tester). The signal row logs the offset; the analyzer
converts broker time to true UTC with `--server-tz` independently.

Virtual margin: per-lot margin at leverage L and price p is `k * p / L`, with
`k` calibrated from `OrderCalcMargin` on the first tick and recomputed at the
current price every tick. The broker's `SYMBOL_VOLUME_LIMIT` (if any) is honoured.
A virtual basket holds at most 10,000 positions; reaching it is logged as
`POSITION_CAP` in events.csv (only extreme compounding at very high leverage gets there).

## Where the files land

`FILE_COMMON`: in MT5 use **File -> Open Data Folder**, go up one level to
`Terminal`, then `Common\Files\ApexShadow\<run tag>\`. On the Mac:

```
~/Library/Application Support/net.metaquotes.wine.metatrader5/drive_c/users/<you>/AppData/Roaming/MetaQuotes/Terminal/Common/Files/ApexShadow/
```

| File | Content |
|---|---|
| `signals.csv` | One row per signal at the signal tick: setup, scores, 13 components, frames, M10 decision/snapshot, `live`, `seq_taken_<lev>`, and the market condition (time, today/yesterday, Asian range, trend, volatility, momentum, activity, spread, round numbers). Nothing in it is known only later. |
| `outcomes.csv` | One row per (signal, leverage, book): result, P&L, fills, lots, margin, stop-outs, how fast it turned (`t_adv_2_s`, `t_adv_5_s`), peak profit and give-back, the first stop-out's time/price/spread/activity/60 s move, rollover/weekend holds. |
| `paths.csv` | One row per (signal, side): MFE/MAE, time to every +1..+10 and -1..-30 touch, max spread, rollover/weekend. |
| `candidates.csv` | Both sides' assessment once per M1 bar (valid, score, stage, reason, components). |
| `fills.csv` | Every virtual fill (optional). |
| `events.csv` | RUIN refills, dropped baskets, position caps, swap/margin notes. |
| `run.json` | Inputs, symbol specs, tester account, first/last tick, counts per book/result, account stats, build hashes. |

Books: **LIVE** (primary leverage, compounding, one basket at a time, the real
trade list); **SEQ** (each other leverage, own compounding account, same signals
when free); **IND** (every signal on a fresh account, equal-terms comparison);
**MIRROR** (opposite direction, fresh account, control).

## Recommended runs

1. About 5 months (for example June-November 2026), default live-identical mode,
   `InpShadowLeverages = "500,1000,2000"` if you trade 1:500 (primary first).
2. Again with the primary set to each other leverage you might trade
   (for example `"2000,500,1000"`).
3. Repeat on a second, separate period to confirm.

Splitting a long period into monthly runs is fine (the analyzer combines run
folders), but each run starts the LIVE account fresh and the core needs a short
warm-up at the start of each run.

## Fidelity check (must pass before results are used for blocking)

1. Run production `Apex-V4.ex5` (4.115) in the tester over a 2-week window:
   deposit D, tester leverage Lt, real ticks, same symbol. Keep the agent log
   (`Tester\Agent-127.0.0.1-3000\logs\<date>.log`) with its `APEX_NATIVE_PLAN`,
   `APEX_NATIVE_FILL`, `APEX_NATIVE_DEAL` and `APEX_NATIVE_BASKET_END` lines.
2. Run `Apex-V4-Shadow.ex5` over the same window: `InpShadowLiveGating=true`,
   `InpShadowLeverages="Lt"`, `InpShadowStartEquity=D`, stop-out -1 (the tester's).
3. Compare up to the first ruin:
   ```
   python3 research/shadow/fidelity.py --journal <agent log> --shadow <run dir> --deposit D
   ```
   Same basket starts (time, side, anchor, source), same result, fills within
   +/-1, end equity within 1% per basket.
4. After a ruin: start a fresh production backtest just after the first RUIN time
   in events.csv (deposit D) and compare from there:
   ```
   python3 research/shadow/fidelity.py --journal <new log> --shadow <run dir> --deposit D --from 2026-06-12T15:00 --warmup-minutes 60
   ```
   The core needs a short warm-up, so differences in the first hour are listed as
   WARMUP and not counted.

Known differences to explain if they appear:
* Production retries an episode when `ApexBasketStart` fails (e.g. not filled);
  shadow marks it used and logs `LIVE_START_REJECTED` in events.csv. With refills
  this practically never happens (the LIVE account always has at least $20).
* Margin is modelled as linear in price at the virtual leverage. A broker with
  tiered or dynamic margin will differ; the fill counts show it first.
* The tester's swap/commission must match the inputs for equity to match.
* The Strategy Tester checks stop-out once per M1 bar: every tester stop-out in
  our journals is at :00 seconds. A live server, like the shadow, stops out on
  the tick. In the tester a blown basket therefore loses more than 100% (first
  Nov 2026 check: production -$1,314 at 02:03:00, shadow -$1,004 at 02:02:02,
  same 8 fills of 1.39 lots), so end equity is not compared when both blew.
  A basket that recovers inside that minute would WIN in the tester and blow
  live; the shadow follows live.
* If production's account is stopped out to nothing the test ends without
  `APEX_NATIVE_BASKET_END`; fidelity.py then reads the tester's stop-out and
  end-of-test close lines.

## Analyzer

```
python3 -m venv .venv && .venv/bin/pip install pandas numpy scikit-learn
.venv/bin/python research/shadow/analyze.py <run dir> [<run dir> ...] \
    --server-tz UTC --train-until 2026-09-30 --min-n 30 \
    [--news news.csv] --out reports/shadow-2026
```

* `--server-tz`: IANA zone of the broker clock (`UTC` for Exness, `Europe/Athens`
  for UTC+2/+3 servers). Every time table is shown in UTC and WAT (UTC+1).
* `--train-until`: rules are found on data up to this day and checked on the rest.
* Output: `report.md` (10 worst / 10 best conditions that held up in the test
  months, headline per book, weekday x hour heatmaps, sessions, condition and
  combination tables, decision tree, blowup anatomy, block rules with a
  before/after re-sequence of the test period, target what-ifs), every table as
  CSV, and `block_rules.json`.
* LIVE results use `live=1` rows only. Research extras, other leverages and the
  mirror are separate tables.
* Testing many groups finds some bad ones by chance; that is why the train/test
  split is mandatory. `block_rules.json` is input for a separate decision; the
  analyzer never changes the EA.

Tests: `python3 -m unittest research/shadow/test_analyze.py`.

## News calendar

The MT5 calendar does not work inside the Strategy Tester, so it is exported
separately and joined by the analyzer:

1. Copy `tools/ApexExportNewsCalendar.mq5` to `MQL5/Scripts`, compile, and drag
   it onto any chart of a connected demo or live account (not the tester).
2. Set the date range and the server's DST rule (`NONE` for UTC servers such as
   Exness; `EU` for UTC+2/+3 servers).
3. It writes `Common\Files\ApexShadow\news.csv` (`time_utc,currency,importance,event,time_server`)
   and checks the conversion: every Nonfarm Payrolls release must come out at
   08:30 New York time (12:30 UTC in summer, 13:30 UTC in winter). The Experts log
   prints `NFP UTC check: N ok, 0 failed`; fix the DST rule if any fail.
4. Pass it with `--news <path>/news.csv`.
