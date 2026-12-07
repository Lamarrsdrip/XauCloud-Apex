import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { extractLegacyTelemetry } from './apex-telemetry.mjs';

export const LICENSE_STORE_FILE = 'license-store.sqlite';

const MIGRATION_KEY = 'legacy-json-v1';
const DEFAULT_CONFIG_KEY = 'legacy-config-defaults';
const LEGACY_FILES = Object.freeze({
  defaults: 'config.json',
  licenses: 'licenses.json',
  configs: 'license-configs.json',
  bridge: 'bridge-outbox.ndjson'
});

function checksum(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readLegacySource(dataDir, name) {
  try {
    return readFileSync(path.join(dataDir, name));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function parseLegacyObject(raw, name, keyed = true) {
  if (raw === null) return keyed ? {} : null;
  let value;
  try {
    value = JSON.parse(raw.toString());
  } catch {
    throw new Error(`LICENSE_MIGRATION_INVALID_JSON:${name}`);
  }
  if (!isRecord(value) || (keyed && Object.values(value).some((row) => !isRecord(row)))) {
    throw new Error(`LICENSE_MIGRATION_INVALID_RECORD:${name}`);
  }
  return value;
}

function parseLegacyBridge(raw) {
  if (raw === null) return [];
  return raw.toString().split('\n').filter((line) => line.trim()).map((line, index) => {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      throw new Error(`LICENSE_MIGRATION_INVALID_BRIDGE_EVENT:${index + 1}`);
    }
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id ||
        typeof entry.license !== 'string' || !entry.license || typeof entry.route !== 'string' ||
        !isRecord(entry.payload)) {
      throw new Error(`LICENSE_MIGRATION_INVALID_BRIDGE_EVENT:${index + 1}`);
    }
    return entry;
  });
}

function verifyLegacySource(raw, name, backup) {
  const entry = backup.files.find((file) => file.path === name);
  if ((raw === null && entry) || (raw !== null && (!entry || entry.sha256 !== checksum(raw)))) {
    throw new Error(`LICENSE_MIGRATION_BACKUP_MISMATCH:${name}`);
  }
}

function digestRows(rows) {
  return {
    count: Object.keys(rows).length,
    sha256: checksum(JSON.stringify(Object.keys(rows).sort().map((key) => [key, rows[key]])))
  };
}

function migrateLegacy(db, dataDir, tx, readPendingBridge, { requireVerifiedBackup, verifiedBackup }) {
  const readMarker = db.prepare('SELECT body FROM storage_metadata WHERE key = ?');
  const existing = readMarker.get(MIGRATION_KEY);
  if (existing) {
    const report = JSON.parse(existing.body);
    if (requireVerifiedBackup && !report.verifiedBackup) {
      throw new Error('LICENSE_MIGRATION_VERIFIED_BACKUP_REQUIRED');
    }
    return report;
  }

  const sources = Object.fromEntries(
    Object.entries(LEGACY_FILES).map(([key, name]) => [key, readLegacySource(dataDir, name)])
  );
  if (requireVerifiedBackup && !verifiedBackup) {
    throw new Error('LICENSE_MIGRATION_VERIFIED_BACKUP_REQUIRED');
  }
  if (verifiedBackup) {
    if (verifiedBackup.version !== 1 || verifiedBackup.source !== realpathSync(dataDir) || !Array.isArray(verifiedBackup.files)) {
      throw new Error('LICENSE_MIGRATION_INVALID_BACKUP_MANIFEST');
    }
    for (const [key, name] of Object.entries(LEGACY_FILES)) verifyLegacySource(sources[key], name, verifiedBackup);
  }

  const licenses = parseLegacyObject(sources.licenses, LEGACY_FILES.licenses);
  const configs = parseLegacyObject(sources.configs, LEGACY_FILES.configs);
  const defaults = parseLegacyObject(sources.defaults, LEGACY_FILES.defaults, false);
  const bridge = parseLegacyBridge(sources.bridge);
  if (defaults !== null) {
    db.prepare('INSERT INTO storage_metadata (key, body) VALUES (?, ?)').run(DEFAULT_CONFIG_KEY, JSON.stringify(defaults));
  }
  for (const [key, license] of Object.entries(licenses)) {
    tx.setLicense(key, license);
    const account = String(license.account ?? '').trim();
    if (!account || account !== String(license.lastAccount ?? '').trim()) continue;
    const lastSeen = Date.parse(license.lastSeen);
    const activatedAt = Date.parse(license.activatedAt);
    if (Number.isFinite(activatedAt) && (!Number.isFinite(lastSeen) || lastSeen < activatedAt)) continue;
    const telemetry = extractLegacyTelemetry(license);
    if (telemetry) tx.setTelemetry(key, license.bindingEpoch, telemetry);
  }
  for (const [key, config] of Object.entries(configs)) tx.setConfig(key, config);
  for (const entry of bridge) {
    if (!tx.enqueueBridge(entry)) throw new Error('LICENSE_MIGRATION_DUPLICATE_BRIDGE_EVENT_ID');
  }

  const digestBridge = (events) => ({ count: events.length, sha256: checksum(JSON.stringify(events)) });
  const defaultRow = readMarker.get(DEFAULT_CONFIG_KEY);
  const source = {
    licenses: digestRows(licenses), configs: digestRows(configs), bridge: digestBridge(bridge),
    defaults: defaults === null ? null : digestRows(defaults)
  };
  const destination = {
    licenses: digestRows(tx.allLicenses()),
    configs: digestRows(tx.allConfigs()),
    bridge: digestBridge(readPendingBridge()),
    defaults: defaultRow ? digestRows(JSON.parse(defaultRow.body)) : null
  };
  if (JSON.stringify(source) !== JSON.stringify(destination)) {
    throw new Error('LICENSE_MIGRATION_FIELD_VERIFICATION_FAILED');
  }
  for (const [key, name] of Object.entries(LEGACY_FILES)) {
    const latest = readLegacySource(dataDir, name);
    if (latest === null ? sources[key] !== null : sources[key] === null || !latest.equals(sources[key])) {
      throw new Error(`LICENSE_MIGRATION_SOURCE_CHANGED:${name}`);
    }
  }
  const report = {
    source, destination, legacyFiles: Object.values(sources).filter((raw) => raw !== null).length,
    verifiedBackup: Boolean(verifiedBackup), completedAt: new Date().toISOString()
  };
  db.prepare('INSERT INTO storage_metadata (key, body) VALUES (?, ?)').run(MIGRATION_KEY, JSON.stringify(report));
  return report;
}

export function inspectLicenseStore(dir) {
  const filename = path.join(dir, LICENSE_STORE_FILE);
  if (!existsSync(filename)) return null;
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'storage_metadata'").get();
    if (!table) return null;
    const marker = db.prepare('SELECT body FROM storage_metadata WHERE key = ?').get(MIGRATION_KEY);
    if (!marker) return null;
    const results = db.prepare('PRAGMA integrity_check').all().map((row) => row.integrity_check);
    if (results.length !== 1 || results[0] !== 'ok') throw new Error('LICENSE_STORAGE_INTEGRITY_CHECK_FAILED');
    return { ...JSON.parse(marker.body), integrityCheck: 'ok' };
  } finally {
    db.close();
  }
}

function transact(db, mode, methods, callback) {
  db.exec(mode === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN');
  let active = true;
  const tx = Object.fromEntries(Object.entries(methods).map(([name, method]) => [name, (...args) => {
    if (!active) throw new Error('LICENSE_STORAGE_TRANSACTION_CLOSED');
    return method(...args);
  }]));
  try {
    const result = callback(tx);
    if (result && typeof result.then === 'function') {
      Promise.resolve(result).catch(() => {});
      throw new TypeError('LICENSE_STORAGE_TRANSACTION_MUST_BE_SYNCHRONOUS');
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch (rollbackError) {
      // SQLite can already have rolled back after a storage error.
      if (db.isTransaction) throw new AggregateError([error, rollbackError], 'LICENSE_STORAGE_ROLLBACK_FAILED');
    }
    throw error;
  } finally {
    active = false;
  }
}

function prepareRecords(db, table) {
  const get = db.prepare(`SELECT body FROM ${table} WHERE key = ?`);
  const set = db.prepare(`INSERT INTO ${table} (key, body) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET body = excluded.body WHERE body <> excluded.body`);
  const all = db.prepare(`SELECT key, body FROM ${table}`);
  return {
    get: (key) => {
      const row = get.get(key);
      return row ? JSON.parse(row.body) : null;
    },
    set: (key, body) => { set.run(key, JSON.stringify(body)); },
    all: () => Object.fromEntries(all.all().map((row) => [row.key, JSON.parse(row.body)]))
  };
}

function prepareJobs(db, table, dispatchOrder = '') {
  const insert = db.prepare(`INSERT INTO ${table} (id, partition, body, available_at, attempts)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`);
  const eligible = `FROM ${table} AS job WHERE available_at <= ? ${dispatchOrder}`;
  const next = db.prepare(`SELECT id, body, attempts ${eligible} ORDER BY available_at, sequence LIMIT ?`);
  const ready = db.prepare(`SELECT 1 ${eligible} LIMIT 1`);
  const lease = db.prepare(`UPDATE ${table} SET token = ?, available_at = ?, attempts = attempts + 1 WHERE id = ?`);
  const complete = db.prepare(`DELETE FROM ${table} WHERE id = ? AND token = ?`);
  const retry = db.prepare(`UPDATE ${table} SET token = NULL, available_at = ? WHERE id = ? AND token = ?`);
  const count = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`);
  const all = db.prepare(`SELECT body FROM ${table} ORDER BY sequence`);
  return {
    hasReady: (now) => Boolean(ready.get(now)),
    enqueue: (id, value, partition = '', attempts = 0) =>
      insert.run(id, partition, JSON.stringify(value), Date.now(), attempts).changes === 1,
    lease: (now, leaseMs, limit) => next.all(now, limit).map((row) => {
      const token = randomUUID();
      lease.run(token, now + leaseMs, row.id);
      return { value: JSON.parse(row.body), token, attempts: row.attempts + 1 };
    }),
    complete: (id, token) => complete.run(id, token).changes === 1,
    retry: (id, token, availableAt) => retry.run(availableAt, id, token).changes === 1,
    count: () => count.get().count,
    all: () => all.all().map((row) => JSON.parse(row.body))
  };
}

export function openLicenseStore(dir, { busyTimeoutMs = 150, requireVerifiedBackup = false, verifiedBackup = null } = {}) {
  if (!Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0 || busyTimeoutMs > 5000) {
    throw new RangeError('INVALID_LICENSE_STORAGE_BUSY_TIMEOUT');
  }
  const dataDir = path.resolve(dir);
  const filename = path.join(dataDir, LICENSE_STORE_FILE);
  if (requireVerifiedBackup && !verifiedBackup && !existsSync(filename)) {
    throw new Error('LICENSE_MIGRATION_VERIFIED_BACKUP_REQUIRED');
  }

  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  try {
    closeSync(openSync(filename, 'wx', 0o600));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const db = new DatabaseSync(filename);

  try {
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    const journal = db.prepare('PRAGMA journal_mode = WAL').get();
    if (journal.journal_mode !== 'wal') throw new Error('LICENSE_STORAGE_WAL_REQUIRED');
    db.exec(`PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS storage_metadata (
        key TEXT PRIMARY KEY, body TEXT NOT NULL CHECK (json_valid(body) AND json_type(body) = 'object')
      ) STRICT;
      CREATE TABLE IF NOT EXISTS licenses (
        key TEXT PRIMARY KEY, body TEXT NOT NULL CHECK (json_valid(body) AND json_type(body) = 'object')
      ) STRICT;
      CREATE TABLE IF NOT EXISTS license_configs (
        key TEXT PRIMARY KEY, body TEXT NOT NULL CHECK (json_valid(body) AND json_type(body) = 'object')
      ) STRICT;
      CREATE TABLE IF NOT EXISTS license_tombstones (
        key TEXT PRIMARY KEY, body TEXT NOT NULL CHECK (json_valid(body) AND json_type(body) = 'object')
      ) STRICT;
      CREATE TABLE IF NOT EXISTS license_telemetry (
        key TEXT NOT NULL,
        binding_epoch TEXT NOT NULL,
        body TEXT NOT NULL CHECK (json_valid(body) AND json_type(body) = 'object'),
        PRIMARY KEY (key, binding_epoch)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS license_diagnostics (
        key TEXT PRIMARY KEY, body TEXT NOT NULL CHECK (json_valid(body) AND json_type(body) = 'object')
      ) STRICT;
      CREATE TABLE IF NOT EXISTS native_alert_jobs (
        sequence INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        partition TEXT NOT NULL,
        body TEXT NOT NULL CHECK (json_valid(body) AND json_type(body) = 'object'),
        available_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        token TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS native_alert_jobs_ready ON native_alert_jobs(available_at, sequence);
      CREATE TABLE IF NOT EXISTS native_alert_receipts (
        id TEXT PRIMARY KEY
      ) STRICT;
      CREATE TABLE IF NOT EXISTS bridge_jobs (
        sequence INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        partition TEXT NOT NULL,
        body TEXT NOT NULL CHECK (json_valid(body) AND json_type(body) = 'object'),
        available_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        token TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS bridge_jobs_ready ON bridge_jobs(available_at, sequence);
      CREATE INDEX IF NOT EXISTS bridge_jobs_partition ON bridge_jobs(partition, sequence);
    `);
    const licenses = prepareRecords(db, 'licenses');
    const configs = prepareRecords(db, 'license_configs');
    const tombstones = prepareRecords(db, 'license_tombstones');
    const diagnostics = prepareRecords(db, 'license_diagnostics');
    const getTelemetry = db.prepare('SELECT body FROM license_telemetry WHERE key = ? AND binding_epoch = ?');
    const setTelemetry = db.prepare(`INSERT INTO license_telemetry (key, binding_epoch, body) VALUES (?, ?, ?)
      ON CONFLICT(key, binding_epoch) DO UPDATE SET body = excluded.body WHERE body <> excluded.body`);
    const removeLicense = db.prepare('DELETE FROM licenses WHERE key = ?');
    const alerts = prepareJobs(db, 'native_alert_jobs');
    const completedAlert = db.prepare('SELECT 1 FROM native_alert_receipts WHERE id = ?');
    const rememberAlert = db.prepare('INSERT INTO native_alert_receipts (id) VALUES (?)');
    const bridge = prepareJobs(db, 'bridge_jobs', `AND NOT EXISTS (
      SELECT 1 FROM bridge_jobs AS prior WHERE prior.partition = job.partition AND prior.sequence < job.sequence
    )`);

    const readers = {
      getLicense: licenses.get,
      getConfig: configs.get,
      allLicenses: licenses.all,
      allConfigs: configs.all,
      isDeleted: (key) => tombstones.get(key) !== null,
      getTelemetry: (key, bindingEpoch = 0) => {
        const row = getTelemetry.get(key, String(bindingEpoch ?? 0));
        return row ? JSON.parse(row.body) : null;
      },
      getDiagnostic: diagnostics.get,
      hasReadyNativeAlerts: alerts.hasReady,
      hasReadyBridge: bridge.hasReady,
      pendingBridge: bridge.count
    };
    const writers = {
      ...readers,
      setLicense(key, license) {
        if (readers.isDeleted(key)) throw new Error('LICENSE_DELETED');
        licenses.set(key, license);
      },
      setConfig: configs.set,
      setTelemetry(key, bindingEpoch = 0, telemetry) {
        const license = licenses.get(key);
        const epoch = String(bindingEpoch ?? 0);
        if (!license || String(license.bindingEpoch ?? 0) !== epoch) {
          throw new Error('LICENSE_STORAGE_STALE_BINDING');
        }
        setTelemetry.run(key, epoch, JSON.stringify(telemetry));
      },
      setDiagnostic: diagnostics.set,
      deleteLicense(key) {
        const license = licenses.get(key);
        if (readers.isDeleted(key)) return false;
        tombstones.set(key, { deletedAt: new Date().toISOString(), license });
        return removeLicense.run(key).changes === 1;
      },
      enqueueNativeAlert: (event) => !completedAlert.get(event.eventId) && alerts.enqueue(event.eventId, event),
      leaseNativeAlerts: (now, leaseMs, limit) =>
        alerts.lease(now, leaseMs, limit).map(({ value: event, ...lease }) => ({ event, ...lease })),
      completeNativeAlert(id, token) {
        if (!alerts.complete(id, token)) return false;
        rememberAlert.run(id);
        return true;
      },
      retryNativeAlert: alerts.retry,
      enqueueBridge: (entry) =>
        bridge.enqueue(entry.id, entry, entry.license, Number.isSafeInteger(entry.attempts) ? entry.attempts : 0),
      leaseBridge: (now, leaseMs, limit) =>
        bridge.lease(now, leaseMs, limit).map(({ value: entry, ...lease }) => ({ entry, ...lease })),
      completeBridge: bridge.complete,
      retryBridge: bridge.retry
    };

    const store = {
      ...readers,
      get defaults() {
        const row = db.prepare('SELECT body FROM storage_metadata WHERE key = ?').get(DEFAULT_CONFIG_KEY);
        return row ? JSON.parse(row.body) : null;
      },
      read: (fn) => transact(db, 'read', readers, fn),
      write: (fn) => transact(db, 'write', writers, fn),
      close: () => db.close()
    };
    store.migration = store.write((tx) =>
      migrateLegacy(db, dataDir, tx, bridge.all, { requireVerifiedBackup, verifiedBackup }));
    return Object.freeze(store);
  } catch (error) {
    db.close();
    throw error;
  }
}
