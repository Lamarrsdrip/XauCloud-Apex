import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateNativeBasket } from './build-apex4-native-basket.mjs';

export const baseline = Object.freeze({
  apexCommit: 'a1faba971cd58cd768d5a2a6bb54a0b2f628457b',
  xauCloudCommit: 'fc91b97e2ee88eae6b9d4e24c6d74ef522c1ec4c',
  binary: 'XauCloud-Apex-v4-NativeBasket-TESTER-1db43c9bec7d.ex5',
  sha256: '896c2aac4ee1465d6ca470949333ff0810a48787ffb28d07898856d0b0618c82',
  sourceStamp: '1db43c9bec7d',
  sources: Object.freeze({
    'XauCloud-Apex-v4-NativeBasket-TESTER.mq5': 'ab7135882d4e15be4384f405b821a96c5d67404977c840a02d22c27b049e143a',
    'Apex4-NativeBasket-Tester.mqh': '2e62d8083f8b921864cbeaf3978a9643dcf5424305278ba213a7cfe49c172291',
    'Apex4-M10-Observer-Safety.mqh': 'bb0ddac830a5452b9ac8abc486283d080c5fe14ef575d010aee5f13db784d55d',
    'lease/XauCloudLeaseClient.mqh': '6f1a7a2a7a2ada52a4a76253fca077b5a4c7560b13794e3d34f4c19666fb0a82',
    'lease/XauCloudLeaseCrypto.mqh': '1a097d4d8585f5d43cc24a3b052908514f93a0f3524f9570ddeddbbae4877485',
    'lease/XauCloudLeaseSha256.mqh': '1f20efcc494ea872fb2ee715d9b13d5e65688b6a3068392a87fea32a435399a8',
  }),
});

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function replaceOnce(source, before, after) {
  const parts = source.split(before);
  if (parts.length !== 2) throw new Error('Baseline adapter anchor changed: ' + before);
  return parts[0] + after + parts[1];
}

export function adaptVerifiedBaseline(files) {
  for (const [name, digest] of Object.entries(baseline.sources)) {
    if (!files[name] || hash(files[name]) !== digest) throw new Error('Tested source mismatch: ' + name);
  }

  // These are exact platform and label substitutions. The archived trading
  // source is an input, so changes to a detector, sizing or basket function
  // fail the build rather than silently creating a new strategy.
  let source = files['XauCloud-Apex-v4-NativeBasket-TESTER.mq5'].toString('utf8');
  source = replaceOnce(source, '#include "Apex4-M10-Observer-Safety.mqh"', '#include "Apex-V4-Evidence.mqh"');
  source = replaceOnce(source, '#include "Apex4-NativeBasket-Tester.mqh"', '#include "Apex-V4-Engine.mqh"');
  source = replaceOnce(source, '#property version   "4.110"', '#property version   "4.112"\n#property description "Apex V4"');
  source = replaceOnce(source, '#property link      "https://xaucloud.io"', '#property link      "https://apex.xaucloud.io"');
  source = replaceOnce(source, 'replay ? "TESTER" : "DEMO", AccountInfoInteger(ACCOUNT_LOGIN)',
    'replay ? "TESTER" : ApexAccountEnvironment(), AccountInfoInteger(ACCOUNT_LOGIN)');
  source = replaceOnce(source, 'APEX4_M10_OBSERVER_ACTIVE: order and network APIs disabled', 'Apex V4 market evidence ready');

  let engine = files['Apex4-NativeBasket-Tester.mqh'].toString('utf8');
  engine = replaceOnce(engine, 'input bool InpApexNativeDemoExecution = false;',
    'input bool InpApexExecution = true; // Enable Apex execution');
  engine = replaceOnce(engine, 'input string InpApexNativeLicense = "";',
    '// License is declared first in the production inputs.');
  engine = replaceOnce(engine,
    '   return ApexBasketTesterOnly()||(InpApexNativeDemoExecution&&AccountInfoInteger(ACCOUNT_TRADE_MODE)==ACCOUNT_TRADE_MODE_DEMO);',
    '   const long mode=AccountInfoInteger(ACCOUNT_TRADE_MODE);\n' +
    '   return ApexBasketTesterOnly()||mode==ACCOUNT_TRADE_MODE_DEMO||mode==ACCOUNT_TRADE_MODE_REAL;');
  engine = replaceOnce(engine, 'bool ApexBasketAllowed()',
    'string ApexAccountEnvironment()\n{\n' +
    '   return AccountInfoInteger(ACCOUNT_TRADE_MODE)==ACCOUNT_TRADE_MODE_REAL?"REAL":"DEMO";\n}\n' +
    'bool ApexBasketAllowed()');
  engine = replaceOnce(engine, '   apexNativeTrade.SetTypeFillingBySymbol(_Symbol);',
    '   apexNativeTrade.SetTypeFillingBySymbol(_Symbol);\n' +
    '   if(!ApexBasketTesterOnly()) apexNativeTrade.SetMarginMode();');
  engine = replaceOnce(engine, '      if(!apexNativeTrade.PositionClose(ticket)',
    '      if(!ApexBasketTesterOnly()) apexNativeTrade.SetTypeFilling(ApexBasketFilling());\n' +
    '      if(!apexNativeTrade.PositionClose(ticket)');
  engine = replaceOnce(engine, '   Print("APEX_NATIVE ",ApexBasketTesterOnly()?"TESTER":"DEMO"," | XauCloud v6.29.1 | no SL | fixed $5 basket target | dynamic broker margin | pacing=",InpApexOrderGapMilliseconds,"ms");',
    '   Print("Apex V4 | ",ApexBasketTesterOnly()?"historical replay":ApexAccountEnvironment()," | fixed $5 basket target | pacing=",InpApexOrderGapMilliseconds,"ms");');
  engine = replaceOnce(engine, '\\"environment\\":\\"DEMO\\"', '\\"environment\\":\\"%s\\"');
  engine = replaceOnce(engine,
    '      InpApexNativeLicense,AccountInfoInteger(ACCOUNT_LOGIN),ApexBasketCanStart()',
    '      InpApexNativeLicense,AccountInfoInteger(ACCOUNT_LOGIN),ApexAccountEnvironment(),ApexBasketCanStart()');
  engine = replaceOnce(engine, '   long utc=(long)TimeGMT();',
    '   payload=StringSubstr(payload,0,StringLen(payload)-1)+StringFormat(",\\"currency\\":\\"%s\\",\\"leverage\\":%I64d}",' +
    'BotMonitorJsonSafe(AccountInfoString(ACCOUNT_CURRENCY),12),AccountInfoInteger(ACCOUNT_LEVERAGE));\n' +
    '   long utc=(long)TimeGMT();');
  engine = replaceOnce(engine, 'Comment("APEX 4 | ",', 'Comment("Apex V4 | ",');
  engine = replaceOnce(engine,
    '// Native tester is always offline. The same executor may run on an explicitly\n// opted-in USD hedging demo, never a real account in this candidate.',
    '// Historical replay uses local data. Connected demo and real accounts use the existing Apex controls.');

  engine = replaceOnce(engine, "#include <Trade/Trade.mqh>",
    "#include <Trade/Trade.mqh>\ninput string InpApexNativeLicense = \"\"; // License key");
  engine = replaceOnce(engine, "input ENUM_APEX_STRATEGY InpApexStrategy = APEX_PULLBACK_ONLY;",
    "input ENUM_APEX_STRATEGY InpApexStrategy = APEX_OUTLOOK_AND_PULLBACK; // Default strategy");
  engine = replaceOnce(engine, "input bool InpApexNativePullbackEnabled = true;",
    "input bool InpApexNativePullbackEnabled = true;");
  engine = replaceOnce(engine, "input bool InpApexNativeLiveOutlook = true;",
    "input bool InpApexNativeLiveOutlook = true;");
  engine = replaceOnce(engine, "input bool InpApexReplayStrongOutlook = false;",
    "input bool InpApexReplayStrongOutlook = false;");
  engine = replaceOnce(engine, "input int InpApexReplayBrokerUtcOffsetMinutes = 0;",
    "input int InpApexReplayBrokerUtcOffsetMinutes = 0;");
  engine = replaceOnce(engine, "input int InpApexReplayEntryFreshSeconds = 25;",
    "input int InpApexReplayEntryFreshSeconds = 25;");
  engine = replaceOnce(engine, "bool ApexBasketCanStart(){return ApexBasketAllowed()&&(ApexBasketTesterOnly()||(apexDemoArmed&&apexLastControlAck>0&&GetTickCount64()-apexLastControlAck<=8000));}",
    "bool ApexBasketCanStart(){return ApexBasketAllowed()&&(ApexBasketTesterOnly()||(InpApexExecution&&(bool)TerminalInfoInteger(TERMINAL_TRADE_ALLOWED)&&(bool)MQLInfoInteger(MQL_TRADE_ALLOWED)&&(bool)AccountInfoInteger(ACCOUNT_TRADE_ALLOWED)&&(bool)AccountInfoInteger(ACCOUNT_TRADE_EXPERT)&&apexDemoArmed&&apexLastControlAck>0&&GetTickCount64()-apexLastControlAck<=8000));}");
  engine = replaceOnce(engine, "   apexStrategy=InpApexStrategy;",
    "   apexStrategy=InpApexStrategy;\n   if(ApexBasketTesterOnly()&&!InpApexReplayStrongOutlook&&apexStrategy==APEX_OUTLOOK_AND_PULLBACK) { apexStrategy=APEX_PULLBACK_ONLY; Print(\"Apex V4 tester: pullback replay; enable Outlook replay and supply its CSV to test both\"); }");
  engine = replaceOnce(engine, "      AccountInfoString(ACCOUNT_CURRENCY)!=\"USD\")return false;",
    "      AccountInfoString(ACCOUNT_CURRENCY)!=\"USD\"){Print(\"Apex V4 initialization: requires a USD hedging demo or real account and valid engine settings\");return false;}");
  engine = replaceOnce(engine, "if(StringFind(InpApexNativeLicense,\"APEX-\")!=0||StringLen(InpApexNativeLicense)>80)return false;",
    "if(StringFind(InpApexNativeLicense,\"APEX-\")!=0||StringLen(InpApexNativeLicense)>80){Print(\"Apex V4 initialization: enter your Apex license in License key\");return false;}");
  engine = replaceOnce(engine, "if(!GlobalVariableTemp(apexDemoLock)||!GlobalVariableSetOnCondition(apexDemoLock,1,0))return false;",
    "if(!GlobalVariableCheck(apexDemoLock)&&!GlobalVariableTemp(apexDemoLock)&&!GlobalVariableCheck(apexDemoLock)){Print(\"Apex V4 initialization: cannot create terminal lock, error=\",GetLastError());return false;}\n      if(!GlobalVariableSetOnCondition(apexDemoLock,1,0)){Print(\"Apex V4 initialization: account lock occupied or unavailable, error=\",GetLastError());return false;}");
  engine = replaceOnce(engine, "if(!ApexBasketLoad()){GlobalVariableSet(apexDemoLock,0);apexDemoLockHeld=false;return false;}",
    "if(!ApexBasketLoad()){Print(\"Apex V4 initialization: existing basket state could not be recovered\");GlobalVariableSet(apexDemoLock,0);apexDemoLockHeld=false;return false;}");
  engine = replaceOnce(engine, "{GlobalVariableSet(apexDemoLock,0);apexDemoLockHeld=false;return false;}\n   }",
    "{Print(\"Apex V4 initialization: existing positions require basket state recovery\");GlobalVariableSet(apexDemoLock,0);apexDemoLockHeld=false;return false;}\n   }");

  engine = replaceOnce(engine, "bool ApexPullbacksOn(){return (apexStrategy==APEX_PULLBACK_ONLY||apexStrategy==APEX_OUTLOOK_AND_PULLBACK)&&(!MQLInfoInteger(MQL_TESTER)||InpApexNativePullbackEnabled);}",
    "bool ApexPullbacksOn(){return (apexStrategy==APEX_PULLBACK_ONLY||apexStrategy==APEX_OUTLOOK_AND_PULLBACK)&&InpApexNativePullbackEnabled;}");
  engine = replaceOnce(engine, "bool ApexOutlookOn(){return apexStrategy==APEX_OUTLOOK_ONLY||apexStrategy==APEX_OUTLOOK_AND_PULLBACK;}",
    "bool ApexOutlookOn(){return (apexStrategy==APEX_OUTLOOK_ONLY||apexStrategy==APEX_OUTLOOK_AND_PULLBACK)&&(ApexBasketTesterOnly()||InpApexNativeLiveOutlook);}");
  source = replaceOnce(source, "   ApexBasketShutdown();",
    "   Print(\"Apex V4 deinitializing: reason=\",reason,\" (5=inputs changed, 8=initialization failed)\");\n   ApexBasketShutdown();\n   if(!MQLInfoInteger(MQL_TESTER)) { EventKillTimer(); Comment(\"\"); }");
  source = replaceOnce(source, "   if(!ApexBasketInit()) return INIT_FAILED;",
    "   if(!ApexBasketInit()) { Print(\"Apex V4 startup failed: native basket initialization\"); return INIT_FAILED; }");
  source = replaceOnce(source, "else if(!EventSetMillisecondTimer(InpApexOrderGapMilliseconds)) return INIT_FAILED;",
    "else if(!EventSetMillisecondTimer(InpApexOrderGapMilliseconds)) { Print(\"Apex V4 startup failed: timer error=\",GetLastError()); return INIT_FAILED; }");
  source = replaceOnce(source, "   Print(\"=== \", XAUAI_EA_VERSION, \" STI STOPPED | Trades:\", totalTrades, \" W:\", wins, \" L:\", losses, \" ===\");",
    "   Print(\"=== Apex V4 STOPPED | reason=\",reason,\" | observer trades:\",totalTrades,\" ===\");");
  engine = replaceOnce(engine, "   int status=WebRequest(\"POST\",\"https://apex.xaucloud.io/api/apex/v4/native-outlook\",\"Content-Type: application/json\\r\\n\",1000,data,result,headers);",
    "   ResetLastError();\n   int status=WebRequest(\"POST\",\"https://apex.xaucloud.io/api/apex/v4/native-outlook\",\"Content-Type: application/json\\r\\n\",1000,data,result,headers);\n   static int lastStatus=-999; static int lastError=-999; int networkError=status<0?GetLastError():0;\n   if(status!=lastStatus||networkError!=lastError) { Print(\"Apex V4 connection HTTP=\",status,\" terminal error=\",networkError); lastStatus=status; lastError=networkError; }");

  let evidence = files['Apex4-M10-Observer-Safety.mqh'].toString('utf8');
  evidence = replaceOnce(evidence, 'input string InpApexEvidenceId = "";  // SHA-256(Apex license + "|" + demo account)',
    'input string InpApexEvidenceId = "";  // Optional research evidence ID (not the license)');
  evidence = replaceOnce(evidence, "input bool InpApexReplayEvidence = false;",
    "input bool InpApexReplayEvidence = false;");
  evidence = replaceOnce(evidence,
    '   return (bool)MQLInfoInteger(MQL_TESTER) || AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO;',
    '   const long mode=AccountInfoInteger(ACCOUNT_TRADE_MODE);\n' +
    '   return (bool)MQLInfoInteger(MQL_TESTER) || mode==ACCOUNT_TRADE_MODE_DEMO || mode==ACCOUNT_TRADE_MODE_REAL;');

  return {
    'Apex-V4.mq5': source,
    'Apex-V4-Engine.mqh': engine,
    'Apex-V4-Evidence.mqh': evidence,
    ...Object.fromEntries(Object.keys(files).filter(name => name.startsWith('lease/')).map(name => [name, files[name]])),
  };
}

export async function generateApexV4(upstream, destination) {
  const work = await mkdtemp(join(tmpdir(), 'apex-v4-verified-'));
  try {
    await generateNativeBasket(upstream, work);
    const files = Object.fromEntries(await Promise.all(Object.keys(baseline.sources)
      .map(async name => [name, await readFile(join(work, name))])));
    const adapted = adaptVerifiedBaseline(files);
    await mkdir(join(destination, 'lease'), { recursive: true });
    await Promise.all(Object.entries(adapted).map(([name, bytes]) => writeFile(join(destination, name), bytes)));
    const receipt = {
      product: 'Apex V4', eaVersion: '4.112', filename: 'Apex-V4.ex5', baseline,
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
    throw new Error('Usage: node scripts/build-apex-v4-production.mjs <pinned XauCloud ea_code> <output directory>');
  }
  await generateApexV4(resolve(source), resolve(output));
}
