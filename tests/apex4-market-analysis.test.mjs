import test from 'node:test';
import assert from 'node:assert/strict';
import { explainNativeMarket } from '../intelligence/apex4-market-analysis.mjs';

const now=1_700_000_000_000;
const line=(side,extra='')=>`${side} CONTINUATION MOMENTUM_RECOVERY score=7 native=4/6 depth=0.420 recovery=0.250 room=6.50 H1=1 M15=1 M5=-1 M1pressure=0.22${extra}`;
function packet(over={}){
  return {observedAt:now, buyScore:0, sellScore:0, diagnostic:'Waiting for closed market evidence', quote:{bid:3700, ask:3700.2, atMs:now-500},
    strategy:'BOTH', localOutlookEnabled:true, localPullbackEnabled:true, controlFresh:true, active:false, eaVersion:'4.110', ...over};
}

test('a startup zero is not a measured zero',()=>{
  const out=explainNativeMarket({basket:packet(), fresh:true, strategy:'BOTH', outlook:{status:'WAITING_FOR_PUBLIC_OUTLOOK', signal:null}, armed:true, now});
  assert.equal(out.buy.scoreState,'NOT_SCANNED');
  assert.equal(out.buy.score,null);
  assert.equal(out.sell.scoreState,'NOT_SCANNED');
  assert.match(out.buy.detail,/not a measured zero/);
  assert.equal(out.engine.scanning,false);
  assert.equal(out.outlook.state,'SKIPPED');
  assert.match(out.outlook.why,/not published/);
  assert.equal(out.pullback.state,'WAITING');
  assert.match(out.pullback.why,/Outlook is decided separately/);
});

test('DEVELOPING is a genuine zero and is explained',()=>{
  const out=explainNativeMarket({basket:packet({buyScore:0, sellScore:0, diagnostic:'BUY classroom: DEVELOPING | SELL classroom: '}), fresh:true, strategy:'PULLBACK', outlook:{status:'OUTLOOK_STANDARD', signal:null}, armed:true});
  assert.equal(out.buy.scoreState,'MEASURED_ZERO');
  assert.equal(out.buy.score,0);
  assert.equal(out.buy.classroom,'DEVELOPING');
  assert.match(out.buy.classroomMeaning,/not an entry/);
  assert.match(out.buy.classroomMeaning,/sweep/);
  assert.equal(out.sell.classroom,'NONE');
  assert.match(out.sell.classroomMeaning,/not DEVELOPING/);
  assert.equal(out.market.trend,null);
  assert.match(out.market.trendNote,/not in this packet/);
  assert.equal(out.engine.scanning,true);
  assert.equal(out.outlook.state,'OFF');
  assert.equal(out.pullback.state,'SKIPPED');
  assert.equal(out.checklistSent,false);
});

test('a weighted scan exposes only the measurements the terminal sent',()=>{
  const diagnostic=`BUY ${line('').replace(/^ /,'')} | SELL classroom: STRUCTURE_BROKEN`;
  const out=explainNativeMarket({basket:packet({buyScore:7, sellScore:0, diagnostic, pullbackDiagnostic:'MARKET_DATA_UNAVAILABLE'}), fresh:true, strategy:'BOTH', outlook:{status:'STRONG', signal:{side:'SELL', id:'abc', entry:3700}}, armed:true});
  assert.equal(out.buy.scoreState,'MEASURED');
  assert.equal(out.buy.classroom,'MOMENTUM_RECOVERY');
  assert.deepEqual(out.market.trend,{h1:1,m15:1,m5:-1});
  assert.equal(out.market.momentum,0.22);
  assert.match(out.buy.conditions.join('\n'),/H1 up \(agrees\)/);
  assert.match(out.buy.conditions.join('\n'),/M5 down \(does not agree\)/);
  assert.equal(out.sell.scoreState,'MEASURED_ZERO');
  assert.equal(out.sell.classroom,'STRUCTURE_BROKEN');
  assert.equal(out.pullback.state,'QUALIFIED');
  assert.match(out.pullback.why,/BUY/);
  assert.doesNotMatch(out.pullback.why,/MARKET_DATA_UNAVAILABLE/);
  assert.equal(out.pullback.executionNote,null);
  assert.equal(out.outlook.state,'ELIGIBLE');
  assert.equal(out.weights.every(w=>w.observed===false),true);
});

test('conflicting pullbacks skip both sides and a score mismatch is an error',()=>{
  const buy='CONTINUATION SWEEP_RECOVERY score=9 native=5/6 depth=0.300 recovery=0.200 room=8.00 H1=-1 M15=-1 M5=-1 M1pressure=-0.40';
  const sell='COUNTERTREND REJECTION score=8 native=5/6 depth=0.300 recovery=0.200 room=8.00 H1=-1 M15=-1 M5=-1 M1pressure=-0.40';
  const out=explainNativeMarket({basket:packet({buyScore:4, sellScore:8, diagnostic:`Conflicting pullbacks | BUY ${buy} | SELL ${sell}`}), fresh:true, strategy:'BOTH', outlook:{status:'BRIDGE_UNAVAILABLE', signal:null}, armed:true});
  assert.equal(out.conflict,true);
  assert.equal(out.pullback.state,'SKIPPED');
  assert.match(out.errors.join('\n'),/BUY score 4 does not match diagnostic score 9/);
  assert.match(out.errors.join('\n'),/bridge did not return/);
  assert.equal(out.market.trendMismatch,false);
});

test('stale telemetry hides scores and a missing packet is not zero',()=>{
  const stale=explainNativeMarket({basket:packet({buyScore:11, sellScore:2, diagnostic:'BUY classroom: LATE | SELL classroom: DEVELOPING'}), fresh:false, strategy:'BOTH', outlook:{status:'STRONG', signal:{side:'BUY', id:'x'}}, armed:true});
  assert.equal(stale.buy.scoreState,'WITHHELD');
  assert.equal(stale.buy.score,null);
  assert.equal(stale.engine.state,'STALE');
  assert.equal(stale.outlook.state,'NOT_EXECUTING');
  const absent=explainNativeMarket({fresh:false, strategy:'OUTLOOK', outlook:{status:'BRIDGE_NOT_CONFIGURED', signal:null}});
  assert.equal(absent.buy.scoreState,'NOT_SCANNED');
  assert.match(absent.errors.join('\n'),/No terminal packet/);
  assert.match(absent.errors.join('\n'),/bridge is not configured/);
  assert.equal(absent.pullback.state,'OFF');
});

test('an open outlook basket is separated from pullback scoring',()=>{
  const out=explainNativeMarket({basket:packet({active:true, entrySource:'CANONICAL_STRONG_OUTLOOK:sig-1', buyScore:6, sellScore:1, diagnostic:'BUY classroom: DEVELOPING | SELL late extended entry'}), fresh:true, strategy:'BOTH', outlook:{status:'STRONG', signal:{side:'BUY', id:'sig-1'}}, armed:true});
  assert.equal(out.engine.scanning,false);
  assert.match(out.engine.text,/does not run while a basket is open/);
  assert.equal(out.outlook.state,'IN_POSITION');
  assert.match(out.outlook.why,/sig-1/);
  assert.equal(out.pullback.state,'PAUSED');
  assert.equal(out.buy.score,6);
  assert.match(out.errors.join('\n'),/early exit/);
  assert.equal(out.sell.gate,'late extended entry');
});

test('a truncated diagnostic is reported instead of invented',()=>{
  const diagnostic=('BUY classroom: DEVELOPING | SELL '+ 'x'.repeat(180)).slice(0,200);
  const out=explainNativeMarket({basket:packet({diagnostic, buyScore:0, sellScore:0}), fresh:true, strategy:'PULLBACK', outlook:{status:'NO_VALID_OUTLOOK', signal:null}, armed:true});
  assert.equal(out.diagnosticTruncated,true);
  assert.match(out.errors.join('\n'),/200 characters/);
  assert.equal(out.sell.scoreState,'MEASURED_ZERO');
  assert.match(out.sell.unreadable,/x{10}/);
});

test('2026-12-17: every XauCloud Outlook status has a plain label in the app', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const status of ['STANDARD', 'WEAK', 'WAITING_FOR_XAUCLOUD_ORDER_CHECK', 'OUTLOOK_TARGET_ALREADY_TOUCHED', 'OUTLOOK_STOP_ALREADY_TOUCHED',
    'OUTLOOK_WINDOW_ENDED', 'OUTLOOK_CLOSED', 'OUTLOOK_NO_PRICE_PATH', 'OUTLOOK_SUPERSEDED', 'OWNER_NO_ENTRY_21_00_TO_00_00_UTC'])
    assert.ok(html.includes(status + ':'), status);
});
