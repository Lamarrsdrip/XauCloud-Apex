import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const MAX_EX5_BYTES = 5_000_000;
const MIN_EX5_BYTES = 8_192;

export function readReleaseEngineApproval(release, env) {
  const expected=release?.evidenceProfile;
  if (!expected) return null;
  let configured=null;
  try { configured=JSON.parse(env.APEX4_APPROVED_ENGINE_PROFILE||'null'); } catch {}
  const profileMatches=!!configured&&['commit','sha256','buildHash','eaVersion'].every(key=>configured[key]===expected[key]);
  const sourceMatches=env.APEX4_CANONICAL_SOURCE_COMMIT===expected.commit;
  return {engineVersion:release.engineVersion,sourceCommit:expected.commit,profileMatches,sourceMatches,ready:profileMatches&&sourceMatches};
}

function fail(message, httpStatus = 400) {
  return Object.assign(new Error(message), { httpStatus });
}

/**
 * Compiled releases live in DATA_DIR, never inside the deployed source checkout.
 * A new source version is NOT advertised until its matching EX5 is published.
 */
export function createReleaseStore({ dataDir, expectedVersion, nativeRelease = false }) {
  const version = String(expectedVersion);
  const directory = path.join(dataDir, 'bot-releases', nativeRelease ? 'apex-v4' : '');
  const manifestPath = path.join(directory, 'latest.json');
  const publicFilename = nativeRelease?.filename ?? `XauCloud-Apex-v${version}.ex5`;
  const approvedSha256 = nativeRelease?.sha256 ?? null;
  const legacyPublishedLabel = nativeRelease?.legacyPublishedLabel ?? null;
  if (approvedSha256 !== null && !/^[a-f0-9]{64}$/.test(approvedSha256))
    throw new Error('invalid_approved_release_hash');
  if (legacyPublishedLabel !== null &&
      (!approvedSha256 || !/^\d+\.\d+$/.test(legacyPublishedLabel) || legacyPublishedLabel === version))
    throw new Error('invalid_legacy_release_label');

  if (!/^[a-zA-Z0-9._-]+\.ex5$/.test(publicFilename)) throw new Error('invalid_release_filename');
  const storedFilename = sha256 => `${publicFilename.slice(0, -4)}-${sha256}.ex5`;

  const fallbackPins = nativeRelease?.approvedFallbacks ?? [];
  const compareVersions = (a,b) => {
    const [aMajor,aMinor] = a.split('.').map(Number), [bMajor,bMinor] = b.split('.').map(Number);
    return aMajor-bMajor || aMinor-bMinor;
  };
  if (!Array.isArray(fallbackPins) || fallbackPins.length > 8 || (!approvedSha256 && fallbackPins.length) ||
      fallbackPins.some((pin,index) => !/^\d+\.\d+$/.test(pin?.version || '') ||
        compareVersions(pin.version,version) >= 0 || !/^[a-f0-9]{64}$/.test(pin.sha256 || '') ||
        pin.sha256 === approvedSha256 ||
        fallbackPins.slice(0,index).some(other=>other.version === pin.version || other.sha256 === pin.sha256)))
    throw new Error('invalid_approved_release_fallbacks');
  const archivedManifest = sha256 => path.join(directory, `approved-${sha256}.json`);

  async function readRecord(manifestFile) {
    let record;
    try { record = JSON.parse(await fs.readFile(manifestFile, 'utf8')); }
    catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw fail('release_manifest_unavailable', 503);
    }
    return record;
  }

  async function readManifest(manifestFile = manifestPath) {
    const record=await readRecord(manifestFile);
    if (!record || !/^[a-f0-9]{64}$/.test(record.sha256 || '') ||
        record.file !== storedFilename(record.sha256)) return null;
    const repairingLabel = legacyPublishedLabel !== null && record.version === legacyPublishedLabel && record.sha256 === approvedSha256;
    const isCurrent = (record.version === version || repairingLabel) && (!approvedSha256 || record.sha256 === approvedSha256);
    const isFallback = fallbackPins.some(pin => pin.version===record.version && pin.sha256===record.sha256);
    if (!isCurrent && !isFallback) return null;
    try {
      const filePath = path.join(directory, record.file);
      if (approvedSha256) {
        // Only correct a stale label when the persistent binary is byte-for-byte
        // the approved release. The on-disk upload remains intact for rollback.
        const file = await fs.readFile(filePath);
        if (file.length !== record.sizeBytes ||
            crypto.createHash('sha256').update(file).digest('hex') !== record.sha256) return null;
      } else {
        await fs.access(filePath);
      }
    } catch { return null; }
    return repairingLabel ? { ...record, version } : record;
  }

  async function activeRelease() {
    let current, manifestError;
    try { current = await readManifest(); } catch (error) { manifestError = error; }
    if (current?.version===version) return current;
    if (approvedSha256) {
      const own = await readManifest(archivedManifest(approvedSha256)).catch(()=>null);
      if (own?.version===version && own.sha256===approvedSha256) return own;
    }
    if (current) return current;
    for (const pin of fallbackPins) {
      const record = await readManifest(archivedManifest(pin.sha256)).catch(()=>null);
      if (record?.version===pin.version && record.sha256===pin.sha256) return record;
    }
    if (manifestError) throw manifestError;
    return null;
  }

  async function status() {
    const record = await activeRelease();
    return record ? {
      available: true, version: record.version,
      ...(record.version !== version ? { expectedVersion: version, fallback: true } : {}),
      filename: publicFilename, sha256: record.sha256,
      sizeBytes: record.sizeBytes, publishedAt: record.publishedAt,
      downloadUrl: '/api/session/bot/download'
    } : { available: false, version, ...(nativeRelease ? {filename: publicFilename} : {}), reason: 'compiled_release_not_published' };
  }

  async function publish({ version: incoming, fileBase64, confirmed }) {
    if (incoming !== version) throw fail('release_version_must_match_current_source');
    if (confirmed !== true) throw fail('compile_confirmation_required');
    if (typeof fileBase64 !== 'string' || !fileBase64 ||
        fileBase64.length > Math.ceil(MAX_EX5_BYTES / 3) * 4 + 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(fileBase64))
      throw fail('invalid_ex5_upload');
    const file = Buffer.from(fileBase64, 'base64');
    if (file.toString('base64') !== fileBase64 ||
        file.length < MIN_EX5_BYTES || file.length > MAX_EX5_BYTES)
      throw fail('invalid_ex5_size_or_encoding');
    // Avoid inadvertently publishing a renamed source file or arbitrary text.
    if (file.subarray(0, 1024).toString('utf8').includes('#property'))
      throw fail('source_file_is_not_compiled_ex5');

    const sha256 = crypto.createHash('sha256').update(file).digest('hex');
    if (approvedSha256 && sha256 !== approvedSha256) throw fail('compiled_release_is_not_approved_build');
    const name = storedFilename(sha256);
    const record = { version, sha256, file: name, sizeBytes: file.length,
      publishedAt: new Date().toISOString() };

    await fs.mkdir(directory, { recursive: true });
    const tmpFile = path.join(directory, `.${crypto.randomUUID()}.upload`);
    try {
      await fs.writeFile(tmpFile, file, { flag: 'wx', mode: 0o600 });
      await fs.rename(tmpFile, path.join(directory, name));
    } finally { await fs.rm(tmpFile, { force: true }).catch(() => {}); }
    // Preserve the last published and still explicitly approved release before
    // promoting; customers never see an intermediate manifest or unpinned bytes.
    const rawPrevious = approvedSha256 ? await readRecord(manifestPath) : null;
    if (/^\d+\.\d+$/.test(rawPrevious?.version || '') && compareVersions(rawPrevious.version,version)>0)
      throw fail('newer_release_already_published',409);
    const previous = await readManifest().catch(()=>null);
    if (previous && previous.version !== version)
      await writeManifest(archivedManifest(previous.sha256), previous);
    await writeManifest(manifestPath, record);
    return status();
  }

  async function writeManifest(destination, record) {
    const tmpManifest = path.join(directory, `.${crypto.randomUUID()}.json`);
    try {
      await fs.writeFile(tmpManifest, JSON.stringify(record, null, 2), { flag: 'wx', mode: 0o600 });
      await fs.rename(tmpManifest, destination);
    } finally { await fs.rm(tmpManifest, { force: true }).catch(() => {}); }
  }

  async function binary() {
    const record = await activeRelease();
    if (!record) throw fail('compiled_release_not_published', 404);
    let data;
    try { data = await fs.readFile(path.join(directory, record.file)); }
    catch { throw fail('compiled_release_missing', 503); }
    if (data.length !== record.sizeBytes ||
        crypto.createHash('sha256').update(data).digest('hex') !== record.sha256)
      throw fail('compiled_release_integrity_failed', 503);
    return { filename: publicFilename, data, record };
  }

  return { status, publish, binary };
}
