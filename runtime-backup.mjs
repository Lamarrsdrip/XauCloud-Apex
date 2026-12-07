import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const DATA_SUBDIRECTORY = 'data';
const MANIFEST_NAME = 'manifest.json';
const MODE_BITS = 0o7777;

async function syncPath(filename, flags = constants.O_RDONLY) {
  const fd = await fs.open(filename, flags);
  try { await fd.sync(); } finally { await fd.close(); }
}

async function fingerprint(filename) {
  const sha256 = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(filename, { flags: constants.O_RDONLY | constants.O_NOFOLLOW })) {
    sha256.update(chunk);
    size += chunk.length;
  }
  return { size, sha256: sha256.digest('hex') };
}

async function inventory(root, destination, ignored = new Set()) {
  const files = [];
  const directories = [];

  async function visit(relativePath) {
    if (ignored.has(relativePath)) return;
    const source = path.join(root, relativePath);
    const stat = await fs.lstat(source);
    const mode = stat.mode & MODE_BITS;
    const target = destination && path.join(destination, relativePath);

    if (stat.isDirectory()) {
      directories.push({ path: relativePath, mode });
      if (target) await fs.mkdir(target, { mode: 0o700 });
      for (const entry of (await fs.readdir(source)).sort()) {
        await visit(path.join(relativePath, entry));
      }
      if (target) {
        await fs.chmod(target, mode);
        await syncPath(target, constants.O_RDONLY | constants.O_DIRECTORY);
      }
      return;
    }

    if (!stat.isFile()) throw new Error('BACKUP_UNSUPPORTED_FILE_TYPE');
    const digest = await fingerprint(source);
    files.push({ path: relativePath, mode, ...digest });
    if (target) {
      await fs.copyFile(source, target, constants.COPYFILE_EXCL);
      await fs.chmod(target, mode);
      await syncPath(target);
    }
  }

  await visit('.');
  return { files, directories };
}

function assertInventory(actual, expected, code) {
  if (!isDeepStrictEqual(actual, { files: expected.files, directories: expected.directories })) {
    throw new Error(code);
  }
}

function disjointPaths(source, backup) {
  const fromSource = path.relative(source, backup);
  const fromBackup = path.relative(backup, source);
  const outside = relative => relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  if (!outside(fromSource) || !outside(fromBackup)) throw new Error('BACKUP_REQUIRES_SEPARATE_DIRECTORY');
}

async function backupPaths(dataDir, backupDir) {
  if (!dataDir || !backupDir) throw new TypeError('BACKUP_PATHS_REQUIRED');
  const source = await fs.realpath(dataDir);
  if (!(await fs.lstat(source)).isDirectory()) throw new Error('BACKUP_SOURCE_NOT_DIRECTORY');
  const requested = path.resolve(backupDir);
  const parent = await fs.realpath(path.dirname(requested));
  const backup = path.join(parent, path.basename(requested));
  disjointPaths(source, backup);
  return { source, backup, parent };
}

// Stop and keep all source writers stopped at the supervisor before calling this.
// The inventory comparisons also detect changes missed by the operator's checks.
export async function createRuntimeBackup({ dataDir, backupDir } = {}) {
  const { source, backup, parent } = await backupPaths(dataDir, backupDir);
  await fs.mkdir(backup, { mode: 0o700 });
  try {
    const payload = path.join(backup, DATA_SUBDIRECTORY);
    const original = await inventory(source, payload);
    assertInventory(await inventory(payload), original, 'BACKUP_COPY_MISMATCH');
    assertInventory(await inventory(source), original, 'BACKUP_SOURCE_CHANGED');
    const manifest = { version: 1, source, capturedAt: new Date().toISOString(), ...original };
    const temporary = path.join(backup, `.manifest-${randomUUID()}`);
    const fd = await fs.open(temporary, 'wx', 0o600);
    try {
      await fd.writeFile(`${JSON.stringify(manifest, null, 2)}\n`);
      await fd.sync();
    } finally { await fd.close(); }
    await fs.rename(temporary, path.join(backup, MANIFEST_NAME));
    await syncPath(backup, constants.O_RDONLY | constants.O_DIRECTORY);
    await syncPath(parent, constants.O_RDONLY | constants.O_DIRECTORY);
    return manifest;
  } catch (error) {
    await fs.rm(backup, { force: true, recursive: true }).catch(() => {});
    throw error;
  }
}

export async function verifyRuntimeBackup({ dataDir, backupDir, ignoredCurrentPaths = [] } = {}) {
  const { source, backup } = await backupPaths(dataDir, backupDir);
  const wrapper = await fs.lstat(backup);
  if (!wrapper.isDirectory() || (wrapper.mode & 0o077) !== 0) throw new Error('BACKUP_DIRECTORY_NOT_PRIVATE');
  const fd = await fs.open(path.join(backup, MANIFEST_NAME), constants.O_RDONLY | constants.O_NOFOLLOW);
  let manifest;
  try { manifest = JSON.parse(await fd.readFile('utf8')); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error('BACKUP_MANIFEST_INVALID');
  } finally { await fd.close(); }
  if (manifest?.version !== 1 || manifest.source !== source || !manifest.capturedAt ||
      !Array.isArray(manifest.files) || !Array.isArray(manifest.directories)) {
    throw new Error('BACKUP_MANIFEST_INVALID');
  }
  const capturedPaths = new Set([...manifest.files, ...manifest.directories].map(entry => entry.path));
  if (!Array.isArray(ignoredCurrentPaths) || ignoredCurrentPaths.some(name =>
    typeof name !== 'string' || !name || name === '.' || name === '..' || path.basename(name) !== name || capturedPaths.has(name))) {
    throw new Error('BACKUP_INVALID_CURRENT_PATH_EXCLUSION');
  }
  const payload = path.join(backup, DATA_SUBDIRECTORY);
  if (!(await fs.lstat(payload)).isDirectory()) throw new Error('BACKUP_PAYLOAD_NOT_DIRECTORY');
  assertInventory(await inventory(payload), manifest, 'BACKUP_COPY_MISMATCH');
  assertInventory(await inventory(source, null, new Set(ignoredCurrentPaths)), manifest, 'BACKUP_SOURCE_CHANGED');
  return manifest;
}
