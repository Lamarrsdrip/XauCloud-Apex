import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nativeBasketStatus, nativeStopLoss, nativeStrategyWire, NATIVE_STOP_LOSSES } from '../intelligence/apex4-native-basket-contract.mjs';
import { eaVersion, generateApexV4116, stopLossModes, strongPullbackPolicy } from '../scripts/build-apex-v4-116.mjs';

const script = () => readFile(new URL('../scripts/build-apex-v4-116.mjs', import.meta.url), 'utf8');

test('4.116 stop loss defaults to 100 pips and only accepts the three dashboard choices', () => {
  assert.deepEqual([...NATIVE_STOP_LOSSES], ['SL100', 'SL50', 'NONE']);
  assert.equal(nativeStopLoss(undefined), 'SL100');
  assert.equal(nativeStopLoss('bad'), 'SL100');
  assert.equal(nativeStopLoss('SL50'), 'SL50');
  assert.equal(nativeStopLoss('NONE'), 'NONE');
  assert.deepEqual(stopLossModes, { SL100: 10, SL50: 5, NONE: 0 });
});

test('the stop loss is appended only for terminals that read it', () => {
  const at = Date.parse('2026-12-04T08:10:00Z');
  const signal = { publishedAt: at, expiresAt: at + 25_000 };
  const plan = { id: 'a', side: 'BUY', anchor: 3700, target: 3705 };
  assert.equal(nativeStrategyWire({ armed: false, strategy: 'BOTH' }), 'NONE|NOT_ARMED|BOTH');
  assert.equal(nativeStrategyWire({ armed: false, strategy: 'BOTH', stopLoss: 'SL100' }), 'NONE|NOT_ARMED|BOTH|SL100');
  assert.equal(nativeStrategyWire({ armed: true, strategy: 'PULLBACK', stopLoss: 'NONE' }), 'NONE|ARMED_NO_PLAN|PULLBACK|NONE');
  const native = nativeStrategyWire({ armed: true, strategy: 'BOTH', plan, signal, now: at, stopLoss: 'SL50' }).split('|');
  assert.equal(native.length, 9);
  assert.equal(native[7], 'BOTH');
  assert.equal(native[8], 'SL50');
  assert.throws(() => nativeStrategyWire({ armed: true, strategy: 'BOTH', stopLoss: 'SL25' }), /INVALID_NATIVE_STOP_LOSS/);
});

test('terminal status records the applied stop loss and whether the terminal reads the dashboard', () => {
  const base = { basketActive: false, side: 0, positions: 0, orders: 0, anchor: 0, target: 0, strategy: 'BOTH' };
  const old = nativeBasketStatus(base, Date.now(), true);
  assert.equal(old.stopLossMode, null);
  assert.equal(old.stopLossControl, false);
  const current = nativeBasketStatus({ ...base, stopLossMode: 'SL100', stopLossControl: true, strongPullbacksOnly: true }, Date.now(), true);
  assert.equal(current.stopLossMode, 'SL100');
  assert.equal(current.stopLossControl, true);
  assert.equal(current.strongPullbacksOnly, true);
  assert.equal(nativeBasketStatus({ ...base, stopLossMode: 'SL7', stopLossControl: 'yes' }, Date.now(), true).stopLossMode, null);
});

test('4.116 uses the shadow-study STRONG groups and 3 blocks for pullbacks only', async () => {
  assert.equal(eaVersion, '4.116');
  assert.equal(strongPullbackPolicy.strongUtcHour, 8);
  assert.equal(strongPullbackPolicy.confidenceLow, 55.07);
  assert.equal(strongPullbackPolicy.confidenceHigh, 62.83);
  assert.equal(strongPullbackPolicy.range60Below, 11.69);
  const source = await script();
  assert.ok(source.includes('if(stage=="SWEEP_RECOVERY")return "BLOCK_SWEEP_RECOVERY";'));
  assert.ok(source.includes('if(oppositeImpulse)return "BLOCK_OPPOSITE_IMPULSE";'));
  assert.ok(source.includes('BLOCK_INSIDE_ASIA_RANGE'));
  assert.ok(source.includes('apexBasketLastSignal=chosen.episode;'), 'a filtered episode is used up');
  assert.ok(source.includes('input ENUM_APEX_STOP_LOSS InpApexStopLoss = APEX_SL_100_PIPS;'));
  assert.ok(source.includes('apexNativeTrade.PositionOpen(_Symbol,type,volume,price,sl,0.0,"APEX_NATIVE_BASKET")'));
});

// Full build needs the pinned XauCloud source (commit fc91b97, backend/ea_code).
test('4.116 builds from the verified 4.115 output when the pinned source is available', { skip: !process.env.APEX_PINNED_XAUCLOUD }, async () => {
  const out = await mkdtemp(join(tmpdir(), 'apex-116-test-'));
  try {
    const receipt = await generateApexV4116(process.env.APEX_PINNED_XAUCLOUD, out);
    assert.equal(receipt.eaVersion, '4.116');
    const engine = await readFile(join(out, 'Apex-V4-Engine.mqh'), 'utf8');
    const mq5 = await readFile(join(out, 'Apex-V4.mq5'), 'utf8');
    assert.ok(mq5.includes('#property version   "4.116"'));
    assert.ok(!engine.includes('Apex V4.115') && !engine.includes(String.raw`\"eaVersion\":\"4.115\"`));
    assert.ok(engine.includes('Apex V4.116 | ') && engine.includes(String.raw`\"eaVersion\":\"4.116\"`));
    assert.ok(engine.includes('string verdict=ApexStrongPullbackVerdict(chosen.stage,chosen.oppositeImpulse,q.bid,utcNow,brokerOffset,g_m10Decision.confidence);'));
    assert.ok(engine.includes('if(n==4&&parts[0]=="NONE"&&ApexApplyStopLoss(parts[3]))n=3;'));
    // Outlook baskets are never filtered: the filter lives only in the native pullback path.
    const outlook = engine.slice(engine.indexOf('void ApexBasketPoll()'), engine.indexOf('void ApexBasketReplayTick()'));
    assert.ok(!outlook.includes('ApexStrongPullbackVerdict'));
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
