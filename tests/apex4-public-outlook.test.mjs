import test from 'node:test';
import assert from 'node:assert/strict';
import {createPublicOutlookReader,normalizePublicOutlook,PUBLIC_OUTLOOK_HOURS} from '../intelligence/apex-public-outlook.mjs';
import {canonicalStrongBasket,nativeStrategyWire} from '../intelligence/apex4-native-basket-contract.mjs';
test('public source exact side and id flow into existing terminal wire at any hour',()=>{
 const now=Date.parse('2026-11-30T05:00:10Z');
 const s={id:'XC-123',grade:'STRONG',status:'ACTIONABLE',side:'SELL',entry:3673.812,publishedAt:now-1000,expiresAt:now+59000};
 const body={ok:true,source:'XAUCLOUD_PUBLIC_OUTLOOK',status:'STRONG',signal:s};
 const got=normalizePublicOutlook(body,now);
 const plan=canonicalStrongBasket(got.signal,PUBLIC_OUTLOOK_HOURS,now);
 assert.equal(plan.side,'SELL');assert.equal(plan.anchor,3673.812);assert.equal(plan.target,3668.812);
 assert.match(nativeStrategyWire({armed:true,strategy:'OUTLOOK',plan,signal:got.signal,now}),/^NATIVE\|XC-123\|SELL\|/);
 assert.equal(nativeStrategyWire({armed:false,strategy:'OUTLOOK',plan,signal:got.signal}),'NONE|NOT_ARMED|OUTLOOK');
 assert.equal(nativeStrategyWire({armed:true,strategy:'PULLBACK',plan,signal:got.signal}),'NONE|ARMED_NO_PLAN|PULLBACK');
 assert.equal(normalizePublicOutlook({...body,status:'OUTLOOK_STANDARD'},now).signal,null);
 assert.equal(normalizePublicOutlook({...body,signal:{...s,grade:'STANDARD'}},now).signal,null);
 assert.equal(normalizePublicOutlook(body,s.expiresAt).signal,null);
});
test('coalesces requests and never falls back to stale STRONG on failure',async()=>{
 let now=10000,calls=0,fail=false;
 const body={ok:true,source:'XAUCLOUD_PUBLIC_OUTLOOK',status:'STRONG',signal:{id:'XC-1',grade:'STRONG',status:'ACTIONABLE',side:'BUY',entry:3673,publishedAt:now,expiresAt:now+60000}};
 const read=createPublicOutlookReader(async()=>{calls++;if(fail)throw Error('offline');return body;},{clock:()=>now});
 const results=await Promise.all([read(),read(),read()]);assert.equal(calls,1);assert.equal(results[0].signal.side,'BUY');
 now+=301;fail=true;assert.equal((await read()).signal,null);assert.equal(calls,2);
});
test('a caller deadline preserves a shared fetch for another caller',async()=>{
 const now=10_000;
 const controller=new AbortController();
 let calls=0,resolveSource;
 const read=createPublicOutlookReader(()=>{
  calls++;
  return new Promise(resolve=>{resolveSource=resolve;});
 },{clock:()=>now});
 const short=read({signal:controller.signal});
 const long=read();
 controller.abort();
 assert.deepEqual(await short,{status:'CANONICAL_OUTLOOK_UNAVAILABLE',signal:null});
 resolveSource({ok:true,source:'XAUCLOUD_PUBLIC_OUTLOOK',status:'STRONG',signal:{id:'XC-2',grade:'STRONG',status:'ACTIONABLE',side:'BUY',entry:3673,publishedAt:now,expiresAt:now+60000}});
 assert.equal((await long).signal.id,'XC-2');
 assert.equal(calls,1);
});
test('an expired signal is rejected even while its response remains cached',async()=>{
 let now=10_000,calls=0;
 const read=createPublicOutlookReader(async()=>{
  calls++;
  return {ok:true,source:'XAUCLOUD_PUBLIC_OUTLOOK',status:'STRONG',signal:{id:'XC-3',grade:'STRONG',status:'ACTIONABLE',side:'BUY',entry:3673,publishedAt:now-100,expiresAt:now+100}};
 },{clock:()=>now});
 assert.equal((await read()).signal.id,'XC-3');
 now+=100;
 assert.deepEqual(await read(),{status:'OUTLOOK_EXPIRED',signal:null});
 assert.equal(calls,1);
});
