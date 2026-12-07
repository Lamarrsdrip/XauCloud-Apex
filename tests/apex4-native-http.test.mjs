import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { LICENSE_STORE_FILE, openLicenseStore } from '../license-store.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NATIVE = '/api/apex/v4/native-outlook';
const ADMIN = '/api/admin/licenses';
const ADMIN_TOKEN = 'isolated-native-http-test-admin';
const BRIDGE_SECRET = 'isolated-native-http-test-bridge';
const VALID = 'APEX-HTTP-EXISTING';
const UNBOUND = 'APEX-HTTP-UNBOUND';
const LOCKED = 'APEX-HTTP-LOCKED';
const DISABLED = 'APEX-HTTP-DISABLED';
const EXPIRED = 'APEX-HTTP-EXPIRED';
const MISSING = 'APEX-HTTP-UNKNOWN';
const PAUSED = 'NONE|NOT_ARMED|BOTH|SL100';
const ARMED = 'NONE|ARMED_NO_PLAN|BOTH|SL100';
const DENIED = 'NONE|NOT_BOUND';

const script = `
const offset = Number(process.env.APEX_TEST_CLOCK_OFFSET || 0);
const realNow = Date.now;
Date.now = () => realNow() + offset;
const { server, syncAllLicensesAtStartup } = await import('./server.mjs');
process.on('message', async command => {
  if (command === 'sync') {
    try { process.send({ sync: await syncAllLicensesAtStartup() }); }
    catch (error) { process.send({ syncError: error.message }); }
  }
});
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
`;

const defaultLicense = (account, fields = {}) => ({ status: 'ACTIVE', account, ...fields });
const adminHeaders = { authorization: `Bearer ${ADMIN_TOKEN}` };

async function fixture(t, { licenses, configs = {}, defaults = { armed: false }, bridge, clockOffset = 0 } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'apex-native-http-'));
  const children = new Set();
  t.after(async () => {
    await Promise.all([...children].map(stop));
    await rm(dataDir, { recursive: true, force: true });
  });
  await Promise.all([
    writeFile(join(dataDir, 'licenses.json'), JSON.stringify(licenses)),
    writeFile(join(dataDir, 'license-configs.json'), JSON.stringify(configs)),
    writeFile(join(dataDir, 'config.json'), JSON.stringify(defaults))
  ]);
  async function start() {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        ...process.env,
        NODE_ENV: 'test',
        DATA_DIR: dataDir,
        APEX4_NATIVE_BASKET: '1',
        ADMIN_TOKEN,
        SESSION_SECRET: 'isolated-test-session-secret-for-native-http',
        APEX_BRIDGE_SECRET: bridge ? BRIDGE_SECRET : '',
        XAUCLOUD_BASE_URL: bridge?.url ?? '',
        APEX_BRIDGE_TIMEOUT_MS: '1500',
        APEX_TEST_CLOCK_OFFSET: String(clockOffset)
      }
    });
    children.add(child);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', chunk => { output = (output + chunk).slice(-8000); });
    }
    const [{ port }] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(5000) }),
      once(child, 'exit').then(([code, signal]) => { throw Error(`Apex exited (${code ?? signal}): ${output}`); })
    ]);
    const base = `http://127.0.0.1:${port}`;
    async function request(route, body, { headers, timeoutMs = 2000 } = {}) {
      const begun = performance.now();
      const response = await fetch(base + route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
        body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs)
      });
      const type = response.headers.get('content-type');
      const data = type?.includes('application/json') ? await response.json() : await response.text();
      return { status: response.status, data, headers: response.headers, latency: performance.now() - begun };
    }
    return {
      request,
      base,
      log: () => output,
      native: (payload, control = true, options) => request(NATIVE + (control ? '?control=1' : ''), payload, options),
      admin: async body => {
        const result = await request(ADMIN, body, { headers: adminHeaders });
        assert.equal(result.status, 200, JSON.stringify(result.data));
        return result.data;
      },
      login: async (license, forwardedIp) => {
        const headers = forwardedIp ? { 'x-forwarded-for': forwardedIp } : undefined;
        const result = await request('/api/auth/login', { license }, { headers });
        assert.equal(result.status, 200, JSON.stringify(result.data));
        return { cookie: result.headers.get('set-cookie').split(';')[0] };
      },
      sync: async () => {
        const pending = once(child, 'message', { signal: AbortSignal.timeout(5000) });
        child.send('sync');
        return (await pending)[0];
      },
      stop: () => stop(child)
    };
  }
  async function stop(child) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
    children.delete(child);
  }
  return { dataDir, start };
}

function terminal(license = VALID, account = '111', overrides = {}) {
  return {
    license, account,
    environment: 'DEMO',
    terminalArmed: true,
    basketActive: false,
    side: 0, anchor: 0, target: 0, positions: 0, orders: 0,
    broker: 'Integration-Demo', currency: 'USD', leverage: 100,
    balance: 1234, equity: 1235, freeMargin: 1236,
    preferredVolume: 0, lastFillVolume: 0, orderGapMs: 100,
    strategy: 'BOTH',
    eaVersion: '4.116',
    localExecutionAllowed: true, localOutlookEnabled: true, localPullbackEnabled: true,
    remoteArmed: true, controlFresh: true,
    stopLossControl: true, stopLossMode: 'SL100', strongPullbacksOnly: true,
    ...overrides
  };
}

function assertWire(result, status, wire, control = true) {
  assert.equal(result.status, status, JSON.stringify(result.data));
  assert.equal(result.data, wire);
  assert.match(result.headers.get('content-type'), /^text\/plain/);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(result.headers.get('x-apex-control'), control ? '1' : null);
}

async function setPreference(app, headers, preference, value) {
  const result = await app.request(`/api/session/${preference}`, value, { headers });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data;
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * fraction) - 1];
}

function latencySummary(values) {
  return `n=${values.length}, median=${percentile(values, .5).toFixed(1)} ms, p95=${percentile(values, .95).toFixed(1)} ms, p99=${percentile(values, .99).toFixed(1)} ms`;
}

async function until(read, predicate) {
  const end = performance.now() + 2000;
  let value;
  do {
    value = await read();
    if (predicate(value)) return value;
    await delay(25);
  } while (performance.now() < end);
  assert.fail(`Timed out waiting for state: ${JSON.stringify(value)}`);
}

test('native HTTP validates current binding, preserves exact control messages, and recovers from storage write contention', async t => {
  const store = await fixture(t, {
    licenses: {
      [VALID]: defaultLicense('111'),
      [UNBOUND]: defaultLicense(''),
      [LOCKED]: defaultLicense(''),
      [DISABLED]: defaultLicense('333', { status: 'DISABLED' }),
      [EXPIRED]: defaultLicense('444', { expiresAt: '2000-01-01T00:00:00Z' })
    },
    configs: { [VALID]: { armed: false } }
  });
  let app = await store.start();
  const customer = await app.login(VALID);
  assertWire(await app.native(terminal()), 200, PAUSED);
  assertWire(await app.native(terminal(VALID, '111', { stopLossControl: undefined, stopLossMode: undefined })), 200, 'NONE|NOT_ARMED|BOTH');
  assertWire(await app.native(terminal(VALID, '111', { strategy: undefined })), 200, 'NONE|NOT_ARMED');
  assertWire(await app.native(terminal(MISSING)), 403, DENIED);
  assertWire(await app.native(terminal(DISABLED, '333')), 403, DENIED);
  assertWire(await app.native(terminal(EXPIRED, '444')), 403, DENIED);
  assertWire(await app.native(terminal(VALID, '999')), 403, DENIED);
  assertWire(await app.native(terminal(VALID, '')), 403, DENIED);
  assertWire(await app.native(terminal(VALID, '111', { environment: 'CONTEST' })), 403, 'NONE|UNSUPPORTED_ACCOUNT_MODE');
  assertWire(await app.native(terminal(VALID, '111', { positions: -1 })), 400, 'NONE|INVALID_BASKET_STATUS');
  assert.equal((await app.request(ADMIN)).status, 401);
  assert.equal((await app.request(ADMIN, undefined, { headers: customer })).status, 401);
  const health = await until(async () => (await app.admin()).licenses.find(row => row.key === VALID).executionHealth,
    row => row?.lastFailedAuthorization?.reason === 'INVALID_BASKET_STATUS');
  assert.equal(health.lastSuccessfulAuthorization.reason, 'AUTHORIZATION_SUCCESS');
  assert.equal(health.lastSuccessfulAuthorization.status, 200);
  assert.ok(health.lastSuccessfulAuthorization.latencyMs >= 0);
  assert.equal(health.lastFailedAuthorization.reason, 'INVALID_BASKET_STATUS');
  assert.equal(health.lastFailedAuthorization.status, 400);
  assert.match(app.log(), /"reason":"LICENSE_NOT_FOUND"/);
  assert.ok(!app.log().includes(MISSING));

  const firstClaims = await Promise.all(['222', '223'].map(account => app.native(terminal(UNBOUND, account))));
  assert.deepEqual(firstClaims.map(result => result.status).sort(), [200, 403]);
  const winningAccount = firstClaims[0].status === 200 ? '222' : '223';
  assertWire(await app.native(terminal(UNBOUND, winningAccount)), 200, PAUSED);

  const blocker = new DatabaseSync(join(store.dataDir, LICENSE_STORE_FILE));
  try {
    blocker.exec('BEGIN IMMEDIATE');
    const unavailable = await app.native(terminal(LOCKED, '555'), true, { timeoutMs: 1000 });
    assertWire(unavailable, 503, 'NONE|STORAGE_UNAVAILABLE');
    const held = (await app.admin()).licenses.find(row => row.key === LOCKED);
    assert.equal(held.account, '');
  } finally {
    blocker.exec('ROLLBACK');
    blocker.close();
  }
  assertWire(await app.native(terminal(LOCKED, '556')), 200, PAUSED);
  assertWire(await app.native(terminal(LOCKED, '555')), 403, DENIED);

  const armed = await setPreference(app, customer, 'config', { armed: true });
  assert.ok(armed.commandRevision >= 1);
  assertWire(await app.native(terminal()), 200, ARMED);
  const sideConnection = new DatabaseSync(join(store.dataDir, LICENSE_STORE_FILE));
  try {
    sideConnection.exec('PRAGMA busy_timeout = 250');
    const savedConfig = sideConnection.prepare('SELECT body FROM license_configs WHERE key = ?').get(VALID).body;
    sideConnection.prepare('DELETE FROM license_configs WHERE key = ?').run(VALID);
    try {
      assertWire(await app.native(terminal()), 503, 'NONE|CONFIGURATION_UNAVAILABLE');
      const revoked = await app.admin({ key: VALID, status: 'DISABLED' });
      assert.equal(revoked.license.status, 'LICENSE_DISABLED');
      assertWire(await app.native(terminal()), 403, DENIED);
    } finally {
      sideConnection.prepare('INSERT INTO license_configs (key, body) VALUES (?, ?)').run(VALID, savedConfig);
    }
  } finally {
    sideConnection.close();
  }
  assertWire(await app.native(terminal()), 403, DENIED);
  await app.admin({ key: VALID, status: 'ACTIVE' });
  assertWire(await app.native(terminal()), 200, ARMED);
  await setPreference(app, customer, 'native-strategy', { strategy: 'PULLBACK' });
  await setPreference(app, customer, 'native-stop-loss', { stopLoss: 'SL50' });
  const duplicate = terminal(VALID, '111', { strategy: 'PULLBACK', stopLossMode: 'SL50' });
  for (const result of await Promise.all([app.native(duplicate), app.native(duplicate), app.native(duplicate, false)])) {
    assert.equal(result.status, 200);
    assert.equal(result.data, 'NONE|ARMED_NO_PLAN|PULLBACK|SL50');
  }
  await setPreference(app, customer, 'config', { armed: false });
  assertWire(await app.native(duplicate), 200, 'NONE|NOT_ARMED|PULLBACK|SL50');
  await setPreference(app, customer, 'config', { armed: true });
  assertWire(await app.native(duplicate), 200, 'NONE|ARMED_NO_PLAN|PULLBACK|SL50');

  await app.stop();
  app = await store.start();
  assertWire(await app.native(duplicate), 200, 'NONE|ARMED_NO_PLAN|PULLBACK|SL50');
  assertWire(await app.native(terminal(UNBOUND, winningAccount)), 200, PAUSED);
  assert.equal((await app.request('/api/auth/me', undefined, { headers: customer })).status, 200);
  await app.admin({ key: VALID, status: 'DISABLED' });
  assertWire(await app.native(duplicate), 403, DENIED);
  assert.equal((await app.request('/api/apex/heartbeat', duplicate)).status, 403);
  assert.equal((await app.admin()).licenses.find(row => row.key === VALID).status, 'LICENSE_DISABLED');
});

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function fakeBridge(t) {
  const state = { outlookCalls: 0, licenses: new Map(), configs: new Map() };
  const server = createServer(async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.headers['x-apex-bridge-secret'] !== BRIDGE_SECRET) return send(401, { ok: false });
    const url = new URL(req.url, 'http://localhost');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const payload = raw ? JSON.parse(raw) : null;
    if (url.pathname.endsWith('/strong-outlook')) {
      state.outlookCalls++;
      return state.outlook ? await state.outlook(send) : send(503, { ok: false, error: 'upstream_offline' });
    }
    if (url.pathname.endsWith('/licenses')) {
      const rows = [...state.licenses.values()];
      await state.beforeList?.();
      return send(200, { ok: true, licenses: rows });
    }
    if (url.pathname.endsWith('/status')) {
      const key = url.searchParams.get('license');
      const license = state.licenses.get(key);
      const config = state.configs.get(key);
      return send(200, {
        ok: true, license: { exists: Boolean(license), ...license },
        configExists: Boolean(config), config: config?.config, commandRevision: config?.revision, recentEvents: []
      });
    }
    if (url.pathname.endsWith('/license/upsert')) {
      const key = payload.license;
      const old = state.licenses.get(key);
      state.licenses.set(key, { ...old, ...payload });
      return send(200, { ok: true });
    }
    if (url.pathname.endsWith('/config/upsert')) {
      state.configs.set(payload.license, { config: payload.config, revision: payload.commandRevision });
      return send(200, { ok: true });
    }
    return send(404, { ok: false, error: 'not_found' });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const stopped = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await stopped;
  });
  return Object.assign(state, { url: `http://127.0.0.1:${server.address().port}` });
}

test('native HTTP coalesces canonical Outlook, keeps v4.116 and older wire formats, and does not hold up Pullback authorization', async t => {
  const bridge = await fakeBridge(t);
  const clockOffset = Date.parse('2026-12-04T08:05:00Z') - Date.now();
  const publishedAt = Date.now() + clockOffset - 1000;
  const signal = { id: 'TEST-STRONG-1', side: 'BUY', grade: 'STRONG', status: 'ACTIONABLE', entry: 3700, publishedAt, expiresAt: publishedAt + 60_000 };
  const result = { ok: true, source: 'XAUCLOUD_PUBLIC_OUTLOOK', status: 'STRONG', signal };
  bridge.outlook = send => send(200, result);
  const store = await fixture(t, {
    licenses: { [VALID]: defaultLicense('111'), [UNBOUND]: defaultLicense('222', { nativeStrategy: 'PULLBACK' }) },
    configs: { [VALID]: { armed: true }, [UNBOUND]: { armed: true } }, bridge, clockOffset
  });
  const app = await store.start();
  const currentWire = `NATIVE|TEST-STRONG-1|BUY|3700|3705|${Math.floor(publishedAt / 1000)}|${Math.floor(signal.expiresAt / 1000)}|BOTH|SL100`;
  const older = terminal(VALID, '111', { stopLossControl: undefined, stopLossMode: undefined });
  const [current, compatible] = await Promise.all([app.native(terminal(), false), app.native(older, false)]);
  assertWire(current, 200, currentWire, false);
  assertWire(compatible, 200, currentWire.replace(/\|SL100$/, ''), false);
  assert.equal(current.data.split('|').length, 9);
  assert.equal(compatible.data.split('|').length, 8);
  assert.equal(bridge.outlookCalls, 1);
  assertWire(await app.native(older), 200, 'NONE|ARMED_NO_PLAN|BOTH');

  await delay(350);
  bridge.outlook = send => send(200, { ...result, signal: { ...signal, expiresAt: publishedAt + 1 } });
  assertWire(await app.native(terminal(), false), 200, ARMED, false);

  await delay(350);
  const entered = deferred();
  bridge.outlook = async send => {
    entered.resolve();
    await delay(900);
    send(503, { ok: false });
  };
  const pendingOutlook = app.native(terminal(), false, { timeoutMs: 1000 });
  await entered.promise;
  const control = await app.native(terminal());
  assertWire(control, 200, ARMED);
  assert.ok(control.latency < 500, `control request took ${control.latency} ms with Outlook offline`);
  assertWire(await app.native(terminal(UNBOUND, '222'), false), 200, 'NONE|ARMED_NO_PLAN|PULLBACK|SL100', false);
  assertWire(await pendingOutlook, 200, ARMED, false);
  assert.equal(bridge.outlookCalls, 3);

  await delay(350);
  bridge.outlook = send => send(200, result);
  assertWire(await app.native(terminal(), false), 200, currentWire, false);

  await delay(350);
  const requested = deferred(), release = deferred();
  bridge.outlook = async send => {
    requested.resolve();
    await release.promise;
    send(200, result);
  };
  const pending = app.native(terminal(), false);
  await requested.promise;
  try {
    const login = await app.login(VALID);
    await setPreference(app, login, 'config', { armed: false });
  } finally {
    release.resolve();
  }
  assertWire(await pending, 200, PAUSED, false);
});

test('delayed and duplicate terminal observations keep the newer account state, and a reset discards live telemetry', async t => {
  const store = await fixture(t, {
    licenses: { [VALID]: defaultLicense('111', { customer: 'Telemetry owner' }) },
    configs: { [VALID]: { armed: true } }
  });
  const app = await store.start();
  const headers = await app.login(VALID);
  const now = Date.now();
  const old = terminal(VALID, '111', { balance: 500, localExecutionAllowed: false, quote: { bid: 3500, ask: 3501, atMs: now - 125 } });
  const newer = terminal(VALID, '111', { balance: 1500, quote: { bid: 3501, ask: 3502, atMs: now } });
  assertWire(await app.native(newer), 200, ARMED);
  assertWire(await app.native(old), 200, ARMED);
  async function me() {
    const result = await app.request('/api/auth/me', undefined, { headers });
    assert.equal(result.status, 200);
    return result.data;
  }
  await delay(50);
  const before = await me();
  assert.equal(before.account.account, '111');
  assert.equal(before.account.balance, 1500);
  assert.equal(before.candidate.basket.localExecutionAllowed, true);
  assertWire(await app.native(newer), 200, ARMED);
  await app.admin({ key: VALID, account: '222' });
  assertWire(await app.native(old), 403, DENIED);
  assert.equal((await app.request('/api/apex/heartbeat', old)).status, 403);
  const reset = await me();
  assert.equal(reset.account.account, '222');
  assert.equal(reset.account.balance, null);
  assert.equal(reset.candidate.basket, null);
  assertWire(await app.native(terminal(VALID, '222', { balance: 5100 })), 200, ARMED);
  const after = await until(me, dashboard => dashboard.account.balance === 5100);
  assert.equal(after.account.account, '222');
  assert.equal(after.account.balance, 5100);
  assert.equal(after.license.customer, 'Telemetry owner');
});

test('a delayed authenticated bridge snapshot cannot undo local revocation, account reset, deletion or saved preferences', async t => {
  const bridge = await fakeBridge(t);
  const equalRevision = 'APEX-HTTP-EQUAL-REVISION';
  const deleted = 'APEX-HTTP-DELETED';
  const recovered = 'APEX-HTTP-RECOVERED';
  const unverified = 'APEX-HTTP-UNVERIFIED';
  const remote = [
    [VALID, '111', { armed: true }],
    [equalRevision, '222', { armed: false }],
    [deleted, '333', { armed: true }],
    [recovered, '444', { armed: true }],
    [unverified, '555', null]
  ];
  for (const [key, account, config] of remote) {
    bridge.licenses.set(key, { license: key, account, active: true });
    if (config) bridge.configs.set(key, { config, revision: 0 });
  }
  const fixtureData = await fixture(t, {
    licenses: {
      [VALID]: defaultLicense('111', { nativeStrategy: 'PULLBACK', nativeStopLoss: 'SL50' }),
      [equalRevision]: defaultLicense('222'),
      [deleted]: defaultLicense('333')
    },
    configs: { [VALID]: { armed: true }, [equalRevision]: { armed: true }, [deleted]: { armed: true } },
    bridge
  });
  let app = await fixtureData.start();
  const entered = deferred(), release = deferred();
  bridge.beforeList = async () => { entered.resolve(); await release.promise; };
  const firstSync = app.sync();
  await entered.promise;
  const side = openLicenseStore(fixtureData.dataDir);
  try {
    await app.admin({ key: VALID, account: '', status: 'DISABLED', expiresAt: '2099-01-01T00:00:00Z' });
    assert.ok(side.write(tx => tx.deleteLicense(deleted)));
  } finally {
    side.close();
    release.resolve();
  }
  const first = await firstSync;
  assert.equal(first.sync?.status, 'OK', JSON.stringify(first));
  assert.match(app.log(), /"reason":"LOCAL_LICENSE_DIFFERS"/);
  assert.match(app.log(), /"reason":"EQUAL_REVISION_DIFFERENT_CONFIG"/);
  assert.match(app.log(), /"reason":"DELETED_LOCAL_LICENSE"/);
  assert.match(app.log(), /"reason":"UNVERIFIED_RECOVERY_CONFIG"/);
  assertWire(await app.native(terminal(VALID, '111')), 403, DENIED);
  assertWire(await app.native(terminal(equalRevision, '222')), 200, ARMED);
  assertWire(await app.native(terminal(recovered, '444')), 200, ARMED);
  assertWire(await app.native(terminal(unverified, '555')), 403, DENIED);
  assertWire(await app.native(terminal(deleted, '333')), 403, DENIED);
  assert.equal((await app.request('/api/apex/heartbeat', terminal(deleted, '333'))).status, 403);

  const beforeRestart = (await app.admin()).licenses.find(row => row.key === recovered);
  await app.stop();
  app = await fixtureData.start();
  const replay = await app.sync();
  assert.equal(replay.sync?.status, 'OK', JSON.stringify(replay));
  const { licenses } = await app.admin();
  assert.equal(licenses.length, 3);
  const afterReplay = licenses.find(row => row.key === recovered);
  assert.equal(afterReplay.createdAt, beforeRestart.createdAt);
  assert.equal(afterReplay.configHash, beforeRestart.configHash);
  const revoked = licenses.find(row => row.key === VALID);
  assert.equal(revoked.account, '');
  assert.equal(revoked.status, 'LICENSE_DISABLED');
  assert.equal(revoked.expiresAt, '2099-01-01T00:00:00Z');
  assert.equal(revoked.nativeStrategy, 'PULLBACK');
  assert.equal(revoked.nativeStopLoss, 'SL50');
  assert.ok(!licenses.some(row => row.key === deleted || row.key === unverified));
});

test('native HTTP bounds an incomplete request and throttles abnormal traffic without throttling another license', async t => {
  const store = await fixture(t, { licenses: { [VALID]: defaultLicense('111'), [UNBOUND]: defaultLicense('222') } });
  const app = await store.start();
  const slow = await new Promise((resolve, reject) => {
    const req = httpRequest(app.base + NATIVE + '?control=1', {
      method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '100' }
    }, response => {
      let data = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { data += chunk; });
      response.on('end', () => { req.destroy(); resolve({ code: response.statusCode, data }); });
      response.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(1200, () => req.destroy(new Error('The endpoint did not time out the incomplete request')));
    req.write('{"license":');
  });
  assert.deepEqual(slow, { code: 408, data: 'NONE|REQUEST_TIMEOUT' });
  assertWire(await app.native(terminal()), 200, PAUSED);
  const statuses = [];
  for (let tick = 0; tick < 5; tick++) {
    const batch = await Promise.all(Array.from({ length: 40 }, () => app.native(terminal())));
    statuses.push(...batch.map(response => response.status));
    for (const response of batch.filter(item => item.status === 429)) assertWire(response, 429, 'NONE|RATE_LIMITED');
  }
  assert.ok(statuses.includes(429));
  assert.ok(statuses.every(status => status === 200 || status === 429));
  assertWire(await app.native(terminal(UNBOUND, '222')), 200, PAUSED);
});

test('the migrated customer configuration keeps its legacy defaults and explicit overrides across global edits and restart', async t => {
  const store = await fixture(t, {
    licenses: { [VALID]: defaultLicense('111', { nativeStrategy: 'PULLBACK', nativeStopLoss: 'SL50' }) },
    configs: { [VALID]: { armed: false, normalL2MarginPct: 37 } },
    defaults: { armed: true, normalL1MarginPct: 22 }
  });
  let app = await store.start();
  const payload = terminal();
  const original = await app.request('/api/apex/heartbeat', payload);
  assert.equal(original.status, 200);
  assert.equal(original.data.normalL1MarginPct, 22);
  assert.equal(original.data.normalL2MarginPct, 37);
  assert.equal(original.data.armed, false);
  await app.stop();
  await writeFile(join(store.dataDir, 'config.json'), JSON.stringify({ armed: true, normalL1MarginPct: 70, normalL2MarginPct: 80 }));
  app = await store.start();
  const later = await app.request('/api/apex/heartbeat', payload);
  assert.equal(later.status, 200);
  assert.equal(later.data.configHash, original.data.configHash);
  assert.equal(later.data.normalL1MarginPct, 22);
  assert.equal(later.data.normalL2MarginPct, 37);
  assert.equal(later.data.armed, false);
  assertWire(await app.native(payload), 200, 'NONE|NOT_ARMED|PULLBACK|SL50');
});

const EXISTING_EXPIRY = '2090-11-20T10:00:00.000Z';
const RENEWAL = '2091-12-21T10:00:00.000Z';
const customerKey = index => `APEX-CONCURRENCY-${String(index).padStart(3, '0')}`;
const selectedStrategy = index => index % 5 === 3 ? 'PULLBACK' : index % 5 === 4 ? 'OUTLOOK' : 'BOTH';

function customerFixture(index) {
  return {
    key: customerKey(index),
    license: defaultLicense(String(10_000 + index), {
      customer: `Isolated fixture customer ${index}`, expiresAt: EXISTING_EXPIRY,
      nativeStrategy: 'BOTH', nativeStopLoss: index % 2 === 0 ? 'SL100' : 'NONE'
    }),
    config: { armed: index % 2 === 0, normalL1MarginPct: 15 + index / 10 }
  };
}

test('50 v4.116 terminals on one IP poll each second while admins and customers commit independent updates', { timeout: 30_000 }, async t => {
  const customers = Array.from({ length: 50 }, (_, index) => customerFixture(index));
  const bridge = await fakeBridge(t);
  bridge.outlook = send => send(200, { ok: true, source: 'XAUCLOUD_PUBLIC_OUTLOOK', status: 'OUTLOOK_NO_SIGNAL' });
  const store = await fixture(t, {
    licenses: Object.fromEntries(customers.map(({ key, license }) => [key, license])),
    configs: Object.fromEntries(customers.map(({ key, config }) => [key, config])),
    bridge
  });
  let app = await store.start();
  const sessions = await Promise.all(customers.map(({ key }, index) => app.login(key, `198.51.100.${index + 1}`)));
  const current = customers.map(({ license }) => ({
    account: license.account, disabled: false, nextControl: true, armed: false,
    strategy: 'BOTH', stopLoss: 'SL100'
  }));
  const controls = [], outlook = [], regularControls = [], regularOutlook = [];
  const hourlyPayload = [];
  const marketBarTime = Math.floor(Date.now() / 60_000) * 60_000 - 7500 * 60_000;
  const bars = Array.from({ length: 7500 }, (_, i) => ({
    t: marketBarTime + i * 60_000, o: 3700.12345678, h: 3701.12345678, l: 3699.12345678, c: 3700.98765432
  }));
  const barsJSON = JSON.stringify(bars);
  const barsBytes = Buffer.byteLength(barsJSON);
  const barsBodyTail = Buffer.from(`,"brokerServer":"Integration-Demo","bars":${barsJSON}}`);
  assert.ok(barsBytes > 16_384);
  let denied = 0;
  const created = Array.from({ length: 12 }, (_, index) => customerKey(100 + index));

  async function mutations() {
    await Promise.all([
      ...created.map((key, index) => app.admin({ key, customer: `New isolated fixture ${index}`, account: String(30_000 + index) })),
      ...customers.map(async ({ key, config, license }, index) => {
        switch (index % 5) {
          case 0:
            await app.admin({ key, expiresAt: RENEWAL });
            break;
          case 1: {
            const account = String(20_000 + index);
            await app.admin({ key, account });
            current[index].account = account;
            break;
          }
          case 2: {
            const saved = await setPreference(app, sessions[index], 'config', { armed: !config.armed });
            assert.equal(saved.config.armed, !config.armed);
            assert.equal(saved.config.normalL1MarginPct, config.normalL1MarginPct);
            assert.ok(saved.commandRevision > 0);
            assert.match(saved.configHash, /^[a-f0-9]{16}$/);
            break;
          }
          case 3:
            await setPreference(app, sessions[index], 'native-strategy', { strategy: selectedStrategy(index) });
            if (index % 10 === 3) {
              await app.admin({ key, status: 'DISABLED' });
              current[index].disabled = true;
            }
            break;
          case 4:
            assert.notEqual(license.nativeStopLoss, 'SL50');
            await setPreference(app, sessions[index], 'native-strategy', { strategy: selectedStrategy(index) });
            await setPreference(app, sessions[index], 'native-stop-loss', { stopLoss: 'SL50' });
            break;
        }
      })
    ]);
  }

  let editing;
  const begun = performance.now();
  for (let tick = 0; tick < 10; tick++) {
    const elapsed = performance.now() - begun;
    if (elapsed < tick * 1000) await delay(tick * 1000 - elapsed);
    const hourly = tick === 4;
    // MT5 prepares and caches its own bars before WebRequest. Prepare the
    // independent client buffers before starting any HTTP latency timers.
    const payloads = customers.map(({ key }, index) => {
      const client = current[index];
      const payload = terminal(key, client.account, {
        strategy: client.strategy, stopLossMode: client.stopLoss,
        terminalArmed: client.armed, remoteArmed: client.armed,
        balance: 1000 + index + tick / 100,
        quote: { bid: 3700, ask: 3701, atMs: Date.now() }
      });
      return hourly ? Buffer.concat([Buffer.from(JSON.stringify(payload).slice(0, -1)), barsBodyTail]) : payload;
    });
    const batch = customers.map(async ({ key }, index) => {
      // The attached EA uses control every second while paused or on Pullback only.
      // An armed terminal with Outlook enabled alternates control and Outlook.
      const client = current[index];
      const control = client.nextControl || !client.armed || !['BOTH', 'OUTLOOK'].includes(client.strategy);
      client.nextControl = !control;
      const result = await app.native(payloads[index], control, { timeoutMs: 1000 });
      (control ? controls : outlook).push(result.latency);
      if (hourly) hourlyPayload.push(result.latency);
      else (control ? regularControls : regularOutlook).push(result.latency);
      if (result.status === 403 && (index % 5 === 1 || index % 10 === 3) && tick >= 2) {
        assertWire(result, 403, DENIED, control);
        client.armed = false;
        denied++;
        return;
      }
      assert.equal(result.status, 200, `${key} tick ${tick}: ${result.data}`);
      assert.match(result.data, /^NONE\|(NOT_ARMED|ARMED_NO_PLAN)\|(BOTH|PULLBACK|OUTLOOK)\|(SL100|SL50|NONE)$/);
      const [, command, strategy, stopLoss] = result.data.split('|');
      if (control) client.armed = command === 'ARMED_NO_PLAN';
      client.strategy = strategy;
      client.stopLoss = stopLoss;
    });
    if (tick === 2) {
      editing = mutations();
      // Keep the errors observed by the same batch that started the concurrent writes.
      editing.catch(() => {});
    }
    await Promise.all(batch);
  }
  await editing;
  t.diagnostic(`50 terminals, 500 one-second polls (${denied} expected license rejections), 12 creates, 10 renewals, 10 rebinds, 10 arm updates, 20 strategy updates, 10 stop-loss updates and 5 disables. Standard control ${latencySummary(regularControls)}. Standard Outlook ${latencySummary(regularOutlook)}.`);
  t.diagnostic(`One hourly poll per terminal carried the 7,500-bar payload (${barsBytes} bytes of bars). Hourly polls ${latencySummary(hourlyPayload)}.`);
  t.diagnostic(`Including the hourly payload, control ${latencySummary(controls)}. Outlook ${latencySummary(outlook)}.`);
  assert.equal(controls.length + outlook.length, 500);
  assert.equal(hourlyPayload.length, 50);
  assert.ok(controls.length >= 300);
  assert.ok(outlook.length >= 50);
  assert.ok(percentile(regularControls, .99) < 500, latencySummary(regularControls));
  assert.ok(hourlyPayload.every(latency => latency < 1000), latencySummary(hourlyPayload));

  await app.stop();
  app = await store.start();
  const { licenses: after } = await app.admin();
  assert.equal(after.length, 62);
  const { data: persisted } = await app.request('/api/admin/status', undefined, { headers: adminHeaders });
  const byKey = new Map(after.map(row => [row.key, row]));
  for (const [index, { key, license, config }] of customers.entries()) {
    const row = byKey.get(key);
    const expectedArmed = index % 5 === 2 ? !config.armed : config.armed;
    const expectedStop = index % 5 === 4 ? 'SL50' : license.nativeStopLoss;
    assert.deepEqual({ customer: row.customer, status: row.status, account: row.account, expiry: row.expiresAt, strategy: row.nativeStrategy, stopLoss: row.nativeStopLoss }, {
      customer: license.customer,
      status: current[index].disabled ? 'LICENSE_DISABLED' : 'ACTIVE',
      account: current[index].account,
      expiry: index % 5 === 0 ? RENEWAL : EXISTING_EXPIRY,
      strategy: selectedStrategy(index), stopLoss: expectedStop
    });
    assert.equal(persisted.configs[key].armed, expectedArmed);
    assert.equal(persisted.configs[key].normalL1MarginPct, config.normalL1MarginPct);
    if (index % 5 === 2) {
      assert.ok(row.commandRevision > 0);
      assert.match(row.configHash, /^[a-f0-9]{16}$/);
      assert.equal(row.pendingCommand, expectedArmed ? 'ARM' : 'DISARM');
      assert.ok(Number.isFinite(Date.parse(row.commandUpdatedAt)));
    }
    const result = await app.native(terminal(key, row.account));
    assertWire(result, current[index].disabled ? 403 : 200, current[index].disabled ? DENIED :
      `NONE|${expectedArmed ? 'ARMED_NO_PLAN' : 'NOT_ARMED'}|${selectedStrategy(index)}|${expectedStop}`);
    if (index % 5 === 1) assertWire(await app.native(terminal(key, license.account)), 403, DENIED);
  }
  for (const [index, key] of created.entries()) {
    assert.equal(byKey.get(key).customer, `New isolated fixture ${index}`);
    assert.equal(byKey.get(key).account, String(30_000 + index));
    assertWire(await app.native(terminal(key, String(30_000 + index))), 200, PAUSED);
  }
});
