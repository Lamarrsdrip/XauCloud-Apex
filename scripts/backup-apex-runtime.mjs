import fs from 'node:fs/promises';
import path from 'node:path';
import { createRuntimeBackup, verifyRuntimeBackup } from '../runtime-backup.mjs';
import { createReleaseStore } from '../release-store.mjs';

async function publishedNativeRelease(dataDir) {
  const latest = path.join(dataDir, 'bot-releases', 'apex-v4', 'latest.json');
  let manifest;
  try { manifest = JSON.parse(await fs.readFile(latest, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('BACKUP_RELEASE_MANIFEST_INVALID');
  }
  const store = createReleaseStore({
    dataDir,
    expectedVersion: manifest.version,
    nativeRelease: { filename: 'Apex-V4.ex5' },
  });
  const { record } = await store.binary();
  return { version: record.version, sha256: record.sha256, bytes: record.sizeBytes };
}

const [dataDir, backupDir, flag, ...extra] = process.argv.slice(2);
if (!dataDir || !backupDir || (flag && flag !== '--verify') || extra.length) {
  console.error('Usage: node scripts/backup-apex-runtime.mjs DATA_DIR BACKUP_DIR [--verify]');
  process.exitCode = 2;
} else {
  try {
    if (!flag) await createRuntimeBackup({ dataDir, backupDir });
    const manifest = await verifyRuntimeBackup({ dataDir, backupDir });
    const publishedRelease = await publishedNativeRelease(path.join(backupDir, 'data'));
    console.log(JSON.stringify({
      verified: true,
      capturedAt: manifest.capturedAt,
      files: manifest.files.length,
      directories: manifest.directories.length,
      bytes: manifest.files.reduce((total, file) => total + file.size, 0),
      publishedNativeRelease: publishedRelease,
    }, null, 2));
  } catch (error) {
    console.error('APEX_RUNTIME_BACKUP_FAILED', error.code ?? error.message);
    process.exitCode = 1;
  }
}
