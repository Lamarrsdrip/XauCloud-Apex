import {readFile,writeFile,mkdir,mkdtemp,rm,readdir} from 'node:fs/promises';
import {join,dirname,posix} from 'node:path';
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {writeObserver,isolateDependency,OBSERVER} from './build-apex4-m10-observer.mjs';
import {nativeBasketSource,NATIVE} from './build-apex4-native-basket.mjs';
import {adaptBasketPlatform} from './build-apex-v4-production.mjs';
import {applyApexV4116} from './build-apex-v4-116.mjs';
import {applyApexV4118} from './build-apex-v4-118.mjs';
import {applyApexV4119} from './build-apex-v4-119.mjs';
import {applyApexV4120} from './build-apex-v4-120.mjs';

// Apex V4 build number (4.123: built from XauCloud v6.31.0, owner 18 Dec 2026).
export const APEX_EA_VERSION='4.123';
const hash=b=>createHash('sha256').update(b).digest('hex');
const local=name=>readFile(new URL('../ea/'+name,import.meta.url));
function once(s,a,b){
 if(s.split(a).length!==2)throw Error('Changed engine anchor: '+a);
 return s.replace(a,()=>b);
}
// Artifacts must be self-contained (MetaEditor's standard <...> library
// dependencies are supplied by the target terminal, not by the artifact).
// Fail during generation rather than publishing a bundle that cannot compile.
function assertCandidateIncludes(files){
 for(const [name,body] of Object.entries(files)){
  if(!/\.mq[5h]$/i.test(name))continue;
  const source=String(body).replace(/"[^"\r\n]*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
   token=>token.startsWith('"')?token:token.replace(/[^\n]/g,' '));
  for(const [,include] of source.matchAll(/^[ \t]*#[ \t]*include[ \t]*"([^"\r\n]+)"/gm)){
   const path=include.replaceAll('\\','/');
   const target=posix.normalize(posix.join(posix.dirname(name),path));
   if(!path||path.startsWith('/')||/^[A-Za-z]:/.test(path)||target.startsWith('../')||
      !Object.prototype.hasOwnProperty.call(files,target))throw Error('Missing candidate include: '+name+' -> '+include);
  }
 }
}
function invokedAsCli(){
 if(!process.argv[1])return false;
 try{return realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url));}
 catch{return false;}
}
export async function generateCurrent(core,out,commit){
 if(!/^[a-f0-9]{40}$/.test(commit))throw Error('Supply XauCloud commit SHA');
 await mkdir(out,{recursive:true});
 if((await readdir(out)).length)throw Error('Use an empty candidate directory');
 const work=await mkdtemp(join(tmpdir(),'apex-current-'));
 try{
 const inputs={};
 async function read(path){
  const b=await readFile(join(core,path));inputs[path]=hash(b);return b.toString().replaceAll('\r\n','\n');
 }
 let raw=await read('XauCloud.mq5');
 const version=raw.match(/^#property version\s+"([\d.]+)"/m)?.[1];
 const engineVersion=raw.match(/^#define XAUAI_EA_VERSION "XauCloud_v([\d.]+)"/m)?.[1];
 if(!version||!engineVersion)throw Error('Missing XauCloud version');
 const pullback=await read('XauCloud-ApexPullback.mqh');
 const filter=await read('XauCloud-EntryFilter.mqh');
 const self=await read('XauCloud-SelfOutlook.mqh');
 const deps=[];
 for(const name of ['XauCloudLeaseClient.mqh','XauCloudLeaseCrypto.mqh','XauCloudLeaseSha256.mqh'])
  deps.push([name,isolateDependency(await read('lease/'+name))]);
 // Keep the canonical analysis core. Only the native basket owns the broker connection.
 raw=once(raw,'#include "XauCloud-EntryFilter.mqh"',filter);
 raw=once(raw,'#include "XauCloud-SelfOutlook.mqh"',self);
 raw=once(raw,'#include "XauCloud-ApexPullback.mqh"','bool PropFirmOwnsMagic(long magic){return false;}');
 raw=once(raw,'void XAU_CoreOnTick()', 'void OnTick()');
 raw=once(raw,'void XAU_CoreOnTradeTransaction(', 'void OnTradeTransaction(');
 const inheritedApexTickFlag=/^[ \t]*g_apexXcM10EvaluatedThisTick\s*=\s*true;[^\r\n]*$/gm;
 if([...raw.matchAll(inheritedApexTickFlag)].length!==2)throw Error('Changed inherited Apex M10 tick marker count');
 raw=raw.replace(inheritedApexTickFlag,'')
  .replace(/\bCTrade\b(?!        trade;)/g,'Apex4ObserverTrade');
 await writeObserver(raw,deps,work,commit,inputs['XauCloud.mq5']);
 const source=nativeBasketSource(await readFile(join(work,OBSERVER),'utf8'),{version});
 const files={[NATIVE]:source,'Apex4-NativeBasket-Tester.mqh':await local('Apex4-NativeBasket-Tester.mqh'),
 'Apex4-M10-Observer-Safety.mqh':await local('Apex4-M10-Observer-Safety.mqh')};
 for(const [name,b] of deps)files['lease/'+name]=b;
 const base=applyApexV4118(applyApexV4116(adaptBasketPlatform(files)));
 base['Apex4-DealReceipts.mqh']=await local('Apex4-DealReceipts.mqh');
 const result=applyApexV4120(applyApexV4119(base));
 let engine=String(result['Apex-V4-Engine.mqh']).replace(/^.. Native XauCloud .*$/m,'// Native Apex basket for XauCloud '+engineVersion);
 function section(s,a,b){
  const start=s.indexOf(a),end=s.indexOf(b);
  if(start<0||end<=start||start!==s.lastIndexOf(a)||end!==s.lastIndexOf(b))throw Error('Changed shared section: '+a);
  return s.slice(start,end);
 }
 function replaceSection(a,b,value){engine=once(engine,section(engine,a,b),value);}
 const strong='const double APEX_STRONG_CONF_LOW',frame='struct ApexClassroomFrame',window='bool ApexEntryWindowClosed(';
 replaceSection(window,'void ApexCancelClosedWindowPendingEntries()',section(pullback,window,strong));
 replaceSection(strong,'ENUM_APEX_STRATEGY apexStrategy=',section(pullback,strong,frame));
 replaceSection(frame,'bool ApexRememberRejectedCandidate(',section(pullback,frame,'// ---- end of Apex V4.116 copy ----'));
 const gate=section(pullback,'string ApexXcCandidateGate(','// Incomplete history is retryable;')
   .replaceAll('ApexXcCandidateGate','ApexCandidateGate').replaceAll('apexXcLastEpisode','apexBasketLastSignal')
   .replaceAll('apexXcRejectedBuy','apexRejectedBuyEpisode').replaceAll('apexXcRejectedSell','apexRejectedSellEpisode');
 replaceSection('string ApexCandidateGate(','void ApexBasketConsiderNative()',gate+'return reason;\n}\n');
 engine=once(engine,'input bool InpApexStrongPullbacksOnly = true;', 'const bool InpApexStrongPullbacksOnly = true;');
 engine=once(engine,'ApexMarketConditionBlock()', 'XAU_QaMarketConditionBlock()');
 engine=once(engine,'ApexMondayBlock(utcNow)', 'XAU_QaApexMondayBlock(utcNow)').replaceAll('4.120',APEX_EA_VERSION);
 const send='   string sendComment="APEX_NATIVE_BASKET";';
 // Outlook baskets: only the 4 M10 rules (checked on the server and by
 // XauCloud) stop them. The H1 market check and the spread filter stay for
 // pullbacks only.
 engine=once(engine,send,`   if(StringFind(apexEntrySource,"CANONICAL_STRONG_OUTLOOK")!=0 && XAU_QaMarketConditionBlock()!="")return;
   if(StringFind(apexEntrySource,"CANONICAL_STRONG_OUTLOOK")!=0 && SymbolInfoInteger(_Symbol,SYMBOL_SPREAD)>InpMaxSpread)return;
   if(StringFind(apexEntrySource,"NATIVE_XAUCLOUD_PULLBACK")==0 && XAU_QaApexMondayBlock(ApexEntryUtcNow())!="")return;
`+send);
 // Owner, 17 Dec 2026: only the 4 M10 rules stop an Outlook basket. No Asia
 // guard and no 21:00-00:00 UTC window for Outlooks; pullbacks keep the window.
 engine=once(engine,'bool ApexPullbackEpisodeExpired(',`bool ApexOutlookSource(const string source){return StringFind(source,"CANONICAL_STRONG_OUTLOOK")==0;}
bool ApexEntryWindowClosedFor(const string source,const datetime utc)
{
   return ApexOutlookSource(source)?utc<=0:ApexEntryWindowClosed(utc);
}
bool ApexPullbackEpisodeExpired(`);
 engine=once(engine,'   if(!ApexEntryWindowClosed(ApexEntryUtcNow()))return;\n   static ulong lastCheck=0;',
  '   if(!ApexEntryWindowClosedFor(apexEntrySource,ApexEntryUtcNow()))return;\n   static ulong lastCheck=0;');
 engine=once(engine,'   if(ApexEntryWindowClosed(ApexEntryUtcNow())||!ApexBasketCanStart()||apexBasketUncertain||',
  '   if(ApexEntryWindowClosedFor(apexEntrySource,ApexEntryUtcNow())||!ApexBasketCanStart()||apexBasketUncertain||');
 engine=once(engine,'   if(!ApexBasketCanStart()||ApexEntryWindowClosed(ApexEntryUtcNow()))\n',
  '   if(!ApexBasketCanStart()||ApexEntryWindowClosedFor(apexEntrySource,ApexEntryUtcNow()))\n');
 engine=once(engine,'anchor<=5||ApexEntryWindowClosed(ApexEntryUtcNow()))',
  'anchor<=5||ApexEntryWindowClosedFor(source,ApexEntryUtcNow()))');
 engine=once(engine,'   if(ApexEntryWindowClosed(utc)||ApexEntryWindowClosed((datetime)at))return;\n   ApexBasketStart(side,anchor,"CANONICAL_STRONG_OUTLOOK:"',
  '   if(utc<=0||at<=0)return;\n   ApexBasketStart(side,anchor,"CANONICAL_STRONG_OUTLOOK:"');
 engine=once(engine,'if(!ApexEntryWindowClosed((datetime)apexReplayAt)) ApexBasketStart(',
  'if(apexReplayAt>0) ApexBasketStart(');
 const refresh=section(pullback,'void ApexXcEnsureM10()','double ApexXcWantedLots()');
 const tick='   ApexBasketConsiderNative();\n   if(apexBasketSide!=0) return;\n   if(!Apex4ObserverAllowed()) return;';
 result['Apex-V4.mq5']=once(String(result['Apex-V4.mq5']),tick,
   '   if(!Apex4ObserverAllowed()) return;\n   ApexXcEnsureM10();\n   ApexBasketConsiderNative();\n   if(apexBasketSide!=0) return;');
 engine+='\n'+once(refresh,'   if(g_apexXcM10EvaluatedThisTick)return;','');
 result['Apex-V4-Engine.mqh']=engine;
 result['Apex-V4.mq5']=once(String(result['Apex-V4.mq5']),'#property version   "4.120"','#property version   "'+APEX_EA_VERSION+'"');
 result['Apex-V4-Evidence.mqh']=once(String(result['Apex-V4-Evidence.mqh']).replace('v6.29.1','v'+engineVersion),'class Apex4ObserverTrade\n{\npublic:',`class Apex4ObserverTrade
{
public:
   bool OrderDelete(ulong ticket){return false;}
   bool SetTypeFillingBySymbol(string symbol){return false;}
   void SetAsyncMode(bool mode){}`);
 result["Apex-V4-Evidence.mqh"]+="\nbool Apex4ObserverGlobalGet(string name,double &value){return GlobalVariableGet(Apex4ObserverGlobalName(name),value);}\n";
 const buildHash=raw.match(/^#define XAUAI_BUILD_HASH "([^"]+)"/m)?.[1];
 if(!buildHash)throw Error('Missing engine build hash');
 const code=s=>s.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,'');
 for(const name of ['Apex-V4.mq5',...deps.map(([n])=>'lease/'+n)]){
  const body=code(String(result[name])).replaceAll('const int capture = FileOpen(', '');
  if(/\bCTrade\b|\b(?:OrderSend(?:Async)?|WebRequest|FileOpen|GlobalVariableSet)\s*\(/.test(body))
   throw Error('Observer capability isolation failed in '+name);
 }
 if(code(engine).split('apexNativeTrade.PositionOpen(').length!==2 || /\bOrderSend(?:Async)?\s*\(/.test(code(engine)))
  throw Error('Unexpected native order path');
 assertCandidateIncludes(result);
 const evidenceProfile={commit,sha256:inputs['XauCloud.mq5'],buildHash,eaVersion:'XauCloud_v'+engineVersion};
 const receipt={evidenceProfile,eaVersion:APEX_EA_VERSION,product:'Apex V4',filename:'Apex-V4.ex5',status:'UNPUBLISHED_SOURCE_CANDIDATE',
  pinnedXauCloudCommit:commit,engineVersion,inputs,productionSources:{}};
 for(const [name,b] of Object.entries(result)){
  const dest=join(out,name);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,b);receipt.productionSources[name]=hash(b);
 }
 await writeFile(join(out,'Apex-V4.source.json'),JSON.stringify(receipt,null,2)+'\n');
 return receipt;
 }finally{await rm(work,{recursive:true,force:true});}
}
if(invokedAsCli())
 console.log(await generateCurrent(...process.argv.slice(2)));
