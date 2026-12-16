import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_BATCH = 20;
const UINT64_MAX = 18_446_744_073_709_551_615n;
const EARLIEST_TRADE_MS = Date.UTC(2000, 0, 1);
const CLOCK_SKEW_MS = 120_000;
const fileId = /^[a-f0-9]{64}$/;
const sha = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const knownEnvironment = value => ['LIVE','DEMO','TESTER','REPLAY'].includes(value) ? value : undefined;
function sameReceipt(a,b) {
  // An old durable receipt without provenance must never be upgraded during replay.
  const {environment:aEnv,...aBody}=a, {environment:bEnv,...bBody}=b;
  return (!aEnv||!bEnv||aEnv===bEnv)&&same(aBody,bBody);
}
export const nativeDealLicenseDigest = license => sha(['APEX_NATIVE_LICENSE_V1', String(license).trim().toUpperCase()]);

function fail(message, status = 400) {
  return Object.assign(new Error(message), { httpStatus: status });
}
function positiveId(value, field) {
  // Never parse a ticket as Number: MT5's integer can exceed 2^53.
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value) || BigInt(value) > UINT64_MAX)
    throw fail('INVALID_DEAL_' + field);
  return value;
}
function boundedNumber(value, field, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw fail('INVALID_DEAL_' + field);
  return Object.is(value, -0) ? 0 : value;
}
function symbol(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._#+-]{1,40}$/.test(value))
    throw fail('INVALID_DEAL_SYMBOL');
  return value;
}
function normalizeScope(scope) {
  if (!scope || typeof scope.license !== 'string' || !scope.license.trim() || scope.license.length > 160)
    throw fail('INVALID_DEAL_SCOPE');
  const brokerServer = typeof scope.brokerServer === 'string' ? scope.brokerServer.trim().toLowerCase() : '';
  if (!brokerServer || brokerServer.length > 120 || /[\x00-\x1f\x7f]/.test(brokerServer))
    throw fail('INVALID_DEAL_SERVER');
  return {
    scopeId: sha([scope.license.trim().toUpperCase(), brokerServer, positiveId(scope.account, 'ACCOUNT'), symbol(scope.symbol), positiveId(scope.magic, 'MAGIC')]),
    licenseDigest: nativeDealLicenseDigest(scope.license),
    account: scope.account, brokerServer, symbol: symbol(scope.symbol), magic: positiveId(scope.magic, 'MAGIC'),
  };
}
function normalizeReceipt(scope, raw, now, attestedEnvironment) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail('INVALID_DEAL_RECEIPT');
  const dealId = positiveId(raw.dealId, 'ID');
  const positionId = positiveId(raw.positionId, 'POSITION');
  if (symbol(raw.symbol) !== scope.symbol || positiveId(raw.magic, 'MAGIC') !== scope.magic)
    throw fail('DEAL_SCOPE_MISMATCH', 403);
  if (!['OPEN','CLOSE'].includes(raw.entry) || !['BUY','SELL'].includes(raw.side))
    throw fail('INVALID_DEAL_KIND');
  const occurredAtMs = boundedNumber(raw.occurredAtMs, 'TIME', EARLIEST_TRADE_MS, now + CLOCK_SKEW_MS);
  if (!Number.isSafeInteger(occurredAtMs)) throw fail('INVALID_DEAL_TIME');
  const receipt = {
    eventId: sha(['APEX_NATIVE_DEAL_V1', scope.brokerServer, scope.account, dealId]),
    source: 'APEX_NATIVE_DEAL_V1',
    brokerServer: scope.brokerServer, account: scope.account, symbol: scope.symbol, magic: scope.magic,
    dealId, positionId, entry: raw.entry, side: raw.side,
    occurredAtMs,
    price: boundedNumber(raw.price, 'PRICE', Number.MIN_VALUE, 1e9),
    volume: boundedNumber(raw.volume, 'VOLUME', Number.MIN_VALUE, 1e7),
    profit: boundedNumber(raw.profit, 'PROFIT', -1e12, 1e12),
    commission: boundedNumber(raw.commission, 'COMMISSION', -1e12, 1e12),
    swap: boundedNumber(raw.swap, 'SWAP', -1e12, 1e12),
    fee: boundedNumber(raw.fee, 'FEE', -1e12, 1e12),
    ...(raw.remainingPositionVolume !== undefined
      ? { remainingPositionVolume: boundedNumber(raw.remainingPositionVolume, 'REMAINING_VOLUME', 0, 1e7) }
      : {}),
  };
  if (raw.accountCurrency !== undefined) {
    if (typeof raw.accountCurrency !== 'string' || !/^[A-Z0-9]{3,12}$/.test(raw.accountCurrency))
      throw fail('INVALID_DEAL_ACCOUNT_CURRENCY');
    receipt.accountCurrency = raw.accountCurrency;
  }
  if (raw.positionDealIds !== undefined) {
    const ids = raw.positionDealIds;
    if (receipt.entry !== 'CLOSE' || receipt.remainingPositionVolume !== 0 ||
        !Array.isArray(ids) || ids.length < 2 || ids.length > 128)
      throw fail('INVALID_DEAL_POSITION_CERTIFICATE');
    const normalized = ids.map(id => positiveId(id, 'CERTIFICATE_TICKET'));
    if (normalized[normalized.length - 1] !== dealId || new Set(normalized).size !== normalized.length)
      throw fail('INVALID_DEAL_POSITION_CERTIFICATE');
    receipt.positionDealIds = normalized;
  }
  if (raw.initialPositionDealId !== undefined || raw.initialPositionOrderId !== undefined) {
    const initialPositionDealId = positiveId(raw.initialPositionDealId, 'INITIAL_TICKET');
    const initialPositionOrderId = positiveId(raw.initialPositionOrderId, 'INITIAL_ORDER');
    if (receipt.entry !== 'OPEN' || initialPositionDealId !== dealId || initialPositionOrderId !== positionId)
      throw fail('INVALID_DEAL_INITIAL_POSITION_PROOF');
    receipt.initialPositionDealId = initialPositionDealId;
    receipt.initialPositionOrderId = initialPositionOrderId;
  }
  if (knownEnvironment(attestedEnvironment)) receipt.environment=attestedEnvironment;
  return receipt;
}

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (e) { if (e?.code === 'ENOENT') return null; throw e; }
}

async function syncDir(directory) {
  const handle = await fs.open(directory, 'r');
  try { await handle.sync(); }
  finally { await handle.close(); }
}

// A complete fsynced file is linked atomically and exclusively. This does not
// overwrite a different receipt after concurrent arrivals or process restarts.
async function createExclusive(file, bytes) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, '.' + randomUUID() + '.tmp');
  try {
    const handle = await fs.open(temp, 'wx', 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); }
    finally { await handle.close(); }
    try { await fs.link(temp, file); }
    catch (e) { if (e?.code !== 'EEXIST') throw e; await syncDir(dir); return false; }
    await syncDir(dir);
    return true;
  } finally {
    await fs.unlink(temp).catch(e => { if (e?.code !== 'ENOENT') throw e; });
  }
}

/**
 * The server must pass an independently authorized, current account + symbol +
 * magic scope, not values copied blindly from the submitted receipt. Receipts
 * are trusted-terminal attestations; no executable order is accepted here.
 *
 * record() returns a durable LOCAL acknowledgement, not journal/X delivery.
 * drain() requires canonical acceptance with a matching event ID. The receiver
 * must durably deduplicate that ID, including when the sender loses a reply.
 * Files contain no licence secret. A server-owned worker resolves the current
 * scope from the existing authenticated account/terminal control state.
 */
export function createNativeDealReceipts({ dataDir, clock = Date.now } = {}) {
  if (!dataDir) throw new TypeError('native receipt dataDir required');
  const root = path.join(dataDir, 'apex-native-deals');
  const draining = new Set();
  let scanAfter = null, allDraining = false;
  const dirFor = scope => path.join(root, scope.scopeId);

  function verifiedReceipt(scope, item, id) {
    const parsed = normalizeReceipt(scope, item, clock(), item.environment);
    if (parsed.eventId !== id || !same(parsed, item)) throw fail('NATIVE_DEAL_RECEIPT_CORRUPT', 500);
    return parsed;
  }

  async function record(authScope, batch) {
    const scope = normalizeScope(authScope);
    if (!Array.isArray(batch) || !batch.length || batch.length > MAX_BATCH) throw fail('INVALID_DEAL_BATCH');
    const byId = new Map();
    for (const raw of batch) {
      const item = normalizeReceipt(scope, raw, clock(), authScope.environment);
      const prior = byId.get(item.eventId);
      if (prior && !same(prior, item)) throw fail('NATIVE_DEAL_RECEIPT_CONFLICT', 409);
      byId.set(item.eventId, item);
    }
    const { scopeId: ignored, ...locator } = scope;
    const meta = path.join(dirFor(scope), 'scope.json');
    if (!await createExclusive(meta, JSON.stringify(locator)) && !same(locator, await readJson(meta)))
      throw fail('NATIVE_DEAL_SCOPE_CONFLICT', 409);
    const saved = [];
    for (const receipt of byId.values()) {
      const base = path.join(dirFor(scope), receipt.eventId);
      // Accepted marker contains the immutable receipt too, enabling conflict
      // detection without re-enqueuing a delivered duplicate.
      const delivered = await readJson(base + '.delivered.json');
      if (delivered) {
        if (!sameReceipt(verifiedReceipt(scope, delivered.receipt, receipt.eventId), receipt))
          throw fail('NATIVE_DEAL_RECEIPT_CONFLICT', 409);
      } else {
        const pending = base + '.pending.json';
        if (!await createExclusive(pending, JSON.stringify(receipt))) {
          const existing = await readJson(pending) || (await readJson(base + '.delivered.json'))?.receipt;
          if (!existing) throw fail('NATIVE_DEAL_RECEIPT_RETRY', 503);
          if (!sameReceipt(verifiedReceipt(scope, existing, receipt.eventId), receipt))
            throw fail('NATIVE_DEAL_RECEIPT_CONFLICT', 409);
        }
      }
      saved.push({ dealId: receipt.dealId, eventId: receipt.eventId });
    }
    return { status: 'PERSISTED', receipts: saved };
  }

  async function drain(authScope, publish, { max = MAX_BATCH } = {}) {
    const scope = normalizeScope(authScope);
    if (typeof publish !== 'function') throw new TypeError('native receipt publish callback required');
    const limit = Number.isSafeInteger(max) ? Math.min(Math.max(max, 1), 100) : MAX_BATCH;
    if (draining.has(scope.scopeId)) return { status: 'BUSY', delivered: 0, failed: 0, deferred: 0 };
    draining.add(scope.scopeId);
    const dir = dirFor(scope);
    let delivered = 0, failed = 0, deferred = 0;
    try {
      let files;
      try { files = await fs.readdir(dir); }
      catch (e) { if (e?.code !== 'ENOENT') throw e; files = []; }
      const candidates = [];
      for (const file of files) {
        if (!file.endsWith('.pending.json')) continue;
        const id = file.slice(0, -'.pending.json'.length);
        if (!fileId.test(id)) continue;
        const pending = path.join(dir, file);
        let item;
        try { item = await readJson(pending); }
        catch { failed++; continue; }
        if (item) {
          try { candidates.push({ receipt: verifiedReceipt(scope, item, id), pending, id }); }
          catch { failed++; }
        }
      }
      // Recover oldest first, then deterministic order for coincident ticks.
      candidates.sort((a,b) => a.receipt.occurredAtMs - b.receipt.occurredAtMs
        || (BigInt(a.receipt.dealId) < BigInt(b.receipt.dealId) ? -1 : 1));
      const blockedPositions = new Set();
      let attempted = 0;
      for (const { receipt, pending, id } of candidates) {
        if (blockedPositions.has(receipt.positionId) || attempted >= limit) { deferred++; continue; }
        attempted++;
        const accepted = path.join(dir, id + '.delivered.json');
        try {
          const already = await readJson(accepted);
          if (already) {
            if (!same(verifiedReceipt(scope, already.receipt, id), receipt))
              throw fail('NATIVE_DEAL_RECEIPT_CONFLICT', 409);
          } else {
            const response = await publish(receipt, { idempotencyKey: id });
            if (response?.accepted !== true || response.eventId !== id) {
              failed++;
              blockedPositions.add(receipt.positionId);
              continue;
            }
            await createExclusive(accepted, JSON.stringify({ receipt, deliveredAtMs: clock() }));
          }
          await fs.unlink(pending).catch(e => { if (e?.code !== 'ENOENT') throw e; });
          delivered++;
        } catch { failed++; blockedPositions.add(receipt.positionId); }
      }
      return { status: failed ? 'RETRY_NEEDED' : 'OK', delivered, failed, deferred };
    } finally { draining.delete(scope.scopeId); }
  }

  // Sweep durable scopes even after a terminal lease expires or the owner
  // rebinds. Resolve the digest via trusted records; never take licence or
  // identity information from a terminal claiming another scope.
  async function drainAll(resolveLicense, publish, { limit = 50, scopeLimit = 50 } = {}) {
    if (typeof resolveLicense !== 'function' || typeof publish !== 'function')
      throw new TypeError('native receipt worker callbacks required');
    if (allDraining) return { status: 'BUSY', scanned: 0, delivered: 0, failed: 0, unresolved: 0 };
    allDraining = true;
    let scanned = 0, delivered = 0, failed = 0, unresolved = 0;
    let budget = Number.isSafeInteger(limit) ? Math.max(1, Math.min(100, limit)) : 50;
    const scopesCap = Number.isSafeInteger(scopeLimit) ? Math.max(1, Math.min(100, scopeLimit)) : 50;
    try {
      let dirs;
      try { dirs = await fs.readdir(root, { withFileTypes: true }); }
      catch (e) { if (e?.code !== 'ENOENT') throw e; dirs = []; }
      const ids = dirs.filter(e => e.isDirectory() && fileId.test(e.name)).map(e => e.name).sort();
      const head = scanAfter ? ids.findIndex(id => id > scanAfter) : 0;
      const slots = head > 0 ? ids.slice(head).concat(ids.slice(0, head)) : ids;
      for (const scopeId of slots.slice(0, scopesCap)) {
        if (budget <= 0) break;
        scanAfter = scopeId; scanned++;
        try {
          const d = path.join(root, scopeId);
          if (!(await fs.readdir(d)).some(name => name.endsWith('.pending.json'))) continue;
          const locator = await readJson(path.join(d, 'scope.json'));
          if (!locator || !fileId.test(locator.licenseDigest || '')) { unresolved++; continue; }
          const license = await resolveLicense({ ...locator });
          if (typeof license !== 'string' || nativeDealLicenseDigest(license) !== locator.licenseDigest) { unresolved++; continue; }
          const input = { ...locator, license };
          if (normalizeScope(input).scopeId !== scopeId) { unresolved++; continue; }
          const outcome = await drain(input, (receipt, meta) => publish(receipt, { ...meta, license }), { max: budget });
          delivered += outcome.delivered;
          failed += outcome.failed;
          budget -= Math.max(1, outcome.delivered + outcome.failed);
        } catch { failed++; budget--; }
      }
      return { status: failed || unresolved ? 'RETRY_NEEDED' : 'OK', scanned, delivered, failed, unresolved };
    } finally { allDraining = false; }
  }

  // Explicit private view, not a public feed or a second trade ledger. The
  // newest locally written files are a bounded view, sorted by broker time after
  // loading. Deal records and bridge receipts remain the single original files.
  async function recent(authScope, { limit = 50 } = {}) {
    const scope = normalizeScope(authScope), dir = dirFor(scope);
    const cap = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 100) : 50;
    let files;
    try { files = await fs.readdir(dir); }
    catch(e) { if (e?.code === 'ENOENT') return []; throw e; }
    const candidates = new Map();
    for (const file of files) {
      const m = /^([a-f0-9]{64})\.(pending|delivered)\.json$/.exec(file);
      if (!m) continue;
      const [, id, state] = m;
      let row = candidates.get(id);
      if (!row) candidates.set(id, row = {id});
      row[state] = path.join(dir, file);
    }
    const rows = [...candidates.values()];
    for(let i=0;i<rows.length;i+=64) {
      await Promise.all(rows.slice(i,i+64).map(async row=>{
        // A delivered copy may be created or the pending file may disappear
        // after listing. Prefer the original receipt timestamp when present.
        let stat;
        try { stat = await fs.stat(row.pending || row.delivered); }
        catch(e) {
          if (e?.code !== 'ENOENT') throw e;
          try { stat = await fs.stat(path.join(dir, row.id+'.delivered.json')); }
          catch(e) { if (e?.code !== 'ENOENT') throw e; }
        }
        row.savedAt = stat?.mtimeMs ?? 0;
      }));
    }
    rows.sort((a,b)=>b.savedAt-a.savedAt || a.id.localeCompare(b.id));
    const result=[];
    for(const row of rows) {
      const delivered = await readJson(path.join(dir,row.id+'.delivered.json'));
      const pending = !delivered && row.pending ? await readJson(row.pending) : null;
      const item = delivered?.receipt ?? pending;
      if(!item) continue;
      const receipt = verifiedReceipt(scope,item,row.id);
      result.push({
        dealId:receipt.dealId,positionId:receipt.positionId,symbol:receipt.symbol,
        entry:receipt.entry,side:receipt.side,occurredAtMs:receipt.occurredAtMs,
        price:receipt.price,volume:receipt.volume,profit:receipt.profit,commission:receipt.commission,
        swap:receipt.swap,fee:receipt.fee,accountCurrency:receipt.accountCurrency,
        remainingPositionVolume:receipt.remainingPositionVolume,
        finalCloseCertified:receipt.positionDealIds !== undefined,
        bridgeStatus:delivered?'ACCEPTED':'PENDING',environment:receipt.environment,
      });
      if(result.length>=cap) break;
    }
    return result.sort((a,b)=>b.occurredAtMs-a.occurredAtMs ||
      (BigInt(a.dealId)>BigInt(b.dealId)?-1:1));
  }

  // Read the durable broker deal ledger, not the limited recent-deal UI.
  // One event ID contributes once, whether delivery is pending or accepted.
  const performanceCache=new Map();
  async function readPerformance(scope,now) {
    const dir=dirFor(scope),day=86400000,start=now-7*day;
    let files;
    try {files=await fs.readdir(dir);}
    catch(e){if(e?.code==='ENOENT')return {status:'NO_RECEIPTS',asOf:now};throw e;}
    const ids=new Set();
    for(const file of files){
      const match=/^([a-f0-9]{64})\.(pending|delivered)\.json$/.exec(file);
      if(match)ids.add(match[1]);
    }
    const windows=[{start:now-day,net:0,deals:0,closes:0},{start,net:0,deals:0,closes:0}];
    const bins=Array.from({length:7},(_,i)=>({start:start+i*day,net:0,deals:0}));
    const currencies=new Set();
    let missingCurrency=0,earliest=null,latest=null,undelivered=0;
    const rows=[...ids];
    for(let offset=0;offset<rows.length;offset+=32){
      await Promise.all(rows.slice(offset,offset+32).map(async id=>{
        const base=path.join(dir,id);
        const delivered=await readJson(base+'.delivered.json');
        const item=delivered?.receipt??await readJson(base+'.pending.json')??(await readJson(base+'.delivered.json'))?.receipt;
        if(!item)throw fail('NATIVE_DEAL_PERFORMANCE_INCOMPLETE',503);
        const receipt=verifiedReceipt(scope,item,id);
        if(receipt.environment==='TESTER'||receipt.environment==='REPLAY')return;
        const ts=receipt.occurredAtMs;
        earliest=earliest===null?ts:Math.min(earliest,ts);
        latest=latest===null?ts:Math.max(latest,ts);
        if(ts<start||ts>now)return;
        if(!receipt.accountCurrency)missingCurrency++;
        else currencies.add(receipt.accountCurrency);
        if(!delivered)undelivered++;
        const net=receipt.profit+receipt.commission+receipt.swap+receipt.fee;
        for(const w of windows)if(ts>=w.start){w.net+=net;w.deals++;if(receipt.entry==='CLOSE')w.closes++;}
        const bin=bins[Math.min(6,Math.floor((ts-start)/day))];bin.net+=net;bin.deals++;
      }));
    }
    const base={asOf:now,earliest,latest,undelivered,missingCurrency};
    if(!windows[1].deals)return {...base,status:'NO_RECENT_RECEIPTS'};
    if(missingCurrency||currencies.size!==1)return {...base,status:'CURRENCY_UNVERIFIED'};
    return {...base,status:'RECORDED',currency:[...currencies][0],
      day:windows[0].deals?windows[0]:{...windows[0],net:null},week:windows[1],
      daily:bins.map(bin=>bin.deals?bin:{...bin,net:null})};
  }
  async function performance(authScope){
    const scope=normalizeScope(authScope),now=clock();
    const cached=performanceCache.get(scope.scopeId);
    if(cached&&now-cached.at<20000)return cached.value;
    const value=readPerformance(scope,now);
    if(performanceCache.size>=128&&!performanceCache.has(scope.scopeId))performanceCache.delete(performanceCache.keys().next().value);
    performanceCache.set(scope.scopeId,{at:now,value});
    try{return await value;}catch(e){if(performanceCache.get(scope.scopeId)?.value===value)performanceCache.delete(scope.scopeId);throw e;}
  }

  return { record, drain, drainAll, recent, performance };
}
