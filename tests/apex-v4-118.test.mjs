import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { eaVersion, generateApexV4118, marketConditionPolicy } from '../scripts/build-apex-v4-118.mjs';

const script = () => readFile(new URL('../scripts/build-apex-v4-118.mjs', import.meta.url), 'utf8');

test('4.118 uses the XauCloud 6.30.1 market-condition policy', () => {
  assert.equal(eaVersion, '4.118');
  assert.deepEqual({ ...marketConditionPolicy }, {
    h1Bars: 300,
    h1FlatAtr: 0.25,
    mondayMinTrendEfficiency: 0.38,
    buyWeakConfidenceLow: 55.07,
    buyWeakConfidenceHigh: 62.83,
  });
});

test('4.118 gates read closed H1 bars only and add no clock block', async () => {
  const source = await script();
  assert.ok(source.includes('iTime(_Symbol,PERIOD_H1,1)'), 'the cache key is the last closed H1 bar');
  assert.ok(source.includes('CopyRates(_Symbol,PERIOD_H1,1,'), 'shift 1: no forming bar');
  assert.ok(source.includes('return "OWNER_H1_FLAT_NO_TREND";'));
  assert.ok(source.includes('return "OWNER_APEX_MONDAY_CHOPPY_24H";'));
  assert.ok(!/hour==1\s*\|\|\s*hour==10/.test(source), 'the 6.30 Lagos-hour block stays out of Apex');
  assert.ok(source.includes('apexBasketLastSignal=chosen.episode;'), 'a weak BUY is used up');
});

// Full build needs the pinned XauCloud source (commit fc91b97, backend/ea_code).
test('4.118 builds from the 4.116 output when the pinned source is available', { skip: !process.env.APEX_PINNED_XAUCLOUD }, async () => {
  const out = await mkdtemp(join(tmpdir(), 'apex-118-test-'));
  try {
    const receipt = await generateApexV4118(process.env.APEX_PINNED_XAUCLOUD, out);
    assert.equal(receipt.eaVersion, '4.118');
    assert.equal(receipt.base.eaVersion, '4.116');
    const engine = await readFile(join(out, 'Apex-V4-Engine.mqh'), 'utf8');
    const mq5 = await readFile(join(out, 'Apex-V4.mq5'), 'utf8');
    assert.ok(mq5.includes('#property version   "4.118"'));
    assert.ok(!engine.includes('Apex V4.116 | ') && !engine.includes(String.raw`\"eaVersion\":\"4.116\"`));
    assert.ok(engine.includes('Apex V4.118 | ') && engine.includes(String.raw`\"eaVersion\":\"4.118\"`));
    // The gates sit in the native pullback path, before the STRONG verdict, and nowhere else.
    const native = engine.slice(engine.indexOf('void ApexBasketConsiderNative()'), engine.indexOf('void ApexNativeDisplay()'));
    const gate = native.indexOf('string market=ApexMarketConditionBlock();');
    const buy = native.indexOf('if(ApexBuyWeak(chosen.side,h1.trend,g_m10Decision.confidence))');
    const strong = native.indexOf('string verdict=ApexStrongPullbackVerdict(');
    assert.ok(gate > 0 && buy > gate && strong > buy);
    assert.equal(engine.split('ApexMarketConditionBlock()').length - 1, 2, 'defined once, called once');
    const outlook = engine.slice(engine.indexOf('void ApexBasketPoll()'), engine.indexOf('void ApexBasketReplayTick()'));
    assert.ok(!outlook.includes('ApexMarketConditionBlock') && !outlook.includes('ApexBuyWeak'), 'Outlook baskets are unchanged');
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
