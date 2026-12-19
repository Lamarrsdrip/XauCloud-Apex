// Generates Apex V4 Shadow (Strategy Tester only) from the verified 4.115
// production build. The detector is never copied or edited by hand: the
// production files are regenerated from the pinned XauCloud sources, their
// SHA-256 is checked against the release manifest, and only the hooks below
// are applied with exact anchor counts. See docs/APEX_V4_SHADOW_MODE.md.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateApexV4 } from './build-apex-v4-production.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const manifestPath = join(root, 'ea', 'releases', 'v4.115', 'Apex-V4.release.json');

// [id, file, anchor, replacement, expected count]
export const shadowHooks = Object.freeze([
  ['E1', 'engine', ' XAU_ClassifySetup(dir,atr,"",c);',
    ' XAU_ClassifySetup(dir,atr,"",c);\n ApexShadowCaptureClass(dir,atr,c);', 1],
  ['E2', 'engine', ' p.valid=p.score>=6;',
    ' p.valid=p.score>=6;\n ApexShadowCaptureScore(dir,continuation,correction,higher,mid,local,momentum,pressure,acceleration,sweep,rejection,divergence,reclaim,nativeAgrees,oppositeImpulse,c,m1,m5,m15,h1,p);', 1],
  ['E3', 'engine', ' apexEntryDiagnostic="BUY "+buy.reason+" | SELL "+sell.reason;',
    ' apexEntryDiagnostic="BUY "+buy.reason+" | SELL "+sell.reason;\n ApexShadowLogAssessment(q,buy,sell);', 1],
  ['E4', 'engine', ' if(ApexBasketStart(chosen.side,entry,"NATIVE_XAUCLOUD_PULLBACK:"+chosen.stage,chosen.episode))',
    ' if(ApexShadowOnSignal(chosen,buy,sell,q,entry,"NATIVE_XAUCLOUD_PULLBACK:"+chosen.stage))', 1],
  ['E5', 'engine', 'if(!ApexEntryWindowClosed((datetime)apexReplayAt)) ApexBasketStart(apexReplaySide,apexReplayEntry,"CANONICAL_STRONG_OUTLOOK:"+apexReplayId);',
    'if(!ApexEntryWindowClosed((datetime)apexReplayAt)) ApexShadowOnOutlook(apexReplaySide,apexReplayEntry,"CANONICAL_STRONG_OUTLOOK:"+apexReplayId);', 1],
  ['E6', 'engine', ' if(!ApexBasketAllowed()||apexBasketSide!=0)return;',
    ' if(!ApexBasketAllowed()||apexBasketSide!=0||ApexShadowGateActive())return;', 1],
  ['M1', 'main', '#include "Apex-V4-Engine.mqh"',
    '#include "Apex-V4-Shadow-Engine.mqh"\n#include "Apex-V4-Shadow.mqh"', 1],
  ['M2', 'main', '   if(!ApexBasketInit()) { Print("Apex V4 startup failed: native basket initialization"); return INIT_FAILED; }',
    '   if(!ApexShadowInit()) { Print("Apex V4 Shadow: Strategy Tester only, or invalid shadow inputs"); return INIT_FAILED; }\n' +
    '   if(!ApexBasketInit()) { Print("Apex V4 startup failed: native basket initialization"); return INIT_FAILED; }', 1],
  ['M3', 'main', 'void OnTick()\n{\n   ApexBasketManage();',
    'void OnTick()\n{\n   ApexShadowTick();\n   ApexBasketManage();', 1],
  ['M4', 'main', '   if(apexBasketSide!=0) return;',
    '   if(apexBasketSide!=0||ApexShadowGateActive()) return;', 4],
  ['M5', 'main', '   ApexBasketShutdown();',
    '   ApexShadowFinalize();\n   ApexBasketShutdown();', 1],
  ['M6', 'main', '#property description "Apex V4"',
    '#property description "Apex V4 Shadow - Strategy Tester only, sends no orders"', 1],
]);

function replaceExact(source, id, anchor, replacement, count) {
  const parts = source.split(anchor);
  const found = parts.length - 1;
  if (found !== count) {
    throw new Error(`Shadow hook ${id}: anchor ${JSON.stringify(anchor)} found ${found} time(s), expected ${count}`);
  }
  return parts.join(replacement);
}

// files: { 'Apex-V4.mq5': string, 'Apex-V4-Engine.mqh': string }
export function applyShadowHooks(files, { outlookReplay = false } = {}) {
  let main = String(files['Apex-V4.mq5'] ?? '');
  let engine = String(files['Apex-V4-Engine.mqh'] ?? '');
  for (const [id, target, anchor, replacement, count] of shadowHooks) {
    if (target === 'engine') engine = replaceExact(engine, id, anchor, replacement, count);
    else main = replaceExact(main, id, anchor, replacement, count);
  }
  if (outlookReplay) main = '#property tester_file "Apex4StrongOutlook.csv"\n' + main;
  return {
    'Apex-V4-Shadow.mq5': main,
    'Apex-V4-Shadow-Engine.mqh': engine,
    hooks: shadowHooks.map(([id, target, anchor, , count]) => ({ id, file: target === 'engine' ? 'Apex-V4-Engine.mqh' : 'Apex-V4.mq5', anchor, count })),
  };
}

export async function verifyProduction(dir) {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const verified = {};
  for (const [name, digest] of Object.entries(manifest.productionSources)) {
    const actual = hash(await readFile(join(dir, name)));
    if (actual !== digest) throw new Error(`Production source mismatch for ${name}: ${actual} != 4.115 manifest ${digest}`);
    verified[name] = actual;
  }
  return { manifest, verified };
}

export async function generateApexV4Shadow(upstream, destination, { outlookReplay = false } = {}) {
  const work = await mkdtemp(join(tmpdir(), 'apex-v4-shadow-'));
  try {
    await generateApexV4(upstream, work);
    const { manifest, verified } = await verifyProduction(work);
    const hooked = applyShadowHooks({
      'Apex-V4.mq5': await readFile(join(work, 'Apex-V4.mq5'), 'utf8'),
      'Apex-V4-Engine.mqh': await readFile(join(work, 'Apex-V4-Engine.mqh'), 'utf8'),
    }, { outlookReplay });
    await mkdir(join(destination, 'lease'), { recursive: true });
    const out = {
      'Apex-V4-Shadow.mq5': Buffer.from(hooked['Apex-V4-Shadow.mq5'], 'utf8'),
      'Apex-V4-Shadow-Engine.mqh': Buffer.from(hooked['Apex-V4-Shadow-Engine.mqh'], 'utf8'),
      'Apex-V4-Evidence.mqh': await readFile(join(work, 'Apex-V4-Evidence.mqh')),
      'Apex-V4-Shadow.mqh': await readFile(join(root, 'ea', 'Apex-V4-Shadow.mqh')),
      'Apex-V4-Shadow-Core.mqh': await readFile(join(root, 'ea', 'Apex-V4-Shadow-Core.mqh')),
    };
    for (const name of await readdir(join(work, 'lease'))) out['lease/' + name] = await readFile(join(work, 'lease', name));
    const shadowHashes = Object.fromEntries(Object.entries(out).map(([name, bytes]) => [name, hash(bytes)]));
    const define = (key, value) => `#define ${key} "${value}"`;
    const receiptMqh = [
      '// Generated by scripts/build-apex-v4-shadow.mjs. Do not edit.',
      define('SHADOW_RECEIPT_XAUCLOUD_COMMIT', manifest.baseline.xauCloudCommit),
      define('SHADOW_RECEIPT_PROD_MQ5', verified['Apex-V4.mq5']),
      define('SHADOW_RECEIPT_PROD_ENGINE', verified['Apex-V4-Engine.mqh']),
      define('SHADOW_RECEIPT_PROD_EVIDENCE', verified['Apex-V4-Evidence.mqh']),
      define('SHADOW_RECEIPT_SHADOW_MQ5', shadowHashes['Apex-V4-Shadow.mq5']),
      define('SHADOW_RECEIPT_SHADOW_ENGINE', shadowHashes['Apex-V4-Shadow-Engine.mqh']),
      define('SHADOW_RECEIPT_SHADOW_MQH', shadowHashes['Apex-V4-Shadow.mqh']),
      define('SHADOW_RECEIPT_SHADOW_CORE', shadowHashes['Apex-V4-Shadow-Core.mqh']),
      '',
    ].join('\n');
    out['Apex-V4-Shadow-Receipt.mqh'] = Buffer.from(receiptMqh, 'utf8');
    await Promise.all(Object.entries(out).map(([name, bytes]) => writeFile(join(destination, name), bytes)));
    const receipt = {
      product: 'Apex V4 Shadow', mode: 'Strategy Tester only; sends no orders', productionVersion: manifest.eaVersion,
      xauCloudCommit: manifest.baseline.xauCloudCommit, outlookReplay,
      verifiedProductionSources: verified,
      shadowSources: { ...shadowHashes, 'Apex-V4-Shadow-Receipt.mqh': hash(out['Apex-V4-Shadow-Receipt.mqh']) },
      hooksApplied: hooked.hooks,
    };
    await writeFile(join(destination, 'Apex-V4-Shadow.source.json'), JSON.stringify(receipt, null, 2) + '\n');
    return receipt;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const outlookReplay = args.includes('--outlook-replay');
  const [source, output] = args.filter(a => a !== '--outlook-replay');
  if (!source || !output || resolve(source) === resolve(output)) {
    throw new Error('Usage: node scripts/build-apex-v4-shadow.mjs <pinned XauCloud ea_code> <output directory> [--outlook-replay]');
  }
  const receipt = await generateApexV4Shadow(resolve(source), resolve(output), { outlookReplay });
  console.log(`Apex V4 Shadow sources written to ${resolve(output)} (${receipt.hooksApplied.length} hooks)`);
}
