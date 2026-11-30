import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('native strategy is license scoped, persisted and acknowledged by terminal wire',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'apex-native-mode-'));
 process.env.NODE_ENV='test';process.env.DATA_DIR=dir;process.env.APEX4_NATIVE_BASKET='1';
 const adminToken='native-release-http-test-token';process.env.ADMIN_TOKEN=adminToken;
 delete process.env.APEX4_CANDIDATE;delete process.env.APEX_BRIDGE_SECRET;delete process.env.XAUCLOUD_BASE_URL;delete process.env.APEX4_KNOWLEDGE_FILE;
 const {server}=await import('../../server.mjs');
 const license='APEX-000000-001000-000000',account='123456';
 await fs.writeFile(path.join(dir,'licenses.json'),JSON.stringify({[license]:{status:'ACTIVE',account},'APEX-000000-001000-000001':{status:'ACTIVE'}}));
 await fs.writeFile(path.join(dir,'config.json'),JSON.stringify({armed:false}));
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));await fs.rm(dir,{recursive:true,force:true});});
 const address=server.address();const base='http://127.0.0.1:'+(typeof address==='object'?address?.port:0);
 const post=(route:string,payload:unknown,cookie='')=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify(payload)});
 const login=await post('/api/auth/login',{license});assert.equal(login.status,200);
 const cookie=login.headers.get('set-cookie')?.split(';')[0]??'';
 const route='/api/session/native-strategy',terminal='/api/apex/v4/native-outlook';
 assert.equal((await post(route,{strategy:'OUTLOOK'})).status,401);
 assert.equal((await post(route,{strategy:'invalid'},cookie)).status,400);
 const b={license,account,environment:'DEMO',basketActive:false,side:0,anchor:0,target:0,positions:0,orders:0,strategy:'BOTH',terminalArmed:false};
 for(const strategy of ['OUTLOOK','PULLBACK','BOTH','OFF']){
  assert.equal((await post(route,{strategy},cookie)).status,200);
  assert.equal(await (await post(terminal,b)).text(),'NONE|NOT_ARMED|'+strategy);
  const me=await (await fetch(base+'/api/auth/me',{headers:{cookie}})).json();
  assert.equal(me.candidate.strategy,strategy);
  assert.equal(me.candidate.appliedStrategy,'BOTH');
 }
 const newLicense='APEX-000000-001000-000001';
 assert.equal(await (await post(terminal,{...b,license:newLicense,account:'654321'})).text(),'NONE|NOT_ARMED|BOTH');
 assert.equal((await post(terminal,{...b,license:newLicense,account:'wrong'})).status,403);
 const licenses=JSON.parse(await fs.readFile(path.join(dir,'licenses.json'),'utf8'));
 assert.equal(licenses[newLicense].account,'654321');
 assert.equal((await post(terminal,{...b,account:'wrong'})).status,403);
 assert.equal((await post(terminal,{...b,environment:'TESTER'})).status,403);
 const live={...b,environment:'REAL',strategy:'OFF',basketActive:true,side:1,anchor:3700,target:3705,positions:2,orders:2,currency:'EUR',leverage:500};
 assert.equal(await (await post(terminal,live)).text(),'NONE|NOT_ARMED|OFF');
 assert.equal((await post('/api/session/config',{armed:true},cookie)).status,200);
 assert.equal(await (await post(terminal,live)).text(),'NONE|ARMED_NO_PLAN|OFF');
 assert.equal(await (await post(terminal,{...live,terminalArmed:true})).text(),'NONE|ARMED_NO_PLAN|OFF');
 const liveStatus=await (await fetch(base+'/api/auth/me',{headers:{cookie}})).json();
 assert.equal(liveStatus.candidate.accountEnvironment,'REAL');
 assert.equal(liveStatus.candidate.appliedStrategy,'OFF');
 assert.equal(liveStatus.control.applied.inSync,true);
 assert.equal(liveStatus.account.currency,'EUR');
 assert.equal(liveStatus.account.leverage,500);
 assert.equal(liveStatus.account.openPositions,2);
 assert.equal(liveStatus.candidate.basket.target,3705);
 const {strategy,...old}=b;
 assert.equal(await (await post(terminal,old)).text(),'NONE|NOT_ARMED');

 // Authenticated inbox works with native terminal activity, not just legacy events.
 const inbox=base+'/api/notifications/inbox';
 assert.equal((await fetch(inbox)).status,401);
 const firstState={...b,environment:'DEMO',broker:'test-broker'};
 await post(terminal,firstState);
 const filled={...firstState,basketActive:true,side:-1,anchor:3673,target:3668,positions:1,orders:1};
 await post(terminal,filled);
 let items=[];
 for(let i=0;i<30;i++){
  const result=await fetch(inbox,{headers:{cookie}});assert.equal(result.status,200);
  items=(await result.json()).items;
  if(items.some(x=>x.title==='Apex position opened'))break;
  await new Promise(resolve=>setTimeout(resolve,20));
 }
 assert.ok(items.some(x=>x.title==='Apex position opened'&&x.body.includes('MT5 reports 1')));
 const releaseRoute=base+'/api/admin/release';
 const admin={authorization:'Bearer '+adminToken,'content-type':'application/json'};
 const pending=(await (await fetch(releaseRoute,{headers:admin})).json()).release;
 assert.equal(pending.available,false);
 assert.equal(pending.filename,'Apex-V4.ex5');
 const artifact=Buffer.alloc(20_000,42);
 const publish=(version:string)=>fetch(releaseRoute,{method:'POST',headers:admin,
  body:JSON.stringify({version,fileBase64:artifact.toString('base64'),confirmed:true})});
 assert.equal((await publish('3.10.0')).status,400);
 assert.equal((await publish(pending.version)).status,200);
 assert.equal((await fetch(base+'/api/session/bot/download')).status,401);
 const download=await fetch(base+'/api/session/bot/download',{headers:{cookie}});
 assert.equal(download.status,200);
 assert.equal(download.headers.get('content-disposition'),'attachment; filename="Apex-V4.ex5"');
 assert.deepEqual(Buffer.from(await download.arrayBuffer()),artifact);
});
