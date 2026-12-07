import { inspectLicenseStore, LICENSE_STORE_FILE, openLicenseStore } from '../license-store.mjs';
import { verifyRuntimeBackup } from '../runtime-backup.mjs';

try {
  const [, , dataDir, backupDir, ...unexpected] = process.argv;
  if (!dataDir || !backupDir || unexpected.length) {
    throw new Error('Usage: node scripts/migrate-license-store.mjs DATA_DIR BACKUP_DIR');
  }

  let report = inspectLicenseStore(dataDir);
  if (report && !report.verifiedBackup) {
    throw new Error('LICENSE_MIGRATION_EXISTING_MIGRATION_LACKS_VERIFIED_BACKUP');
  }
  if (!report) {
    let verifiedBackup;
    try {
      verifiedBackup = await verifyRuntimeBackup({ dataDir, backupDir });
    } catch (error) {
      if (error.message !== 'BACKUP_SOURCE_CHANGED') throw error;
      // A failed first migration can leave its empty SQLite files on disk. Exclude
      // only these generated files when the original snapshot predates them.
      const ignoredCurrentPaths = [LICENSE_STORE_FILE, `${LICENSE_STORE_FILE}-wal`, `${LICENSE_STORE_FILE}-shm`];
      verifiedBackup = await verifyRuntimeBackup({ dataDir, backupDir, ignoredCurrentPaths });
    }
    const store = openLicenseStore(verifiedBackup.source, { requireVerifiedBackup: true, verifiedBackup, busyTimeoutMs: 5000 });
    store.close();
    report = inspectLicenseStore(verifiedBackup.source);
    if (!report) throw new Error('LICENSE_MIGRATION_VERIFICATION_MISSING');
  }
  process.stdout.write(JSON.stringify(report) + '\n');
} catch (error) {
  process.stderr.write(`Apex license storage migration failed. ${error.message}\n`);
  process.exitCode = 1;
}
