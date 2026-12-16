import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
new vm.Script(script); // also syntax-check the complete dashboard, not only the fixture
function section(first,last){
  return script.slice(script.indexOf(first),script.indexOf(last));
}
function harness(){
  const calls=[], messages=[];
  const me={license:{key:'test'},control:{desired:{armed:false},receipt:{supported:true,inSync:true}},candidate:{fresh:true,status:'DISARMED',mode:'APEX4_NATIVE_BASKET',strategy:'BOTH',stopLoss:'SL100',basket:{strongPullbacksOnly:false}}};
  const ctx=vm.createContext({
    STATE:{me,page:'dashboard',refreshEpoch:0},
    AbortSignal,AbortController,setTimeout:()=>1,clearTimeout:()=>{},document:{getElementById:()=>null,querySelectorAll:()=>[]},window:{},esc:String,
    renderStatusPills(){},renderPage(){},nativeSwitch(){return '';},toast:(...args)=>messages.push(args),
    api:async(path)=>{calls.push(path);if(path==='/api/auth/me')throw new Error('network');return {ok:true,commandRevision:4};}
  });
  vm.runInContext(section('async function saveDashboardControl','// ---------- Campaigns')+
    section('function nativeStrategyControls','function nativeBasketCard')+
    section('function nativeDownload','function nativeSetup'),ctx);
  // Refresh failure is independent of POST outcome.
  vm.runInContext(section('async function fetchSessionState','function startPolling'),ctx);
  ctx.refreshVisibleStatus=()=>{};
  return {ctx,me,calls,messages};
}
test('a saved arm preference is not reverted when status readback fails',async()=>{
  const {ctx,me,calls,messages}=harness();
  await vm.runInContext("saveDashboardControl('/api/session/config',{armed:true},(me,reply)=>{me.control.desired.armed=true;markCommandPending(me,reply);})",ctx);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,['/api/session/config','/api/auth/me']);
  assert.equal(me.control.desired.armed,true);
  assert.equal(me.control.desired.revision,4);
  assert.equal(me.control.receipt.inSync,false);
  assert.equal(ctx.STATE.refreshFailed,true);
  assert.match(messages[0][0],/^Saved/);
  assert.match(ctx.nativeStrategyControls(me),/Status unavailable/);
});
test('native display distinguishes saved, receipt, legacy, and actual Pullback filter',()=>{
  const {ctx,me}=harness();
  assert.match(ctx.nativeStrategyControls(me),/MT5 confirmed/);
  me.control.receipt.inSync=false;
  assert.match(ctx.nativeStrategyControls(me),/waiting for MT5 confirmation/);
  delete me.control.receipt;
  assert.match(ctx.nativeStrategyControls(me),/cannot confirm the exact change/);
  assert.match(ctx.nativePullbackPolicy(me.candidate),/Not limited/);
  ctx.STATE.refreshFailed=true;
  assert.equal(ctx.nativePullbackPolicy(me.candidate),'Not reported by MT5');
  assert.equal(ctx.nativeConnectionLabel(me),'Status unavailable');
});
test('fallback download identifies actual published release',()=>{
  const {ctx}=harness();
  const result=ctx.nativeDownload({available:true,version:'4.118',expectedVersion:'4.119',fallback:true});
  assert.match(result,/4.119 pending/);
  assert.match(result,/Download Apex-V4\.ex5/);
  assert.match(result,/v4\.118/);
  assert.doesNotMatch(ctx.nativeDownload({available:true}),/undefined/);
  assert.match(result,/\/api\/session\/bot\/download/);
});
