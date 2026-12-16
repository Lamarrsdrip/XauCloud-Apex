import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNativeDealReceipts, nativeDealLicenseDigest } from '../intelligence/apex-native-deal-receipts.mjs';

const now = Date.UTC(2026, 11, 16, 5);
const a = {license:'PRIVATE-LICENSE', account:'4294967294', brokerServer:'Gold-Broker 01', symbol:'XAUUSDm', magic:'90260890'};
const row = (extra = {}) => ({
  dealId:'9007199254740993', positionId:'9007199254741017', entry:'OPEN', side:'BUY',
  symbol:'XAUUSDm', magic:'90260890', occurredAtMs:now-1000,
  price:4400.25, volume:.23, profit:0, commission:-.10, swap:0, fee:0, ...extra,
});
const durableAccept = async receipt => ({ accepted:true,eventId:receipt.eventId });

async function setup(t) {
  const dataDir = await fs.mkdtemp(join(tmpdir(),'apex-native-receipts-'));
  t.after(() => fs.rm(dataDir,{recursive:true,force:true}));
  const create = () => createNativeDealReceipts({dataDir,clock:()=>now});
  return {create,dataDir};
}

test('persists actual broker deal IDs and signed quantities, survives restart without resending a committed duplicate',async t=>{
  const {create,dataDir} = await setup(t), first = create();
  const ack = await first.record(a,[row()]);
  assert.equal(ack.status,'PERSISTED');
  assert.equal(ack.receipts[0].dealId,'9007199254740993');
  assert.match(ack.receipts[0].eventId,/^[a-f0-9]{64}$/);
  const reopened = create();
  const sent = [];
  assert.equal((await reopened.drain(a,async (receipt,{idempotencyKey})=>{
    assert.equal(receipt.eventId,idempotencyKey);
    assert.equal(receipt.commission,-.1);
    assert.equal(receipt.side,'BUY');
    assert.equal(receipt.occurredAtMs,now-1000);
    sent.push(receipt);
    return durableAccept(receipt);
  })).delivered,1);
  assert.deepEqual(await create().record(a,[row()]),ack);
  assert.equal((await create().drain(a,async ()=>assert.fail('no duplicate publish'))).delivered,0);
  const root = join(dataDir,'apex-native-deals');
  const entries = await fs.readdir(root);
  assert.equal(entries.length,1);
  const files = await fs.readdir(join(root,entries[0]));
  assert.ok(files.some(x=>x.endsWith('.delivered.json')));
  const persisted = await fs.readFile(join(root,entries[0],files.find(x=>x.endsWith('.delivered.json'))),'utf8');
  assert.ok(!persisted.includes(a.license));
});

test('no local acknowledgement for malformed input or a different symbol, magic, or numeric MT5 identity',async t=>{
  const {create}=await setup(t), store=create();
  await assert.rejects(store.record(a,[row(),row({price:0})]),/INVALID_DEAL_PRICE/);
  for (const data of [row({dealId:9007199254740992}),row({magic:'0'}),row({symbol:'XAUUSDe'}),row({occurredAtMs:now+120001})])
    await assert.rejects(store.record(a,[data]),/INVALID_DEAL_|DEAL_SCOPE_MISMATCH/);
  assert.equal((await store.drain(a,async ()=>assert.fail('batch validation must precede writes'))).delivered,0);
});

test('concurrent repeated receipts retain one record and contradictory data is a conflict',async t=>{
  const {create}=await setup(t);
  const [one,two] = await Promise.all([create().record(a,[row()]),create().record(a,[row(),row()])]);
  assert.deepEqual(one,two);
  await assert.rejects(create().record(a,[row({price:4400.5})]),/NATIVE_DEAL_RECEIPT_CONFLICT/);
  await create().drain(a,durableAccept);
  await assert.rejects(create().record(a,[row({volume:.40})]),/NATIVE_DEAL_RECEIPT_CONFLICT/);
});

test('lost responses and uncertain journal acceptance keep the same pending ID until durable confirmation',async t=>{
  const {create}=await setup(t);
  const { receipts:[{eventId}] }=await create().record(a,[row()]);
  const results=[];
  const unknown = await create().drain(a,async (_receipt,{idempotencyKey})=>{ results.push(idempotencyKey); throw new Error('Timeout after downstream commit'); });
  assert.equal(unknown.failed,1);
  assert.equal((await create().drain(a,async ()=>({accepted:true,eventId:'other'}))).failed,1);
  assert.equal((await create().drain(a,async (receipt,{idempotencyKey})=>{results.push(idempotencyKey); return durableAccept(receipt);})).delivered,1);
  assert.deepEqual(results,[eventId,eventId]);
});

test('earlier failed events defer later events for that position, but allow unrelated trades',async t=>{
  const {create}=await setup(t), store=create();
  const close = row({dealId:'9007199254740995',entry:'CLOSE',remainingPositionVolume:0});
  const other = row({dealId:'9007199254740994',positionId:'9007199254741018',occurredAtMs:now-1200});
  await store.record(a,[close,row(),other]);
  const attempted=[];
  const outcome = await store.drain(a,async(receipt)=>{
    attempted.push(receipt.dealId);
    return receipt.dealId===row().dealId ? { accepted:false } : durableAccept(receipt);
  });
  assert.deepEqual(attempted,[other.dealId,row().dealId]);
  assert.deepEqual(outcome,{status:'RETRY_NEEDED',delivered:1,failed:1,deferred:1});
  const complete=[];
  assert.equal((await create().drain(a,async(receipt)=>{complete.push(receipt);return durableAccept(receipt)})).delivered,2);
  assert.equal(complete[0].remainingPositionVolume,undefined); // Unknown isn't flat.
  assert.equal(complete[1].remainingPositionVolume,0); // Explicit broker evidence.
});

test('a scoped worker never reads another account, broker, licence, or symbol',async t=>{
  const {create}=await setup(t), store=create();
  await store.record(a,[row()]);
  for(const scope of [{...a,account:'4294967293'},{...a,brokerServer:'Other Broker'},
    {...a,license:'OTHER-LICENSE'},{...a,symbol:'XAUUSD'},{...a,magic:'90260891'}])
    assert.equal((await store.drain(scope,async ()=>assert.fail('scope leak'))).delivered,0);
  const otherBroker = await store.record({...a,brokerServer:'Other Broker'},[row()]);
  const original=(await store.record(a,[row()])).receipts[0].eventId;
  assert.notEqual(otherBroker.receipts[0].eventId,original);
  assert.equal((await store.drain(a,durableAccept)).delivered,1);
});

test('worker drains persisted inactive/rebound scopes via trusted licence digest, bounded across scopes',async t=>{
  const {create}=await setup(t), store=create();
  const b={...a,license:'PREVIOUS-LICENSE',account:'4294967295'};
  await store.record(a,[row()]);
  await store.record(b,[row({dealId:'9007199254741222'})]);
  const seen=[];
  const restarted=create();
  const find=(locator)=>[a,b].find(x=>nativeDealLicenseDigest(x.license)===locator.licenseDigest)?.license;
  const publish=async (receipt,meta)=>{seen.push({account:receipt.account,license:meta.license});return durableAccept(receipt);};
  assert.equal((await restarted.drainAll(()=>null,publish)).unresolved,2);
  assert.equal(seen.length,0);
  const one=await restarted.drainAll(find,publish,{limit:1});
  assert.equal(one.delivered,1);
  const two=await restarted.drainAll(find,publish,{limit:1});
  assert.equal(two.delivered,1);
  assert.deepEqual(seen.sort((x,y)=>x.account.localeCompare(y.account)),[a,b].map(({account,license})=>({account,license})));
});

test('preserves currency and exact closure certificate through persisted delivery, rejecting contradictory evidence',async t=>{
  const {create}=await setup(t);
  const opening=row({accountCurrency:'USD'});
  const close=row({dealId:'9007199254740995',entry:'CLOSE',accountCurrency:'USD',
    remainingPositionVolume:0,positionDealIds:[opening.dealId,'9007199254740995']});
  for(const invalid of [
    {...close,accountCurrency:'$USD'},
    {...close,remainingPositionVolume:0.23},
    {...close,positionDealIds:[close.dealId,close.dealId]},
    {...close,positionDealIds:[close.dealId,opening.dealId]},
    {...close,positionDealIds:[Number(opening.dealId),close.dealId]},
    {...opening,positionDealIds:[opening.dealId,close.dealId]},
    {...close,positionDealIds:[...Array(128)].map((_,i)=>String(i+1)).concat(close.dealId)},
  ]) await assert.rejects(()=>create().record(a,[invalid]),/INVALID_DEAL_/);
  await create().record(a,[opening,close]);
  const receipts=[];
  assert.equal((await create().drain(a,async receipt=>{receipts.push(receipt);return durableAccept(receipt)})).delivered,2);
  assert.equal(receipts[0].accountCurrency,'USD');
  assert.equal(receipts[0].positionDealIds,undefined);
  assert.deepEqual(receipts[1].positionDealIds,close.positionDealIds);
});

test('blocked receipts do not consume the delivery budget for unrelated positions',async t=>{
  const {create}=await setup(t),store=create();
  const first=row({dealId:'100',positionId:'91'});
  await store.record(a,[first,row({dealId:'101',positionId:'91',entry:'CLOSE'}),row({dealId:'102',positionId:'92'})]);
  const attempts=[];
  const result=await store.drain(a,async receipt=>{
    attempts.push(receipt.dealId);
    return receipt.positionId==='91'?{accepted:false}:durableAccept(receipt);
  },{max:2});
  assert.deepEqual(attempts,['100','102']);
  assert.deepEqual(result,{status:'RETRY_NEEDED',delivered:1,failed:1,deferred:1});
});
test('receipt replay preserves scope-attested provenance and shows private delivery state',async t=>{
  const {create}=await setup(t),first=create();
  const opening=row({dealId:'100',accountCurrency:'USD',environment:'LIVE'});
  const partial=row({dealId:'101',entry:'CLOSE',profit:2,remainingPositionVolume:.1,accountCurrency:'USD',environment:'LIVE'});
  await first.record(a,[opening]); // old format; submitted LIVE is not trusted
  await first.record({...a,environment:'DEMO'},[opening,partial]); // replay must not promote old data
  const restart=create(), forwarded=[];
  await restart.drain(a,async receipt=>{forwarded.push(receipt);return durableAccept(receipt);});
  assert.deepEqual(forwarded.map(r=>[r.dealId,r.environment]),[['100',undefined],['101','DEMO']]);
  const history=await restart.recent(a);
  assert.deepEqual(history.map(r=>[r.dealId,r.bridgeStatus,r.remainingPositionVolume,r.finalCloseCertified]),
    [['101','ACCEPTED',.1,false],['100','ACCEPTED',undefined,false]]);
  assert.deepEqual(await restart.recent({...a,account:'22'}),[]);
  await assert.rejects(restart.record({...a,environment:'LIVE'},[partial]),/NATIVE_DEAL_RECEIPT_CONFLICT/);
});

test('persists paired initial-open broker evidence and forwards it only on the matching OPEN',async t=>{
  const {create}=await setup(t);
  const opening=row();
  const proof={initialPositionDealId:opening.dealId,initialPositionOrderId:opening.positionId};
  const add=row({dealId:'9007199254740994',occurredAtMs:now-900});
  const close=row({dealId:'9007199254740995',entry:'CLOSE',occurredAtMs:now-800,remainingPositionVolume:0});
  for(const invalid of [
    {...opening,initialPositionDealId:opening.dealId},
    {...opening,initialPositionOrderId:opening.positionId},
    {...opening,...proof,initialPositionOrderId:'9007199254741999'},
    {...opening,...proof,initialPositionOrderId:Number(opening.positionId)},
    {...add,...proof},
    {...close,initialPositionDealId:close.dealId,initialPositionOrderId:close.positionId},
  ]) await assert.rejects(()=>create().record(a,[invalid]),/INVALID_DEAL_INITIAL/);
  await create().record(a,[{...opening,...proof},add,close]);
  const deliveries=[];
  assert.equal((await create().drain(a,async r=>{deliveries.push(r);return durableAccept(r)})).delivered,3);
  assert.equal(deliveries[0].initialPositionDealId,opening.dealId);
  assert.equal(deliveries[0].initialPositionOrderId,opening.positionId);
  for(const r of deliveries.slice(1)){
    assert.equal(r.initialPositionDealId,undefined);
    assert.equal(r.initialPositionOrderId,undefined);
  }
});

test('performance counts full rolling receipt ledger, costs, partial exits and pending/delivered once',async t=>{
 const {create}=await setup(t),store=create();
 const rows=Array.from({length:110},(_,i)=>row({dealId:String(10000+i),accountCurrency:'USD',entry:'CLOSE',profit:2,commission:-.1,swap:-.2,fee:-.2,occurredAtMs:now-1000-i,remainingPositionVolume:.1}));
 rows.push(row({dealId:'20001',accountCurrency:'USD',occurredAtMs:now-2*86400000,commission:-2}));
 rows.push(row({dealId:'20002',accountCurrency:'USD',occurredAtMs:now-8*86400000,profit:100}));
 for(let i=0;i<rows.length;i+=20)await store.record(a,rows.slice(i,i+20));
 await store.drain(a,durableAccept,{max:20});
 const p=await store.performance(a);
 assert.equal(p.status,'RECORDED');assert.equal(p.currency,'USD');
 assert.equal(p.day.deals,110);assert.equal(p.day.closes,110);
 assert.ok(Math.abs(p.day.net-165)<1e-8);assert.ok(Math.abs(p.week.net-163)<1e-8);
 assert.equal(p.week.deals,111);assert.equal(p.daily.length,7);
 assert.equal((await store.performance({...a,account:'4294967293'})).status,'NO_RECEIPTS');
});
test('performance does not silently combine currencies',async t=>{
 const {create}=await setup(t),store=create();
 await store.record(a,[row({accountCurrency:'USD'}),row({dealId:'9007199254740994',accountCurrency:'UST'})]);
 assert.equal((await store.performance(a)).status,'CURRENCY_UNVERIFIED');
});

test('an empty 24-hour period is unavailable, distinct from a recorded zero',async t=>{
 const {create}=await setup(t);
 const store=create(), day=86400000;
 await store.record(a,[row({accountCurrency:'USD',occurredAtMs:now-6*day,profit:1,commission:-1})]);
 const p=await store.performance(a);
 assert.equal(p.status,'RECORDED');
 assert.equal(p.day.deals,0);assert.equal(p.day.net,null);
 assert.equal(p.daily[6].net,null);
 assert.equal(p.week.deals,1);assert.equal(p.week.net,0);
 assert.equal(p.daily.find(bin=>bin.deals===1).net,0);
});
