import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openLicenseStore } from '../license-store.mjs';
import { createNativeBackground } from '../intelligence/apex-native-background.mjs';
import { nativeChatContext, observeNativeChat } from '../intelligence/apex4-runtime.mjs';

async function waitFor(predicate) {
  const deadline = Date.now() + 5_000;
  while (!predicate() && Date.now() < deadline) await setTimeout(10);
  assert.ok(predicate(), 'background work did not finish');
}

test('chat queue coalesces observations, stays bounded, and runs after the caller returns', async () => {
  const applied = [];
  const worker = createNativeBackground({
    chatCapacity: 2,
    observeChat: (...args) => { applied.push(args); }
  });
  worker.observe('a', { observedAt: 1 }, 'a-epoch');
  worker.observe('b', { observedAt: 2 }, 'b-epoch');
  worker.observe('c', { observedAt: 3 }, 'c-epoch');
  worker.observe('b', { observedAt: 4 }, 'b-epoch');
  worker.observe('b', { observedAt: 2 }, 'b-epoch');
  assert.deepEqual(applied, []);
  await waitFor(() => applied.length === 2);
  assert.deepEqual(applied, [['c', { observedAt: 3 }, 'c-epoch'], ['b', { observedAt: 4 }, 'b-epoch']]);
});

test('a transient chat failure retries the newest observation only', async () => {
  const seen = [];
  const worker = createNativeBackground({
    observeChat: (key, { observedAt }) => {
      seen.push(observedAt);
      if (seen.length === 1) throw Error('transient runtime failure');
    }
  });
  worker.observe('a', { observedAt: 1 }, 'epoch');
  await waitFor(() => seen.length === 1);
  worker.observe('a', { observedAt: 2 }, 'epoch');
  await waitFor(() => seen.length === 2);
  assert.deepEqual(seen, [1, 2]);
});

test('durable alerts survive restart, retry delivery, and deduplicate pending and delivered jobs', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'apex-native-background-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const one = { eventId: 'first', license: 'customer-a', type: 'NATIVE_POSITIONS_OBSERVED' };
  const two = { eventId: 'second', license: 'customer-b', type: 'NATIVE_STRONG_OUTLOOK_RECEIVED' };
  let store = openLicenseStore(dataDir);
  store.write(tx => {
    assert.equal(tx.enqueueNativeAlert(one), true);
    assert.equal(tx.enqueueNativeAlert(one), false);
  });
  store.close();
  store = openLicenseStore(dataDir);
  const deliveries = [];
  const warnings = [];
  const worker = createNativeBackground({
    store, observeChat: () => {}, logger: { warn: reason => warnings.push(reason) },
    deliverAlert: alert => {
      deliveries.push(alert.eventId);
      if (deliveries.length === 1) throw Error('temporary error with sensitive details');
    }
  });
  t.after(() => { worker.stop(); store.close(); });
  worker.start();
  store.write(tx => {
    assert.equal(tx.enqueueNativeAlert(two), true);
    assert.equal(tx.enqueueNativeAlert(two), false);
  });
  assert.deepEqual(deliveries, []);
  await waitFor(() => deliveries.length === 3);
  assert.equal(deliveries[0], deliveries[2]);
  assert.notEqual(deliveries[0], deliveries[1]);
  assert.deepEqual(warnings, ['APEX_NATIVE_ALERT_RETRY']);
  assert.equal(store.read(tx => tx.hasReadyNativeAlerts(Date.now() + 60_000)), false);
  store.write(tx => {
    assert.equal(tx.enqueueNativeAlert(one), false);
    assert.equal(tx.enqueueNativeAlert(two), false);
  });
});

test('native chat hides observations from a previous binding and ignores delayed snapshots', async () => {
  const now = Date.now();
  const license = 'fixture-native-chat';
  const current = { observedAt: now, quote: { bid: 3010, ask: 3011, atMs: now }, balance: 123 };
  observeNativeChat(license, current, now, 'before-reset');
  observeNativeChat(license, { ...current, observedAt: now - 1, balance: 0 }, now, 'before-reset');
  const outlook = { status: 'BRIDGE_UNAVAILABLE', signal: null };
  assert.equal((await nativeChatContext(license, now, outlook, () => 'before-reset')).nativeTerminal.balance, 123);
  const reset = await nativeChatContext(license, now, outlook, () => 'after-reset');
  assert.equal(reset.nativeTerminal, null);
  assert.equal(reset.historicalNativeQuote, null);
  assert.equal(reset.marketStatus, 'UNAVAILABLE');
});
