import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateCurrent} from '../scripts/build-apex-current.mjs';

// Keep the exact Pullback rule path of the selected XauCloud source.
const core=process.env.XAUCLOUD_EA_DIR, sha=process.env.XAUCLOUD_SHA;
test('Pullbacks use the shared Outlook market rules from the XauCloud engine',{skip:!core},async t=>{
 const work=await mkdtemp(join(tmpdir(),'apex-shared-rules-'));
 t.after(()=>rm(work,{force:true,recursive:true}));
 const receipt=await generateCurrent(core,join(work,'out'),sha);
 const engine=await readFile(join(work,'out','Apex-V4-Engine.mqh'),'utf8');
 const source=await readFile(join(work,'out','Apex-V4.mq5'),'utf8');
 assert.equal(receipt.eaVersion,'4.123');
 assert.match(source,/#property version\s+"4\.123"/);
 const gate=engine.slice(engine.indexOf('string ApexCandidateGate('),engine.indexOf('void ApexBasketConsiderNative()'));
 // 6.31.0 changes only the XauCloud Outlook rules; the Pullback gate is the 6.30.8 one.
 if(['6.30.8','6.31.0'].includes(receipt.engineVersion)){
  const pinned=await readFile(join(core,'XauCloud-ApexPullback.mqh'),'utf8');
  const start=pinned.indexOf('string ApexXcCandidateGate(');
  const end=pinned.indexOf('// Incomplete history is retryable;',start);
  assert.ok(start>=0&&end>start);
  const expected=pinned.slice(start,end)
   .replaceAll('ApexXcCandidateGate','ApexCandidateGate').replaceAll('apexXcLastEpisode','apexBasketLastSignal')
   .replaceAll('apexXcRejectedBuy','apexRejectedBuyEpisode').replaceAll('apexXcRejectedSell','apexRejectedSellEpisode');
  assert.equal(gate,expected+'return reason;\n}\n');
  assert.match(gate,/XAU_QaApexBuyWeak/);
  assert.match(gate,/ApexStrongPullbackVerdict/);
 } else {
  assert.match(gate,/XAU_OutlookMarketRuleBlock\(c\.side,"STRONG",sharedSetup,false\)/);
  assert.match(gate,/XAU_OwnerEntryPermission\("FINAL_EXECUTION","APEX_PULLBACK "\+c\.stage,XAU_OUTLOOK_NATIVE_ORDER_GRADE,/);
  assert.match(gate,/XAU_IsOutlookMarketRuleReason\(ownerWhy\) \|\| XAU_IsOwnerGateMarketReason\(ownerWhy\)/);
  // the macro and functions are defined before the engine is included
  const include=source.indexOf('#include "Apex-V4-Engine.mqh"');
  for(const name of ['#define XAU_OUTLOOK_NATIVE_ORDER_GRADE','string XAU_OutlookMarketRuleBlock(','bool XAU_IsOutlookMarketRuleReason(','bool XAU_IsOwnerGateMarketReason(','bool XAU_OwnerEntryPermission('])
   assert.ok(source.indexOf(name)>0&&source.indexOf(name)<include,name);
 }
 // Outlook baskets: only the four M10 rules (server) stop them. No Asia-hours
 // guard, no spread limit and no 21:00-00:00 UTC window in the EA (17 Dec 2026).
 assert.ok(!/StringFind\(apexEntrySource,"CANONICAL_STRONG_OUTLOOK"\)==0 && SessionTag\(\)=="ASIA"/.test(engine),'no Asia guard for Outlook baskets');
 assert.match(engine,/StringFind\(apexEntrySource,"CANONICAL_STRONG_OUTLOOK"\)!=0 && SymbolInfoInteger\(_Symbol,SYMBOL_SPREAD\)>InpMaxSpread\)return;/);
 assert.match(engine,/bool ApexEntryWindowClosedFor\(/);
 assert.match(engine,/ApexBasketStart[\s\S]{0,400}ApexEntryWindowClosedFor\(source,/);
 // The H1 market check runs for Pullbacks only, never for Outlook baskets.
 assert.match(engine,/StringFind\(apexEntrySource,"CANONICAL_STRONG_OUTLOOK"\)!=0 && XAU_QaMarketConditionBlock\(\)!=""\)return;/);
 assert.ok(!/XAU_QaMarketConditionBlock\(\)!="" \|\|/.test(engine),'no H1 check for every basket');
});

test('Apex names XauCloud as the Outlook decision authority',async()=>{
 const page=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(page,/M10_RULE_BLOCKED:'Blocked by XauCloud Outlook rules/);
 assert.match(page,/WAITING_FOR_XAUCLOUD_ORDER_CHECK:'Waiting for XauCloud’s final Outlook decision'/);
});
