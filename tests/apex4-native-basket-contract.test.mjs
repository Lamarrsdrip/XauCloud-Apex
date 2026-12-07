import assert from 'node:assert/strict';
import {test} from 'node:test';
import {basketFromEntry,clipForEquity,canonicalStrongBasket,nativeOutlookHours,nativeOutlookReplayCsv,nativeBasketStatus,candidateVolumes,basketPolicy,nativeStrategy,nativeStrategyWire,nativeControlState} from '../intelligence/apex4-native-basket-contract.mjs';
test('equity tiers and fixed original anchor',()=>{
 for(const [equity,lot] of [[19.99,0],[20,.01],[49.99,.01],[50,.02],[99.99,.02],[100,.05],[200,.10],[500,.20],[1000,.50]])assert.equal(clipForEquity(equity),lot);
 const source='NATIVE_XAUCLOUD_PULLBACK';
 const buy=basketFromEntry({id:'a',side:'BUY',entry:3700,source});
 const sell=basketFromEntry({id:'b',side:'SELL',entry:3700,source});
 assert.equal(buy.target,3705);assert.equal(sell.target,3695);assert.equal(buy.stopLoss,null);assert.equal(buy.holdMinutes,null);
});
test('only canonical strong, fresh, approved WAT hours',()=>{
 const publishedAt=Date.parse('2026-11-27T08:00:00Z');
 const signal={id:'x',side:'BUY',entry:3700,grade:'STRONG',status:'ACTIONABLE',publishedAt,expiresAt:publishedAt+25000};
 const now=publishedAt+500;
 assert.equal(canonicalStrongBasket(signal,[9],now).target,3705);
 for(const grade of ['STANDARD','WEAK',undefined])assert.equal(canonicalStrongBasket({...signal,grade},[9],now),null);
 assert.equal(canonicalStrongBasket(signal,[],now),null);
 assert.equal(canonicalStrongBasket(signal,[8],now),null);
 assert.equal(canonicalStrongBasket(signal,[9],signal.expiresAt),null);
 assert.equal(canonicalStrongBasket({...signal,status:'WATCHING'},[9],now),null);
});

test('canonical replay is chronological, grade-filtered and rejects duplicate hourly identity',()=>{
 const at=Date.parse('2026-11-27T07:00:00Z');
 const s={id:'strong-1',engine:'OUTLOOK',canonical:true,side:'BUY',entry:3700,grade:'STRONG',status:'ACTIONABLE',publishedAt:at,expiresAt:at+60000};
 assert.deepEqual(nativeOutlookHours(),[8,9]);
 assert.throws(()=>nativeOutlookHours('25'),/INVALID_NATIVE_OUTLOOK_HOURS/);
 const csv=nativeOutlookReplayCsv([null,{...s,id:'weak',grade:'WEAK'},{...s,id:'private',canonical:false},s],nativeOutlookHours());
 assert.equal(csv,[at/1000,at/1000+60,s.id,'BUY',3700,'STRONG',8].join(',')+'\n');
 assert.equal(nativeOutlookReplayCsv([s],[10]),'');
 assert.throws(()=>nativeOutlookReplayCsv([s,{...s,id:'conflict'}],[8]),/DUPLICATE_CANONICAL_OUTLOOK/);
});
test('dashboard reports the actual shared basket target, not old SL or TP2',()=>{
 const b={basketActive:true,side:-1,anchor:3700,target:3695,positions:4,orders:4};
 assert.equal(nativeBasketStatus(b,1,true).target,3695);
 assert.equal(nativeBasketStatus(b,1,true).stopLoss,null);
 assert.equal(nativeBasketStatus({...b,target:3696},1,true),null);
 assert.equal(nativeBasketStatus({...b,basketActive:false},1,true),null);
 assert.equal(nativeBasketStatus({basketActive:false,side:0,anchor:0,target:0,positions:0,orders:0},1,false).active,false);
});

test('dynamic lots descend through every legal step until a broker check passes',()=>{
 assert.equal(basketPolicy.orderGapMs,100);
 assert.deepEqual(candidateVolumes(.05,.01,100,.01),[.05,.04,.03,.02,.01]);
 assert.deepEqual(candidateVolumes(.05,.02,100,.01),[.05,.04,.03,.02]);
 assert.deepEqual(candidateVolumes(.05,.01,.03,.01),[.03,.02,.01]);
 assert.deepEqual(candidateVolumes(.05,.1,100,.1),[]);
 assert.deepEqual(candidateVolumes(.05,.001,100,.001).slice(-3),[.003,.002,.001]);
 assert.equal(candidateVolumes(.05,.01,100,.01).find(v=>v<=.025),.02);
 assert.equal(candidateVolumes(.05,.01,100,.01).find(v=>v<=.009),undefined);
});
test('native dashboard reports the actual smaller accepted lot and current margin',()=>{
 const status=nativeBasketStatus({basketActive:true,side:1,anchor:3700,target:3705,positions:5,orders:5,
  preferredVolume:.05,lastFillVolume:.01,freeMargin:1.25,equity:98,orderGapMs:100},1,true);
 assert.equal(status.lastFillVolume,.01);assert.equal(status.preferredVolume,.05);
 assert.equal(status.freeMargin,1.25);assert.equal(status.orderGapMs,100);
 assert.equal(nativeBasketStatus({basketActive:true,side:1,anchor:3700,target:3705,positions:5,orders:5,
  preferredVolume:.05,lastFillVolume:.06},1,true),null);
});

test('strategy wire never provides an Outlook plan in pullback-only or paused mode',()=>{
 const at=Date.parse('2026-11-27T07:00:00Z');
 const signal={id:'a',side:'BUY',entry:3700,grade:'STRONG',status:'ACTIONABLE',publishedAt:at,expiresAt:at+25000};
 const plan=canonicalStrongBasket(signal,[8],at);
 assert.equal(nativeStrategy(undefined),'BOTH');
 assert.equal(nativeStrategy('PULLBACK'),'PULLBACK');
 assert.equal(nativeStrategy('OUTLOOK'),'OUTLOOK');
 assert.equal(nativeStrategy('bad'),'PULLBACK');
 assert.equal(nativeStrategyWire({armed:true,strategy:'PULLBACK',plan,signal}),'NONE|ARMED_NO_PLAN|PULLBACK');
 assert.equal(nativeStrategyWire({armed:false,strategy:'BOTH',plan,signal}),'NONE|NOT_ARMED|BOTH');
 assert.equal(nativeStrategyWire({armed:true,strategy:'BOTH',plan,signal,now:at}),['NATIVE','a','BUY',3700,3705,at/1000,at/1000+25,'BOTH'].join('|'));
 assert.equal(nativeStrategyWire({armed:true,strategy:'OUTLOOK',plan,signal,now:at}).split('|').at(-1),'OUTLOOK');
 assert.throws(()=>nativeStrategyWire({armed:true,strategy:'bad'}),/INVALID_NATIVE_STRATEGY/);
});

test('live STRONG wire closes at 21:00 UTC and does not deliver a restricted signal at midnight',()=>{
 const makeSignal=(iso)=>({id:'strong',side:'BUY',entry:3700,grade:'STRONG',status:'ACTIONABLE',publishedAt:Date.parse(iso),expiresAt:Date.parse(iso)+60_000});
 const wire=(iso,now)=>{const signal=makeSignal(iso);return nativeStrategyWire({armed:true,strategy:'BOTH',plan:canonicalStrongBasket(signal,[0,1,21,22],now),signal,now});};
 const start=Date.parse('2026-12-01T21:00:00Z'),end=Date.parse('2026-12-02T00:00:00Z');
 assert.match(wire('2026-12-01T20:59:59Z',start-1),/^NATIVE\|/);
 assert.equal(wire('2026-12-01T20:59:59Z',start),'NONE|ARMED_NO_PLAN|BOTH');
 assert.equal(wire('2026-12-01T23:59:59Z',end-1),'NONE|ARMED_NO_PLAN|BOTH');
 assert.equal(wire('2026-12-01T23:59:59Z',end),'NONE|ARMED_NO_PLAN|BOTH');
 assert.match(wire('2026-12-02T00:00:00Z',end),/^NATIVE\|/);
});
test('native quote and strategy acknowledgment are validated rather than inferred',()=>{
 const at=Date.now();
 const b={basketActive:false,side:0,anchor:0,target:0,positions:0,orders:0,strategy:'PULLBACK',terminalArmed:true,buyScore:7,sellScore:2,quote:{bid:3700,ask:3700.2,atMs:at}};
 const snap=nativeBasketStatus(b,at,true);
 assert.equal(snap.strategy,'PULLBACK');assert.equal(snap.buyScore,7);assert.equal(snap.terminalArmed,true);
 assert.deepEqual(snap.quote,b.quote);
 assert.equal(nativeBasketStatus({...b,strategy:'invalid'},at,true).strategy,null);
 assert.equal(nativeBasketStatus({...b,quote:{...b.quote,atMs:at-10000}},at,true).quote,null);
 assert.equal(nativeBasketStatus({...b,buyScore:100},at,true).buyScore,null);
});

test('both disabled sources cannot publish a new Outlook plan and account metrics are real fields',()=>{
 assert.equal(nativeStrategy('OFF'),'OFF');
 assert.equal(nativeStrategyWire({armed:true,strategy:'OFF',plan:{id:'x',side:'BUY'},signal:{}}),'NONE|ARMED_NO_PLAN|OFF');
 const b={basketActive:false,side:0,anchor:0,target:0,positions:0,orders:0,strategy:'OFF',balance:100,equity:99,floatingPL:-1,basketLots:0,broker:'Test broker',environment:'REAL',currency:'EUR',leverage:500};
 const s=nativeBasketStatus(b,1,true);
 assert.equal(s.balance,100);assert.equal(s.equity,99);assert.equal(s.floatingPL,-1);assert.equal(s.basketLots,0);assert.equal(s.broker,'Test broker');
 assert.equal(s.environment,'REAL');assert.equal(s.currency,'EUR');assert.equal(s.leverage,500);
});


test('dashboard controls distinguish saved intent, fresh acknowledgement and local MT5 permissions',()=>{
 const both={strategy:'BOTH',terminalArmed:true,controlFresh:true,remoteArmed:true,localExecutionAllowed:true,localPullbackEnabled:true,localOutlookEnabled:true};
 const ready=nativeControlState(both,true,'BOTH');
 assert.equal(ready.inSync,true);
 assert.equal(ready.blockedReason,null);
 assert.equal(ready.strategies.outlook.available,true);
 assert.equal(ready.strategies.pullback.available,true);
 assert.equal(nativeControlState({...both,controlFresh:false},true,'BOTH').inSync,false);
 assert.equal(nativeControlState({...both,remoteArmed:false},true,'BOTH').inSync,false);
 assert.equal(nativeControlState(both,false,'BOTH').inSync,false);
 assert.equal(nativeControlState({...both,terminalArmed:false,remoteArmed:false},false,'BOTH').inSync,true);
 assert.equal(nativeControlState(both,true,'OUTLOOK').inSync,false);
 const denied=nativeControlState({...both,localExecutionAllowed:false,terminalArmed:false},true,'BOTH');
 assert.equal(denied.inSync,true);
 assert.equal(denied.blockedReason,'MT5_EXECUTION_DISABLED');
 assert.equal(denied.strategies.outlook.available,false);
 assert.equal(denied.strategies.pullback.available,false);
 const outlookOff=nativeControlState({...both,localOutlookEnabled:false},true,'BOTH');
 assert.equal(outlookOff.blockedReason,null);
 assert.equal(outlookOff.strategies.outlook.reason,'MT5_STRATEGY_DISABLED');
 assert.equal(outlookOff.strategies.pullback.available,true);
 assert.equal(nativeControlState({...both,strategy:'PULLBACK',localOutlookEnabled:false},true,'PULLBACK').inSync,true);
 assert.equal(nativeControlState(null,true,'BOTH').inSync,null);
 assert.equal(nativeControlState({strategy:'OFF',terminalArmed:true},true,'OFF').inSync,true); // legacy terminal compatibility
 const legacy=nativeControlState({strategy:'BOTH',terminalArmed:true},true,'BOTH');
 assert.equal(legacy.strategies.outlook.available,false);
 assert.equal(legacy.permissionMessage,null);
 const stopLoss=nativeControlState({...both,stopLossControl:true,stopLossMode:'SL50'},true,'BOTH',{stopLoss:'SL100'});
 assert.equal(stopLoss.inSync,false);
 assert.equal(stopLoss.strategies.pullback.reason,'STOP_LOSS_NOT_APPLIED');
 const superseded=nativeControlState(both,true,'BOTH',{authorizationCurrent:false});
 assert.equal(superseded.inSync,false);
 assert.equal(superseded.strategies.outlook.reason,'AUTHORIZATION_STALE');
});
