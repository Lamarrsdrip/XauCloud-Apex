import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { NATIVE } from '../scripts/build-apex4-native-basket.mjs';
import { adaptVerifiedBaseline, baseline } from '../scripts/build-apex-v4-production.mjs';

test('the native basket inputs kept in this repository match the selected build', async () => {
  for (const name of ['Apex4-NativeBasket-Tester.mqh', 'Apex4-M10-Observer-Safety.mqh']) {
    const source = await readFile(new URL(`../ea/${name}`, import.meta.url));
    const digest = createHash('sha256').update(source).digest('hex');
    assert.equal(digest, baseline.sources[name], name);
  }
});

test('the production adapter rejects missing or substituted native source', () => {
  const expectedError = { message: `Tested source mismatch: ${NATIVE}` };
  assert.throws(() => adaptVerifiedBaseline({}), expectedError);
  assert.throws(() => adaptVerifiedBaseline({ [NATIVE]: Buffer.from('#property version "4.110"') }), expectedError);
});
