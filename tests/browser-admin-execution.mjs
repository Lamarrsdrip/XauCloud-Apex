import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
});
const at = '2026-12-07T17:26:00.000Z';
const licenses = [
  {
    key: 'TEST-EXEC-ALPHA',
    customer: 'Execution test',
    status: 'ACTIVE',
    account: '3123',
    accountProfile: 'NORMAL',
    executionHealth: {
      accountMode: 'DEMO',
      eaVersion: '4.116',
      broker: '<img src=x onerror=alert(1)>',
      lastTerminalContact: at,
      lastSuccessfulAuthorization: { at },
      lastFailedAuthorization: { at, reason: 'STORAGE_UNAVAILABLE', status: 503, latencyMs: 28 },
      latestDiagnostic: { at, reason: 'AUTHORIZATION_SUCCESS', status: 200, latencyMs: 8.42 },
      dashboardArmed: true,
      terminalExecutionAllowed: false,
      remoteArmed: true,
      authorizationFresh: true,
      outlookAvailability: 'MT5_EXECUTION_DISABLED',
      pullbackAvailability: 'MT5_EXECUTION_DISABLED',
      desiredStrategy: 'BOTH',
      appliedStrategy: 'OUTLOOK',
      desiredStopLoss: 'SL50',
      appliedStopLoss: 'SL100',
    },
  },
  { key: 'TEST-EXEC-BETA', customer: 'Unbound test', status: 'LICENSE_DISABLED', account: '' },
];
const mimeTypes = { html: 'text/html', js: 'application/javascript', css: 'text/css' };

try {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1366, height: 900 }]) {
    const mobile = viewport.width < 600;
    const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://apex.test/**', async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname.startsWith('/api/admin/')) {
        if (route.request().headers().authorization !== 'Bearer test-admin') {
          return route.fulfill({ status: 401, json: { error: 'unauthorized' } });
        }
        if (pathname === '/api/admin/licenses') return route.fulfill({ json: { licenses } });
        if (pathname === '/api/admin/release') return route.fulfill({ json: { release: {} } });
      }
      if (pathname.startsWith('/api/')) return route.fulfill({ status: 401, json: {} });
      const file = pathname === '/' ? 'index.html' : pathname.slice(1);
      try {
        return await route.fulfill({
          body: await fs.readFile(new URL('../public/' + file, import.meta.url)),
          contentType: mimeTypes[file.split('.').at(-1)] || 'application/octet-stream',
        });
      } catch {
        return route.fulfill({ status: 404, body: '' });
      }
    });
    await page.goto('https://apex.test/#admin');
    assert.equal(await page.getByText('Execution test', { exact: true }).count(), 0);
    await page.getByLabel('Admin Token').fill('invalid-admin');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByText('Invalid admin token').waitFor();
    await page.getByLabel('Admin Token').fill('test-admin');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('heading', { name: 'Licenses', exact: true }).waitFor();
    const alpha = page.locator('.admin-license-row').filter({ hasText: 'TEST-EXEC-ALPHA' });
    const beta = page.locator('.admin-license-row').filter({ hasText: 'TEST-EXEC-BETA' });
    await alpha.getByText('Execution health', { exact: true }).click();
    await beta.getByText('Execution health', { exact: true }).click();
    const field = (row, label) => row.locator('.admin-health-grid > div')
      .filter({ has: page.getByText(label, { exact: true }) }).locator('dd').innerText();
    assert.equal(await field(alpha, 'MT5 account number'), '3123');
    assert.equal(await field(alpha, 'Account type'), 'Demo');
    assert.equal(await field(alpha, 'EA version'), '4.116');
    assert.equal(await field(alpha, 'Backend failure reason'), 'STORAGE_UNAVAILABLE');
    assert.equal(await field(alpha, 'Dashboard execution preference'), 'Armed');
    assert.equal(await field(alpha, 'Terminal-reported execution permission'), 'Denied');
    assert.equal(await field(alpha, 'Authorization freshness'), 'Fresh');
    assert.equal(await field(alpha, 'Applied strategy'), 'Outlook');
    assert.equal(await field(alpha, 'Applied stop loss'), '100 pips');
    assert.equal(await field(alpha, 'API response latency'), '8.4 ms');
    assert.equal(await field(alpha, 'Last terminal contact'), '2026-12-07 17:26:00 UTC');
    assert.equal(await field(alpha, 'Broker'), licenses[0].executionHealth.broker);
    assert.equal(await alpha.locator('.admin-health-grid img').count(), 0);
    assert.equal(await field(beta, 'Account binding'), 'Unbound');
    assert.equal(await field(beta, 'Terminal-reported execution permission'), 'Unavailable');
    assert.equal(await field(beta, 'Broker'), 'Unavailable');
    assert.equal(await field(beta, 'Last successful authorization'), 'Unavailable');
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.admin-health-grid')]
      .every(grid => grid.scrollWidth <= grid.clientWidth && grid.getBoundingClientRect().right <= innerWidth)));
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`Admin execution health passed at ${viewport.width} × ${viewport.height}`);
  }
} finally {
  await browser.close();
}
