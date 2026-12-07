import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { createRuntimeBackup } from '../runtime-backup.mjs';
import { inspectLicenseStore, LICENSE_STORE_FILE, openLicenseStore } from '../license-store.mjs';

const exec = promisify(execFile);
const storeModule = new URL('../license-store.mjs', import.meta.url).href;

async function fixture(t) {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'apex-license-store-'));
  t.after(() => rm(parent, { force: true, recursive: true }));
  return { parent, dataDir: path.join(parent, 'live'), backupDir: path.join(parent, 'backup') };
}

test('offline migration verifies complete legacy records and pending jobs, is durable and replays without reverting edits', async (t) => {
  const { dataDir, backupDir } = await fixture(t);
  const now = new Date().toISOString();
  const licenses = {
    'APEX-JANE': {
      status: 'ACTIVE', account: '2026', customer: 'Jane', expiresAt: '2099-06-30T00:00:00Z',
      nativeStrategy: 'OUTLOOK', nativeStopLoss: 'SL50', commandRevision: 17,
      configHash: '55aaff0000', pendingCommand: 'ARM', commandUpdatedAt: now,
      activatedAt: now, lastSeen: now, lastAccount: '2026', balance: 3210.55,
      customMetadata: { a: ['a', { b: false }] }
    },
    'APEX-JOE': {
      status: 'DISABLED', account: '141', lastAccount: '141', lastSeen: '2020-01-01T00:00:00Z',
      activatedAt: now, customer: 'Joe', campaignActive: true
    }
  };
  const configs = { 'APEX-JANE': { armed: true, normalL1MarginPct: 15 }, 'APEX-ORPHAN': { armed: false } };
  const defaults = { armed: false, accountProfile: 'NORMAL', normalL1MarginPct: 20 };
  const pending = {
    id: 'queued-bridge-command', license: 'APEX-JANE', kind: 'config', attempts: 2,
    route: '/api/cloud/apex/bridge/config/upsert', payload: { license: 'APEX-JANE', commandRevision: 17 }
  };
  const json = {
    'licenses.json': JSON.stringify(licenses, null, 2) + '\n',
    'license-configs.json': JSON.stringify(configs),
    'config.json': JSON.stringify(defaults),
    'bridge-outbox.ndjson': JSON.stringify(pending) + '\n',
    'events.ndjson': '{"eventId":"production-history-example"}\n'
  };

  assert.throws(() => openLicenseStore(dataDir, { requireVerifiedBackup: true }), /VERIFIED_BACKUP_REQUIRED/);
  await mkdir(dataDir);
  for (const [name, contents] of Object.entries(json)) await writeFile(path.join(dataDir, name), contents, { mode: 0o600 });
  assert.throws(() => openLicenseStore(dataDir, { requireVerifiedBackup: true }), /VERIFIED_BACKUP_REQUIRED/);
  assert.equal(inspectLicenseStore(dataDir), null);

  await createRuntimeBackup({ dataDir, backupDir });
  await writeFile(path.join(dataDir, LICENSE_STORE_FILE), '', { mode: 0o600 });
  const cli = new URL('../scripts/migrate-license-store.mjs', import.meta.url);
  const firstRun = JSON.parse((await exec(process.execPath, [cli.pathname, dataDir, backupDir])).stdout);
  assert.deepEqual(firstRun.source, firstRun.destination);
  assert.equal(firstRun.source.licenses.count, 2);
  assert.equal(firstRun.source.configs.count, 2);
  assert.equal(firstRun.source.bridge.count, 1);
  assert.equal(firstRun.source.defaults.count, 3);
  assert.equal(firstRun.verifiedBackup, true);
  assert.equal(firstRun.integrityCheck, 'ok');
  for (const [name, contents] of Object.entries(json)) {
    assert.equal(await readFile(path.join(dataDir, name), 'utf8'), contents);
  }

  const store = openLicenseStore(dataDir, { requireVerifiedBackup: true });
  assert.deepEqual(store.allLicenses(), licenses);
  assert.deepEqual(store.allConfigs(), configs);
  assert.deepEqual(store.defaults, defaults);
  assert.equal(store.getTelemetry('APEX-JANE')?.balance, 3210.55);
  assert.equal(store.getTelemetry('APEX-JOE'), null, 'older telemetry does not become live after reactivation/rebinding');
  assert.equal(store.pendingBridge(), 1);
  const [job] = store.write((tx) => tx.leaseBridge(Date.now(), 3000, 20));
  assert.deepEqual(job.entry, pending);
  assert.equal(job.attempts, 3);
  store.write((tx) => {
    tx.setLicense('APEX-JANE', { ...tx.getLicense('APEX-JANE'), status: 'DISABLED' });
    tx.completeBridge(job.entry.id, job.token);
  });
  store.close();

  await writeFile(path.join(dataDir, 'config.json'), '{"armed":true}');
  const replay = JSON.parse((await exec(process.execPath, [cli.pathname, dataDir, backupDir])).stdout);
  assert.deepEqual(replay, firstRun);
  const restarted = openLicenseStore(dataDir, { requireVerifiedBackup: true });
  try {
    assert.equal(restarted.getLicense('APEX-JANE').status, 'DISABLED');
    assert.equal(restarted.pendingBridge(), 0, 'completed sync event is not reimported');
    assert.deepEqual(restarted.defaults, defaults, 'changing legacy global defaults cannot reset customer preferences');
  } finally {
    restarted.close();
  }
  for (const [name, contents] of Object.entries(json)) {
    if (name !== 'config.json') assert.equal(await readFile(path.join(dataDir, name), 'utf8'), contents);
  }
});

test('an invalid legacy source blocks migration and a repaired source can be migrated on retry', async (t) => {
  const { dataDir } = await fixture(t);
  await mkdir(dataDir);
  await writeFile(path.join(dataDir, 'licenses.json'), '{"APEX-A":{"account":"1","status":"ACTIVE"}}');
  await writeFile(path.join(dataDir, 'license-configs.json'), '{"APEX-A":null}');
  assert.throws(() => openLicenseStore(dataDir), /INVALID_RECORD:license-configs/);
  assert.equal(inspectLicenseStore(dataDir), null);
  await writeFile(path.join(dataDir, 'license-configs.json'), '{"APEX-A":{"armed":true}}');
  const repaired = openLicenseStore(dataDir);
  try {
    assert.equal(repaired.getLicense('APEX-A').account, '1');
    assert.equal(repaired.getConfig('APEX-A').armed, true);
  } finally {
    repaired.close();
  }
});

test('failed multi-record writes roll back, and deletion/rebinding prevents stale writes after restart', async (t) => {
  const { dataDir } = await fixture(t);
  const key = 'APEX-RELIABLE';
  const store = openLicenseStore(dataDir);
  store.write((tx) => {
    tx.setLicense(key, { status: 'ACTIVE', account: '31', bindingEpoch: 0, commandRevision: 1 });
    tx.setConfig(key, { armed: false });
    tx.setTelemetry(key, 0, { balance: 1000 });
  });

  assert.throws(() => store.write((tx) => {
    tx.setConfig(key, { armed: true });
    tx.setLicense(key, null);
  }), /CHECK constraint failed/);
  assert.equal(store.getConfig(key).armed, false);
  assert.equal(store.getLicense(key).commandRevision, 1);
  assert.throws(() => store.write(async (tx) => {
    tx.setConfig(key, { armed: true });
  }), /MUST_BE_SYNCHRONOUS/);
  assert.equal(store.getConfig(key).armed, false);

  store.write((tx) => tx.setLicense(key, { ...tx.getLicense(key), account: '57', bindingEpoch: 1 }));
  assert.equal(store.getTelemetry(key, 1), null);
  assert.throws(() => store.write((tx) => tx.setTelemetry(key, 0, { balance: 0 })), /STALE_BINDING/);
  assert.equal(store.getTelemetry(key, 0).balance, 1000);
  store.write((tx) => tx.deleteLicense(key));
  store.close();

  const restarted = openLicenseStore(dataDir);
  try {
    assert.equal(restarted.isDeleted(key), true);
    assert.equal(restarted.getLicense(key), null);
    assert.throws(() => restarted.write((tx) => tx.setTelemetry(key, 1, { balance: 99 })), /STALE_BINDING/);
    assert.throws(() => restarted.write((tx) => tx.setLicense(key, { status: 'ACTIVE' })), /LICENSE_DELETED/);
    assert.equal(restarted.getConfig(key).armed, false);
  } finally {
    restarted.close();
  }
});

test('a read snapshot keeps authorization metadata and configuration from one revision', async (t) => {
  const { dataDir } = await fixture(t);
  const reader = openLicenseStore(dataDir);
  const writer = openLicenseStore(dataDir);
  try {
    writer.write((tx) => {
      tx.setLicense('APEX-STATE', { commandRevision: 1, pendingCommand: 'ARM' });
      tx.setConfig('APEX-STATE', { armed: true });
    });
    reader.read((tx) => {
      assert.equal(tx.getLicense('APEX-STATE').commandRevision, 1);
      writer.write((update) => {
        update.setLicense('APEX-STATE', { commandRevision: 2, pendingCommand: 'DISARM' });
        update.setConfig('APEX-STATE', { armed: false });
      });
      assert.equal(tx.getConfig('APEX-STATE').armed, true);
    });
    reader.read((tx) => {
      assert.equal(tx.getLicense('APEX-STATE').commandRevision, 2);
      assert.equal(tx.getConfig('APEX-STATE').armed, false);
    });
  } finally {
    writer.close();
    reader.close();
  }
});

test('independent processes serialize complete writes and an abrupt crash cannot publish half a transaction', async (t) => {
  const { dataDir } = await fixture(t);
  const store = openLicenseStore(dataDir);
  try {
    store.write((tx) => tx.setLicense('SHARED', { commandRevision: 0 }));
    const writer = `
      import { openLicenseStore } from ${JSON.stringify(storeModule)};
      const [dir, worker] = process.argv.slice(1);
      const store = openLicenseStore(dir, { busyTimeoutMs: 2500 });
      for (let n = 1; n <= 40; n++) store.write(tx => {
        const { commandRevision } = tx.getLicense('SHARED');
        tx.setLicense('SHARED', { commandRevision: commandRevision + 1 });
        tx.setLicense(worker, { commandRevision: n });
        tx.setConfig(worker, { armed: n % 2 === 0, sequence: n });
      });
      store.close();
    `;
    await Promise.all(Array.from({ length: 5 }, (_, worker) =>
      exec(process.execPath, ['--input-type=module', '-e', writer, dataDir, 'WORKER-' + worker])));
    assert.equal(store.getLicense('SHARED').commandRevision, 200);
    for (let worker = 0; worker < 5; worker++) {
      assert.equal(store.getLicense('WORKER-' + worker).commandRevision, 40);
      assert.deepEqual(store.getConfig('WORKER-' + worker), { armed: true, sequence: 40 });
    }

    const interruptedWriter = `
      import { DatabaseSync } from 'node:sqlite';
      const db = new DatabaseSync(process.argv[1]);
      db.exec('BEGIN IMMEDIATE');
      db.prepare('UPDATE licenses SET body = ? WHERE key = ?').run('{"commandRevision":201}', 'SHARED');
      console.log('pending');
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', interruptedWriter, path.join(dataDir, LICENSE_STORE_FILE)], {
      stdio: ['ignore', 'pipe', 'inherit']
    });
    try {
      const ready = await Promise.race([
        once(child.stdout, 'data').then(([value]) => value.toString().trim()),
        once(child, 'exit').then(([code]) => `unexpected exit ${code}`)
      ]);
      assert.equal(ready, 'pending');
      assert.equal(store.getLicense('SHARED').commandRevision, 200);
      assert.throws(() => store.write((tx) => tx.setConfig('SHARED', { armed: true })), /database is locked/);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      }
    }
    assert.equal(store.getLicense('SHARED').commandRevision, 200);
    assert.equal(store.getConfig('SHARED'), null);
    store.write((tx) => tx.setConfig('SHARED', { armed: false }));
  } finally {
    store.close();
  }
  const restarted = openLicenseStore(dataDir);
  try {
    assert.deepEqual(restarted.getConfig('SHARED'), { armed: false });
    const reader = new DatabaseSync(path.join(dataDir, LICENSE_STORE_FILE), { readOnly: true });
    try {
      assert.equal(reader.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
      reader.close();
    }
  } finally {
    restarted.close();
  }
});

test('durable background jobs deduplicate, retry, and serialize bridge changes per license', async (t) => {
  const { dataDir } = await fixture(t);
  const store = openLicenseStore(dataDir);
  try {
    store.write((tx) => {
      assert.equal(tx.enqueueNativeAlert({ eventId: 'alert-A', account: '7788' }), true);
      assert.equal(tx.enqueueNativeAlert({ eventId: 'alert-A', account: '7788' }), false);
      for (const [id, license] of [['A1', 'A'], ['A2', 'A'], ['B1', 'B']]) {
        tx.enqueueBridge({ id, license, route: '/test', payload: { license } });
      }
    });
    const now = Date.now() + 50;
    assert.equal(store.hasReadyNativeAlerts(now), true);
    const first = store.write((tx) => tx.leaseNativeAlerts(now, 50, 3))[0];
    assert.equal(first.event.account, '7788');
    assert.equal(store.hasReadyNativeAlerts(now), false);
    const second = store.write((tx) => tx.leaseNativeAlerts(now + 51, 50, 3))[0];
    assert.equal(second.attempts, 2, 'unacknowledged alert becomes eligible after lease expiry');
    store.write((tx) => {
      assert.equal(tx.completeNativeAlert('alert-A', first.token), false);
      assert.equal(tx.completeNativeAlert('alert-A', second.token), true);
    });

    const batch = store.write((tx) => tx.leaseBridge(now, 100, 10));
    assert.deepEqual(batch.map(({ entry }) => entry.id), ['A1', 'B1']);
    assert.equal(store.hasReadyBridge(now + 50), false);
    store.write((tx) => {
      tx.retryBridge('A1', batch[0].token, now + 200);
      tx.completeBridge('B1', batch[1].token);
    });
    assert.equal(store.hasReadyBridge(now + 101), false, 'A2 cannot bypass A1 while A1 is waiting to retry');
    const retried = store.write((tx) => tx.leaseBridge(now + 201, 100, 10));
    assert.equal(retried[0].entry.id, 'A1');
    store.write((tx) => tx.completeBridge('A1', retried[0].token));
    assert.equal(store.write((tx) => tx.leaseBridge(now + 202, 100, 10))[0].entry.id, 'A2');
  } finally {
    store.close();
  }
});
