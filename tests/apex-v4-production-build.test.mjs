import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { NATIVE } from '../scripts/build-apex4-native-basket.mjs';
import { adaptVerifiedBaseline, baseline } from '../scripts/build-apex-v4-production.mjs';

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


test('production control adapter refreshes during baskets and rejects stale authorization before entries',async()=>{
 const source=await readFile(new URL('../scripts/build-apex-v4-production.mjs',import.meta.url),'utf8');
 assert.ok(source.includes('ulong interval=1000;'));
 assert.ok(source.includes('GetTickCount64()-apexLastControlAck<=2500'));
 assert.ok(source.includes('apexDemoArmed=false;apexLastControlAck=0;'));
 assert.ok(source.includes('Exit checks above take priority; refresh controls before new orders.'));
 assert.ok(source.includes('Authorization may expire during broker OrderCheck.'));
});
