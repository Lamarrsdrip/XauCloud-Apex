import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createNotificationEngine, notificationForEvent } from './notifications.mjs';
import { nativePositionAlert, nativeSignalAlert } from './intelligence/apex-native-alerts.mjs';
import { resolvePersistentDataDir } from './runtime-data.mjs';
import { openLicenseStore } from './license-store.mjs';
import { bindingEpoch, mergeNativeObservation, withCurrentTelemetry } from './apex-telemetry.mjs';
import { createNativeBackground } from './intelligence/apex-native-background.mjs';
import { fileURLToPath } from 'node:url';
import { createAstraService } from './astra/service.mjs';
import { createReleaseStore } from './release-store.mjs';
import { strategyFixtures } from './astra/fixtures.mjs';
import { createPublicOutlookReader, PUBLIC_OUTLOOK_HOURS } from './intelligence/apex-public-outlook.mjs';
import { canonicalStrongBasket, nativeBasketStatus, nativeStrategy, nativeStrategyWire, nativeControlState, nativeStopLoss, NATIVE_ACCOUNT_MODES, NATIVE_STRATEGIES, NATIVE_STOP_LOSSES } from './intelligence/apex4-native-basket-contract.mjs';
import { explainNativeMarket } from './intelligence/apex4-market-analysis.mjs';

const __dirname=path.dirname(fileURLToPath(import.meta.url));
const MANIFEST=JSON.parse(fsSync.readFileSync(path.join(__dirname,'version.json'),'utf8'));
const CONFIG_SCHEMA=Number(MANIFEST.configSchema||2);
const PORT=Number(process.env.PORT||8787);
const IS_PRODUCTION=process.env.NODE_ENV==='production';
const APEX4_NATIVE_PREVIEW=process.env.APEX4_NATIVE_BASKET==='1'||(IS_PRODUCTION&&process.env.APEX4_NATIVE_BASKET!=='0');
const APEX4_PREVIEW=!APEX4_NATIVE_PREVIEW&&process.env.APEX4_CANDIDATE==='1';
let apex4RuntimePromise;
function apex4Runtime(){
  if(!apex4RuntimePromise)apex4RuntimePromise=import('./intelligence/apex4-runtime.mjs').then(runtime=>{
    runtime.initializeTradeBrain(DATA);
    return runtime;
  }).catch(error=>{apex4RuntimePromise=null;throw error;});
  return apex4RuntimePromise;
}
const runApex4Learning=()=>apex4Runtime().then(runtime=>runtime.runLearningCycle()).catch(()=>{
  console.error('APEX4_LEARNING_DEFERRED');
});


// APEX-AUDIT-024: the public fallback strings are accepted ONLY outside production.
// A production process refuses to start without real, sufficiently long secrets.
const DEFAULT_ADMIN_TOKEN='change-me-admin';
const DEFAULT_SESSION_SECRET='change-me-session-secret';
const ADMIN_TOKEN=process.env.ADMIN_TOKEN||DEFAULT_ADMIN_TOKEN;
const SESSION_SECRET=process.env.SESSION_SECRET||DEFAULT_SESSION_SECRET;
export function secretProblems(env=process.env){
  const problems=[];
  const admin=String(env.ADMIN_TOKEN||'');
  const session=String(env.SESSION_SECRET||'');
  if(!admin)problems.push('ADMIN_TOKEN_MISSING');
  else if(admin===DEFAULT_ADMIN_TOKEN)problems.push('ADMIN_TOKEN_IS_THE_PUBLISHED_DEFAULT');
  else if(admin.length<24)problems.push('ADMIN_TOKEN_TOO_SHORT_MIN_24');
  if(!session)problems.push('SESSION_SECRET_MISSING');
  else if(session===DEFAULT_SESSION_SECRET)problems.push('SESSION_SECRET_IS_THE_PUBLISHED_DEFAULT');
  else if(session.length<32)problems.push('SESSION_SECRET_TOO_SHORT_MIN_32');
  if(String(env.XAUCLOUD_BASE_URL||'').startsWith('http://'))problems.push('XAUCLOUD_BASE_URL_NOT_HTTPS');
  return problems;
}
export function assertProductionSecrets(env=process.env){
  if(env.NODE_ENV!=='production')return [];
  const problems=secretProblems(env);
  if(problems.length){
    // Never print the values themselves -- only which variable is unacceptable.
    throw Object.assign(new Error('INSECURE_PRODUCTION_CONFIGURATION: '+problems.join(', ')),{httpStatus:500,problems});
  }
  return [];
}

export function canonicalizeTimestamp(value, fallback=new Date()){
  const fb=fallback instanceof Date?fallback:new Date(fallback);
  const iso=()=>fb.toISOString();
  if(value==null||value==='') return iso();
  if(typeof value==='number' && Number.isFinite(value)){
    const ms=value>0 && value<1e12?value*1000:value;
    const d=new Date(ms);
    return Number.isNaN(d.getTime())?iso():d.toISOString();
  }
  const s=String(value).trim();
  if(/^-?\d+(\.\d+)?$/.test(s)){
    const n=Number(s);
    const ms=n>0 && n<1e12?n*1000:n;
    const d=new Date(ms);
    return Number.isNaN(d.getTime())?iso():d.toISOString();
  }
  const d=new Date(s);
  return Number.isNaN(d.getTime())?iso():d.toISOString();
}

export function classifyConfigDelivery(delivery, configured){
  const localSaved=true;
  if(!configured) return {status:'BRIDGE_NOT_CONFIGURED',queued:false,localSaved};
  if(delivery==null) return {status:'BRIDGE_NOT_CONFIGURED',queued:false,localSaved};
  if(delivery.queued) return {status:'QUEUED_FOR_BRIDGE',queued:true,localSaved,reason:delivery.reason||null};
  if(delivery.ok===false) return {status:'BRIDGE_FAILED',queued:false,localSaved,reason:delivery.reason||delivery.error||null};
  return {status:'BRIDGE_DELIVERED',queued:false,localSaved};
}

export function licenseAllowsUnlimited(lic){
  if(!lic) return false;
  if(lic.unlimitedEntitled===true) return true;
  const tier=String(lic.licenseTier||'').toUpperCase();
  if(tier==='UNLIMITED') return true;
  // Historical admin-created licenses stored the entitlement on the LICENSE record
  // as accountProfile, before licenseTier existed. Customer config is NOT this field.
  if(!lic.licenseTier && String(lic.accountProfile||'').toUpperCase()==='UNLIMITED') return true;
  return false;
}

export function numOrNull(v){
  if(v===null||v===undefined||v==='') return null;
  const n=typeof v==='number'?v:Number(v);
  return Number.isFinite(n)?n:null;
}

const SESSION_TTL_DAYS=Math.max(1,Number(process.env.SESSION_TTL_DAYS||3650));
const SESSION_TTL_MS=SESSION_TTL_DAYS*24*60*60*1000;
const LEGACY_DATA=path.join(__dirname,'data');
const DATA=resolvePersistentDataDir({legacyDataDir:LEGACY_DATA,env:process.env,isProduction:process.env.NODE_ENV!=='test'});
const EVENTS=path.join(DATA,'events.ndjson');
const MANAGER_LEASES=path.join(DATA,'manager-leases.json');
const APEX_PUBLIC_ORIGIN=String(process.env.APEX_PUBLIC_ORIGIN||'https://apex.xaucloud.io').trim().replace(/\/+$/,'');
const NOTIFICATIONS=createNotificationEngine({dataDir:DATA,origin:APEX_PUBLIC_ORIGIN,logger:console});
const ASTRA=createAstraService({dataDir:DATA,emit:appendEvent,nativeChatBinding:key=>{
  const lic=licenseStore.getLicense(key);
  return licenseStatusFor(lic)==='ACTIVE'&&lic.account?bindingEpoch(lic):null;
},publicOutlook:async()=>APEX4_NATIVE_PREVIEW?(bridgeConfigured()?await publicOutlook():{status:'BRIDGE_NOT_CONFIGURED',signal:null}):null});
const NATIVE_RELEASE=APEX4_NATIVE_PREVIEW?MANIFEST.nativeRelease:null;
const RELEASE_STORE=createReleaseStore({dataDir:DATA,expectedVersion:NATIVE_RELEASE?.version??MANIFEST.version,nativeRelease:NATIVE_RELEASE});
const XAUCLOUD_BASE_URL=String(process.env.XAUCLOUD_BASE_URL||'https://xaucloud.io').trim().replace(/\/+$/,'');
const APEX_BRIDGE_SECRET=String(process.env.APEX_BRIDGE_SECRET||'');
// APEX-AUDIT-021: every remote call is deadline-bounded.
const BRIDGE_TIMEOUT_MS=Number(process.env.APEX_BRIDGE_TIMEOUT_MS||4000);
const publicOutlook=createPublicOutlookReader(()=>bridgeRequest('/api/cloud/apex/bridge/strong-outlook',{timeoutMs:375}));

//======================= configuration schema =========================
// APEX-AUDIT-019: ONE typed allowlist. Anything not named here is not configuration.
// Server-derived identity (licenseStatus, commandRevision, configHash, schema) lives
// OUTSIDE this namespace and is attached to the response envelope afterwards, so a
// stored config can never overwrite it.
const SCHEMA={
  armed:{t:'bool',d:false},
  account:{t:'str',d:'0',max:64},
  symbolContains:{t:'str',d:'XAUUSD',max:32},
  targetMode:{t:'enum',d:'MULTIPLIER',values:['MULTIPLIER','EQUITY']},
  accountProfile:{t:'enum',d:'NORMAL',values:['NORMAL','UNLIMITED']},
  targetEquity:{t:'num',d:1000,min:.01,max:1e12},
  targetMultiplier:{t:'num',d:100,min:1.001,max:1e9},
  normalTargetProfitPct:{t:'num',d:0,min:0,max:1e6},
  baseMarginPct:{t:'num',d:100,min:.01,max:100},
  layerMultiplier:{t:'num',d:2,min:1,max:10},
  maxLayers:{t:'int',d:0,min:0,max:50},
  normalL1MarginPct:{t:'num',d:15,min:.01,max:100},
  normalL2MarginPct:{t:'num',d:50,min:.01,max:100},
  normalL3PlusMarginPct:{t:'num',d:100,min:.01,max:100},
  normalFixedSLGoldMove:{t:'num',d:30,min:0,max:1e6},
  // 0 = AUTO. Only legal while the broker's own margin model is trustworthy. When the
  // terminal reports a pathological model (e.g. 1:2000000000 with marginAt1Lot=0) the EA
  // refuses to size until this is set, rather than guessing a leverage.
  normalReferenceLeverage:{t:'int',d:0,min:0,max:1000000},
  profitRatchetEnabled:{t:'bool',d:true},
  ratchetTriggerPct:{t:'num',d:180,min:.01,max:1e6},
  ratchetLockPct:{t:'num',d:100,min:0,max:1e6},
  ratchetStepPct:{t:'num',d:100,min:.01,max:1e6},
  ratchetLockStepPct:{t:'num',d:100,min:0,max:1e6},
  masterBreakEvenEnabled:{t:'bool',d:true},
  masterBreakEvenTriggerPct:{t:'num',d:50,min:.01,max:1e6},
  recoveryExitEnabled:{t:'bool',d:true},
  recoveryExitArmPctOfSL:{t:'num',d:40,min:.01,max:1e6},
  // APEX-AUDIT-014 owner exposure controls. 0 = disabled = v3.7.1 behaviour.
  // No value is chosen here: OWNER DECISION REQUIRED before any of these do anything.
  maxBasketLots:{t:'num',d:0,min:0,max:1e6},
  minMarginLevelPct:{t:'num',d:0,min:0,max:1e6},
  marginReservePct:{t:'num',d:0,min:0,max:99},
  entryScore:{t:'num',d:76,min:40,max:100},
  addScore:{t:'num',d:70,min:40,max:100},
  impulseAtr:{t:'num',d:1.8,min:.5,max:10},
  sweepAtr:{t:'num',d:.05,min:0,max:2},
  rejectionBars:{t:'int',d:5,min:1,max:12},
  watchExpiryMinutes:{t:'int',d:12,min:2,max:60},
  addSpacingAtr:{t:'num',d:.22,min:.02,max:5},
  rejectionZoneAtr:{t:'num',d:.12,min:.02,max:2},
  requireM3Confirm:{t:'bool',d:true},
  requireM5Context:{t:'bool',d:false},
  cooldownMinutes:{t:'int',d:0,min:0,max:1440},
  learningEnabled:{t:'bool',d:true},
  learningMinCampaigns:{t:'int',d:8,min:4,max:200},
  learningMaxScoreAdjustment:{t:'num',d:5,min:0,max:15}
};
export const DEFAULT=Object.fromEntries(Object.entries(SCHEMA).map(([k,s])=>[k,s.d]));
export const CONFIG_FIELDS=Object.keys(SCHEMA);

function numeric(v){
  if(typeof v==='number')return Number.isFinite(v)?v:null;
  if(typeof v==='string'&&v.trim()!==''){const n=Number(v.trim());return Number.isFinite(n)?n:null}
  return null;
}
// Strict field validation. Returns {value} or {error}.
function validateField(key,raw){
  const s=SCHEMA[key];
  if(!s)return {error:'unknown_field'};
  if(s.t==='bool'){
    // APEX-AUDIT-019: Boolean('false') === true was the defect. Only a real boolean counts.
    if(typeof raw==='boolean')return {value:raw};
    return {error:'expected_boolean'};
  }
  if(s.t==='str'){
    if(typeof raw!=='string')return {error:'expected_string'};
    return {value:raw.slice(0,s.max||256)};
  }
  if(s.t==='enum'){
    if(typeof raw!=='string')return {error:'expected_string'};
    if(!s.values.includes(raw))return {error:'not_in_enum:'+s.values.join('|')};
    return {value:raw};
  }
  const n=numeric(raw);
  if(n===null)return {error:'expected_number'};
  if(n<s.min||n>s.max)return {error:`out_of_range_${s.min}_${s.max}`};
  return {value:s.t==='int'?Math.round(n):n};
}
function crossFieldErrors(cfg){
  const errors=[];
  if(cfg.profitRatchetEnabled&&cfg.ratchetLockPct>cfg.ratchetTriggerPct)
    errors.push({field:'ratchetLockPct',error:'lock_exceeds_trigger'});
  if(cfg.targetMode==='EQUITY'&&!(cfg.targetEquity>0))
    errors.push({field:'targetEquity',error:'required_for_equity_target_mode'});
  return errors;
}
// STRICT validator used by every write path. Unknown keys and wrong types are refused.
export function validateConfig(patch={},base=DEFAULT){
  const errors=[];
  const next={...DEFAULT,...base};
  for(const [k,v] of Object.entries(patch||{})){
    const r=validateField(k,v);
    if(r.error)errors.push({field:k,error:r.error});
    else next[k]=r.value;
  }
  for(const e of crossFieldErrors(next))errors.push(e);
  return {ok:errors.length===0,errors,config:next};
}
// LENIENT normaliser for reading stored/legacy data. Drops unknown keys, refuses
// non-boolean booleans, clamps numbers, and repairs the lock>trigger inconsistency.
export function clean(x={}){
  const out={};
  for(const [k,s] of Object.entries(SCHEMA)){
    if(!(k in (x||{}))){out[k]=s.d;continue}
    const r=validateField(k,x[k]);
    if(r.error){
      if(s.t==='num'||s.t==='int'){
        const n=numeric(x[k]);
        out[k]=n===null?s.d:(s.t==='int'?Math.round(Math.max(s.min,Math.min(s.max,n))):Math.max(s.min,Math.min(s.max,n)));
      }else out[k]=s.d;
    }else out[k]=r.value;
  }
  if(out.profitRatchetEnabled&&out.ratchetLockPct>out.ratchetTriggerPct)out.ratchetLockPct=out.ratchetTriggerPct;
  return out;
}
export function configHash(cfg){
  const canonical=CONFIG_FIELDS.map(k=>`${k}=${cfg[k]}`).join('|');
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0,16);
}

//======================= durable storage ==============================
// APEX-AUDIT-020: unique temp names (never pid+ms, which two workers can collide on),
// and a missing file is distinguished from a corrupt one -- corruption is an explicit
// failure, never a silent "empty database".
async function atomic(file,obj){
  await fs.mkdir(path.dirname(file),{recursive:true});
  const tmp=`${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
  await fs.writeFile(tmp,JSON.stringify(obj,null,2));
  await fs.rename(tmp,file);
}
async function readJson(file,fallback){
  let raw;
  try{raw=await fs.readFile(file,'utf8')}
  catch(e){
    if(e&&e.code==='ENOENT')return fallback;
    throw Object.assign(new Error('STORAGE_UNREADABLE:'+path.basename(file)),{httpStatus:500,cause:String(e?.code||e)});
  }
  if(raw.trim()==='')return fallback;
  try{return JSON.parse(raw)}
  catch{throw Object.assign(new Error('STORAGE_CORRUPT:'+path.basename(file)),{httpStatus:500})}
}
let licenseStore, initialConfig, nativeBackground;
async function ensure(){
  await fs.mkdir(DATA,{recursive:true});
  licenseStore=openLicenseStore(DATA,{requireVerifiedBackup:IS_PRODUCTION});
  // Legacy partial records keep the same defaults after a configuration file edit.
  initialConfig=clean(licenseStore.defaults??DEFAULT);
  nativeBackground=createNativeBackground({
    store:licenseStore,
    observeChat:async(key,snapshot,epoch)=>{
      const runtime=await apex4Runtime();
      const current=licenseStore.getLicense(key);
      if(licenseStatusFor(current)==='ACTIVE'&&bindingEpoch(current)===epoch)
        await runtime.observeNativeChat(key,snapshot,Date.now(),epoch);
    },
    deliverAlert:event=>recordNativeAlert(event.license,event),
    logger:console
  });
}

// Single-process serialization for unrelated legacy event processing.
const locks=new Map();
async function withLock(key,fn){
  const prev=locks.get(key)||Promise.resolve();
  let release;
  const next=new Promise(r=>{release=r});
  const chain=prev.then(()=>next);
  locks.set(key,chain);
  await prev;
  try{return await fn()}
  finally{release();if(locks.get(key)===chain)locks.delete(key)}
}

async function body(req,maxBytes=2e6){
  let s='';
  for await(const c of req){s+=c;if(s.length>maxBytes)throw Object.assign(new Error('too_large'),{httpStatus:413})}
  if(!s)return {};
  try{return JSON.parse(s)}catch{throw Object.assign(new Error('invalid_json'),{httpStatus:400})}
}
function json(res,code,obj){
  res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});
  res.end(JSON.stringify(obj));
}
function clientIp(req){
  const f=req.headers['x-forwarded-for'];
  return f?String(f).split(',')[0].trim():(req.socket.remoteAddress||'unknown');
}
function maskLicense(k){k=String(k||'');return k.length<=8?'***':k.slice(0,5)+'...'+k.slice(-4)}
export function normalizeLicense(v){return String(v||'').trim().toUpperCase().replace(/ /g,'')}

// APEX-AUDIT-024: authentication throttling. Per-IP, in-memory, no credential logging.
const attempts=new Map();
function throttle(scope,ip,limit=20,windowMs=60_000){
  const k=scope+'|'+ip,now=Date.now();
  if(attempts.size>=8192&&!attempts.has(k)){
    for(const [id,attempt] of attempts)if(attempt.reset<=now)attempts.delete(id);
    if(attempts.size>=8192)return false;
  }
  const rec=attempts.get(k)||{n:0,reset:now+windowMs};
  if(now>rec.reset){rec.n=0;rec.reset=now+windowMs}
  rec.n++;attempts.set(k,rec);
  return rec.n<=limit;
}

export function licenseStatusFor(lic,now=Date.now()){
  if(!lic)return 'LICENSE_NOT_FOUND';
  if(lic.status==='DISABLED')return 'LICENSE_DISABLED';
  // APEX-AUDIT-022: expiry is evaluated on EVERY request against server time, so a
  // license that crosses its expiry mid-session is denied without needing a restart.
  if(lic.expiresAt&&!(now<Date.parse(lic.expiresAt)))return 'LICENSE_EXPIRED';
  return lic.status==='ACTIVE'?'ACTIVE':'LICENSE_DISABLED';
}
function readLicenses(){
  return licenseStore.read(tx=>Object.fromEntries(Object.entries(tx.allLicenses())
    .map(([key,lic])=>[key,withCurrentTelemetry(lic,tx.getTelemetry(key,bindingEpoch(lic)))])));
}
function readLicenseConfigs(){return licenseStore.allConfigs();}
function configurationUnavailable(){
  return Object.assign(new Error('CONFIGURATION_UNAVAILABLE'),{httpStatus:503});
}
function storedConfig(tx,key,license){
  const saved=tx.getConfig(key);
  if(saved===null&&(license?.configHash||license?.pendingCommand||Number(license?.commandRevision)>0))
    throw configurationUnavailable();
  if(saved!==null&&(typeof saved!=='object'||Array.isArray(saved)))throw configurationUnavailable();
  return saved;
}
function configFrom(tx,key,license){
  return clean({...initialConfig,...storedConfig(tx,key,license)});
}
function getLicenseConfig(key){
  return licenseStore.read(tx=>configFrom(tx,key,tx.getLicense(key)));
}

// A change of authority invalidates observations and responses from requests that
// were in flight before the action, including a reset followed by the same login.
function setAccountBinding(lic,account,now){
  lic.account=account;
  lic.bindingEpoch=bindingEpoch(lic)+1;
  lic.activatedAt=account?now:null;
}

//======================= bridge outbox ================================
const BRIDGE_LICENSE_ROUTE='/api/cloud/apex/bridge/license/upsert';
const BRIDGE_CONFIG_ROUTE='/api/cloud/apex/bridge/config/upsert';
function enqueueBridge(tx,key,route){
  if(bridgeConfigured())tx.enqueueBridge({id:crypto.randomUUID(),license:key,route,payload:{}});
}
let outboxDrain;
export function drainOutbox({max=50}={}){
  if(!outboxDrain)outboxDrain=deliverOutbox(max).finally(()=>{outboxDrain=null;});
  return outboxDrain;
}
async function deliverOutbox(max){
  if(!bridgeConfigured())return {drained:0,pending:licenseStore.pendingBridge(),reason:'BRIDGE_NOT_CONFIGURED'};
  let drained=0;
  for(let i=0;i<max;){
    const now=Date.now();
    if(!licenseStore.hasReadyBridge(now))break;
    const jobs=licenseStore.write(tx=>tx.leaseBridge(now,Math.max(30_000,BRIDGE_TIMEOUT_MS*2),Math.min(8,max-i)));
    if(!jobs.length)break;
    i+=jobs.length;
    const results=await Promise.all(jobs.map(async ({entry,token,attempts})=>{
      try{
        const key=normalizeLicense(entry.license);
        const leases=entry.route===BRIDGE_CONFIG_ROUTE?await readJson(MANAGER_LEASES,{}):{};
        const payload=licenseStore.read(tx=>{
          const lic=tx.getLicense(key);
          if(!lic)return tx.isDeleted(key)&&entry.route===BRIDGE_LICENSE_ROUTE
            ?{license:key,active:false,account:'',resetAccount:true}:null;
          if(entry.route===BRIDGE_LICENSE_ROUTE)return {
            license:key,active:licenseStatusFor(lic)==='ACTIVE',account:String(lic.account||''),
            customer:String(lic.customer||''),expiresAt:lic.expiresAt??null,resetAccount:lic.bridgeAccountReset===true
          };
          if(entry.route!==BRIDGE_CONFIG_ROUTE)throw Error('UNRECOGNIZED_BRIDGE_OUTBOX_ROUTE');
          const lease=leases[key];
          return {license:key,config:{
            ...configFrom(tx,key,lic),
            ...(lease?{managerInstanceId:lease.instanceId,managerGeneration:lease.generation,
              managerLeaseUntil:Math.floor(lease.expiresAt/1000),managerAccount:lease.account||'',
              managerSymbol:lease.symbol||'',managerMagic:lease.magic||0}:{})
          },commandRevision:Number(lic.commandRevision||0)};
        });
        if(payload){
          // A retried job may now reflect a newer local revision. Give changed
          // payloads distinct remote idempotency keys while preserving retry IDs.
          const id=crypto.createHash('sha256').update(entry.id).update(JSON.stringify(payload)).digest('hex');
          await bridgeRequest(entry.route,{method:'POST',payload,idempotencyKey:id});
        }
        return {entry,token};
      }catch{
        return {entry,token,retryAt:Date.now()+Math.min(60_000,1000*2**Math.min(attempts,6))};
      }
    }));
    licenseStore.write(tx=>{
      for(const {entry,token,retryAt} of results){
        if(retryAt)tx.retryBridge(entry.id,token,retryAt);
        else if(tx.completeBridge(entry.id,token))drained++;
      }
    });
  }
  return {drained,pending:licenseStore.pendingBridge()};
}
async function flushBridgeUpdate(){
  if(!bridgeConfigured())return null;
  const result=await drainOutbox();
  // A previously active drain may have reached its final empty read before
  // this transaction committed. Give the new entry a chance to be dispatched.
  if(licenseStore.hasReadyBridge(Date.now()))return drainOutbox();
  return result;
}

//======================= bridge transport =============================
function bridgeConfigured(){return Boolean(XAUCLOUD_BASE_URL&&APEX_BRIDGE_SECRET)}
function bridgeFailure(message,status=502,detail=null){
  return Object.assign(new Error(message),{httpStatus:status,detail});
}
async function bridgeRequest(route,{method='GET',payload,idempotencyKey,timeoutMs=BRIDGE_TIMEOUT_MS}={}){
  if(!APEX_BRIDGE_SECRET)throw bridgeFailure('APEX_BRIDGE_SECRET_NOT_CONFIGURED',503);
  let response;
  const headers={'accept':'application/json','content-type':'application/json','x-apex-bridge-secret':APEX_BRIDGE_SECRET};
  if(idempotencyKey)headers['x-apex-idempotency-key']=String(idempotencyKey);
  try{
    response=await fetch(XAUCLOUD_BASE_URL+route,{
      method,headers,
      body:payload===undefined?undefined:JSON.stringify(payload),
      signal:AbortSignal.timeout(timeoutMs)          // APEX-AUDIT-021: bounded deadline
    });
  }catch(e){
    const timedOut=e&&(e.name==='TimeoutError'||e.name==='AbortError');
    throw bridgeFailure(timedOut?'XAUCLOUD_BRIDGE_TIMEOUT':'XAUCLOUD_BRIDGE_UNREACHABLE',504,{message:String(e?.message||e),timeoutMs});
  }
  const text=await response.text();
  let data;
  try{data=text?JSON.parse(text):{}}catch{throw bridgeFailure('XAUCLOUD_BRIDGE_NON_JSON_RESPONSE',502,{status:response.status})}
  if(!response.ok||data?.ok===false){
    throw bridgeFailure(String(data?.error||'XAUCLOUD_BRIDGE_REQUEST_FAILED'),response.status>=400?response.status:502,data);
  }
  return data;
}
const MANAGER_LEASE_MS=45_000;
export function nextManagerLease(current,claim,now=Date.now()){
  const instanceId=String(claim?.instanceId||'').trim();
  if(!instanceId) return {lease:current||null,changed:false,reason:'NO_INSTANCE_ID'};
  if(current && current.instanceId===instanceId && current.expiresAt>now){
    return {lease:{...current,expiresAt:now+MANAGER_LEASE_MS,account:claim.account||current.account,symbol:claim.symbol||current.symbol,magic:claim.magic||current.magic,lastSeen:now},changed:true,reason:'REFRESH'};
  }
  if(current && current.instanceId!==instanceId && current.expiresAt>now){
    return {lease:current,changed:false,reason:'HELD_BY_OTHER'};
  }
  const generation=Number(current?.generation||0)+1;
  return {lease:{instanceId,generation,expiresAt:now+MANAGER_LEASE_MS,account:claim.account||'',symbol:claim.symbol||'',magic:claim.magic||0,lastSeen:now},changed:true,reason:current?'TAKEOVER_AFTER_EXPIRY':'GRANT'};
}

async function reconcileManagerLeases(){
  if(!bridgeConfigured())return {checked:0,updated:0,reason:'BRIDGE_NOT_CONFIGURED'};
  const licenses=await readLicenses();
  const leases=await readJson(MANAGER_LEASES,{});
  let checked=0,updated=0;
  for(const [rawKey,lic] of Object.entries(licenses)){
    if(licenseStatusFor(lic)!=='ACTIVE')continue;
    const key=normalizeLicense(rawKey);
    checked++;
    const st=await readBridgeStatusSafe(key);
    const hb=st.ok && st.data?.heartbeat && typeof st.data.heartbeat==='object'?st.data.heartbeat:null;
    const instanceId=String(hb?.instance_id||hb?.instanceId||lic.instanceId||'').trim();
    if(!instanceId)continue;
    const claim={
      instanceId,
      account:String(hb?.account_number||lic.lastAccount||lic.account||''),
      symbol:String(hb?.symbol||lic.symbol||''),
      magic:Number(hb?.magic||lic.magic||0)
    };
    const nxt=nextManagerLease(leases[key],claim,Date.now());
    if(!nxt.changed)continue;
    leases[key]=nxt.lease;
    updated++;
    licenseStore.write(tx=>enqueueBridge(tx,key,BRIDGE_CONFIG_ROUTE));
  }
  if(updated){await atomic(MANAGER_LEASES,leases);await flushBridgeUpdate();}
  return {checked,updated};
}
async function readBridgeStatus(key){
  return bridgeRequest('/api/cloud/apex/bridge/status?license='+encodeURIComponent(normalizeLicense(key)));
}
async function readBridgeStatusSafe(key){
  if(!bridgeConfigured())return {ok:false,reason:'BRIDGE_NOT_CONFIGURED',data:null};
  try{return {ok:true,reason:null,data:await readBridgeStatus(key)}}
  catch(e){return {ok:false,reason:String(e?.message||'BRIDGE_REQUEST_FAILED'),data:null}}
}

async function readBridgeLicenses(){return bridgeRequest('/api/cloud/apex/bridge/licenses');}
async function readBridgeEventPage(key,before='',limit=250){
  const q=new URLSearchParams({license:normalizeLicense(key),limit:String(limit)});if(before)q.set('before',before);
  return bridgeRequest('/api/cloud/apex/bridge/events?'+q.toString());
}
async function readBridgeEventsUntilKnown(key,known,{maxPages=20,limit=250}={}){
  if(!bridgeConfigured())return [];
  const out=[];let before='';
  for(let page=0;page<maxPages;page++){
    const r=await readBridgeEventPage(key,before,limit);const rows=Array.isArray(r?.events)?r.events:[];
    if(!rows.length)break;
    let hitKnown=false;
    for(const row of rows){const id=row.eventId||row.event_id||row.id||eventId(row);if(known?.has(id)){hitKnown=true;continue}out.push(row);}
    if(hitKnown||!r.nextBefore)break;before=String(r.nextBefore);
  }
  return out;
}
let bridgeRecovery;
function recoverLicensesFromBridge(){
  if(!bridgeConfigured())return Promise.resolve({recovered:0,reason:'BRIDGE_NOT_CONFIGURED'});
  if(!bridgeRecovery)bridgeRecovery=recoverBridgeRecords().finally(()=>{bridgeRecovery=null;});
  return bridgeRecovery;
}
async function recoverBridgeRecords(){
  const remote=await readBridgeLicenses();
  if(remote?.ok!==true||!Array.isArray(remote.licenses))throw bridgeFailure('INVALID_BRIDGE_LICENSE_LIST');
  let recovered=0,conflicts=0;
  const report=(key,reason)=>{
    conflicts++;
    console.warn(JSON.stringify({type:'APEX_BRIDGE_CONFLICT',license:diagnosticIdentity(key),reason}));
  };
  const counts=new Map();
  for(const row of remote.licenses){
    const key=normalizeLicense(row?.license);
    counts.set(key,(counts.get(key)||0)+1);
  }
  // Apex owns local accounts, restrictions and config. The authenticated
  // XauCloud Apex mirror supplies disaster-recovery seeds for absent records.
  for(const row of remote.licenses){
    const key=normalizeLicense(row?.license);
    if(!key||counts.get(key)!==1||typeof row.active!=='boolean'||
       (row.expiresAt!=null&&!Number.isFinite(Date.parse(row.expiresAt)))){
      report(key,'INVALID_OR_DUPLICATE_MIRROR_LICENSE');continue;
    }
    const mirror=await readBridgeStatusSafe(key);
    if(!mirror.ok)continue;
    const remoteLicense=mirror.data?.license;
    const remoteAccount=String(row.account||'').trim();
    const remoteExpiration=row.expiresAt??null;
    if(remoteLicense?.exists!==true||remoteLicense.active!==row.active||
       String(remoteLicense.account||'').trim()!==remoteAccount||
       (remoteLicense.expiresAt!==undefined&&remoteLicense.expiresAt!==remoteExpiration)){
      report(key,'INCONSISTENT_MIRROR_LICENSE');continue;
    }
    const revision=Number(mirror.data.commandRevision||0);
    const rawConfig=mirror.data.config;
    const validConfig=mirror.data.configExists===true&&rawConfig&&typeof rawConfig==='object'&&
      !Array.isArray(rawConfig)&&typeof rawConfig.armed==='boolean'&&Number.isSafeInteger(revision)&&revision>=0;
    const config=validConfig?clean(rawConfig):null;
    const status=row.active?'ACTIVE':'DISABLED';
    const result=licenseStore.write(tx=>{
      const local=tx.getLicense(key);
      if(tx.isDeleted(key))return 'DELETED_LOCAL_LICENSE';
      if(local){
        if(local.status!==status||String(local.account||'').trim()!==remoteAccount||
           (local.expiresAt??null)!==remoteExpiration)return 'LOCAL_LICENSE_DIFFERS';
        const localConfig=tx.getConfig(key);
        const localRevision=Number(local.commandRevision||0);
        if(config&&revision===localRevision&&configHash(config)!==configHash(clean({...initialConfig,...localConfig}))){
          return 'EQUAL_REVISION_DIFFERENT_CONFIG';
        }
        if(config&&revision>localRevision)return 'MIRROR_REVISION_AHEAD_OF_APEX';
        return null;
      }
      // An orphaned config is evidence of pre-existing local activity. It
      // needs operator reconciliation, as does a mirror without saved config.
      if(tx.getConfig(key)!==null||!config)return 'UNVERIFIED_RECOVERY_CONFIG';
      const now=new Date().toISOString();
      tx.setLicense(key,{status,account:remoteAccount,customer:String(row.customer||''),expiresAt:remoteExpiration,
        commandRevision:revision,configHash:configHash(config),pendingCommand:config.armed?'ARM':'DISARM',
        commandUpdatedAt:now,createdAt:row.createdAt||now,updatedAt:now,source:'XAUCLOUD_MONGO_RECOVERY'});
      tx.setConfig(key,config);
      return 'RECOVERED';
    });
    if(result==='RECOVERED')recovered++;
    else if(result)report(key,result);
  }
  return {recovered,conflicts,total:remote.licenses.length};
}

// Server-side notification reconciler. The website does NOT need to be open.
// It consumes the same canonical XauCloud bridge events already produced by Apex 3.8.1.
let notificationBridgeBusy=false;
async function reconcileNotificationBridgeEvents(){
  if(notificationBridgeBusy)return {checked:0,events:0,skipped:'already_running'};
  notificationBridgeBusy=true;
  let checked=0,events=0;
  try{
    const licenses=await readLicenses();
    for(const [rawKey,lic] of Object.entries(licenses)){
      if(licenseStatusFor(lic)!=='ACTIVE')continue;
      const key=normalizeLicense(rawKey);
      if(!key)continue;
      checked++;
      const bridge=await readBridgeStatusSafe(key);
      if(!bridge.ok||!Array.isArray(bridge.data?.recentEvents))continue;
      const r=await NOTIFICATIONS.reconcileCanonicalEvents(key,bridge.data.recentEvents)
        .catch(e=>{console.error('APEX_PUSH_BRIDGE_EVENT_FAILED',String(e?.message||e));return {queued:0}});
      events+=Number(r?.queued||0);
    }
    return {checked,events};
  }finally{notificationBridgeBusy=false}
}

//======================= config persistence ===========================
// APEX-AUDIT-020: optimistic concurrency. A caller that read revision N and tries to
// write on top of revision N+1 is refused with 409 instead of silently clobbering.
function persistLicenseConfig(tx,key,lic,patch,{expectedRevision=null,strict=true,allowInactive=false}={}){
  if(!lic)throw Object.assign(new Error('license_not_found'),{httpStatus:404});
  const status=licenseStatusFor(lic);
  if(!allowInactive&&status!=='ACTIVE')throw Object.assign(new Error(status),{httpStatus:403});
  const prev=configFrom(tx,key,lic);
  if(patch?.accountProfile==='UNLIMITED'&&!licenseAllowsUnlimited(lic))
    throw Object.assign(new Error('UNLIMITED_NOT_ENTITLED'),{httpStatus:403,
      detail:{licenseTier:lic.licenseTier||lic.accountProfile||'NORMAL'}});
  const currentRevision=Number(lic.commandRevision||0);
  if(expectedRevision!==null&&Number(expectedRevision)!==currentRevision)
    throw Object.assign(new Error('revision_conflict'),{httpStatus:409,detail:{expectedRevision:Number(expectedRevision),currentRevision}});
  const validated=validateConfig(patch,prev);
  if(strict&&!validated.ok)throw Object.assign(new Error('invalid_config'),{httpStatus:400,detail:{errors:validated.errors}});
  const next=clean(validated.config);
  if(next.accountProfile==='UNLIMITED'&&!licenseAllowsUnlimited(lic))next.accountProfile='NORMAL';
  return commitLicenseCommand(tx,key,lic,next);
}
function commitLicenseCommand(tx,key,lic,next){
  const revision=Number(lic.commandRevision||0)+1;
  const hash=configHash(next);
  const now=new Date().toISOString();
  Object.assign(lic,{commandRevision:revision,pendingCommand:next.armed?'ARM':'DISARM',
    commandUpdatedAt:now,updatedAt:now,configHash:hash});
  tx.setConfig(key,next);
  tx.setLicense(key,lic);
  enqueueBridge(tx,key,BRIDGE_CONFIG_ROUTE);
  return {config:next,revision,configHash:hash};
}
async function saveLicenseConfig(key,partial,options){
  const saved=licenseStore.write(tx=>persistLicenseConfig(tx,key,tx.getLicense(key),partial,options));
  if(APEX4_NATIVE_PREVIEW)return {...saved,delivery:{status:'NATIVE_LOCAL_SAVED',localSaved:true}};
  const sync=await flushBridgeUpdate();
  const delivery=sync?.pending?{queued:true,reason:'BRIDGE_RETRY_PENDING'}:sync;
  return {...saved,delivery:classifyConfigDelivery(delivery,bridgeConfigured())};
}

//======================= startup reconciliation =======================
// APEX-AUDIT-021: this no longer gates `listen`. It is still exported and awaitable so
// an operator (and the test suite) can run it explicitly and see it fail loudly.
export const bridgeSyncState={status:'PENDING',startedAt:null,finishedAt:null,error:null,licenses:0,lastAttemptAt:null};

async function bridgeSelfTest(key,lic){
  const remote=await readBridgeStatus(key);
  const localActive=licenseStatusFor(lic)==='ACTIVE';
  const localAccount=String(lic?.account||'').trim();
  const remoteAccount=String(remote?.license?.account||'').trim();
  return {
    bridgeConfigured:bridgeConfigured(),localLicenseExists:Boolean(lic),mirrorExists:remote?.license?.exists===true,
    activeMatches:remote?.license?.active===localActive,
    accountExactMatch:remoteAccount===localAccount,
    accountBindingCompatible:!localAccount||remoteAccount===localAccount,
    bridgeConfigExists:remote?.configExists===true,
    remoteCommandRevision:Number(remote?.commandRevision||0),
    localCommandRevision:Number(lic?.commandRevision||0),
    localActive,remoteActive:remote?.license?.active===true,
    localAccount,remoteAccount
  };
}
export async function syncAllLicensesAtStartup(){
  bridgeSyncState.status='RUNNING';bridgeSyncState.startedAt=new Date().toISOString();
  bridgeSyncState.lastAttemptAt=bridgeSyncState.startedAt;bridgeSyncState.error=null;
  try{
    if(!bridgeConfigured())throw bridgeFailure('APEX_BRIDGE_SECRET_NOT_CONFIGURED',503);
    // Best-effort ONLY. Recovery rebuilds the local cache from Mongo after a Hostinger
    // redeploy, but it must never be able to stop Apex from starting: a XauCloud that
    // has not yet deployed /bridge/licenses answers 404, and an older Apex release must
    // still boot against it. Losing recovery degrades to "start from the local cache".
    const recovery=await recoverLicensesFromBridge()
      .catch(e=>({recovered:0,reason:String(e?.message||e)}));
    if(recovery?.reason&&recovery.reason!=='BRIDGE_NOT_CONFIGURED')
      console.error(`APEX_LICENSE_RECOVERY_SKIPPED reason=${recovery.reason}`);
    else if(recovery?.recovered)
      console.log(`APEX_LICENSE_RECOVERY_OK recovered=${recovery.recovered} of=${recovery.total}`);
    const licenses=licenseStore.allLicenses();
    licenseStore.write(tx=>{
      for(const key of Object.keys(licenses)){
        if(!tx.getLicense(key))continue;
        enqueueBridge(tx,key,BRIDGE_LICENSE_ROUTE);
        enqueueBridge(tx,key,BRIDGE_CONFIG_ROUTE);
      }
    });
    const delivery=await drainOutbox({max:Math.max(50,Object.keys(licenses).length*2)});
    if(delivery.pending)throw bridgeFailure('XAUCLOUD_BRIDGE_SYNC_PENDING',502);
    for(const key of Object.keys(licenses)){
      const lic=licenseStore.getLicense(key);
      if(!lic)continue;
      const check=await bridgeSelfTest(key,lic);
      if(!check.mirrorExists||!check.activeMatches||!check.accountBindingCompatible||!check.bridgeConfigExists)
        throw bridgeFailure('XAUCLOUD_BRIDGE_SELF_TEST_FAILED',502,{license:maskLicense(key),check});
    }
    bridgeSyncState.licenses=Object.keys(licenses).length;
    bridgeSyncState.status='OK';bridgeSyncState.finishedAt=new Date().toISOString();
    console.log(`APEX_BRIDGE_STARTUP_OK licenses=${bridgeSyncState.licenses}`);
    return bridgeSyncState;
  }catch(e){
    bridgeSyncState.status='ERROR';bridgeSyncState.finishedAt=new Date().toISOString();
    bridgeSyncState.error=String(e?.message||e);
    throw e;
  }
}

//======================= EA authentication ============================
// APEX-AUDIT-022: ONE binding policy for every EA-facing route (canonical and legacy).
// Expiry is checked here on every request; the first non-empty account atomically
// claims an unbound license, and every later request must match it exactly.
function checkEa(tx,key,account,{claim=false}={}){
  const lic=tx.getLicense(key);
  const status=licenseStatusFor(lic);
  if(status!=='ACTIVE')return {ok:false,status,key,account};
  if(!account)return {ok:false,status:'ACCOUNT_REQUIRED',key,account};
  const bound=String(lic.account||'').trim();
  if(bound&&bound!==account)return {ok:false,status:'ACCOUNT_MISMATCH',key,account};
  if(!bound&&claim){
    const now=new Date().toISOString();
    setAccountBinding(lic,account,now);
    lic.updatedAt=now;
    lic.bridgeAccountReset=false;
    tx.setLicense(key,lic);
    enqueueBridge(tx,key,BRIDGE_LICENSE_ROUTE);
  }
  return {ok:true,status:'ACTIVE',key,account,lic,epoch:bindingEpoch(lic),claimed:!bound&&claim};
}
function currentEa(tx,v){
  const result=checkEa(tx,v.key,v.account);
  if(!result.ok)return result;
  if(result.epoch!==v.epoch||String(result.lic.account||'').trim()!==v.account)
    return {...result,ok:false,status:'ACCOUNT_MISMATCH'};
  return result;
}
function validateEa(licenseKey,account,{claim=true}={}){
  const key=normalizeLicense(licenseKey),accountS=String(account||'').trim();
  let result=checkEa(licenseStore,key,accountS);
  if(claim&&result.ok&&!String(result.lic.account||'').trim()){
    result=licenseStore.write(tx=>checkEa(tx,key,accountS,{claim:true}));
    if(result.claimed&&!APEX4_NATIVE_PREVIEW)void flushBridgeUpdate().catch(()=>{});
  }
  return result;
}
function requireCurrentEa(tx,v){
  const current=currentEa(tx,v);
  if(!current.ok)throw Object.assign(new Error(current.status),{httpStatus:403});
  return current.lic;
}
const HEARTBEAT_TEXT_FIELDS={
  broker:[120,'broker','broker_server'],server:[120,'server','broker_server'],
  currency:[20,'currency'],eaVersion:[120,'eaVersion','version','ea_version'],buildId:[40,'buildId','build_id'],
  symbol:[40,'symbol'],campaignState:[20,'campaignState','campaign_state'],
  preflightBlock:[64,'preflightBlock','preflight_block'],scanGate:[64,'scanGate','scan_gate'],
  instanceId:[120,'instanceId','instance_id']
};
const HEARTBEAT_NUMBER_FIELDS={
  tradeMode:['tradeMode'],balance:['balance'],equity:['equity'],freeMargin:['freeMargin','free_margin'],
  marginLevel:['marginLevel','margin_level'],openPositions:['openPositions','open_positions'],
  basketVolume:['basketVolume','basket_volume'],layers:['layers'],magic:['magic']
};
const HEARTBEAT_BOOLEAN_FIELDS={
  terminalConnected:['terminalConnected','mt5_connected'],terminalTradeAllowed:['terminalTradeAllowed','trading_allowed'],
  eaTradeAllowed:['eaTradeAllowed','algo_trading'],campaignActive:['campaignActive','campaign_active'],
  observerOnly:['observerOnly','observer_only']
};
function updateHeartbeatFields(telemetry,payload,receivedAt){
  const rawTime=payload.observedAt??payload.emittedAt??payload.ts;
  const sourceAt=rawTime==null?receivedAt:Math.min(receivedAt,Date.parse(canonicalizeTimestamp(rawTime,receivedAt)));
  if(sourceAt<(telemetry.lastHeartbeatObservation??0))return;
  const value=names=>names.map(name=>payload[name]).find(value=>value!==null&&value!==undefined);
  let updated=false;
  for(const [field,[length,...names]] of Object.entries(HEARTBEAT_TEXT_FIELDS)){
    const raw=value(names);
    if(raw!==undefined){telemetry[field]=String(raw).slice(0,length);updated=true;}
  }
  for(const [field,names] of Object.entries(HEARTBEAT_NUMBER_FIELDS)){
    const raw=numOrNull(value(names));
    if(raw!==null){telemetry[field]=raw;updated=true;}
  }
  for(const [field,names] of Object.entries(HEARTBEAT_BOOLEAN_FIELDS)){
    const raw=value(names);
    if(typeof raw==='boolean'){telemetry[field]=raw;updated=true;}
  }
  const revision=numOrNull(payload.appliedRevision??payload.applied_revision);
  const hash=payload.configHash??payload.config_hash;
  if(Number.isSafeInteger(revision)&&revision>=Number(telemetry.appliedRevision||0)){
    telemetry.appliedRevision=revision;
    if(hash)telemetry.appliedConfigHash=String(hash).slice(0,64);
    updated=true;
  }
  if(updated)telemetry.lastHeartbeatObservation=sourceAt;
}
function stampHeartbeat(v,payload){
  return licenseStore.write(tx=>{
    const lic=requireCurrentEa(tx,v);
    const telemetry=tx.getTelemetry(v.key,v.epoch)||{};
    const now=Date.now();
    telemetry.lastSeen=new Date(now).toISOString();
    telemetry.lastAccount=v.account;
    updateHeartbeatFields(telemetry,payload,now);
    tx.setTelemetry(v.key,v.epoch,telemetry);
    return {lic,config:configFrom(tx,v.key,lic)};
  });
}

//======================= canonical event store ========================
// APEX-AUDIT-017: canonical events are the source of truth. They are INGESTED into the
// durable local log (deduplicated by stable event id) so history is not limited to the
// remote's latest-60 window, and campaign/ACK state is PROJECTED from that log.
function eventId(e){
  if(e.eventId)return String(e.eventId);
  if(e.id)return String(e.id);
  return crypto.createHash('sha1')
    .update([e.ts||e.emittedAt||'',e.type||'',e.campaignId||'',e.layer??'',e.revision??'',e.account||''].join('|'))
    .digest('hex');
}
async function appendEvent(e,{notify=true}={}){
  await fs.mkdir(DATA,{recursive:true});
  const row={...e};
  row.ts=canonicalizeTimestamp(e.ts||e.emittedAt);
  row.emittedAtRaw=e.emittedAt??e.ts??null;
  row.eventId=eventId(row);
  await fs.appendFile(EVENTS,JSON.stringify(row)+'\n');
  // Push is best-effort and fully decoupled from trading/event acceptance.
  if(notify)NOTIFICATIONS.ingest(row).catch(err=>console.error('APEX_PUSH_INGEST_FAILED',String(err?.message||err)));
  return row;
}
async function recordNativeAlert(key,alert){
  await withLock('native-alert:'+key,async()=>{
    const previous=(await allEvents()).find(e=>e.eventId===alert.eventId&&normalizeLicense(e.license)===key);
    const row=previous||await appendEvent(alert,{notify:false});
    await NOTIFICATIONS.ingest(row);
  });
}
async function allEvents(){
  try{
    return (await fs.readFile(EVENTS,'utf8')).trim().split('\n').filter(Boolean)
      .map(x=>{try{return JSON.parse(x)}catch{return null}}).filter(Boolean);
  }catch(e){if(e&&e.code==='ENOENT')return [];throw e}
}
async function ingestRemoteEvents(key,remoteEvents,known){
  if(!Array.isArray(remoteEvents)||!remoteEvents.length)return 0;
  const lines=[];
  for(const raw of remoteEvents){
    const row={...raw,license:key};
    row.ts=canonicalizeTimestamp(row.ts||row.emittedAt);
    row.emittedAtRaw=raw.emittedAt??raw.ts??null;
    row.eventId=eventId(row);
    if(known.has(row.eventId))continue;
    known.add(row.eventId);
    lines.push(JSON.stringify(row));
  }
  if(!lines.length)return 0;
  await fs.mkdir(DATA,{recursive:true});
  await fs.appendFile(EVENTS,lines.join('\n')+'\n');
  return lines.length;
}
function sortEvents(events){
  return [...events].sort((a,b)=>{
    const ta=Date.parse(canonicalizeTimestamp(a.ts||a.emittedAt,0))||0;
    const tb=Date.parse(canonicalizeTimestamp(b.ts||b.emittedAt,0))||0;
    return ta===tb?String(a.eventId||'').localeCompare(String(b.eventId||'')):ta-tb;
  });
}
// SETUP-TELEMETRY-002: derive one authoritative setup lifecycle from canonical EA events.
// Use the EA's original emittedAt when available so a delayed durable-outbox replay cannot
// resurrect an older setup merely because XauCloud received it later.
export function projectSetupStatus(events,now=Date.now()){
  const ordered=[...events].sort((a,b)=>{
    const ea=(a.emittedAt??a.emittedAtRaw??a.ts),eb=(b.emittedAt??b.emittedAtRaw??b.ts);
    const ta=Date.parse(canonicalizeTimestamp(ea,0))||0;
    const tb=Date.parse(canonicalizeTimestamp(eb,0))||0;
    return ta===tb?String(a.eventId||'').localeCompare(String(b.eventId||'')):ta-tb;
  });
  let s=null;
  for(const e of ordered){
    const eventTs=canonicalizeTimestamp(e.emittedAt??e.emittedAtRaw??e.ts);
    const id=String(e.setupId||'');
    const dir=Number(e.setupDir??e.watchDir??e.direction??0);
    const side=dir>0?'BUY':dir<0?'SELL':null;

    if(e.type==='WATCH_ARMED'){
      s={
        setupId:id||null,direction:side,state:'WATCHING',active:true,
        armedAt:eventTs,updatedAt:eventTs,endedAt:null,reason:null,
        score:null,requiredScore:null,waitReason:'REJECTION',
        impulseAtr:numOrNull(e.impulseAtr),extreme:numOrNull(e.extreme),priorLevel:numOrNull(e.priorLevel)
      };
      continue;
    }

    if(e.type==='SETUP_SCORE'){
      if(!s || (id && s.setupId!==id)){
        s={setupId:id||null,direction:side,state:String(e.setupState||'WATCHING'),
           active:true,armedAt:eventTs,updatedAt:eventTs,endedAt:null,reason:null};
      }
      if(id && s.setupId && id!==s.setupId)continue;
      const state=String(e.setupState||s.state||'WATCHING').toUpperCase();
      s={
        ...s,setupId:id||s.setupId,direction:side||s.direction,state,
        active:!['EXPIRED','INVALIDATED','CANCELLED','CONSUMED'].includes(state),
        updatedAt:eventTs,
        score:numOrNull(e.score),requiredScore:numOrNull(e.requiredScore),
        basePoints:numOrNull(e.basePoints),impulsePoints:numOrNull(e.impulsePoints),
        rejectionPoints:numOrNull(e.rejectionPoints),bosPoints:numOrNull(e.bosPoints),
        m3Points:numOrNull(e.m3Points),m5Points:numOrNull(e.m5Points),wickPoints:numOrNull(e.wickPoints),
        rejected:e.rejected===true,microBreak:e.microBreak===true,
        m3Color:e.m3Color===true,m3Fresh:e.m3Fresh===true,m5Color:e.m5Color===true,
        m3Available:e.m3Available!==false,m5Available:e.m5Available!==false,
        m3Gate:e.m3Gate===true,m5Gate:e.m5Gate===true,
        requireM3:e.requireM3===true,requireM5:e.requireM5===true,
        waitReason:String(e.waitReason||''),bosKind:String(e.bosKind||'NONE'),
        impulseAtr:numOrNull(e.impulseAtr),wickRatio:numOrNull(e.wickRatio),
        extreme:numOrNull(e.extreme),priorLevel:numOrNull(e.priorLevel)
      };
      continue;
    }

    if(e.type==='SETUP_CONFIRMED'){
      if(!s || !id || !s.setupId || s.setupId===id){
        s={...s,setupId:id||s?.setupId||null,direction:side||s?.direction||null,
           state:'CONFIRMED',active:true,updatedAt:eventTs,
           score:numOrNull(e.score)??s?.score??null,
           requiredScore:numOrNull(e.requiredScore)??s?.requiredScore??null,
           waitReason:'READY',bosKind:String(e.bosKind||s?.bosKind||'NONE')};
      }
      continue;
    }

    if(['SETUP_EXPIRED','SETUP_INVALIDATED','SETUP_CANCELLED','SETUP_CONSUMED'].includes(e.type)){
      if(!s || !id || !s.setupId || s.setupId===id){
        const state={
          SETUP_EXPIRED:'EXPIRED',
          SETUP_INVALIDATED:'INVALIDATED',
          SETUP_CANCELLED:'CANCELLED',
          SETUP_CONSUMED:'CONSUMED'
        }[e.type];
        s={...s,setupId:id||s?.setupId||null,direction:side||s?.direction||null,
           state,active:false,reason:String(e.cancelReason||e.reason||state),
           endedAt:eventTs,updatedAt:eventTs};
      }
      continue;
    }

    if(e.type==='CAMPAIGN_START' && s && (!e.setupId || e.setupId===s.setupId)){
      s={...s,state:'CONSUMED',active:false,reason:'CAMPAIGN_STARTED',endedAt:eventTs,updatedAt:eventTs};
    }
  }
  if(!s)return null;
  const updatedMs=Date.parse(String(s.updatedAt||s.endedAt||s.armedAt||''));
  const armedMs=Date.parse(String(s.armedAt||''));
  return {
    ...s,
    eventAgeSec:Number.isFinite(updatedMs)?Math.max(0,Math.floor((now-updatedMs)/1000)):null,
    setupAgeSec:Number.isFinite(armedMs)?Math.max(0,Math.floor((now-armedMs)/1000)):null
  };
}

// Projects the CURRENT campaign from the reconciled event stream.
export function projectCampaign(events){
  let c=null;
  for(const e of sortEvents(events)){
    if(c&&e.campaignId===c.campaignId&&['ASTRA','LIFESTYLE_NATIVE'].includes(e.strategyOwner))c.strategyOwner=e.strategyOwner;
    switch(e.type){
      case 'CAMPAIGN_START':
        c={campaignId:e.campaignId||null,strategyOwner:e.strategyOwner==='ASTRA'?'ASTRA':'LIFESTYLE_NATIVE',direction:e.direction>0?'BUY':e.direction<0?'SELL':null,
           startedAt:e.ts,state:'ACTIVE',layers:Number(e.layers||1),signature:e.signature||null,
           entryPrice:e.entryPrice??null,targetEquity:e.targetEquity??null,cycleStart:e.cycleStart??null,
           setupId:e.setupId||null,bosKind:e.bosKind||null,score:e.score??null,
           scoreFloorGivenMandatory:e.scoreFloorGivenMandatory??null,
           closingOutcome:null,closingReason:null,earnedFloorPct:0,lastEventAt:e.ts};
        break;
      case 'CAMPAIGN_RECOVERED':
        if(!c)c={campaignId:e.campaignId||null,strategyOwner:e.strategyOwner==='ASTRA'?'ASTRA':'LIFESTYLE_NATIVE',direction:e.direction>0?'BUY':e.direction<0?'SELL':null,
                 startedAt:e.ts,state:e.campaignState==='CLOSING'?'CLOSING':'ACTIVE',layers:Number(e.layers||0),
                 signature:e.signature||'RECOVERED',anchorsKnown:e.anchorsKnown!==false,lastEventAt:e.ts};
        break;
      case 'LAYER_OPEN':
        if(c){c.layers=Number(e.layer||c.layers);c.lastEventAt=e.ts;c.basketVolume=e.basketVolume??c.basketVolume}
        break;
      case 'PROFIT_FLOOR_EARNED':
        if(c){c.earnedFloorPct=Number(e.earnedFloorPct||c.earnedFloorPct||0);c.lastEventAt=e.ts}
        break;
      case 'CLOSING_REQUESTED':
        if(c){c.state='CLOSING';c.closingOutcome=e.outcome||null;c.closingReason=e.reason||null;c.lastEventAt=e.ts}
        break;
      case 'CLOSE_RETRY': case 'CLOSE_STALLED':
        if(c){c.state='CLOSING';c.remainingPositions=Number(e.remainingPositions||0);
              c.closeAttempts=Number(e.attempts||0);c.stalled=e.type==='CLOSE_STALLED';c.lastEventAt=e.ts}
        break;
      case 'CAMPAIGN_END':
        c=null;
        break;
    }
  }
  return c;
}
export function decorateCampaign(projected, hb={}, lastSeen=null){
  if(!projected && !(hb && (hb.campaign_active||hb.campaignActive))) return null;
  const c=projected?{...projected}:{};
  if(['ASTRA','LIFESTYLE_NATIVE'].includes(hb.strategy_owner||hb.strategyOwner))c.strategyOwner=hb.strategy_owner||hb.strategyOwner;
  if(!projected){
    c.campaignId=hb.campaign_id||hb.campaignId||null;
    c.state=String(hb.campaign_state||hb.campaignState||'ACTIVE');
    c.layers=numOrNull(hb.layers);
    c.source='HEARTBEAT';
    c.direction=null;
  }
  const startEquity=numOrNull(c.cycleStart??c.startEquity);
  const hbEquity=numOrNull(hb.equity);
  const hbBalance=numOrNull(hb.balance);
  const currentEquity=hbEquity;
  const floatingFromHb=(hbEquity!=null && startEquity!=null)?hbEquity-startEquity
    :(hbEquity!=null && hbBalance!=null)?hbEquity-hbBalance:null;
  const target=numOrNull(c.targetEquity);
  const profitPct=(startEquity>0 && currentEquity!=null)?((currentEquity-startEquity)/startEquity)*100:null;
  const progressPct=(startEquity!=null && target!=null && target>startEquity && currentEquity!=null)
    ? ((currentEquity-startEquity)/(target-startEquity))*100 : null;
  const totalVolume=numOrNull(c.basketVolume ?? hb.basket_volume ?? hb.basketVolume);
  const layers=numOrNull(c.layers ?? hb.layers);
  return {
    campaignId:c.campaignId||null,
    direction:c.direction||null,
    state:c.state||null,
    campaignState:c.state||null,
    closingState:c.state==='CLOSING'?c.state:null,
    startedAt:c.startedAt||null,
    layers,
    firstEntry:numOrNull(c.entryPrice??c.firstEntryPrice),
    startEquity,
    currentEquity,
    floatingPL:floatingFromHb,
    profitPct,
    targetEquity:target,
    progressPct,
    totalVolume,
    basketVolume:totalVolume,
    profitFloor:numOrNull(c.earnedFloorPct),
    setupId:c.setupId||null,
    bosKind:c.bosKind||null,
    lastLiveUpdate:lastSeen||c.lastEventAt||null,
    lastEventAt:c.lastEventAt||null,
    signature:c.signature||null,
    anchorsKnown:c.anchorsKnown,
    source:c.source||'EVENTS'
  };
}
export function projectAck(events){
  let ack={revision:0,status:null,at:null,appliedRevision:0,configHash:null};
  for(const e of sortEvents(events)){
    if(e.type!=='COMMAND_ACK')continue;
    const rev=Number(e.revision||0);
    if(rev>=ack.revision)ack={revision:rev,status:e.status||'ACK',at:e.ts,
      appliedRevision:Number(e.appliedRevision||rev),configHash:e.configHash||null};
  }
  return ack;
}
export function buildHistory(events,limit=50){
  const sorted=sortEvents(events);
  const starts={};
  const out=[];
  for(const e of sorted){
    if(e.type==='CAMPAIGN_START'&&e.campaignId)starts[e.campaignId]=e;
    if(e.type!=='CAMPAIGN_END')continue;
    const s=starts[e.campaignId];
    out.push({
      campaignId:e.campaignId,direction:e.direction>0?'BUY':e.direction<0?'SELL':null,
      startedAt:s?.ts||null,endedAt:e.ts,layers:e.layers,outcome:e.outcome,reason:e.reason,
      mfe:e.mfe??null,mae:e.mae??null,
      realisedNet:e.realisedNet??null,realisedCommission:e.realisedCommission??null,
      realisedSwap:e.realisedSwap??null,finalBalance:e.finalBalance??null,
      earnedFloorPct:e.earnedFloorPct??null,closeAttempts:e.closeAttempts??null
    });
  }
  return out.reverse().slice(0,limit);
}

//======================= sessions =====================================
function b64u(buf){return buf.toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}
function fromB64u(s){return Buffer.from(s.replace(/-/g,'+').replace(/_/g,'/'),'base64')}
function sign(p){return b64u(crypto.createHmac('sha256',SESSION_SECRET).update(p).digest())}
function makeSession(licenseKey){
  const now=Date.now(),p=b64u(Buffer.from(JSON.stringify({lic:licenseKey,iat:now,exp:now+SESSION_TTL_MS})));
  return p+'.'+sign(p);
}
function verifySession(token){
  if(!token)return null;
  const i=token.lastIndexOf('.');if(i<0)return null;
  const p=token.slice(0,i),sig=token.slice(i+1),exp=sign(p);
  const a=Buffer.from(sig),b=Buffer.from(exp);if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return null;
  let x;try{x=JSON.parse(fromB64u(p).toString('utf8'))}catch{return null}
  return x.exp&&Date.now()<x.exp?x:null;
}
function cookies(req){
  const out={};for(const part of String(req.headers.cookie||'').split(';')){
    const i=part.indexOf('=');if(i>0)out[part.slice(0,i).trim()]=decodeURIComponent(part.slice(i+1).trim());
  }return out;
}
function setSession(res,t){res.setHeader('Set-Cookie',`apex_session=${encodeURIComponent(t)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS/1000)}`)}
function clearSession(res){res.setHeader('Set-Cookie','apex_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0')}

export function classifyMt5(lastSeen){
  if(!lastSeen)return 'DISCONNECTED';
  const a=(Date.now()-Date.parse(lastSeen))/1000;
  return a<45?'CONNECTED':a<180?'STALE':'DISCONNECTED';
}
function newerIso(a,b){
  const ta=a?Date.parse(a):NaN,tb=b?Date.parse(b):NaN;
  if(!Number.isFinite(ta))return Number.isFinite(tb)?b:null;
  if(!Number.isFinite(tb))return a;
  return ta>=tb?a:b;
}
function humanEvent(e){
  const d=e.direction>0?'BUY':e.direction<0?'SELL':'';
  const sd=e.setupDir>0?'BUY':e.setupDir<0?'SELL':e.watchDir>0?'BUY':e.watchDir<0?'SELL':'';
  switch(e.type){
    case 'WATCH_ARMED':return `Potential ${e.watchDir>0?'BUY':'SELL'} reversal setup detected`;
    case 'SETUP_SCORE':return null;
    case 'SETUP_CONFIRMED':return `${sd||'Setup'} confirmed at ${Number(e.score||0).toFixed(0)}/${Number(e.requiredScore||0).toFixed(0)} — submitting`;
    case 'SETUP_EXPIRED':return `${sd||'Setup'} expired — watch timeout reached; scanning resumed`;
    case 'SETUP_INVALIDATED':return `${sd||'Setup'} invalidated — price made a new extreme; scanning resumed`;
    case 'SETUP_CONSUMED':return `${sd||'Setup'} setup consumed by campaign`;
    case 'SETUP_CANCELLED':return `Setup cancelled — ${e.cancelReason||'no longer valid'}`;
    case 'SETUP_LOCATED':return `Legacy retest build event — setup location stored`;
    case 'WATCH_EXTREME_UPDATED':return `Watched extreme updated`;
    case 'ORDER_PENDING':return `Broker accepted the order as pending — waiting for fill`;
    case 'ORDER_FILLED_LATE':return `Late fill attached to the campaign`;
    case 'ORDER_PENDING_CLEARED':return `Pending order cleared — ${e.reason||''}`;
    case 'CAMPAIGN_START':return `${d} campaign started`;
    case 'LAYER_OPEN':return `Market confirmed continuation — added position ${e.layer}`;
    case 'ENTRY_REJECTED_AT_GATE':return `Entry skipped at the final price check — ${e.reason||''}`;
    case 'ADD_BLOCKED':return `Addition skipped — ${e.reason||''}`;
    case 'ORDER_REJECTED':return `Broker rejected the order — retcode ${e.retcode||''}`;
    case 'SIZING_MODEL_REJECTED':return `NORMAL sizing rejected by live server — tier preserved, no semantic step-down`;
    case 'ORDER_UNCONFIRMED':return `Order not confirmed by the broker — ${e.detail||''}`;
    case 'CLOSING_REQUESTED':return `Closing the basket — ${e.reason||e.outcome||''}`;
    case 'CLOSE_RETRY':return `Close retry — ${e.remainingPositions||0} position(s) still open`;
    case 'CLOSE_STALLED':return `Close STILL failing — ${e.remainingPositions||0} position(s) open, campaign held in CLOSING`;
    case 'PROFIT_FLOOR_EARNED':return `Profit floor raised to +${e.earnedFloorPct}%`;
    case 'CAMPAIGN_END':return `${d} campaign ended — ${e.outcome||'closed'}`;
    case 'CAMPAIGN_RECOVERED':return 'Apex recovered an open campaign after restart';
    case 'MASTER_SL_MOVED':return 'Master stop moved and verified at the broker';
    case 'MASTER_SL_MOVE_FAIL':return 'Master stop change was REFUSED by the broker';
    default:return null;
  }
}

function recentHumanEvents(events,limit=30){
  const out=[],seen=new Set();
  for(const e of sortEvents(events).slice(-240).reverse()){
    const text=humanEvent(e);
    if(!text)continue;
    const key=[e.type,e.setupId||'',e.campaignId||'',e.layer??'',text].join('|');
    if(seen.has(key))continue;
    seen.add(key);
    out.push({ts:e.ts,type:e.type,text});
    if(out.length>=limit)break;
  }
  return out;
}
function learningShape(events){
  const ends=events.filter(e=>e.type==='CAMPAIGN_END');
  const positive=ends.filter(e=>['TARGET_HIT','PROFIT_FLOOR_HIT'].includes(e.outcome)).length;
  // APEX-AUDIT-026: observation only. There is no trained model and no live adaptation;
  // the adjustments are hard zero and are NOT permitted to become nonzero without an
  // explicitly approved, versioned, out-of-sample-validated model.
  return {schema:5,completedCampaigns:ends.length,positiveOutcomeRate:ends.length?positive/ends.length:0,
    entryScoreAdjustment:0,addScoreAdjustment:0,authority:'OBSERVATION_ONLY',
    adaptationImplemented:false,
    disclaimer:'Apex does not adapt its strategy automatically. These figures describe past campaigns only.',
    bySignature:{},featureInsights:{}};
}
function settingsView(c){return {
  accountProfile:c.accountProfile,targetMode:c.targetMode,targetEquity:c.targetEquity,
  targetMultiplier:c.targetMultiplier,
  normalTargetProfitPct:c.normalTargetProfitPct,baseMarginPct:c.baseMarginPct,
  layerMultiplier:c.layerMultiplier,maxLayers:c.maxLayers,normalL1MarginPct:c.normalL1MarginPct,
  normalL2MarginPct:c.normalL2MarginPct,normalL3PlusMarginPct:c.normalL3PlusMarginPct,
  normalFixedSLGoldMove:c.normalFixedSLGoldMove,normalReferenceLeverage:c.normalReferenceLeverage,
  profitRatchetEnabled:c.profitRatchetEnabled,
  ratchetTriggerPct:c.ratchetTriggerPct,ratchetLockPct:c.ratchetLockPct,ratchetStepPct:c.ratchetStepPct,
  ratchetLockStepPct:c.ratchetLockStepPct,masterBreakEvenEnabled:c.masterBreakEvenEnabled,
  masterBreakEvenTriggerPct:c.masterBreakEvenTriggerPct,recoveryExitEnabled:c.recoveryExitEnabled,
  recoveryExitArmPctOfSL:c.recoveryExitArmPctOfSL,
  maxBasketLots:c.maxBasketLots,minMarginLevelPct:c.minMarginLevelPct,marginReservePct:c.marginReservePct,
  unlimitedSizingNote:'v3.8.7: BOTH profiles use the same layer ladder -- L1 '+c.normalL1MarginPct+'%, L2 '+c.normalL2MarginPct+'%, L3+ '+c.normalL3PlusMarginPct+'% of CURRENT executable capacity, re-derived before every layer. UNLIMITED still establishes that capacity from its own broker/server-proven capacity (no reference leverage, no lot cap). baseMarginPct and layerMultiplier no longer size a layer and are retained for config compatibility only.',
  advanced:{entryScore:c.entryScore,addScore:c.addScore,impulseAtr:c.impulseAtr,sweepAtr:c.sweepAtr,
    rejectionBars:c.rejectionBars,watchExpiryMinutes:c.watchExpiryMinutes,rejectionZoneAtr:c.rejectionZoneAtr,
    addSpacingAtr:c.addSpacingAtr,requireM3Confirm:c.requireM3Confirm,requireM5Context:c.requireM5Context,
    cooldownMinutes:c.cooldownMinutes,learningEnabled:c.learningEnabled,
    learningNote:'OBSERVATION_ONLY. Apex does not adapt live. Adjustments are forced to zero.'}
}}

//======================= dashboard projection =========================
function nativeExecutionView(tx,key,lic,cfg,now=Date.now()){
  const active=licenseStatusFor(lic,now)==='ACTIVE';
  const epoch=bindingEpoch(lic);
  const telemetry=lic?.account?tx.getTelemetry(key,epoch):null;
  const diagnostic=tx.getDiagnostic(key);
  const lastContact=telemetry?.lastNativeContact??null;
  const observed=active?telemetry?.nativeBasket:null;
  const fresh=Boolean(observed&&now-observed.observedAt<=8000&&now>=observed.observedAt);
  const contactFresh=Boolean(active&&lastContact!==null&&now>=lastContact&&now-lastContact<=8000);
  const lastGrant=diagnostic?.lastControlAuthorization;
  const grantAt=Date.parse(lastGrant?.at);
  const authorizationCurrent=observed?.controlFresh==null?null:Boolean(active&&lastGrant?.epoch===epoch&&
    lastGrant.revision===Number(lic.commandRevision||0)&&now>=grantAt&&now-grantAt<AUTHORIZATION_VALIDITY_MS);
  const strategy=nativeStrategy(lic?.nativeStrategy),stopLoss=nativeStopLoss(lic?.nativeStopLoss);
  const native=fresh?observed:null;
  const control=nativeControlState(native,cfg?.armed===true,strategy,{stopLoss,authorizationCurrent});
  return {native,observed,fresh,lastContact,contactFresh,control,strategy,stopLoss,diagnostic,epoch,telemetry};
}
function adminExecutionHealth(tx,key,lic){
  let config;
  try{config=configFrom(tx,key,lic);}
  catch(error){if(error.message!=='CONFIGURATION_UNAVAILABLE')throw error;}
  const view=nativeExecutionView(tx,key,lic,config);
  const {native,control,diagnostic,epoch}=view;
  const sameBinding=diagnostic?.lastSuccessfulAuthorization?.epoch===epoch;
  return {
    broker:view.observed?.broker??view.telemetry?.broker??null,
    accountMode:view.observed?.environment??null,
    eaVersion:view.observed?.eaVersion??view.telemetry?.eaVersion??null,
    lastTerminalContact:view.lastContact??view.telemetry?.lastSeen??null,
    lastSuccessfulAuthorization:sameBinding?diagnostic.lastSuccessfulAuthorization:null,
    lastFailedAuthorization:diagnostic?.lastFailedAuthorization??null,
    latestDiagnostic:diagnostic?.latestDiagnostic??null,
    dashboardArmed:config?.armed??null,
    terminalExecutionAllowed:control.terminalPermission,
    authorizationFresh:control.authorizationFresh,
    remoteArmed:control.remoteArmed,
    desiredStrategy:view.strategy,appliedStrategy:native?.strategy??null,
    outlookAvailability:config?control.strategies.outlook:null,pullbackAvailability:config?control.strategies.pullback:null,
    desiredStopLoss:view.stopLoss,appliedStopLoss:native?.stopLossMode??null,
    terminalDiagnostic:native?.pullbackDiagnostic??native?.diagnostic??null,
    lastMarketObservation:view.telemetry?.lastMarketObservation??null,
    lastAcknowledgedConfiguration:view.telemetry?.lastConfigObservation??null,
    lastReportedPermission:view.telemetry?.lastPermissionObservation??null,
    lastReportedPosition:view.telemetry?.lastPositionObservation??null
  };
}
async function buildMe(key){
  const nativePreview=APEX4_NATIVE_PREVIEW;
  const [release,outlook]=await Promise.all([
    RELEASE_STORE.status(),
    nativePreview&&bridgeConfigured()?publicOutlook():{status:'BRIDGE_NOT_CONFIGURED',signal:null}
  ]);
  const outlookKnowledge=nativePreview?{source:'XAUCLOUD_PUBLIC_OUTLOOK',...outlook}:null;
  const {lic,status,cfg,view}=licenseStore.read(tx=>{
    const current=tx.getLicense(key);
    const status=licenseStatusFor(current);
    const cfg=status==='ACTIVE'?configFrom(tx,key,current):initialConfig;
    const lic=withCurrentTelemetry(current,tx.getTelemetry(key,bindingEpoch(current)));
    return {lic,status,cfg,view:APEX4_NATIVE_PREVIEW?nativeExecutionView(tx,key,current,cfg):null};
  });
  const desiredHash=configHash(cfg);
  const native=view?.native,nativeFresh=view?.fresh===true;
  const nativeMode=view?.strategy;
  const marketAnalysis=nativePreview?explainNativeMarket({basket:view.observed,fresh:nativeFresh,strategy:nativeMode,
    outlook:outlookKnowledge,armed:cfg.armed===true,control:view.control}):null;
  const candidate=nativePreview?{mode:'APEX4_NATIVE_BASKET',status:nativeFresh?(native.terminalArmed===true?'ARMED':native.terminalArmed===false?'DISARMED':'AWAITING_ARM_ACK'):'AWAITING_NATIVE_TERMINAL',
    strategy:nativeMode,appliedStrategy:native?.strategy??null,
    stopLoss:view.stopLoss,appliedStopLoss:native?.stopLossMode??null,stopLossControl:native?.stopLossControl??null,
    fresh:nativeFresh,basket:native,control:view.control,hoursWAT:PUBLIC_OUTLOOK_HOURS,
    outlookKnowledge,marketAnalysis,
    execution:'LIVE_AND_DEMO',accountEnvironment:native?.environment??null,modelExecution:false}
    :APEX4_PREVIEW?await apex4Runtime().then(m=>m.dashboardStatus(key,lic?.account)).catch(()=>({mode:'APEX4_DEMO',status:'ENGINE_UNAVAILABLE',fresh:false,modelExecution:false})):null;
  const base={key,status,account:lic?.account||null,lastAccount:lic?.lastAccount||null,
    accountProfile:cfg.accountProfile,licenseTier:lic?.licenseTier||lic?.accountProfile||null,
    unlimitedEntitled:licenseAllowsUnlimited(lic),
    expiresAt:lic?.expiresAt||null,customer:lic?.customer||null};
  if(status!=='ACTIVE')
    return {license:base,release,candidate,dataAvailable:false,armed:false,mt5:{status:'DISCONNECTED',lastSeen:null},
      settings:settingsView(cfg),learning:learningShape([]),
      bridge:{configured:bridgeConfigured(),ok:false,reason:'LICENSE_'+status,sync:bridgeSyncState}};

  if(nativePreview){
    const at=nativeFresh?new Date(native.observedAt).toISOString():null;
    return {license:base,release,candidate,dataAvailable:nativeFresh,waitingForFirstContact:view.lastContact===null,
      armed:cfg.armed,mt5:{status:view.contactFresh?'CONNECTED':view.lastContact!==null?'STALE':'DISCONNECTED',
        lastSeen:view.lastContact!==null?new Date(view.lastContact).toISOString():null},
      control:{desired:{armed:cfg.armed,revision:Number(lic.commandRevision||0)},applied:{...view.control,asOf:at}},
      account:{account:lic.account||null,currency:native?.currency??null,leverage:nativeFresh?native.leverage??null:null,balance:nativeFresh?native.balance:null,broker:nativeFresh?native.broker:null,equity:nativeFresh?native.equity:null,freeMargin:nativeFresh?native.freeMargin:null,
        openPositions:nativeFresh?native.positions:null,asOf:at},
      campaign:null,history:[],recentHuman:[],settings:settingsView(cfg),learning:learningShape([]),
      astra:await ASTRA.status(key).catch(()=>({status:'AI_ERROR',hasKey:false})),
      bridge:{configured:bridgeConfigured(),ok:!['BRIDGE_NOT_CONFIGURED','BRIDGE_UNAVAILABLE'].includes(candidate.outlookKnowledge.status),reason:candidate.outlookKnowledge.status}};
  }
  const bridge=await readBridgeStatusSafe(key);
  const remote=bridge.data;
  const rawHeartbeat=remote?.heartbeat&&typeof remote.heartbeat==='object'?remote.heartbeat:null;
  const reportedAccount=String(rawHeartbeat?.account_number||remote?.license?.account||'').trim();
  const remoteAt=remote?.mt5?.lastSeen||null;
  const associationValid=lic.account
    ?reportedAccount===String(lic.account).trim()&&(!lic.activatedAt||Date.parse(remoteAt)>=Date.parse(lic.activatedAt))
    :bindingEpoch(lic)===0;
  const remoteLastSeen=associationValid?remoteAt:null;
  const lastSeen=newerIso(remoteLastSeen,lic.lastSeen||null);
  const mt5=classifyMt5(lastSeen);
  const hb=associationValid?rawHeartbeat:null;
  const remoteAccount=associationValid?String(remote?.license?.account||'').trim():'';

  // APEX-AUDIT-017: ingest the canonical page into the durable local log, then project
  // from the FULL reconciled log rather than from the remote's latest-60 window.
  const all=await allEvents();
  const known=new Set(all.map(e=>e.eventId||eventId(e)));
  const canonicalMissing=await readBridgeEventsUntilKnown(key,known).catch(()=>[]);
  const remotePage=canonicalMissing.length?canonicalMissing:(remote?.recentEvents||[]);
  const ingested=await ingestRemoteEvents(key,remotePage,known);
  const merged=ingested?await allEvents():all;
  const acct=lic.lastAccount||lic.account||remoteAccount||'';
  const events=merged.filter(e=>{
    const eventKey=normalizeLicense(e.license||e.license_key||'');
    const eventAccount=String(e.account||e.account_number||'').trim();
    if(eventKey!==key)return false;
    if(acct&&eventAccount&&eventAccount!==String(acct))return false;
    return true;
  });

  const campaign=decorateCampaign(projectCampaign(events),hb||{},lastSeen);
  const setupStatus=projectSetupStatus(events);
  const ack=projectAck(events);

  const desiredRevision=Number(lic.commandRevision||0);
  const appliedRevision=Number(hb?.applied_revision??lic.appliedRevision??ack.appliedRevision??0);
  const appliedHash=String(hb?.config_hash||lic.appliedConfigHash||ack.configHash||'');
  const known3=(v)=>v===null||v===undefined?null:v;

  console.log(`APEX_BRIDGE_STATUS_CHECK license=${maskLicense(key)} bridgeOk=${bridge.ok} heartbeatFound=${Boolean(remoteLastSeen)} ageSec=${remoteLastSeen?Math.max(0,Math.round((Date.now()-Date.parse(remoteLastSeen))/1000)):'n/a'} resolved=${mt5} ingested=${ingested}`);

  // APEX-AUDIT-018: a heartbeat is NOT proof the strategy engine can trade. Desired,
  // applied, connectivity and trading readiness are four separate, honestly-labelled facts.
  const terminalConnected=known3(hb?.mt5_connected??lic.terminalConnected);
  const terminalTradeAllowed=known3(hb?.trading_allowed??lic.terminalTradeAllowed);
  const eaTradeAllowed=known3(hb?.algo_trading??lic.eaTradeAllowed);
  const preflightBlock=String(hb?.preflight_block||lic.preflightBlock||'');
  const observerOnly=Boolean(hb?.observer_only??lic.observerOnly);
  const readyToTrade=(mt5==='CONNECTED')&&terminalConnected===true&&terminalTradeAllowed===true&&
                     eaTradeAllowed===true&&!observerOnly&&preflightBlock===''&&cfg.armed===true;

  return {
    license:base,release,candidate,dataAvailable:Boolean(lastSeen),waitingForFirstContact:!lastSeen,
    armed:cfg.armed,accountProfile:cfg.accountProfile,
    mt5:{status:mt5,lastSeen:lastSeen||null},
    // desired vs applied vs unknown, never merged into a single "armed" light
    control:{
      desired:{armed:cfg.armed,revision:desiredRevision,configHash:desiredHash},
      applied:{revision:appliedRevision||null,configHash:appliedHash||null,
               asOf:lastSeen||null,
               inSync:appliedRevision>0?appliedRevision===desiredRevision:null},
      ack:{revision:ack.revision||0,status:ack.status,at:ack.at}
    },
    readiness:{
      readyToTrade,
      terminalConnected,terminalTradeAllowed,eaTradeAllowed,
      observerOnly,preflightBlock:preflightBlock||null,
      scanGate:String(hb?.scan_gate||lic.scanGate||'')||null,
      openPositions:known3(hb?.open_positions??lic.openPositions),
      basketVolume:known3(hb?.basket_volume??lic.basketVolume),
      freeMargin:known3(hb?.free_margin??lic.freeMargin),
      marginLevel:known3(hb?.margin_level??lic.marginLevel),
      note:'A heartbeat only proves the EA process is reachable. readyToTrade additionally requires broker trading permission, an applied config and an armed state.'
    },
    command:{revision:desiredRevision,pending:lic.pendingCommand||null,
      lastAckRevision:Number(ack.revision||lic.lastAckRevision||0),
      lastAckStatus:ack.status||lic.lastAckStatus||null,
      lastAckAt:ack.at||lic.lastAckAt||null},
    account:{
      account:String(hb?.account_number||remoteAccount||lic.lastAccount||lic.account||'')||null,
      broker:hb?.broker_server||lic.broker||null,
      server:hb?.broker_server||lic.server||null,
      currency:lic.currency||null,
      balance:known3(hb?.balance??lic.balance),
      equity:known3(hb?.equity??lic.equity),
      freeMargin:known3(hb?.free_margin??lic.freeMargin),
      marginLevel:known3(hb?.margin_level??lic.marginLevel),
      openPositions:known3(hb?.open_positions??lic.openPositions),
      asOf:lastSeen||null,
      tradeMode:known3(lic.tradeMode)
    },
    campaign,setupStatus,history:buildHistory(events),learning:learningShape(events),
    astra:await ASTRA.status(key).catch(()=>({status:'AI_ERROR',lastFallbackReason:'ASTRA_STORAGE_UNAVAILABLE'})),
    recentHuman:recentHumanEvents(events,30),
    effectiveConfig:{
      eaVersion:hb?.ea_version||lic.eaVersion||null,
      buildId:hb?.build_id||lic.buildId||null,
      expectedEaVersion:MANIFEST.eaVersion,
      configSource:remote?'XAUCLOUD_BRIDGE':'REMOTE/CACHED_LOCAL',
      appliedRevision:appliedRevision||null,appliedConfigHash:appliedHash||null,
      desiredRevision,desiredConfigHash:desiredHash,
      asOf:lastSeen||lic.lastSeen||null,
      l1MarginPct:cfg.normalL1MarginPct,l2MarginPct:cfg.normalL2MarginPct,
      l3PlusMarginPct:cfg.normalL3PlusMarginPct,takeProfitPct:cfg.normalTargetProfitPct,
      fixedSLGoldMove:cfg.normalFixedSLGoldMove,beEnabled:cfg.masterBreakEvenEnabled,
      beTriggerPct:cfg.masterBreakEvenTriggerPct,recoveryExitEnabled:cfg.recoveryExitEnabled,
      recoveryArmPctOfSL:cfg.recoveryExitArmPctOfSL,ratchetEnabled:cfg.profitRatchetEnabled,
      ratchetTriggerPct:cfg.ratchetTriggerPct,ratchetLockPct:cfg.ratchetLockPct,
      ratchetStepPct:cfg.ratchetStepPct,ratchetLockStepPct:cfg.ratchetLockStepPct
    },
    settings:settingsView(cfg),
    bridge:{
      configured:bridgeConfigured(),ok:bridge.ok,reason:bridge.ok?null:bridge.reason,
      heartbeatFound:Boolean(remoteLastSeen),
      heartbeatAgeSec:remoteLastSeen?Math.max(0,Math.round((Date.now()-Date.parse(remoteLastSeen))/1000)):null,
      resolvedState:mt5,license:maskLicense(key),
      sync:{status:bridgeSyncState.status,error:bridgeSyncState.error,finishedAt:bridgeSyncState.finishedAt},
      eventsIngested:ingested
    }
  };
}
function genLicense(){
  const seg=()=>crypto.randomBytes(3).toString('hex').toUpperCase();
  return `APEX-${seg()}-${seg()}-${seg()}`;
}

async function notificationSession(req,res){
  const s=verifySession(cookies(req).apex_session);
  if(!s){json(res,401,{error:'no_session'});return null}
  const status=licenseStatusFor(licenseStore.getLicense(s.lic));
  if(status!=='ACTIVE'){clearSession(res);json(res,401,{error:'license_not_active',reason:status});return null}
  return s;
}
function adminOk(req){
  const supplied=String(req.headers.authorization||'');
  const expected=`Bearer ${ADMIN_TOKEN}`;
  const a=Buffer.from(supplied),b=Buffer.from(expected);
  return a.length===b.length&&crypto.timingSafeEqual(a,b);
}
// Config responses: validated config FIRST, server-derived identity attached AFTER, so
// a stored key can never spoof licenseStatus/commandRevision/configHash (APEX-AUDIT-019).
function configEnvelope(cfg,{commandRevision=0,extra={}}={}){
  return {...clean(cfg),
    ok:true,schema:CONFIG_SCHEMA,licenseStatus:'ACTIVE',
    commandRevision:Number(commandRevision||0),configHash:configHash(clean(cfg)),
    serverTime:new Date().toISOString(),...extra};
}

const AUTHORIZATION_VALIDITY_MS=15_000;
const NATIVE_REQUEST_BUDGET_MS=780;
const nativeObservations=[];
let nativeObservationTimer;

function diagnosticIdentity(key){
  return crypto.createHmac('sha256',SESSION_SECRET).update(key).digest('hex').slice(0,20);
}
function diagnosticAccount(account){
  return /^\d{1,20}$/.test(account)?account:(account?diagnosticIdentity(account):null);
}
function scheduleNativeFlush(delay=25){
  if(nativeObservationTimer)return;
  nativeObservationTimer=setTimeout(()=>{
    nativeObservationTimer=null;
    const batch=nativeObservations.slice(0,256);
    const chat=[];
    try{
      licenseStore.write(tx=>{
        for(const {key,record,grant,contact,snapshot,receivedAt,controlOnly,signalAlert,reportedQuoteAt} of batch){
          const lic=tx.getLicense(key);
          if(!lic)continue;
          const diagnostic=tx.getDiagnostic(key)||{};
          if(!diagnostic.latestDiagnostic||record.at>=diagnostic.latestDiagnostic.at)
            diagnostic.latestDiagnostic=record;
          if(record.reason!=='AUTHORIZATION_SUCCESS'){
            if(!diagnostic.lastFailedAuthorization||record.at>=diagnostic.lastFailedAuthorization.at)
              diagnostic.lastFailedAuthorization=record;
          }
          const epoch=bindingEpoch(lic);
          if(grant&&epoch===grant.epoch&&String(lic.account||'').trim()===grant.account&&licenseStatusFor(lic)==='ACTIVE'){
            if(!diagnostic.lastSuccessfulAuthorization||record.at>=diagnostic.lastSuccessfulAuthorization.at)
              diagnostic.lastSuccessfulAuthorization={...record,epoch:grant.epoch,revision:grant.revision,armed:grant.armed};
            // Only a control poll renews an armed v4.116 grant. A pause is applied from either endpoint.
            if((controlOnly||!grant.armed)&&(!diagnostic.lastControlAuthorization||record.at>=diagnostic.lastControlAuthorization.at))
              diagnostic.lastControlAuthorization={...record,epoch:grant.epoch,revision:grant.revision,armed:grant.armed};
            const previous=tx.getTelemetry(key,epoch);
            const next=mergeNativeObservation(previous,snapshot,{account:grant.account,startedAt:receivedAt,controlOnly,reportedQuoteAt});
            if(next){
              tx.setTelemetry(key,epoch,next);
              if(next.nativeBasket===snapshot){
                const alert=nativePositionAlert(previous?.nativeBasket,snapshot,{license:key,account:grant.account});
                if(alert)tx.enqueueNativeAlert(alert);
                chat.push({key,snapshot,epoch});
              }
            }
            if(signalAlert)tx.enqueueNativeAlert(signalAlert);
          }else if(contact&&epoch===contact.epoch&&String(lic.account||'').trim()===contact.account&&licenseStatusFor(lic)==='ACTIVE'){
            const telemetry=tx.getTelemetry(key,epoch)||{};
            if(receivedAt>(telemetry.lastNativeContact??0)){
              tx.setTelemetry(key,epoch,{...telemetry,lastNativeContact:receivedAt,
                lastSeen:new Date(receivedAt).toISOString(),lastAccount:contact.account});
            }
          }
          tx.setDiagnostic(key,diagnostic);
        }
      });
      nativeObservations.splice(0,batch.length);
      for(const {key,snapshot,epoch} of chat)nativeBackground.observe(key,snapshot,epoch);
      nativeBackground.start();
    }catch{
      scheduleNativeFlush(250);
      return;
    }
    if(nativeObservations.length)scheduleNativeFlush();
  },delay);
  nativeObservationTimer.unref();
}
const diagnosticLog=new Map();
function queueNativeDiagnostic(entry){
  if(entry.record.reason!=='AUTHORIZATION_SUCCESS'){
    const license=entry.key?diagnosticIdentity(entry.key):null;
    const group=entry.record.reason+'|'+license;
    const now=Date.now();
    if(!diagnosticLog.has(group)||now-diagnosticLog.get(group)>60_000){
      diagnosticLog.set(group,now);
      if(diagnosticLog.size>512)diagnosticLog.delete(diagnosticLog.keys().next().value);
      console.warn(JSON.stringify({type:'APEX_NATIVE_AUTHORIZATION',license,...entry.record}));
    }
  }
  if(!entry.key)return;
  if(nativeObservations.length>=4096){
    nativeObservations.shift();
    if(!diagnosticLog.has('OBSERVATION_QUEUE_FULL')){
      console.warn('APEX_NATIVE_OBSERVATION_QUEUE_FULL');
      diagnosticLog.set('OBSERVATION_QUEUE_FULL',Date.now());
    }
  }
  nativeObservations.push(entry);
  scheduleNativeFlush();
}
function nativeRequestBody(req,timeoutMs){
  return new Promise((resolve,reject)=>{
    let bytes=0;
    const chunks=[];
    const timer=setTimeout(()=>fail('REQUEST_TIMEOUT',408),timeoutMs);
    const cleanup=()=>{
      clearTimeout(timer);
      req.off('data',data);req.off('end',end);req.off('error',error);req.off('aborted',error);
    };
    const fail=(reason,status)=>{
      cleanup();
      reject(Object.assign(new Error(reason),{httpStatus:status}));
      req.resume();
    };
    const error=()=>fail('INVALID_BASKET_STATUS',400);
    const data=chunk=>{
      bytes+=chunk.length;
      if(bytes>2_000_000)return fail('INVALID_BASKET_STATUS',413);
      chunks.push(chunk);
    };
    const end=()=>{
      cleanup();
      try{resolve(bytes?JSON.parse(Buffer.concat(chunks).toString('utf8')):{});}
      catch{reject(Object.assign(new Error('INVALID_BASKET_STATUS'),{httpStatus:400}));}
    };
    req.on('data',data);req.once('end',end);req.once('error',error);req.once('aborted',error);
  });
}
function nativeAuthorization(key,account,previous=null){
  const readState=(tx,claim=false)=>{
    const current=previous?currentEa(tx,previous):checkEa(tx,key,account,{claim});
    if(!current.ok)return current;
    const {lic}=current;
    let saved;
    try{saved=storedConfig(tx,key,lic);}
    catch(error){
      if(error.message==='CONFIGURATION_UNAVAILABLE'&&lic.account)
        error.contact={epoch:current.epoch,account};
      throw error;
    }
    const armed=Object.hasOwn(saved??{},'armed')?validateField('armed',saved.armed).value===true:initialConfig.armed===true;
    return {...current,armed,revision:Number(lic.commandRevision||0),
      strategy:nativeStrategy(lic.nativeStrategy),stopLoss:nativeStopLoss(lic.nativeStopLoss)};
  };
  const state=licenseStore.read(readState);
  if(previous||!state.ok||String(state.lic.account||'').trim())return state;
  return licenseStore.write(tx=>readState(tx,true));
}
async function handleNativeOutlook(req,res,controlOnly){
  const started=performance.now();
  const receivedAt=Date.now();
  let key='',account='';
  const send=(status,text,reason,extra={})=>{
    if(res.destroyed||res.writableEnded)return;
    const record={reason,at:new Date().toISOString(),status,latencyMs:Math.round((performance.now()-started)*100)/100,
      account:diagnosticAccount(account)};
    if(reason)res.once('finish',()=>setImmediate(()=>queueNativeDiagnostic({key,record,receivedAt,controlOnly,...extra})));
    if(controlOnly)res.setHeader('X-Apex-Control','1');
    if(status===408)res.setHeader('Connection','close');
    res.writeHead(status,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store'});
    res.end(text);
  };
  if(!APEX4_NATIVE_PREVIEW)return send(503,'NONE|CANDIDATE_DISABLED');
  // Aggregate abuse control uses the actual peer to avoid trusting spoofable
  // forwarded IPs on this route. A second quota is scoped to the license alone.
  if(!throttle('native-peer',req.socket.remoteAddress||'unknown',12_000)){
    req.resume();
    return send(429,'NONE|RATE_LIMITED','RATE_LIMITED');
  }
  let b;
  try{b=await nativeRequestBody(req,NATIVE_REQUEST_BUDGET_MS-180);}
  catch(error){return send(error.httpStatus||400,'NONE|'+error.message,error.message);}
  key=typeof b?.license==='string'&&b.license.length<=160?normalizeLicense(b.license):'';
  account=String(b?.account||'').trim().slice(0,64);
  if(!NATIVE_ACCOUNT_MODES.includes(b?.environment))
    return send(403,'NONE|UNSUPPORTED_ACCOUNT_MODE','UNSUPPORTED_ACCOUNT_MODE');
  const compatible=NATIVE_STRATEGIES.includes(b.strategy);
  const snapshot=compatible?nativeBasketStatus(b,receivedAt,false):null;
  if(compatible&&!snapshot)return send(400,'NONE|INVALID_BASKET_STATUS','INVALID_BASKET_STATUS');
  try{
    // Legacy terminals that cannot acknowledge strategy selection remain disarmed.
    let state=compatible?nativeAuthorization(key,account):validateEa(key,account,{claim:false});
    if(!state.ok)return send(403,'NONE|NOT_BOUND',state.status);
    if(!throttle('native-license',key,180))
      return send(429,'NONE|RATE_LIMITED','RATE_LIMITED');
    if(!compatible)return send(200,'NONE|NOT_ARMED');
    let result=null;
    const hasOutlook=mode=>mode==='BOTH'||mode==='OUTLOOK';
    if(!controlOnly&&state.armed&&hasOutlook(state.strategy)){
      const remaining=Math.floor(NATIVE_REQUEST_BUDGET_MS-175-(performance.now()-started));
      result=bridgeConfigured()&&remaining>0
        ?await publicOutlook({signal:AbortSignal.timeout(Math.min(400,remaining))})
        :{status:bridgeConfigured()?'CANONICAL_OUTLOOK_UNAVAILABLE':'BRIDGE_NOT_CONFIGURED',signal:null};
      // A pause, reset or revocation may have committed during the shared fetch.
      state=nativeAuthorization(key,account,state);
      if(!state.ok)return send(403,'NONE|NOT_BOUND',state.status);
      res.setHeader('X-Apex-Outlook-Status',result.status);
    }
    if(performance.now()-started>=NATIVE_REQUEST_BUDGET_MS)
      return send(503,'NONE|STORAGE_UNAVAILABLE','STORAGE_UNAVAILABLE');
    const now=Date.now();
    const signal=state.armed&&hasOutlook(state.strategy)?result?.signal:null;
    const plan=canonicalStrongBasket(signal,PUBLIC_OUTLOOK_HOURS,now);
    const text=nativeStrategyWire({armed:state.armed,strategy:state.strategy,plan,signal,now,
      stopLoss:snapshot.stopLossControl?state.stopLoss:undefined});
    const signalAlert=text.startsWith('NATIVE|')?nativeSignalAlert(signal,{license:key,account}):null;
    snapshot.armed=state.armed;
    const grant={epoch:state.epoch,account,revision:state.revision,armed:state.armed};
    const reportedQuoteAt=Number.isSafeInteger(b.quote?.atMs)&&b.quote.atMs>0&&b.quote.atMs<=receivedAt+2000
      ?b.quote.atMs:null;
    return send(200,text,'AUTHORIZATION_SUCCESS',{grant,snapshot,signalAlert,reportedQuoteAt});
  }catch(error){
    const reason=error?.message==='CONFIGURATION_UNAVAILABLE'?'CONFIGURATION_UNAVAILABLE':'STORAGE_UNAVAILABLE';
    return send(503,'NONE|'+reason,reason,{contact:error?.contact});
  }
}

//======================= HTTP ========================================
const server=http.createServer(async(req,res)=>{
  try{
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    const u=new URL(req.url,'http://localhost');
    const ip=clientIp(req);

    if(req.method==='GET'&&u.pathname==='/health')
      return json(res,200,{ok:true,service:'xaucloud-apex',
        version:NATIVE_RELEASE?.version??MANIFEST.version,buildId:NATIVE_RELEASE?.buildId??MANIFEST.buildId,eaVersion:NATIVE_RELEASE?.product??MANIFEST.eaVersion,candidateMode:APEX4_NATIVE_PREVIEW?'APEX4_NATIVE_BASKET':APEX4_PREVIEW?'APEX4_DEMO':null,
        configSchema:CONFIG_SCHEMA,webRequestOrigin:NATIVE_RELEASE?APEX_PUBLIC_ORIGIN:MANIFEST.webRequestOrigin,
        bridge:{configured:bridgeConfigured(),sync:bridgeSyncState},
        secretsAcceptableForProduction:secretProblems().length===0,
        dashboardRevision:'v4-execution-health',link:'command-center-style'});

    // Native basket contract: follow the selected XauCloud public STRONG Outlook.
    // Pullbacks remain local; no independent Outlook regrading.
    if(req.method==='POST'&&u.pathname==='/api/apex/v4/native-outlook')
      return await handleNativeOutlook(req,res,u.searchParams.get('control')==='1');

    // Apex v4 candidate is a separate, provider-free backend mode. The stable
    // deployment stays unchanged unless the staging operator enables it.
    if(req.method==='POST'&&['/api/apex/v4/market','/api/apex/v4/events'].includes(u.pathname)){
      const market=u.pathname.endsWith('/market');
      const send=(status,txt)=>{
        if(!market)return json(res,status,{error:txt});
        res.writeHead(status,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store'});
        res.end('NONE|'+txt);
      };
      if(!APEX4_PREVIEW)return send(503,'CANDIDATE_DISABLED');
      const b=await body(req,2e6);
      const v=await validateEa(b.license,b.account,{claim:false});
      if(!v.ok||String(v.lic?.account||'')!==String(b.account||''))return send(403,'NOT_BOUND');
      if(!throttle('apex4-'+(market?'market':'events')+':'+v.key,ip,90,60_000))return send(429,'RATE_LIMITED');
      if(b.environment!=='DEMO')return send(403,'DEMO_ONLY');
      try{
        const runtime=await apex4Runtime();
        if(!market||b.events!==undefined){
          let persisted;
          try{persisted=runtime.recordBrokerEvents(v.key,String(b.account),b.events);}
          catch(error){
            if(/^INVALID_(EVENT|DEAL|ORDER)/.test(String(error?.message??'')))return send(400,'INVALID_BROKER_EVENTS');
            throw error;
          }
          res.setHeader('X-Apex-Events','committed');
          if(!market)return json(res,200,persisted);
        }
        const cfg=await getLicenseConfig(v.key);
        const result=await runtime.analyzeBroker(v.key,String(b.account),b,Date.now(),{armed:cfg.armed===true});
        res.writeHead(200,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store'});
        return res.end(cfg.armed===true?result.text:'NONE|NOT_ARMED');
      }catch{return send(503,'ENGINE_UNAVAILABLE');}
    }
    if(req.method==='POST'&&u.pathname==='/api/admin/apex4/knowledge'){
      if(!APEX4_PREVIEW)return json(res,404,{error:'not_found'});
      if(!adminOk(req))return json(res,401,{error:'unauthorized'});
      const b=await body(req,8192);
      if(!['PROMOTE','ROLLBACK'].includes(b.action)||b.action==='PROMOTE'&&!/^[a-f0-9]{24}$/.test(String(b.versionId??'')))
        return json(res,400,{error:'invalid_knowledge_action'});
      const v=await validateEa(b.license,b.account,{claim:false});
      if(!v.ok||String(v.lic?.account||'')!==String(b.account||''))return json(res,403,{error:'not_bound'});
      try{
        const runtime=await apex4Runtime();
        return json(res,200,runtime.changeLearningKnowledge(v.key,String(b.account),b.action,b.versionId));
      }catch(error){
        if(['VERSION_NOT_VALIDATED','VERSION_POLICY_CHANGED','VERSION_COMPARATOR_CHANGED','NO_ACTIVE_VERSION'].includes(error?.message))return json(res,409,{error:error.message});
        return json(res,503,{error:'learning_unavailable'});
      }
    }

    // --- EA routes. One binding/expiry policy for all of them (APEX-AUDIT-022). ---
    if(u.pathname.startsWith('/api/apex/astra/')){
      const b=req.method==='POST'?await body(req):{};
      // EA credentials are accepted only in POST bodies; never in loggable URLs.
      if(req.method!=='POST')return json(res,405,{status:'AI_ERROR',fallbackReason:'POST_REQUIRED'});
      const v=await validateEa(b.license??b.license_key,b.account??b.account_number);
      if(!v.ok)return json(res,403,{status:'AI_ERROR',fallbackReason:v.status});
      if(u.pathname==='/api/apex/astra/status')
        return json(res,200,await ASTRA.status(v.key));
      if(u.pathname==='/api/apex/astra/decision')
        return json(res,200,await ASTRA.decision(v.key,String(b.requestId||'')));
      if(u.pathname==='/api/apex/astra/market'){
        if(!throttle('astra-market:'+v.key,ip,12,60_000))return json(res,429,{status:'RATE_LIMITED'});
        try{return json(res,200,await ASTRA.observeMarket(v.key,b.snapshot));}
        catch{return json(res,400,{status:'INVALID_MARKET_CONTEXT'});}
      }
      if(u.pathname==='/api/apex/astra/context'){
        if(APEX4_NATIVE_PREVIEW||APEX4_PREVIEW)return json(res,200,{status:'DISABLED',fallbackReason:'APEX4_CHAT_ONLY'});
        if(!throttle('astra-context:'+v.key,ip,40,60_000))return json(res,429,{status:'RATE_LIMITED',fallbackReason:'REQUEST_RATE_LIMIT'});
        try{return json(res,200,await ASTRA.submit(v.key,b.snapshot));}
        catch{return json(res,200,{status:'AI_ERROR',fallbackReason:'INVALID_OR_UNAVAILABLE_CONTEXT'});}
      }
      return json(res,404,{status:'AI_ERROR',fallbackReason:'UNKNOWN_ASTRA_ROUTE'});
    }
    if(req.method==='POST'&&u.pathname==='/api/apex/heartbeat'){
      const b=await body(req),v=await validateEa(b.license??b.license_key,b.account??b.account_number);
      if(!v.ok){
        console.warn(`APEX_HEARTBEAT_DENIED ip=${ip} license=${maskLicense(b.license)} status=${v.status}`);
        return json(res,403,{ok:false,licenseStatus:v.status,armed:false,reason:v.status});
      }
      const {lic,config:cfg}=stampHeartbeat(v,b);
      return json(res,200,configEnvelope(cfg,{commandRevision:Number(lic.commandRevision||0)}));
    }

    if(req.method==='POST'&&u.pathname==='/api/apex/command/ack'){
      const b=await body(req),v=await validateEa(b.license??b.license_key,b.account??b.account_number);
      if(!v.ok)return json(res,403,{ok:false,error:v.status});
      const rev=Number(b.revision||0);
      licenseStore.write(tx=>{
        const lic=requireCurrentEa(tx,v);
        const telemetry=tx.getTelemetry(v.key,v.epoch)||{};
        if(Number.isSafeInteger(rev)&&rev>=Number(telemetry.lastAckRevision||0)){
          telemetry.lastAckRevision=rev;telemetry.lastAckStatus=String(b.status||'ACK').slice(0,64);
          telemetry.lastAckAt=new Date().toISOString();
          const applied=Number(b.appliedRevision??rev);
          if(Number.isSafeInteger(applied)&&applied>=Number(telemetry.appliedRevision||0)&&applied<=Number(lic.commandRevision||0)){
            telemetry.appliedRevision=applied;
            if(b.configHash)telemetry.appliedConfigHash=String(b.configHash).slice(0,64);
          }
          tx.setTelemetry(v.key,v.epoch,telemetry);
        }
      });
      await appendEvent({type:'COMMAND_ACK',license:v.key,account:String(b.account||''),revision:rev,
        status:String(b.status||'ACK'),appliedRevision:Number(b.appliedRevision||rev),configHash:b.configHash||null,
        eventId:b.eventId});
      return json(res,200,{ok:true});
    }

    if(req.method==='POST'&&u.pathname==='/api/apex/event'){
      const b=await body(req),v=await validateEa(b.license??b.license_key,b.account??b.account_number);
      if(!v.ok)return json(res,403,{ok:false,error:v.status});
      stampHeartbeat(v,b);
      const row=await appendEvent({...b,license:v.key});
      return json(res,200,{ok:true,eventId:row.eventId});
    }

    // Compatibility route for an already-attached older EA build. It uses the SAME
    // validateEa() binding/expiry policy -- it can no longer bypass it (APEX-AUDIT-022).
    if(req.method==='GET'&&u.pathname==='/api/ea/config'){
      const license=normalizeLicense(req.headers['x-apex-license']||u.searchParams.get('license')||'');
      const account=String(u.searchParams.get('account')||'');
      const v=await validateEa(license,account);
      if(!v.ok)return json(res,403,{ok:false,licenseStatus:v.status,armed:false,reason:v.status});
      const {lic,config:cfg}=stampHeartbeat(v,{account});
      return json(res,200,configEnvelope(cfg,{commandRevision:Number(lic.commandRevision||0),
        extra:{learning:learningShape(await allEvents()),legacyRoute:true}}));
    }
    if(req.method==='POST'&&u.pathname==='/api/ea/event'){
      const b=await body(req);
      const license=normalizeLicense(req.headers['x-apex-license']||b.license||'');
      const v=await validateEa(license,b.account);
      if(!v.ok)return json(res,403,{ok:false,error:v.status});
      stampHeartbeat(v,b);const row=await appendEvent({...b,license:v.key});
      return json(res,200,{ok:true,eventId:row.eventId});
    }

    // --- website auth ---
    if(req.method==='POST'&&u.pathname==='/api/auth/login'){
      if(!throttle('login',ip,20))return json(res,429,{error:'too_many_attempts'});
      const b=await body(req),key=normalizeLicense(b.license);let lic=licenseStore.getLicense(key);
      if(key&&!lic&&bridgeConfigured()&&!licenseStore.isDeleted(key)){await recoverLicensesFromBridge().catch(()=>null);lic=licenseStore.getLicense(key);}
      const st=licenseStatusFor(lic);
      if(st!=='ACTIVE')return json(res,401,{error:'LICENSE_NOT_ACTIVE',reason:st});
      setSession(res,makeSession(key));return json(res,200,{ok:true});
    }
    if(req.method==='POST'&&u.pathname==='/api/auth/logout'){clearSession(res);return json(res,200,{ok:true})}
    if(req.method==='GET'&&u.pathname==='/api/auth/me'){
      const s=verifySession(cookies(req).apex_session);
      if(!s)return json(res,401,{error:'no_session'});
      // The license itself IS the login identity. Keep the session across code deploys,
      // but revoke it immediately if that license is actually disabled/expired/deleted.
      const status=licenseStatusFor(licenseStore.getLicense(s.lic));
      if(status!=='ACTIVE'){
        clearSession(res);
        return json(res,401,{error:'license_not_active',reason:status});
      }
      return json(res,200,await buildMe(s.lic));
    }
    // License sessions may download ONLY a real compiled version published by Admin.
    if(req.method==='GET'&&u.pathname==='/api/session/bot/download'){
      const session=await notificationSession(req,res);if(!session)return;
      const {filename,data,record}=await RELEASE_STORE.binary();
      res.writeHead(200,{'content-type':'application/octet-stream',
        'content-disposition':'attachment; filename="'+filename+'"',
        'content-length':data.length,'cache-control':'private, no-store',
        'x-content-sha256':record.sha256});
      return res.end(data);
    }

    if(req.method==='POST'&&u.pathname==='/api/session/native-strategy'){
      if(!APEX4_NATIVE_PREVIEW)return json(res,404,{error:'not_found'});
      const session=await notificationSession(req,res);if(!session)return;
      if(req.headers['sec-fetch-site']==='cross-site')return json(res,403,{error:'cross_site_request'});
      const b=await body(req,8192);
      if(!NATIVE_STRATEGIES.includes(b.strategy))return json(res,400,{error:'invalid_strategy'});
      const saved=licenseStore.write(tx=>{
        const lic=tx.getLicense(session.lic);
        if(licenseStatusFor(lic)!=='ACTIVE')return false;
        if(lic.nativeStrategy!==b.strategy){
          lic.nativeStrategy=b.strategy;
          commitLicenseCommand(tx,session.lic,lic,configFrom(tx,session.lic,lic));
        }
        return true;
      });
      return saved?json(res,200,{ok:true,strategy:b.strategy}):json(res,403,{error:'license_not_active'});
    }
    // Basket stop loss chosen on the dashboard: SL100 (default), SL50 or NONE.
    if(req.method==='POST'&&u.pathname==='/api/session/native-stop-loss'){
      if(!APEX4_NATIVE_PREVIEW)return json(res,404,{error:'not_found'});
      const session=await notificationSession(req,res);if(!session)return;
      if(req.headers['sec-fetch-site']==='cross-site')return json(res,403,{error:'cross_site_request'});
      const b=await body(req,8192);
      if(!NATIVE_STOP_LOSSES.includes(b.stopLoss))return json(res,400,{error:'invalid_stop_loss'});
      const saved=licenseStore.write(tx=>{
        const lic=tx.getLicense(session.lic);
        if(licenseStatusFor(lic)!=='ACTIVE')return false;
        if(lic.nativeStopLoss!==b.stopLoss){
          lic.nativeStopLoss=b.stopLoss;
          commitLicenseCommand(tx,session.lic,lic,configFrom(tx,session.lic,lic));
        }
        return true;
      });
      return saved?json(res,200,{ok:true,stopLoss:b.stopLoss}):json(res,403,{error:'license_not_active'});
    }
    if(req.method==='POST'&&u.pathname==='/api/session/config'){
      const s=verifySession(cookies(req).apex_session);if(!s)return json(res,401,{error:'no_session'});
      const st=licenseStatusFor(licenseStore.getLicense(s.lic));
      if(st!=='ACTIVE')return json(res,403,{error:'license_not_active',reason:st});
      const b=await body(req);
      const {expectedRevision,...patch}=b||{};
      const saved=await saveLicenseConfig(s.lic,patch,{bumpRevision:true,
        expectedRevision:expectedRevision===undefined?null:Number(expectedRevision)});
      const applied=licenseStore.read(tx=>Number(tx.getTelemetry(s.lic,bindingEpoch(tx.getLicense(s.lic)))?.appliedRevision||0));
      const delivery=saved.delivery||classifyConfigDelivery(null,bridgeConfigured());
      let ackStatus='EA_NOT_ACKNOWLEDGED';
      if(delivery.status==='BRIDGE_DELIVERED' && applied===saved.revision) ackStatus='EA_APPLIED';
      else if(delivery.status==='BRIDGE_DELIVERED') ackStatus='BRIDGE_DELIVERED';
      else ackStatus=delivery.status;
      return json(res,200,{ok:true,config:saved.config,commandRevision:saved.revision,
        configHash:saved.configHash,delivery:ackStatus,deliveryDetail:delivery,
        desiredRevision:saved.revision,appliedRevision:applied||null,
        inSync:applied>0?applied===saved.revision:false});
    }

    // --- first-party Apex Web Push (per-license; separate from EA config revision) ---
    if(u.pathname.startsWith('/api/session/lab/')){
      const s=await notificationSession(req,res);if(!s)return;
      if(APEX4_PREVIEW||APEX4_NATIVE_PREVIEW)return json(res,409,{error:'legacy_lab_disabled_in_apex4'});
      if(!throttle('astra-lab:'+s.lic,ip,20,60_000))return json(res,429,{error:'too_many_lab_requests'});
      if(req.method!=='GET'){
        if(req.headers['sec-fetch-site']==='cross-site')return json(res,403,{error:'cross_site_request'});
        if(!String(req.headers['content-type']||'').startsWith('application/json'))return json(res,415,{error:'json_required'});
      }
      try{
        if(req.method==='POST'&&u.pathname==='/api/session/lab/new')return json(res,200,await ASTRA.lab.newEpisode(s.lic,await body(req)));
        if(req.method==='POST'&&u.pathname==='/api/session/lab/benchmark')return json(res,202,await ASTRA.lab.benchmark(s.lic,await body(req)));
        const benchmark=u.pathname.match(/^\/api\/session\/lab\/benchmark\/([0-9a-f-]{36})$/);
        if(benchmark&&req.method==='GET')return json(res,200,await ASTRA.lab.getBenchmark(s.lic,benchmark[1]));
        const match=u.pathname.match(/^\/api\/session\/lab\/([0-9a-f-]{36})(?:\/(predict|reveal))?$/);
        if(match){
          if(req.method==='GET'&&!match[2])return json(res,200,await ASTRA.lab.get(s.lic,match[1]));
          if(req.method==='POST'&&match[2]==='predict')return json(res,200,await ASTRA.lab.predict(s.lic,match[1],await body(req)));
          if(req.method==='POST'&&match[2]==='reveal')return json(res,200,await ASTRA.lab.reveal(s.lic,match[1]));
        }
        return json(res,404,{error:'not_found'});
      }catch(e){return json(res,e.httpStatus||(e.safe?409:500),{error:e.safe?e.message:'LAB_ERROR'});}
    }
    if(u.pathname.startsWith('/api/session/astra')){
      const s=await notificationSession(req,res);if(!s)return;
      if(req.method==='GET'&&u.pathname==='/api/session/astra')return json(res,200,await ASTRA.settings(s.lic));
      if(req.method==='GET'&&u.pathname==='/api/session/astra/models')return json(res,200,{models:ASTRA.models});
      if(req.method==='GET'&&u.pathname==='/api/session/astra/learning')return json(res,200,await ASTRA.learningStats(s.lic));
      if(req.method==='GET'&&u.pathname==='/api/session/astra/conversations')return json(res,200,{conversations:await ASTRA.conversations.list(s.lic)});
      const conversation=u.pathname.match(/^\/api\/session\/astra\/conversations\/([0-9a-f-]{36})$/);
      if(conversation&&req.method==='GET'){const c=await ASTRA.conversations.get(s.lic,conversation[1]);return json(res,c?200:404,c||{error:'not_found'});}
      if(req.method!=='GET'){
        if(req.headers['sec-fetch-site']==='cross-site')return json(res,403,{error:'cross_site_request'});
        if(!String(req.headers['content-type']||'').startsWith('application/json'))return json(res,415,{error:'json_required'});
        if(!throttle('astra-settings:'+s.lic,ip,12,60_000))return json(res,429,{error:'too_many_astra_requests'});
      }
      if(conversation&&req.method==='DELETE')return json(res,200,await ASTRA.conversations.remove(s.lic,conversation[1]));
      if(conversation&&req.method==='PATCH'){
        const b=await body(req);if(typeof b.title!=='string'||!b.title.trim()||b.title.length>200)return json(res,400,{error:'invalid_title'});
        const c=await ASTRA.conversations.rename(s.lic,conversation[1],b.title);return json(res,c?200:404,c||{error:'not_found'});
      }
      if(req.method==='POST'&&u.pathname==='/api/session/astra/chat'){
        if(String(req.headers.accept||'').includes('text/event-stream')){
          const b=await body(req);
          res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'});
          const send=(event,data)=>{if(!res.destroyed&&!res.writableEnded)res.write('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n');};
          const keep=setInterval(()=>{if(!res.destroyed&&!res.writableEnded)res.write(': keepalive\n\n');},15000);
          try{const result=await ASTRA.chat(s.lic,b,{onDelta:delta=>send('delta',{delta})});send('done',result);}
          catch(e){send('error',{error:e.safe?e.message:'AI_ERROR'});}
          finally{clearInterval(keep);res.end();}return;
        }
        try{return json(res,200,await ASTRA.chat(s.lic,await body(req)));}
        catch(e){const reason=e.safe?e.message:'AI_ERROR';const status=reason==='INVALID_CHAT_INPUT'||reason==='INVALID_CHAT_IMAGE'?400:reason==='NO_API_KEY'||reason==='SETTINGS_CHANGED'||reason==='CHAT_ALREADY_RUNNING'?409:502;return json(res,status,{error:reason});}
      }
      if(req.method==='POST'&&u.pathname==='/api/session/astra')return json(res,200,await ASTRA.configure(s.lic,await body(req)));
      if(req.method==='DELETE'&&u.pathname==='/api/session/astra')return json(res,200,await ASTRA.remove(s.lic));
      if(req.method==='POST'&&u.pathname==='/api/session/astra/test'){
        const b=await body(req),fixtures=strategyFixtures();
        const scope=String(b.scope||'connection').toUpperCase();
        if(!['CONNECTION','TEXT','VISION','STRATEGY'].includes(scope))return json(res,400,{error:'invalid_scope'});
        return json(res,200,await ASTRA.test(s.lic,scope==='STRATEGY'?fixtures:[fixtures.find(x=>x.name==='TOO_EARLY')],{scope}));
      }
      return json(res,404,{error:'not_found'});
    }
    if(req.method==='GET'&&u.pathname==='/api/notifications/key'){
      const s=await notificationSession(req,res);if(!s)return;
      return json(res,200,{ok:true,publicKey:await NOTIFICATIONS.publicKey()});
    }
    if(req.method==='GET'&&u.pathname==='/api/notifications/inbox'){
      const s=await notificationSession(req,res);if(!s)return;
      const key=normalizeLicense(s.lic),seen=new Set(),items=[];
      for(const e of (await allEvents()).reverse()){
        if(normalizeLicense(e.license||e.license_key)!==key||seen.has(e.eventId))continue;
        const spec=notificationForEvent(e);if(!spec)continue;
        seen.add(e.eventId);items.push({id:e.eventId,title:spec.title,body:spec.body,at:e.ts});if(items.length===60)break;
      }
      return json(res,200,{ok:true,items});
    }
    if(req.method==='GET'&&u.pathname==='/api/notifications/status'){
      const s=await notificationSession(req,res);if(!s)return;
      const st=await NOTIFICATIONS.status();
      return json(res,200,{ok:true,configured:st.configured,preferences:await NOTIFICATIONS.getPreferences(s.lic),devices:await NOTIFICATIONS.listDeviceSummary(s.lic)});
    }
    if(req.method==='POST'&&u.pathname==='/api/notifications/subscribe'){
      const s=await notificationSession(req,res);if(!s)return;
      const b=await body(req);
      const result=await NOTIFICATIONS.subscribe(s.lic,b.subscription,{userAgent:req.headers['user-agent']||''});
      return json(res,200,result);
    }
    if(req.method==='POST'&&u.pathname==='/api/notifications/unsubscribe'){
      const s=await notificationSession(req,res);if(!s)return;
      const b=await body(req);if(!b.endpoint)return json(res,400,{error:'endpoint_required'});
      return json(res,200,await NOTIFICATIONS.unsubscribe(s.lic,String(b.endpoint)));
    }
    if(req.method==='POST'&&u.pathname==='/api/notifications/preferences'){
      const s=await notificationSession(req,res);if(!s)return;
      const b=await body(req);
      return json(res,200,{ok:true,preferences:await NOTIFICATIONS.setPreferences(s.lic,b)});
    }
    if(req.method==='POST'&&u.pathname==='/api/notifications/test'){
      const s=await notificationSession(req,res);if(!s)return;
      if(!throttle('push-test',ip,5,60_000))return json(res,429,{error:'too_many_test_notifications'});
      return json(res,200,await NOTIFICATIONS.sendTest(s.lic));
    }

    // --- admin ---
    // A release is available only after an admin publishes a real compiled EX5.
    if(['/api/admin/release','/api/admin/install-email'].includes(u.pathname)){
      if(!adminOk(req)){
        if(!throttle('admin',ip,30))return json(res,429,{error:'too_many_attempts'});
        return json(res,401,{error:'unauthorized'});
      }
      if(req.method==='GET'&&u.pathname==='/api/admin/release')
        return json(res,200,{ok:true,release:await RELEASE_STORE.status()});
      if(req.method!=='POST')return json(res,405,{error:'method_not_allowed'});
      if(req.headers['sec-fetch-site']==='cross-site')return json(res,403,{error:'cross_site_request'});
      if(!String(req.headers['content-type']||'').startsWith('application/json'))
        return json(res,415,{error:'json_required'});
      if(u.pathname==='/api/admin/release'){
        if(APEX4_PREVIEW)return json(res,409,{error:'candidate_mode_cannot_publish_stable_release'});
        if(!throttle('release-publish',ip,5,60*60*1000))return json(res,429,{error:'too_many_release_uploads'});
        const b=await body(req,8_000_000);
        const published=await RELEASE_STORE.publish(b);
        console.info('APEX_COMPILED_RELEASE_PUBLISHED',published.version,published.sha256);
        return json(res,200,{ok:true,release:published});
      }
      if(!throttle('apex-install-email',ip,60,60*60*1000))
        return json(res,429,{error:'too_many_email_requests'});
      const b=await body(req);
      const recipient=String(b.recipient||'').trim().toLowerCase();
      const key=normalizeLicense(b.license);
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)||recipient.length>254)
        return json(res,400,{error:'valid_recipient_email_required'});
      const licenses=await readLicenses();
      if(licenseStatusFor(licenses[key])!=='ACTIVE')
        return json(res,403,{error:'active_apex_license_required'});
      if(!bridgeConfigured())
        return json(res,503,{error:'xaucloud_mail_bridge_not_configured'});
      const release=await RELEASE_STORE.binary();
      const requestId=crypto.randomUUID();
      const recipientHash=crypto.createHash('sha256').update(recipient).digest('hex');
      try{
        const result=await bridgeRequest('/api/cloud/apex/bridge/email/install',{
          method:'POST',timeoutMs:45_000,
          payload:{requestId,recipient,license:key,version:release.record.version,
            filename:release.filename,sha256:release.record.sha256,
            fileBase64:release.data.toString('base64')}
        });
        await fs.appendFile(path.join(DATA,'install-email-audit.ndjson'),JSON.stringify({
          requestId,license:maskLicense(key),recipientHash,version:release.record.version,
          status:'SENT',at:new Date().toISOString()})+'\n').catch(()=>{});
        return json(res,200,{ok:true,status:result.status,requestId,version:release.record.version});
      }catch(e){
        const unknown=['XAUCLOUD_BRIDGE_TIMEOUT','XAUCLOUD_BRIDGE_UNREACHABLE'].includes(e?.message)||
          e?.detail?.deliveryUnknown===true;
        await fs.appendFile(path.join(DATA,'install-email-audit.ndjson'),JSON.stringify({
          requestId,license:maskLicense(key),recipientHash,version:release.record.version,
          status:unknown?'DELIVERY_UNKNOWN':'FAILED',at:new Date().toISOString()})+'\n').catch(()=>{});
        return json(res,unknown?502:(e?.httpStatus||502),{
          ok:false,error:unknown?'email_delivery_unknown_check_xaucloud_sender_logs_before_retrying':
            String(e?.message||'email_send_failed'),requestId,deliveryUnknown:unknown});
      }
    }

    if(req.method==='GET'&&u.pathname==='/api/admin/licenses'){
      if(!adminOk(req)){
        if(!throttle('admin',ip,30))return json(res,429,{error:'too_many_attempts'});
        return json(res,401,{error:'unauthorized'});
      }
      const licenses=licenseStore.read(tx=>Object.entries(tx.allLicenses()).map(([key,lic])=>({
        key,...withCurrentTelemetry(lic,tx.getTelemetry(key,bindingEpoch(lic))),
        status:licenseStatusFor(lic),executionHealth:adminExecutionHealth(tx,key,lic)
      })));
      return json(res,200,{licenses});
    }
    if(req.method==='POST'&&u.pathname==='/api/admin/licenses'){
      if(!adminOk(req)){
        if(!throttle('admin',ip,30))return json(res,429,{error:'too_many_attempts'});
        return json(res,401,{error:'unauthorized'});
      }
      const b=await body(req);
      let key=normalizeLicense(b.key);
      if(b.expiresAt&&!Number.isFinite(Date.parse(b.expiresAt)))return json(res,400,{error:'invalid_expiration'});
      licenseStore.write(tx=>{
        if(!key){
          do{key=genLicense();}while(tx.getLicense(key)||tx.isDeleted(key));
        }else if(tx.isDeleted(key)){
          throw Object.assign(new Error('license_deleted'),{httpStatus:409});
        }
        const old=tx.getLicense(key),now=new Date().toISOString();
        const next={...old,
          status:['ACTIVE','DISABLED'].includes(b.status)?b.status:(old?.status||'ACTIVE'),
          account:old?.account||'',
          customer:b.customer!==undefined?String(b.customer||''):(old?.customer||''),
          licenseTier:['NORMAL','UNLIMITED'].includes(b.accountProfile)?b.accountProfile:(old?.licenseTier||old?.accountProfile||'NORMAL'),
          accountProfile:['NORMAL','UNLIMITED'].includes(b.accountProfile)?b.accountProfile:(old?.accountProfile||'NORMAL'),
          expiresAt:b.expiresAt!==undefined?(b.expiresAt||null):(old?.expiresAt||null),
          commandRevision:Number(old?.commandRevision||0),createdAt:old?.createdAt||now,updatedAt:now};
        const account=b.account!==undefined?String(b.account||'').trim():next.account;
        if((b.account!==undefined&&!account)||account!==next.account){
          setAccountBinding(next,account,now);
          next.bridgeAccountReset=!account;
        }else if(old&&old.status!==next.status){
          next.bindingEpoch=bindingEpoch(old)+1;
        }
        const explicitProfile=['NORMAL','UNLIMITED'].includes(b.accountProfile);
        enqueueBridge(tx,key,BRIDGE_LICENSE_ROUTE);
        if(explicitProfile&&configFrom(tx,key,next).accountProfile!==b.accountProfile)
          persistLicenseConfig(tx,key,next,{accountProfile:b.accountProfile},{allowInactive:true});
        else{
          if(!old)tx.setConfig(key,configFrom(tx,key,next));
          tx.setLicense(key,next);
          enqueueBridge(tx,key,BRIDGE_CONFIG_ROUTE);
        }
      });
      if(!APEX4_NATIVE_PREVIEW)await flushBridgeUpdate();
      const current=licenseStore.read(tx=>{
        const lic=tx.getLicense(key);
        let executionProfile=null;
        try{executionProfile=configFrom(tx,key,lic).accountProfile;}
        catch(error){if(error.message!=='CONFIGURATION_UNAVAILABLE')throw error;}
        return {lic,executionProfile};
      });
      return json(res,200,{ok:true,
        license:{key,...current.lic,status:licenseStatusFor(current.lic)},
        licenseTier:current.lic.licenseTier,
        executionProfile:current.executionProfile,
        profileAligned:current.executionProfile===null?null:current.lic.licenseTier===current.executionProfile,
        commandRevision:Number(current.lic.commandRevision||0)});
    }
    if(req.method==='GET'&&u.pathname==='/api/admin/bridge/status'){
      if(!adminOk(req)){
        if(!throttle('admin',ip,30))return json(res,429,{error:'too_many_attempts'});
        return json(res,401,{error:'unauthorized'});
      }
      const key=normalizeLicense(u.searchParams.get('license')||'');
      if(!key)return json(res,400,{ok:false,error:'license_required'});
      const licenses=await readLicenses(),lic=licenses[key];
      if(!lic)return json(res,404,{ok:false,error:'local_license_not_found',license:maskLicense(key)});
      const check=await bridgeSelfTest(key,lic);
      const executionConfig=await getLicenseConfig(key);
      return json(res,200,{ok:true,license:maskLicense(key),...check,
        licenseTier:lic.licenseTier||lic.accountProfile||'NORMAL',
        executionProfile:executionConfig.accountProfile,
        profileAligned:(lic.licenseTier||lic.accountProfile||'NORMAL')===executionConfig.accountProfile,
        outboxPending:licenseStore.pendingBridge(),sync:bridgeSyncState});
    }
    if(req.method==='POST'&&u.pathname==='/api/admin/bridge/drain'){
      if(!adminOk(req)){
        if(!throttle('admin',ip,30))return json(res,429,{error:'too_many_attempts'});
        return json(res,401,{error:'unauthorized'});
      }
      return json(res,200,{ok:true,...(await drainOutbox())});
    }
    if(req.method==='GET'&&u.pathname==='/api/admin/status'){
      if(!adminOk(req)){
        if(!throttle('admin',ip,30))return json(res,429,{error:'too_many_attempts'});
        return json(res,401,{error:'unauthorized'});
      }
      return json(res,200,{ok:true,manifest:MANIFEST,sync:bridgeSyncState,
        outboxPending:licenseStore.pendingBridge(),
        secretProblems:secretProblems(),
        licenses:(await readLicenses()),configs:(await readLicenseConfigs())});
    }

    if(req.method==='GET'&&['/push-sw.js','/manifest.webmanifest','/apex-icon.svg','/notifications-ui.js','/astra-ui.js','/premium.css'].includes(u.pathname)){
      const file=u.pathname.slice(1);
      const types={'push-sw.js':'application/javascript; charset=utf-8','notifications-ui.js':'application/javascript; charset=utf-8','astra-ui.js':'application/javascript; charset=utf-8','premium.css':'text/css; charset=utf-8','manifest.webmanifest':'application/manifest+json; charset=utf-8','apex-icon.svg':'image/svg+xml'};
      const data=await fs.readFile(path.join(__dirname,'public',file));
      res.writeHead(200,{'content-type':types[file]||'application/octet-stream','cache-control':['push-sw.js','astra-ui.js','premium.css','notifications-ui.js'].includes(file)?'no-cache':'public, max-age=300'});
      return res.end(data);
    }

    if(req.method==='GET'&&u.pathname==='/'){
      const html=await fs.readFile(path.join(__dirname,'public','index.html'));
      res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});
      return res.end(html);
    }
    return json(res,404,{error:'not_found'});
  }catch(e){
    console.error(e);
    return json(res,e?.httpStatus||500,{error:e?.message||'internal_error',detail:e?.detail||null});
  }
});

await ensure();
await NOTIFICATIONS.ensure().catch(e=>console.error('APEX_PUSH_STARTUP_DEFERRED',String(e?.message||e)));
if(process.env.NODE_ENV!=='test'){
  const problems=secretProblems(process.env);
  if(problems.length){
    // Live 3.8.4 was already serving with secretsAcceptableForProduction=false.
    // Taking the public site down is worse than a loud warning. Refuse-boot is
    // opt-in after ADMIN_TOKEN/SESSION_SECRET are rotated.
    console.error('APEX SECRET CHECK FAILED | '+problems.join(', ')+
      ' | listening anyway so the dashboard stays up | rotate ADMIN_TOKEN (>=24) and SESSION_SECRET (>=32) | set APEX_STRICT_SECRETS=1 only after that');
    if(process.env.APEX_STRICT_SECRETS==='1' && process.env.NODE_ENV==='production'){
      assertProductionSecrets(process.env);
    }
  }
  // APEX-AUDIT-021: the local service comes up FIRST. Bridge reconciliation runs in the
  // background and its state is reported honestly through /health and the dashboard;
  // it never blocks startup or a dashboard request.
  server.listen(PORT,'0.0.0.0',()=>console.log(`XauCloud Apex v${MANIFEST.version} listening on ${PORT}`));
  syncAllLicensesAtStartup().catch(e=>console.error('APEX_BRIDGE_STARTUP_DEFERRED',String(e?.message||e)));
  NOTIFICATIONS.start({intervalMs:5000});
  if(APEX4_NATIVE_PREVIEW)nativeBackground.start();
  if(APEX4_PREVIEW){
    void runApex4Learning();
    setInterval(runApex4Learning,60*60_000).unref?.();
  }
  setTimeout(()=>{reconcileNotificationBridgeEvents().catch(e=>console.error('APEX_PUSH_BRIDGE_RECONCILE_FAILED',String(e?.message||e)))},1500).unref?.();
  setInterval(()=>{reconcileNotificationBridgeEvents().catch(e=>console.error('APEX_PUSH_BRIDGE_RECONCILE_FAILED',String(e?.message||e)))},8000).unref?.();
  setInterval(()=>{drainOutbox().catch(e=>console.error('APEX_OUTBOX_DRAIN_FAILED',String(e?.message||e)))},15_000).unref?.();
  if(bridgeConfigured())setInterval(()=>{
    recoverLicensesFromBridge().catch(()=>console.warn('APEX_LICENSE_RECOVERY_DEFERRED'));
  },5*60_000).unref?.();
  setInterval(()=>{reconcileManagerLeases().catch(e=>console.error('APEX_MANAGER_LEASE_FAILED',String(e?.message||e)))},8000).unref?.();
}
export {server};
