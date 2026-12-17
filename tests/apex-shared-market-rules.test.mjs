import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateCurrent} from '../scripts/build-apex-current.mjs';

// Apex 4.122 is generated from XauCloud 6.30.9+. Its Pullbacks face the same
// shared market rules as every Outlook order (one system, 17 Dec 2026).
const core=process.env.XAUCLOUD_EA_DIR, sha=process.env.XAUCLOUD_SHA;
test('Pullbacks use the shared Outlook market rules from the XauCloud engine',{skip:!core},async t=>{
 const work=await mkdtemp(join(tmpdir(),'apex-shared-rules-'));
 t.after(()=>rm(work,{force:true,recursive:true}));
 const receipt=await generateCurrent(core,join(work,'out'),sha);
 const engine=await readFile(join(work,'out','Apex-V4-Engine.mqh'),'utf8');
 const source=await readFile(join(work,'out','Apex-V4.mq5'),'utf8');
 assert.equal(receipt.eaVersion,'4.122');
 assert.match(source,/#property version\s+"4\.122"/);
 const gate=engine.slice(engine.indexOf('string ApexCandidateGate('),engine.indexOf('void ApexBasketConsiderNative()'));
 assert.match(gate,/XAU_OutlookMarketRuleBlock\(c\.side,"STRONG",sharedSetup,false\)/);
 assert.match(gate,/XAU_OwnerEntryPermission\("FINAL_EXECUTION","APEX_PULLBACK "\+c\.stage,XAU_OUTLOOK_NATIVE_ORDER_GRADE,/);
 assert.match(gate,/XAU_IsOutlookMarketRuleReason\(ownerWhy\)/);
 // the macro and functions are defined before the engine is included
 const include=source.indexOf('#include "Apex-V4-Engine.mqh"');
 for(const name of ['#define XAU_OUTLOOK_NATIVE_ORDER_GRADE','string XAU_OutlookMarketRuleBlock(','bool XAU_IsOutlookMarketRuleReason(','bool XAU_OwnerEntryPermission('])
  assert.ok(source.indexOf(name)>0&&source.indexOf(name)<include,name);
 // Outlook baskets still need the server plan; the Asia check stays in the EA.
 assert.match(engine,/StringFind\(apexEntrySource,"CANONICAL_STRONG_OUTLOOK"\)==0 && SessionTag\(\)=="ASIA"/);
});
