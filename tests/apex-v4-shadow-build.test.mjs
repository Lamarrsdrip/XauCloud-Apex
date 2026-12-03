import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyShadowHooks, generateApexV4Shadow, shadowHooks } from '../scripts/build-apex-v4-shadow.mjs';
import { baseline } from '../scripts/build-apex-v4-production.mjs';
import { runShadowCore } from './native/shadow_core.mjs';

const read = rel => readFile(new URL('../' + rel, import.meta.url), 'utf8');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Files the shadow work must never change (hashes at branch point 5015fc7).
const protectedFiles = {
  'ea/Apex4-NativeBasket-Tester.mqh': '2e62d8083f8b921864cbeaf3978a9643dcf5424305278ba213a7cfe49c172291',
  'ea/Apex4-M10-Observer-Safety.mqh': 'bb0ddac830a5452b9ac8abc486283d080c5fe14ef575d010aee5f13db784d55d',
  'scripts/build-apex-v4-production.mjs': '8c53f70c15b9239d87324ac4670ea25b8a4e21f41803193e56bcdc289149c249',
  'scripts/build-apex4-native-basket.mjs': '1bfff24bc8d98fa651001e165a6f116322afb1aec0ff9e80e9f4fef0050a76a3',
  'scripts/build-apex4-m10-observer.mjs': '8403c0a81489a771a4c5e6c842277311731f0b7502c561aa25443f56c9beb522',
  'version.json': '69b0d42dc3a1bbb6f7f8eb4b84d92fc90a14a96b54b25aae9b9f161b42e7260b',
};

// A fixture holding every anchor the expected number of times, with unique
// filler text between them so surrounding text can be checked afterwards.
function fixture() {
  const files = { engine: [], main: [] };
  let filler = 0;
  for (const [, target, anchor, , count] of shadowHooks) {
    for (let i = 0; i < count; i++) files[target].push(`// FILLER_${target}_${filler++}\n`, anchor, '\n');
  }
  files.engine.push('// FILLER_END\n');
  files.main.push('// FILLER_END\n');
  return { 'Apex-V4-Engine.mqh': files.engine.join(''), 'Apex-V4.mq5': files.main.join('') };
}
const fileKey = target => (target === 'engine' ? 'Apex-V4-Engine.mqh' : 'Apex-V4.mq5');

test('applyShadowHooks fails naming the anchor when it is missing or has the wrong count', () => {
  for (const [id, target, anchor] of shadowHooks) {
    const missing = fixture();
    const key = fileKey(target);
    const at = missing[key].indexOf(anchor);
    missing[key] = missing[key].slice(0, at) + missing[key].slice(at + anchor.length);
    assert.throws(() => applyShadowHooks(missing), new RegExp(`Shadow hook ${id}: anchor`), id + ' missing');
    const extra = fixture();
    extra[key] += anchor + '\n';
    assert.throws(() => applyShadowHooks(extra), new RegExp(`Shadow hook ${id}: anchor`), id + ' duplicated');
  }
  const m4 = shadowHooks.find(([id]) => id === 'M4');
  assert.equal(m4[4], 4, 'M4 must be applied exactly 4 times');
  const three = fixture();
  three['Apex-V4.mq5'] = three['Apex-V4.mq5'].replace(m4[2], '');
  assert.throws(() => applyShadowHooks(three), /Shadow hook M4: .* found 3 time\(s\), expected 4/);
});

test('every hook is applied exactly as specified and surrounding text is unchanged', () => {
  const input = fixture();
  const out = applyShadowHooks(input);
  const outputs = { engine: out['Apex-V4-Shadow-Engine.mqh'], main: out['Apex-V4-Shadow.mq5'] };
  for (const [id, target, , replacement, count] of shadowHooks) {
    assert.equal(outputs[target].split(replacement).length - 1, count, id);
  }
  for (const target of ['engine', 'main']) {
    const fillers = input[fileKey(target)].match(/\/\/ FILLER_[^\n]+/g);
    assert.deepEqual(outputs[target].match(/\/\/ FILLER_[^\n]+/g), fillers, target + ' filler order');
  }
  assert.equal(out.hooks.length, 12);
  assert.ok(applyShadowHooks(fixture(), { outlookReplay: true })['Apex-V4-Shadow.mq5']
    .startsWith('#property tester_file "Apex4StrongOutlook.csv"\n'));
});

test('shadow sources contain no order, position or network calls', async () => {
  for (const file of ['ea/Apex-V4-Shadow.mqh', 'ea/Apex-V4-Shadow-Core.mqh']) {
    const source = await read(file);
    for (const banned of ['OrderSend', 'OrderSendAsync', 'CTrade', 'PositionOpen', 'PositionClose', 'WebRequest']) {
      assert.ok(!source.includes(banned), `${file} contains ${banned}`);
    }
  }
});

test('ApexShadowInit refuses to run outside the Strategy Tester', async () => {
  const source = await read('ea/Apex-V4-Shadow.mqh');
  const body = source.slice(source.indexOf('bool ApexShadowInit()'));
  const first = body.slice(body.indexOf('{') + 1).trim().split('\n')[0];
  assert.match(first, /^if\(!MQLInfoInteger\(MQL_TESTER\)\)\{.*return false;\}$/);
});

test('market-condition code reads closed bars only (index 1) and says so per call', async () => {
  const source = await read('ea/Apex-V4-Shadow.mqh');
  const lines = source.split('\n');
  let calls = 0;
  for (const line of lines) {
    for (const match of line.matchAll(/Copy(Rates|Buffer)\(([^;]*?)\)(==|<|>|;|\)|&)/g)) {
      calls++;
      const args = match[2].split(',').map(arg => arg.trim());
      assert.equal(args[2], '1', `start index must be 1: ${line.trim()}`);
      assert.match(line, /\/\/ closed bars? only/, `missing closed-bar comment: ${line.trim()}`);
    }
  }
  assert.ok(calls >= 9, 'expected every bar-based field to be found, got ' + calls);
  // Live inputs are the current tick (SymbolInfoTick) and the ring of ticks already seen.
  assert.ok(!/CopyTicks/.test(source), 'shadow code must not pull ticks by time range');
  assert.ok(!/iClose\(|iHigh\(|iLow\(|iOpen\(/.test(source), 'use CopyRates from index 1 instead of i* series calls');
});

test('production files, baseline and manifest are unchanged', async () => {
  for (const [file, digest] of Object.entries(protectedFiles)) {
    assert.equal(sha(await readFile(new URL('../' + file, import.meta.url))), digest, file);
  }
  const manifest = JSON.parse(await read('ea/releases/v4.115/Apex-V4.release.json'));
  assert.deepEqual(JSON.parse(JSON.stringify(baseline)), manifest.baseline);
  assert.equal(manifest.productionSources['Apex-V4-Engine.mqh'], 'ab67334703f4f4e5822c389555aef5f2b4dd812e8e44d5ab0f9edb6e345a79dc');
});

test('compile script adds only the Apex-V4-Shadow include branch', async () => {
  const source = await read('scripts/compile-apex4-mac.sh');
  assert.match(source, /elif \[\[ "\$name" == "Apex-V4-Shadow" \]\]; then/);
  for (const name of ['Apex-V4-Shadow-Engine.mqh', 'Apex-V4-Evidence.mqh', 'Apex-V4-Shadow.mqh', 'Apex-V4-Shadow-Core.mqh', 'Apex-V4-Shadow-Receipt.mqh']) {
    assert.ok(source.includes(name), name);
  }
});

test('simulator core scenarios pass in the native harness', { timeout: 120000 }, t => {
  const result = runShadowCore();
  if (result.skipped) { t.skip(result.skipped); return; }
  assert.match(result.output, /ALL PASS/, result.output);
});

const eaCode = process.env.XAUCLOUD_EA_CODE;
test('full generation matches 4.115 and differs from production only at hook lines', {
  skip: eaCode && existsSync(join(eaCode, 'XauCloud.mq5')) ? false
    : 'set XAUCLOUD_EA_CODE to the pinned XauAI-Sniper backend/ea_code (fc91b97e) to run the full generation',
  timeout: 120000,
}, async () => {
  const out = await mkdtemp(join(tmpdir(), 'apex-shadow-test-'));
  try {
    const receipt = await generateApexV4Shadow(eaCode, out);
    const manifest = JSON.parse(await read('ea/releases/v4.115/Apex-V4.release.json'));
    assert.deepEqual(receipt.verifiedProductionSources, manifest.productionSources);
    // Undo the hooks textually; the result must be byte-identical to production.
    let main = await readFile(join(out, 'Apex-V4-Shadow.mq5'), 'utf8');
    let engine = await readFile(join(out, 'Apex-V4-Shadow-Engine.mqh'), 'utf8');
    for (const [, target, anchor, replacement] of shadowHooks) {
      if (target === 'engine') engine = engine.split(replacement).join(anchor);
      else main = main.split(replacement).join(anchor);
    }
    assert.equal(sha(main), manifest.productionSources['Apex-V4.mq5']);
    assert.equal(sha(engine), manifest.productionSources['Apex-V4-Engine.mqh']);
    assert.equal(sha(await readFile(join(out, 'Apex-V4-Evidence.mqh'))), manifest.productionSources['Apex-V4-Evidence.mqh']);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
