// Builds and runs the shadow simulator core scenarios (shadow_core_test.cpp).
// The core file and ApexBasketClip are included verbatim, not re-implemented.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readSource, extract } from './extract.mjs';
import { findCxx, findSdk } from './build_and_run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');

export function runShadowCore() {
  const cxx = findCxx();
  if (!cxx) return { skipped: 'no C++ compiler found' };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-shadow-core-'));
  try {
    const clip = extract(readSource(path.join(repo, 'ea', 'Apex4-NativeBasket-Tester.mqh')), 'ApexBasketClip');
    const core = readSource(path.join(repo, 'ea', 'Apex-V4-Shadow-Core.mqh'));
    fs.writeFileSync(path.join(work, 'shadow_extracted.h'), clip + '\n\n' + core + '\n');
    fs.copyFileSync(path.join(here, 'shadow_core_test.cpp'), path.join(work, 'main.cpp'));
    const args = ['-std=c++17', '-O1', '-o', path.join(work, 'shadow_core'), path.join(work, 'main.cpp')];
    const sdk = findSdk();
    if (sdk && process.platform === 'darwin') args.unshift('-isysroot', sdk);
    execFileSync(cxx, args, { cwd: work, stdio: 'pipe' });
    let output;
    try { output = execFileSync(path.join(work, 'shadow_core'), { encoding: 'utf8' }); }
    catch (error) { output = String(error.stdout || '') + String(error.stderr || ''); }
    return { output };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
