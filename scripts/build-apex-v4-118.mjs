// Apex V4.118 = Apex V4.116 plus the XauCloud 6.30.1 entry gates on native pullbacks:
//  1. No new pullback basket while H1 is flat: |EMA20 - EMA50| < 0.25 x ATR(14),
//     on closed H1 bars.
//  2. Monday (UTC): no new pullback basket unless the last 24 H1 closes trended
//     (efficiency |close[1]-close[25]| / sum of the 24 moves >= 0.38).
//  3. The XauCloud 6.30 Apex BUY gate: no BUY pullback while the H1 classroom
//     trend is flat or M10 confidence is 55.07-62.83.
// There is no clock block: the 6.30 Lagos-hour block was never in Apex and stays out.
// Outlook baskets, sizing, stops and exits are unchanged. Every edit is an exact
// anchored substitution on the 4.116 output, so a baseline change fails the build.
// Evidence: Jan-Mar + Sep-Oct 2026 trade study (XauCloud 6.30.1 PR).
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eaVersion as baseVersion, generateApexV4116 } from './build-apex-v4-116.mjs';

export const eaVersion = '4.118';
export const marketConditionPolicy = Object.freeze({
  h1Bars: 300,                    // closed H1 bars read; EMA seed is the oldest
  h1FlatAtr: 0.25,                // flat when |EMA20 - EMA50| < this x ATR(14)
  mondayMinTrendEfficiency: 0.38, // Monday UTC needs at least this 24h efficiency
  buyWeakConfidenceLow: 55.07,    // XauCloud 6.30 BUY gate, inclusive
  buyWeakConfidenceHigh: 62.83,   // exclusive
});

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function replaceOnce(source, before, after) {
  const parts = source.split(before);
  if (parts.length !== 2) throw new Error(`Apex ${baseVersion} anchor changed: ` + before.slice(0, 120));
  return parts[0] + after + parts[1];
}

const m = marketConditionPolicy;

const gates = String.raw`// ---- 4.118 entry gates (same rules as XauCloud 6.30.1) ----------------------
// Read closed H1 bars only, recomputed once per closed H1 bar.
struct ApexH1Condition
{
   datetime bar;
   bool     valid;
   double   ema20,ema50,atr14,efficiency24;
};
ApexH1Condition apexH1Condition; // global: zero-initialized, valid=false
bool ApexRefreshH1Condition()
{
   const datetime closed=iTime(_Symbol,PERIOD_H1,1);
   if(closed<=0)return false;
   if(closed==apexH1Condition.bar&&apexH1Condition.valid)return true;
   MqlRates r[];
   ArraySetAsSeries(r,false); // oldest first
   const int n=CopyRates(_Symbol,PERIOD_H1,1,${m.h1Bars},r);
   if(n<60)return false; // retried on the next call until history is there
   const double a20=2.0/21.0,a50=2.0/51.0;
   double e20=r[0].close,e50=r[0].close;
   for(int i=1;i<n;i++){e20+=a20*(r[i].close-e20);e50+=a50*(r[i].close-e50);}
   double tr=0.0;
   for(int i=n-14;i<n;i++)
      tr+=MathMax(r[i].high-r[i].low,MathMax(MathAbs(r[i].high-r[i-1].close),MathAbs(r[i].low-r[i-1].close)));
   const double atr=tr/14.0;
   if(atr<=0.0)return false;
   double path=0.0;
   for(int i=n-24;i<n;i++)path+=MathAbs(r[i].close-r[i-1].close);
   apexH1Condition.bar=closed;
   apexH1Condition.ema20=e20;
   apexH1Condition.ema50=e50;
   apexH1Condition.atr14=atr;
   apexH1Condition.efficiency24=path>0.0?MathAbs(r[n-1].close-r[n-25].close)/path:0.0;
   apexH1Condition.valid=true;
   return true;
}
// "" = allowed.
string ApexMarketConditionBlock()
{
   if(!ApexRefreshH1Condition())return "OWNER_H1_CONDITION_UNAVAILABLE";
   if(MathAbs(apexH1Condition.ema20-apexH1Condition.ema50)<${m.h1FlatAtr}*apexH1Condition.atr14)
      return "OWNER_H1_FLAT_NO_TREND";
   return "";
}
// "" = allowed. Monday is the UTC day.
string ApexMondayBlock(const datetime utc)
{
   if(utc<=0)return "OWNER_PATTERN_FACTS_INVALID";
   MqlDateTime t;
   TimeToStruct(utc,t);
   if(t.day_of_week!=1)return "";
   if(!ApexRefreshH1Condition())return "OWNER_H1_CONDITION_UNAVAILABLE";
   if(apexH1Condition.efficiency24<${m.mondayMinTrendEfficiency})return "OWNER_APEX_MONDAY_CHOPPY_24H";
   return "";
}
bool ApexBuyWeak(const int direction,const int h1Trend,const double m10Confidence)
{
   return direction>0&&(h1Trend==0||(m10Confidence>=${m.buyWeakConfidenceLow}&&m10Confidence<${m.buyWeakConfidenceHigh}));
}
// ---------------------------------------------------------------------------
`;

const checks =
  ' // 4.118 entry gates. A flat H1 or a choppy Monday only waits: the episode is\n' +
  ' // kept, as in XauCloud 6.30.1. A weak BUY is used up, as in XauCloud 6.30.\n' +
  ' string market=ApexMarketConditionBlock();\n' +
  ' if(market=="")market=ApexMondayBlock(ApexEntryUtcNow());\n' +
  ' if(market!="")\n' +
  ' {\n' +
  '   apexEntryDiagnostic="Waiting ("+market+") | "+apexEntryDiagnostic;\n' +
  '   ApexPullbackDiagnostic(market,chosen.episode);\n' +
  '   return;\n' +
  ' }\n' +
  ' if(ApexBuyWeak(chosen.side,h1.trend,g_m10Decision.confidence))\n' +
  ' {\n' +
  '   Print("APEX_PULLBACK_FILTERED OWNER_APEX_BUY_WEAK H1=",h1.trend," m10Confidence=",DoubleToString(g_m10Decision.confidence,2)," episode=",chosen.episode);\n' +
  '   apexBasketLastSignal=chosen.episode;\n' +
  '   if(!ApexBasketSave())Print("APEX_NATIVE_STATE_SAVE_FAILED");\n' +
  '   apexEntryDiagnostic="Not traded (OWNER_APEX_BUY_WEAK) | "+apexEntryDiagnostic;\n' +
  '   ApexPullbackDiagnostic("OWNER_APEX_BUY_WEAK",chosen.episode);\n' +
  '   return;\n' +
  ' }\n';

export function applyApexV4118(files) {
  let source = files['Apex-V4.mq5'].toString('utf8');
  let engine = files['Apex-V4-Engine.mqh'].toString('utf8');

  source = replaceOnce(source, `#property version   "${baseVersion}"`, `#property version   "${eaVersion}"`);
  engine = replaceOnce(engine, `Print("Apex V${baseVersion} | "`, `Print("Apex V${eaVersion} | "`);
  engine = replaceOnce(engine, String.raw`\"eaVersion\":\"` + baseVersion + String.raw`\"}",`,
    String.raw`\"eaVersion\":\"` + eaVersion + String.raw`\"}",`);

  engine = replaceOnce(engine, 'void ApexBasketConsiderNative()\n{\n', gates + 'void ApexBasketConsiderNative()\n{\n');
  engine = replaceOnce(engine,
    ' {ApexPullbackDiagnostic("EXISTING_EXPOSURE",chosen.episode);return;}\n if(InpApexStrongPullbacksOnly)\n',
    ' {ApexPullbackDiagnostic("EXISTING_EXPOSURE",chosen.episode);return;}\n' + checks + ' if(InpApexStrongPullbacksOnly)\n');

  return { ...files, 'Apex-V4.mq5': Buffer.from(source, 'utf8'), 'Apex-V4-Engine.mqh': Buffer.from(engine, 'utf8') };
}

async function readTree(dir, prefix = '') {
  const out = {};
  for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(out, await readTree(dir, name));
    else out[name] = await readFile(join(dir, name));
  }
  return out;
}

export async function generateApexV4118(upstream, destination) {
  const work = await mkdtemp(join(tmpdir(), 'apex-v4118-'));
  try {
    const base = await generateApexV4116(upstream, work);
    const files = await readTree(work);
    delete files['Apex-V4.source.json'];
    for (const [name, digest] of Object.entries(base.productionSources)) {
      if (!files[name] || hash(files[name]) !== digest) throw new Error(`${baseVersion} output mismatch: ` + name);
    }
    const adapted = applyApexV4118(files);
    await mkdir(join(destination, 'lease'), { recursive: true });
    await Promise.all(Object.entries(adapted).map(([name, bytes]) => writeFile(join(destination, name), bytes)));
    const receipt = {
      product: 'Apex V4', eaVersion, filename: 'Apex-V4.ex5',
      base: { eaVersion: base.eaVersion, productionSources: base.productionSources },
      changes: { ...base.changes, marketConditionPolicy },
      productionSources: Object.fromEntries(Object.entries(adapted).map(([name, bytes]) => [name, hash(bytes)])),
    };
    await writeFile(join(destination, 'Apex-V4.source.json'), JSON.stringify(receipt, null, 2) + '\n');
    return receipt;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [source, output] = process.argv.slice(2);
  if (!source || !output || resolve(source) === resolve(output)) {
    throw new Error('Usage: node scripts/build-apex-v4-118.mjs <pinned XauCloud ea_code> <output directory>');
  }
  const receipt = await generateApexV4118(resolve(source), resolve(output));
  console.log(JSON.stringify(receipt.productionSources, null, 2));
}
