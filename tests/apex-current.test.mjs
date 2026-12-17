import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,copyFile,writeFile,symlink} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {generateCurrent} from '../scripts/build-apex-current.mjs';

const run=promisify(execFile);
const core=process.env.XAUCLOUD_EA_DIR, sha=process.env.XAUCLOUD_SHA;
test('build tracks XauCloud and rejects incompatible changes',{skip:!core},async t=>{
 const work=await mkdtemp(join(tmpdir(),'apex-sync-test-'));
 t.after(()=>rm(work,{force:true,recursive:true}));
 const out=join(work,'out'), changed=join(work,'changed');
 const receipt=await generateCurrent(core,out,sha);
 const source=await readFile(join(out,'Apex-V4.mq5'),'utf8');
 const engine=await readFile(join(out,'Apex-V4-Engine.mqh'),'utf8');
 assert.ok(source.includes(sha)&&source.includes(receipt.inputs['XauCloud.mq5']));
 assert.ok(source.includes(receipt.evidenceProfile.eaVersion));
 assert.match(engine,/XAU_QaApexBuyWeak\(c.side,h1Trend,confidence\)/);
 assert.match(engine,/XAU_QaApexMondayBlock/);
 assert.doesNotMatch(engine,/input bool InpApexStrongPullbacksOnly|4\.120/);
 assert.equal(engine.split('apexNativeTrade.PositionOpen(').length,2);
 // Only the exact generator inputs are fixtures; never copy archived EX5s,
 // report folders or other unrelated engine history into the runner temp dir.
 for(const name of Object.keys(receipt.inputs)){
  await mkdir(dirname(join(changed,name)),{recursive:true});
  await copyFile(join(core,name),join(changed,name));
 }
 const scripts=fileURLToPath(new URL('../scripts/',import.meta.url));
 const alias=join(work,'aliased-scripts');
 await symlink(scripts,alias);
 const aliasedOut=join(work,'alias-output');
 await run(process.execPath,[join(alias,'build-apex-current.mjs'),core,aliasedOut,sha]);
 const aliasedReceipt=JSON.parse(await readFile(join(aliasedOut,'Apex-V4.source.json'),'utf8'));
 assert.deepEqual(aliasedReceipt,receipt);

 const path=join(changed,'XauCloud-ApexPullback.mqh');
 const orig=await readFile(path,'utf8');
 await writeFile(path,orig.replace('struct ApexClassroomFrame','// FUTURE_RULE\nstruct ApexClassroomFrame'));
 const newer=await generateCurrent(changed,join(work,'next'),'b'.repeat(40));
 assert.notEqual(newer.productionSources['Apex-V4-Engine.mqh'],receipt.productionSources['Apex-V4-Engine.mqh']);
 await writeFile(path,orig.replace('string ApexXcCandidateGate(', 'string ChangedGate('));
 await assert.rejects(generateCurrent(changed,join(work,'bad'),sha),/Changed shared section/);
 await writeFile(path,orig.replace('struct ApexClassroomFrame',
  ['', '#include "Future-Required.mqh"', 'struct ApexClassroomFrame'].join(String.fromCharCode(10))));
 await assert.rejects(generateCurrent(changed,join(work,'missing-include'),sha),/Missing candidate include: Apex-V4-Engine\.mqh -> Future-Required\.mqh/);
 const main=join(changed,'XauCloud.mq5');
 const raw=await readFile(main,'utf8');
 await writeFile(main,raw.replace('g_apexXcM10EvaluatedThisTick=true;','g_apexXcM10EvaluatedThisTick=false;'));
 await assert.rejects(generateCurrent(changed,join(work,'bad-marker'),sha),/Changed inherited Apex M10 tick marker count/);

});

test('approved evidence requires the complete matching tuple',async t=>{
 const profile={commit:'a'.repeat(40),sha256:'b'.repeat(64),buildHash:'build',eaVersion:'XauCloud_v9.0'};
 const prev=process.env.APEX4_APPROVED_ENGINE_PROFILE;
 t.after(()=>{if(prev===undefined)delete process.env.APEX4_APPROVED_ENGINE_PROFILE;else process.env.APEX4_APPROVED_ENGINE_PROFILE=prev;});
 process.env.APEX4_APPROVED_ENGINE_PROFILE=JSON.stringify(profile);
 const {normalizeNativeEvidence}=await import('../intelligence/apex4-canonical-evidence.mjs?test');
 const quote={bid:3000,ask:3001,atMs:5000};
 const context={account:123,brokerServer:'broker',quote,now:5000};
 const m10Signal={primary_timeframe:'M10',freshness_state:'FRESH',build_hash:'build',ea_version:profile.eaVersion,account:123,symbol:'GOLD',evidence_id:1};
 const packet={schema:'XAUCLOUD_CANONICAL_M10_EVIDENCE_V1',sourceCommit:profile.commit,sourceSha256:profile.sha256,
  environment:'DEMO',account:123,symbol:'XAUUSD',brokerSymbol:'GOLD',brokerServer:'broker',htfComplete:true,thesis:{},m10Signal,quote,observedAt:5000};
 assert.ok(normalizeNativeEvidence(packet,context));
 for(const field of ['build_hash','ea_version'])assert.equal(normalizeNativeEvidence({...packet,m10Signal:{...m10Signal,[field]:'wrong'}},context),undefined);
 for(const field of ['sourceCommit','sourceSha256'])assert.equal(normalizeNativeEvidence({...packet,[field]:'wrong'},context),undefined);
});
