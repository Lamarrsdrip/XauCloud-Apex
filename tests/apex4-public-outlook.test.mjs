import test from 'node:test';
import assert from 'node:assert/strict';
import {createPublicOutlookReader,normalizePublicOutlook,PUBLIC_OUTLOOK_HOURS} from '../intelligence/apex-public-outlook.mjs';
import {canonicalStrongBasket,nativeStrategyWire} from '../intelligence/apex4-native-basket-contract.mjs';
test('public source exact side and id flow into existing terminal wire at any hour',()=>{
 const now=Date.parse('2026-11-30T05:00:10Z');
 const s={id:'XC-123',grade:'STRONG',status:'ACTIONABLE',side:'SELL',entry:3673.812,publishedAt:now-1000,expiresAt:now+59000,m10:'PASSED'};
 const body={ok:true,source:'XAUCLOUD_PUBLIC_OUTLOOK',status:'STRONG',signal:s};
 const got=normalizePublicOutlook(body,now);
 const plan=canonicalStrongBasket(got.signal,PUBLIC_OUTLOOK_HOURS,now);
 assert.equal(plan.side,'SELL');assert.equal(plan.anchor,3673.812);assert.equal(plan.target,3668.812);
 assert.match(nativeStrategyWire({armed:true,strategy:'OUTLOOK',plan,signal:got.signal,now}),/^NATIVE\|XC-123\|SELL\|/);
 assert.equal(nativeStrategyWire({armed:false,strategy:'OUTLOOK',plan,signal:got.signal}),'NONE|NOT_ARMED|OUTLOOK');
 assert.equal(nativeStrategyWire({armed:true,strategy:'PULLBACK',plan,signal:got.signal}),'NONE|ARMED_NO_PLAN|PULLBACK');
 assert.equal(normalizePublicOutlook({...body,status:'OUTLOOK_STANDARD'},now).signal,null);
 assert.equal(normalizePublicOutlook({...body,signal:{...s,grade:'STANDARD'}},now).signal,null); // status and grade must agree
 // 2026-12-17: STANDARD and WEAK Outlooks flow into the same terminal wire.
 for(const grade of ['STANDARD','WEAK']){
  const graded=normalizePublicOutlook({...body,status:grade,signal:{...s,grade}},now);
  assert.equal(graded.status,grade);assert.equal(graded.signal.grade,grade);
  assert.match(nativeStrategyWire({armed:true,strategy:'OUTLOOK',plan:canonicalStrongBasket(graded.signal,PUBLIC_OUTLOOK_HOURS,now),signal:graded.signal,now}),/^NATIVE\|XC-123\|SELL\|/);
 }
 assert.equal(normalizePublicOutlook(body,s.expiresAt).signal,null);
 // 2026-12-17: no entry unless XauCloud marks the four M10 rules as passed.
 for(const m10 of [undefined,'','BLOCKED','passed']){
  const out=normalizePublicOutlook({...body,signal:{...s,m10}},now);
  assert.equal(out.signal,null);assert.equal(out.status,'M10_RULES_NOT_CHECKED');
 }
 for(const status of ['M10_RULE_BLOCKED','M10_RULES_NOT_CHECKED'])assert.equal(normalizePublicOutlook({...body,status,signal:null},now).signal,null);
});
test('coalesces requests and never falls back to stale STRONG on failure',async()=>{
 let now=10000,calls=0,fail=false;
 const body={ok:true,source:'XAUCLOUD_PUBLIC_OUTLOOK',status:'STRONG',signal:{id:'XC-1',grade:'STRONG',status:'ACTIONABLE',side:'BUY',entry:3673,publishedAt:now,expiresAt:now+60000,m10:'PASSED'}};
 const read=createPublicOutlookReader(async()=>{calls++;if(fail)throw Error('offline');return body;},{clock:()=>now});
 const results=await Promise.all([read(),read(),read()]);assert.equal(calls,1);assert.equal(results[0].signal.side,'BUY');
 now+=301;fail=true;assert.equal((await read()).signal,null);assert.equal(calls,2);
});
test('2026-12-17: no Apex-only 60 s cutoff; XauCloud expiry decides',()=>{
 const published=Date.parse('2026-12-17T14:00:04Z');
 const s={id:'OUTLOOK-XAUUSD-20261217-1400-SELL-c0c06d',grade:'STANDARD',status:'ACTIONABLE',side:'SELL',entry:3675.743,publishedAt:published,expiresAt:published+60*60000,m10:'PASSED'};
 const body={ok:true,source:'XAUCLOUD_PUBLIC_OUTLOOK',status:'STANDARD',signal:s};
 // A pass at +26.9 s and at +3 min still enters.
 for(const late of [26_929,180_000]){
  const now=published+late,got=normalizePublicOutlook(body,now);
  assert.equal(got.status,'STANDARD');assert.equal(got.signal.id,s.id);
  assert.match(nativeStrategyWire({armed:true,strategy:'OUTLOOK',plan:canonicalStrongBasket(got.signal,PUBLIC_OUTLOOK_HOURS,now),signal:got.signal,now}),/^NATIVE\|OUTLOOK-XAUUSD-20261217-1400-SELL-c0c06d\|SELL\|3675\.743\|3670\.743\|/);
 }
 // XauCloud cuts expiresAt when the target is touched: Apex stops right there.
 const touched=published+291_000;
 assert.equal(normalizePublicOutlook({...body,signal:{...s,expiresAt:touched}},touched).status,'OUTLOOK_EXPIRED');
 assert.equal(normalizePublicOutlook({...body,signal:{...s,expiresAt:published}},published).status,'OUTLOOK_EXPIRED');
 assert.equal(normalizePublicOutlook({...body,signal:{...s,publishedAt:published+5000}},published).status,'OUTLOOK_EXPIRED');
});
