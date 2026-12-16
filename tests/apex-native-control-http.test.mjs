import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

test('isolated Apex server handles controls, terminal receipt and durable broker deals',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'apex-native-http-'));
  process.env.NODE_ENV='test';
  process.env.DATA_DIR=dir;
  process.env.APEX4_NATIVE_BASKET='1';
  delete process.env.APEX_BRIDGE_SECRET;
  const license='TEST-APEX-NATIVE-001';
  await fs.writeFile(path.join(dir,'licenses.json'),JSON.stringify({[license]:{status:'ACTIVE',account:'21'}}));
  const {server}=await import('../server.mjs');
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const post=(route,body,cookie)=>fetch(origin+route,{method:'POST',headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(body)});
  const terminal={license,account:'21',environment:'DEMO',strategy:'BOTH',terminalArmed:false,basketActive:false,side:0,positions:0,orders:0,anchor:0,target:0,stopLossControl:true,stopLossMode:'SL100',currency:'UST',balance:201.47,equity:201.36,freeMargin:199.53,localExecutionAllowed:true,controlRevisionSupport:true,controlRevision:0,terminalInstanceId:'candidate-test-instance-21',brokerServer:'Test Broker',symbol:'XAUUSD',magic:'90260890'};
  try{
    let r=await post('/api/auth/login',{license});assert.equal(r.status,200);
    const cookie=r.headers.get('set-cookie').split(';')[0];
    r=await fetch(origin+'/api/session/native-deals',{headers:{cookie}});
    assert.deepEqual(await r.json(),{status:'WAITING_FOR_REPORT_SCOPE',deals:[]});
    r=await post('/api/apex/v4/native-outlook?control=1',terminal);assert.equal(r.status,200);assert.match(await r.text(),/^NONE\|NOT_ARMED\|BOTH\|SL100\|REV:0$/);
    r=await post('/api/session/config',{armed:true,expectedRevision:0},cookie);assert.equal(r.status,200);assert.equal((await r.json()).desiredRevision,1);
    r=await post('/api/apex/v4/native-outlook?control=1',terminal);assert.match(await r.text(),/^NONE\|ARMED_NO_PLAN\|BOTH\|SL100\|REV:1$/);
    r=await post('/api/apex/v4/native-outlook?control=1',{...terminal,terminalArmed:true,controlRevision:1});
    assert.equal(r.status,200);await r.text();
    r=await fetch(origin+'/api/auth/me',{headers:{cookie}});
    const me=await r.json();assert.deepEqual(me.control.receipt,{supported:true,appliedRevision:1,inSync:true,armedInSync:true,strategyInSync:true,stopLossInSync:true,virtualLeverageInSync:true});
    const balances={profit:0,commission:0,swap:0,fee:0};
    const deal={dealId:'1001',positionId:'1001',symbol:'XAUUSD',magic:'90260890',entry:'OPEN',side:'BUY',price:3500,volume:0.1,occurredAtMs:Date.now(),...balances};
    r=await post('/api/apex/v4/native-deals',{...terminal,deals:[deal]});assert.equal(r.status,200);assert.equal(r.headers.get('x-apex-deal-ack'),'1001');assert.equal((await r.json()).status,'PERSISTED');
    r=await post('/api/apex/v4/native-deals',{...terminal,deals:[deal]});assert.equal(r.status,200);assert.equal(r.headers.get('x-apex-deal-ack'),'1001');
    r=await post('/api/apex/v4/native-deals',{...terminal,deals:[deal,deal]});assert.equal(r.status,200);assert.equal(r.headers.get('x-apex-deal-ack'),'1001');
    r=await fetch(origin+'/api/session/native-deals');assert.equal(r.status,401);
    r=await fetch(origin+'/api/session/native-deals',{headers:{cookie}});
    const history=await r.json();assert.equal(history.deals.length,1);
    assert.equal(history.deals[0].bridgeStatus,'PENDING');assert.equal(history.deals[0].dealId,'1001');
    assert.equal(history.deals[0].environment,'DEMO');assert.equal(history.deals[0].license,undefined);
    r=await post('/api/session/native-strategy',{strategy:'PULLBACK',expectedRevision:0},cookie);assert.equal(r.status,409);
    r=await post('/api/session/native-stop-loss',{stopLoss:'SL50',expectedRevision:0},cookie);assert.equal(r.status,409);
    r=await post('/api/session/native-strategy',{strategy:'PULLBACK',expectedRevision:1},cookie);assert.equal((await r.json()).commandRevision,2);
    r=await fetch(origin+'/api/auth/me',{headers:{cookie}});assert.equal((await r.json()).control.receipt.inSync,false);
    r=await post('/api/session/config',{armed:false,expectedRevision:2},cookie);assert.equal((await r.json()).desiredRevision,3);
    r=await post('/api/apex/v4/native-outlook?control=1',terminal);assert.match(await r.text(),/^NONE\|NOT_ARMED\|PULLBACK\|SL100\|REV:3$/);
    r=await post('/api/session/native-virtual-leverage',{virtualLeverage:200,expectedRevision:3},cookie);
    assert.equal(r.status,200);assert.equal((await r.json()).commandRevision,4);
    r=await post('/api/session/native-virtual-leverage',{virtualLeverage:100,expectedRevision:3},cookie);assert.equal(r.status,409);
    r=await post('/api/session/native-virtual-leverage',{virtualLeverage:300,expectedRevision:4},cookie);assert.equal(r.status,400);
    r=await post('/api/session/config',{armed:true,expectedRevision:4},cookie);assert.equal((await r.json()).desiredRevision,5);
    r=await post('/api/apex/v4/native-outlook?control=1',terminal);assert.match(await r.text(),/^NONE\|NOT_ARMED\|PULLBACK\|SL100\|REV:5$/);
    const upgraded={...terminal,strategy:'PULLBACK',virtualLeverageControl:true,virtualLeverage:0,controlRevision:3};
    r=await post('/api/apex/v4/native-outlook?control=1',upgraded);assert.match(await r.text(),/^NONE\|ARMED_NO_PLAN\|PULLBACK\|SL100\|LEV:200\|REV:5$/);
    r=await fetch(origin+'/api/auth/me',{headers:{cookie}});assert.equal((await r.json()).control.receipt.virtualLeverageInSync,false);
    r=await post('/api/apex/v4/native-outlook?control=1',{...upgraded,terminalArmed:true,virtualLeverage:200,controlRevision:5});assert.equal(r.status,200);
    r=await fetch(origin+'/api/auth/me',{headers:{cookie}});const confirmed=await r.json();
    assert.equal(confirmed.candidate.virtualLeverage,200);assert.equal(confirmed.candidate.appliedVirtualLeverage,200);assert.equal(confirmed.control.receipt.virtualLeverageInSync,true);

    // A quiet connection retains verifiable account values and private deal
    // history without pretending that an 8s-old control acknowledgment is live.
    const setLastReportAge=async ms=>{
      const file=path.join(dir,'licenses.json');
      const rows=JSON.parse(await fs.readFile(file,'utf8'));
      const at=Date.now()-ms;
      rows[license].nativeBasket.observedAt=at;
      await fs.writeFile(file,JSON.stringify(rows));
      return new Date(at).toISOString();
    };
    let lastReport=await setLastReportAge(12_000);
    const requestMe=()=>fetch(origin+'/api/auth/me',{headers:{cookie}}).then(response=>response.json());
    let delayed=await requestMe();
    assert.equal(delayed.mt5.status,'CONNECTED');
    assert.equal(delayed.mt5.lastSeen,lastReport);
    assert.equal(delayed.dataAvailable,true);
    assert.equal(delayed.candidate.fresh,false);
    assert.equal(delayed.candidate.basket,null);
    assert.equal(delayed.candidate.appliedVirtualLeverage,null);
    assert.equal(delayed.control.receipt.virtualLeverageInSync,false);
    assert.equal(delayed.account.observationStatus,'LAST_REPORTED');
    assert.equal(delayed.account.asOf,lastReport);
    assert.equal(delayed.account.currency,'UST');
    assert.equal(delayed.account.balance,201.47);
    assert.equal(delayed.account.openPositions,null);
    lastReport=await setLastReportAge(31_000);
    delayed=await requestMe();
    assert.equal(delayed.mt5.status,'STALE');
    assert.equal(delayed.mt5.lastSeen,lastReport);
    assert.equal(delayed.account.balance,201.47);
    r=await fetch(origin+'/api/session/native-deals',{headers:{cookie}});
    assert.equal((await r.json()).deals[0].dealId,'1001');
    // A read-only terminal still reports balance while local trading is disabled.
    r=await post('/api/apex/v4/native-outlook?control=1',{...upgraded,localExecutionAllowed:false,terminalArmed:false,virtualLeverage:200,controlRevision:5});
    assert.equal(r.status,200);
    await r.text();
    const recovered=await requestMe();
    assert.equal(recovered.mt5.status,'CONNECTED');
    assert.equal(recovered.candidate.fresh,true);
    assert.equal(recovered.account.observationStatus,'LIVE');
    assert.equal(recovered.control.applied.inSync,false);
    assert.equal(recovered.control.applied.blockedReason,'MT5_EXECUTION_DISABLED');

  }finally{
    await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    await fs.rm(dir,{recursive:true,force:true});
  }
});
