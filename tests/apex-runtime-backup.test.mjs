import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createRuntimeBackup, verifyRuntimeBackup } from '../runtime-backup.mjs';
import { createReleaseStore } from '../release-store.mjs';

const execFileAsync = promisify(execFile);
const backupScript = fileURLToPath(new URL('../scripts/backup-apex-runtime.mjs', import.meta.url));

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'apex-runtime-backup-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const dataDir = path.join(temp, 'live');
  const backupDir = path.join(temp, 'backup');
  await fs.mkdir(dataDir, { mode: 0o700 });
  await fs.mkdir(path.join(dataDir, 'astra-chats'));
  await fs.chmod(path.join(dataDir, 'astra-chats'), 0o750);
  await fs.writeFile(path.join(dataDir, 'astra-chats', 'fixture.json'), '{"messages":[]}', { mode: 0o600 });
  await fs.writeFile(path.join(dataDir, 'licenses.json'), '{"isolated-license":{"account":"24001"}}');
  await fs.writeFile(path.join(dataDir, 'license-configs.json'), '{"isolated-license":{"nativeStopLoss":"SL50"}}');
  await fs.writeFile(path.join(dataDir, 'bridge-outbox.ndjson'), '{"kind":"pending"}\n');
  await fs.mkdir(path.join(dataDir, 'empty-dir'));
  return { dataDir, backupDir };
}

test('runtime backup verifies all captured bytes, nested files, empty directories and private permissions', async t => {
  const options = await fixture(t);
  const manifest = await createRuntimeBackup(options);
  assert.deepEqual(await verifyRuntimeBackup(options), manifest);
  assert.equal(manifest.files.length, 4);
  assert.equal(manifest.directories.length, 3);
  assert.equal(manifest.files.find(file => file.path === 'astra-chats/fixture.json').mode, 0o600);
  assert.equal(manifest.directories.find(dir => dir.path === 'astra-chats').mode, 0o750);
  assert.equal((await fs.stat(options.backupDir)).mode & 0o077, 0);
  assert.equal((await fs.stat(path.join(options.backupDir, 'manifest.json'))).mode & 0o077, 0);
  await assert.rejects(createRuntimeBackup(options), { code: 'EEXIST' });
});

test('runtime backup verification rejects stale source and tampered backup', async t => {
  const options = await fixture(t);
  await createRuntimeBackup(options);
  await fs.appendFile(path.join(options.dataDir, 'bridge-outbox.ndjson'), '{"kind":"another-event"}\n');
  await assert.rejects(verifyRuntimeBackup(options), /BACKUP_SOURCE_CHANGED/);
  await fs.appendFile(path.join(options.backupDir, 'data', 'licenses.json'), ' ');
  await assert.rejects(verifyRuntimeBackup(options), /BACKUP_COPY_MISMATCH/);
});

test('migration retry can disregard its own new database files but cannot exempt captured files', async t => {
  const options = await fixture(t);
  await createRuntimeBackup(options);
  await fs.writeFile(path.join(options.dataDir, 'license-store.sqlite'), 'interrupted migration fixture');
  await assert.rejects(verifyRuntimeBackup(options), /BACKUP_SOURCE_CHANGED/);
  const retry = { ...options, ignoredCurrentPaths: ['license-store.sqlite'] };
  assert.equal((await verifyRuntimeBackup(retry)).files.length, 4);
  await assert.rejects(verifyRuntimeBackup({ ...options, ignoredCurrentPaths: ['licenses.json'] }), /BACKUP_INVALID_CURRENT_PATH_EXCLUSION/);
  await fs.appendFile(path.join(options.dataDir, 'licenses.json'), ' ');
  await assert.rejects(verifyRuntimeBackup(retry), /BACKUP_SOURCE_CHANGED/);
});

test('runtime backup rejects overlapping paths and symlinks', async t => {
  const options = await fixture(t);
  await assert.rejects(createRuntimeBackup({ ...options, backupDir: path.join(options.dataDir, 'bad') }), /BACKUP_REQUIRES_SEPARATE_DIRECTORY/);
  await fs.symlink('licenses.json', path.join(options.dataDir, 'linked-license'));
  await assert.rejects(createRuntimeBackup(options), /BACKUP_UNSUPPORTED_FILE_TYPE/);
  await assert.rejects(fs.access(options.backupDir), { code: 'ENOENT' });
});

test('backup CLI checks the stored native release payload against its published SHA-256', async t => {
  const { dataDir, backupDir } = await fixture(t);
  const fixtureBinary = Buffer.alloc(8192, 17);
  const sha256 = createHash('sha256').update(fixtureBinary).digest('hex');
  const temporaryStore = createReleaseStore({ dataDir, expectedVersion: '4.116', nativeRelease: { filename: 'Apex-V4.ex5' } });
  await temporaryStore.publish({ version: '4.116', confirmed: true, fileBase64: fixtureBinary.toString('base64') });
  const { stdout } = await execFileAsync(process.execPath, [backupScript, dataDir, backupDir]);
  const result = JSON.parse(stdout);
  assert.equal(result.verified, true);
  assert.deepEqual(result.publishedNativeRelease, { version: '4.116', sha256, bytes: 8192 });
  assert.equal(result.files, 6);
  const release = await temporaryStore.binary();
  await fs.writeFile(path.join(dataDir, 'bot-releases', 'apex-v4', release.record.file), Buffer.alloc(8192, 18));
  await assert.rejects(execFileAsync(process.execPath, [backupScript, dataDir, `${backupDir}-tampered`]), /compiled_release_integrity_failed/);
});
