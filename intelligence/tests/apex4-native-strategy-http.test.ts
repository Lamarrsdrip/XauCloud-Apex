import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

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
 // Fabricated fixtures must not replace the manifest-pinned production EX5.
 const rejected=await publish(pending.version);
 assert.equal(rejected.status,400);
 assert.equal((await rejected.json()).error,'compiled_release_is_not_approved_build');
 assert.equal((await fetch(base+'/api/session/bot/download')).status,401);
 const download=await fetch(base+'/api/session/bot/download',{headers:{cookie}});
 assert.equal(download.status,404);
 assert.equal((await download.json()).error,'compiled_release_not_published');
});

test('native control validates the license and updates terminal status independently of Outlook',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'apex-native-control-'));
 const license='APEX-000000-001000-000000',account='123456';
 let outlookCalls=0;
 const bridge=http.createServer((req,res)=>{
  if(req.url!=='/api/cloud/apex/bridge/strong-outlook'){res.writeHead(404).end();return;}
  outlookCalls++;
  const at=Date.now();
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({ok:true,source:'XAUCLOUD_PUBLIC_OUTLOOK',status:'STRONG',
    signal:{id:'XC-STRONG',grade:'STRONG',status:'ACTIONABLE',side:'SELL',entry:3673,publishedAt:at-1000,expiresAt:at+59000,m10:'PASSED'}}));
 });
 await new Promise<void>(resolve=>bridge.listen(0,'127.0.0.1',resolve));
 const bridgeAddress=bridge.address();
 process.env.DATA_DIR=dir;process.env.APEX4_NATIVE_BASKET='1';process.env.NODE_ENV='test';
 process.env.APEX_BRIDGE_SECRET='integration-secret';
 process.env.XAUCLOUD_BASE_URL='http://127.0.0.1:'+(typeof bridgeAddress==='object'?bridgeAddress?.port:0);
 await fs.writeFile(path.join(dir,'licenses.json'),JSON.stringify({[license]:{status:'ACTIVE',account}}));
 await fs.writeFile(path.join(dir,'license-configs.json'),JSON.stringify({[license]:{armed:true}}));
 const {server}=await import('../../server.mjs?native-control');
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{
  await Promise.all([server,bridge].map(s=>new Promise<void>(resolve=>s.close(()=>resolve()))));
  await fs.rm(dir,{recursive:true,force:true});
 });
 const address=server.address();const base='http://127.0.0.1:'+(typeof address==='object'?address?.port:0);
 const terminal='/api/apex/v4/native-outlook',control=terminal+'?control=1';
 const post=(route:string,payload:unknown,cookie='')=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify(payload)});
 const snapshot={license,account,environment:'DEMO',basketActive:false,side:0,anchor:0,target:0,positions:0,orders:0,
  strategy:'BOTH',terminalArmed:true,controlFresh:true,remoteArmed:true,eaVersion:'4.114',pullbackDiagnostic:'WAITING_M10'};
 const ack=await post(control,snapshot);
 assert.equal(ack.status,200);assert.equal(ack.headers.get('x-apex-control'),'1');
 assert.equal(await ack.text(),'NONE|ARMED_NO_PLAN|BOTH');
 assert.equal((await post(control,{...snapshot,account:'wrong'})).status,403);
 assert.equal(outlookCalls,0);
 assert.match(await (await post(terminal,snapshot)).text(),/^NATIVE\|XC-STRONG\|SELL\|3673\|3668\|/);
 assert.equal(outlookCalls,1);
 const login=await post('/api/auth/login',{license});
 const cookie=login.headers.get('set-cookie')?.split(';')[0]??'';
 const me=await (await fetch(base+'/api/auth/me',{headers:{cookie}})).json();
 assert.equal(me.candidate.basket.eaVersion,'4.114');
 assert.equal(me.candidate.basket.pullbackDiagnostic,'WAITING_M10');
 assert.equal((await post('/api/session/config',{armed:false},cookie)).status,200);
 const callsBeforeStop=outlookCalls;
 assert.equal(await (await post(control,snapshot)).text(),'NONE|NOT_ARMED|BOTH');
 assert.equal(outlookCalls,callsBeforeStop);
});
