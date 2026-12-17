import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { NATIVE } from '../scripts/build-apex4-native-basket.mjs';
import { adaptVerifiedBaseline, baseline } from '../scripts/build-apex-v4-production.mjs';

const adapter = () => readFile(new URL('../scripts/build-apex-v4-production.mjs', import.meta.url), 'utf8');

test('the native basket inputs kept in this repository match the selected build', async () => {
  for (const name of ['Apex4-NativeBasket-Tester.mqh', 'Apex4-M10-Observer-Safety.mqh']) {
    const source = await readFile(new URL(`../ea/${name}`, import.meta.url));
    const digest = createHash('sha256').update(source).digest('hex');
    assert.equal(digest, baseline.sources[name], name);
  }
});

test('the production adapter rejects missing or substituted native source', () => {
  const expectedError = { message: `Tested source mismatch: ${NATIVE}` };
  assert.throws(() => adaptVerifiedBaseline({}), expectedError);
  assert.throws(() => adaptVerifiedBaseline({ [NATIVE]: Buffer.from('#property version "4.110"') }), expectedError);
});


test('production adapter defaults to execution enabled, preserves remote arm and exposes native research controls',async()=>{
 const source=await readFile(new URL('../scripts/build-apex-v4-production.mjs',import.meta.url),'utf8');
 assert.ok(source.includes('input bool InpApexExecution = true;'));
 assert.ok(source.includes('Optional research evidence ID (not the license)'));
 assert.ok(source.includes('InpApexStrategy = APEX_OUTLOOK_AND_PULLBACK;'));
 assert.ok(source.includes('!GlobalVariableCheck(apexDemoLock)&&!GlobalVariableTemp(apexDemoLock)&&!GlobalVariableCheck(apexDemoLock)'));
 assert.ok(source.includes('!GlobalVariableSetOnCondition(apexDemoLock,1,0)'));
 assert.ok(source.includes('Apex V4 deinitializing: reason='));
 assert.ok(source.includes('ApexTerminalPermissions()&&apexDemoArmed&&ApexControlFresh()'));
 assert.ok(source.includes('return ApexBasketTesterOnly()||mode==ACCOUNT_TRADE_MODE_DEMO||mode==ACCOUNT_TRADE_MODE_REAL;'));
});


test('production authorization survives temporary failures within its lease and explicit stop clears it', async () => {
  const source = await adapter();
  assert.match(source, /APEX_CONTROL_TTL_MS=15000/);
  assert.match(source, /apexLastControlAck>0&&GetTickCount64\(\)-apexLastControlAck<=APEX_CONTROL_TTL_MS/);
  assert.match(source, /apexLastControlAck=GetTickCount64\(\);/);
  assert.match(source, /status==401\|\|status==403\|\|line=="NONE\|CANDIDATE_DISABLED"\|\|line=="NONE\|NOT_ARMED"[\s\S]*?apexDemoArmed=false;apexLastControlAck=0;return;\n   \}[\s\S]*?if\(status!=200\)return;/);
  assert.match(source, /if\(!ApexAcknowledgeControl\(false,parts\[2\]\)\)/);
  assert.match(source, /if\(volume<=0\).*?\n   if\(!ApexBasketCanStart\(\)\|\|ApexEntryWindowClosed\(ApexEntryUtcNow\(\)\)\)/);
});

test('production keeps local pullbacks independent of polling and checks the mode after scoring', async () => {
  const source = await adapter();
  assert.match(source, /\x60   ApexBasketReplayTick\(\);\n   if\(apexBasketSide!=0\) return;\n   ApexBasketConsiderNative\(\);\x60/);
  assert.ok(source.includes('if(!ApexBasketAllowed()||apexBasketSide!=0)return;'));
  assert.ok(source.includes('string block=ApexPullbackAuthorizationBlock();'));
  assert.match(source, /apexStrategy==APEX_PULLBACK_ONLY\|\|apexStrategy==APEX_OUTLOOK_AND_PULLBACK/);
  assert.ok(source.includes('if(!ApexPullbacksOn())return "PULLBACK_DISABLED";'));
  assert.match(source, /"NATIVE_XAUCLOUD_PULLBACK:"\+chosen\.stage,chosen\.episode/);
  assert.ok(source.includes('pullbackDiagnostic'));
});

test('production polls Outlook in BOTH or OUTLOOK with a fresh control grant and executes canonical plans', async () => {
  const source = await adapter();
  assert.match(source, /controlOnly=nextControl\|\|!ApexControlFresh\(\)\|\|!apexDemoArmed\|\|!ApexOutlookOn\(\)/);
  assert.ok(source.includes('if(controlOnly)endpoint+="?control=1";'));
  assert.match(source, /parts\[7\]!=ApexStrategyName\(\)\|\|!ApexBasketCanStart\(\)\|\|!ApexOutlookOn\(\)/);
  // 2026-12-17: no 60 s cutoff in the EA. The plan's own expiry (from XauCloud) decides.
  assert.match(source, /at<=apexLastOutlookAt\|\|at>utc\|\|utc>=expires\)return;/);
  assert.ok(!source.includes('utc-at>60'));
  assert.ok(source.includes('ApexBasketStart(side,anchor,"CANONICAL_STRONG_OUTLOOK:"+parts[1]);'));
  assert.match(source, /const eaVersion = '4\.115';/);
});

test('production guards basket starts and adds while keeping basket closes and telemetry active', async () => {
  const source = await adapter();
  assert.match(source, /utc%86400>=21\*3600/);
  assert.match(source, /return episode-brokerOffset<utc-utc%86400/);
  assert.match(source, /ApexBasketClose\(\);return;[\s\S]*?if\(!ApexBasketCanStart\(\)\|\|ApexEntryWindowClosed\(ApexEntryUtcNow\(\)\)\)/);
  assert.match(source, /ApexEntryWindowClosed\(utc\)\|\|ApexEntryWindowClosed\(\(datetime\)at\)/);
  assert.match(source, /ApexCancelClosedWindowPendingEntries\(\);\\n   ApexBasketPoll\(\);/);
});
