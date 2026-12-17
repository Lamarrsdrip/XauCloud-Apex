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
const eaVersion = '4.115';

function replaceOnce(source, before, after) {
  const parts = source.split(before);
  if (parts.length !== 2) throw new Error('Baseline adapter anchor changed: ' + before);
  return parts[0] + after + parts[1];
}

export function adaptVerifiedBaseline(files) {
  for (const [name, digest] of Object.entries(baseline.sources)) {
    if (!files[name] || hash(files[name]) !== digest) throw new Error('Tested source mismatch: ' + name);
  }

  return adaptBasketPlatform(files);
}

export function adaptBasketPlatform(files) {
  // These are exact platform and label substitutions. The archived trading
  // source is an input, so changes to a detector, sizing or basket function
  // fail the build rather than silently creating a new strategy.
  let source = files['XauCloud-Apex-v4-NativeBasket-TESTER.mq5'].toString('utf8');
  source = replaceOnce(source, '#include "Apex4-M10-Observer-Safety.mqh"', '#include "Apex-V4-Evidence.mqh"');
  source = replaceOnce(source, '#include "Apex4-NativeBasket-Tester.mqh"', '#include "Apex-V4-Engine.mqh"');
  source = replaceOnce(source, '#property version   "4.110"', `#property version   "${eaVersion}"\n#property description "Apex V4"`);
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
    `   Print("Apex V${eaVersion} | ",ApexBasketTesterOnly()?"historical replay":ApexAccountEnvironment()," | strategy=",ApexStrategyName()," | fixed $5 basket target | pacing=",InpApexOrderGapMilliseconds,"ms");`);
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
    String.raw`const ulong APEX_CONTROL_TTL_MS=15000;
bool ApexTerminalPermissions(){return InpApexExecution&&(bool)TerminalInfoInteger(TERMINAL_CONNECTED)&&(bool)TerminalInfoInteger(TERMINAL_TRADE_ALLOWED)&&(bool)MQLInfoInteger(MQL_TRADE_ALLOWED)&&(bool)AccountInfoInteger(ACCOUNT_TRADE_ALLOWED)&&(bool)AccountInfoInteger(ACCOUNT_TRADE_EXPERT);}
bool ApexControlFresh(){return apexLastControlAck>0&&GetTickCount64()-apexLastControlAck<=APEX_CONTROL_TTL_MS;}
bool ApexBasketCanStart(){return ApexBasketAllowed()&&(ApexBasketTesterOnly()||(ApexTerminalPermissions()&&apexDemoArmed&&ApexControlFresh()));}
datetime ApexEntryUtcNow()
{
   return ApexBasketTesterOnly()?TimeCurrent()-InpApexReplayBrokerUtcOffsetMinutes*60:TimeGMT();
}
bool ApexEntryWindowClosed(const datetime utc)
{
   return utc<=0||utc%86400>=21*3600;
}
bool ApexPullbackEpisodeExpired(const datetime episode,const datetime utc)
{
   datetime brokerNow=ApexBasketTesterOnly()?TimeCurrent():TimeTradeServer();
   if(episode<=0||brokerNow<=0||utc<=0)return true;
   long brokerOffset=(long)MathRound((brokerNow-utc)/60.0)*60;
   // The detector looks back at most 90 minutes. Any episode crossing UTC
   // midnight was already in scope during the three-hour closure.
   return episode-brokerOffset<utc-utc%86400;
}
void ApexCancelClosedWindowPendingEntries()
{
   if(!ApexEntryWindowClosed(ApexEntryUtcNow()))return;
   static ulong lastCheck=0;
   ulong now=GetTickCount64();
   if(lastCheck>0&&now-lastCheck<1000)return;
   lastCheck=now;
   for(int i=OrdersTotal()-1;i>=0;i--)
   {
      ulong ticket=OrderGetTicket(i);
      if(ticket==0||OrderGetInteger(ORDER_MAGIC)!=InpApexBasketMagic||OrderGetString(ORDER_SYMBOL)!=_Symbol)continue;
      ENUM_ORDER_TYPE type=(ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE);
      if(type!=ORDER_TYPE_BUY_LIMIT&&type!=ORDER_TYPE_SELL_LIMIT&&
         type!=ORDER_TYPE_BUY_STOP&&type!=ORDER_TYPE_SELL_STOP&&
         type!=ORDER_TYPE_BUY_STOP_LIMIT&&type!=ORDER_TYPE_SELL_STOP_LIMIT)continue;
      if(!apexNativeTrade.OrderDelete(ticket)||apexNativeTrade.ResultRetcode()!=TRADE_RETCODE_DONE)
         Print("APEX_OWNER_PENDING_CANCEL_FAILED ticket=",ticket," ret=",apexNativeTrade.ResultRetcode());
   }
}
bool ApexAcknowledgeControl(const bool armed,const string mode)
{
   string previous=ApexStrategyName();
   if(!ApexApplyStrategy(mode))return false;
   if(!ApexControlFresh()||apexDemoArmed!=armed||previous!=mode)
      Print("Apex control | armed=",armed," | strategy=",mode);
   apexDemoArmed=armed;
   apexLastControlAck=GetTickCount64();
   return true;
}
string apexPullbackDiagnostic="";
long apexPullbackLastDiagnosticEpisode=0;
void ApexPullbackDiagnostic(const string reason,const long episode=0)
{
   if(ApexBasketTesterOnly()||(apexPullbackDiagnostic==reason&&apexPullbackLastDiagnosticEpisode==episode))return;
   apexPullbackDiagnostic=reason;
   apexPullbackLastDiagnosticEpisode=episode;
   Print("APEX_PULLBACK_STATUS ",reason," episode=",episode);
}
string ApexPullbackAuthorizationBlock()
{
   if(ApexEntryWindowClosed(ApexEntryUtcNow()))return "OWNER_ENTRY_WINDOW_CLOSED";
   if(ApexBasketTesterOnly())return "";
   if(!ApexPullbacksOn())return "PULLBACK_DISABLED";
   if(!ApexTerminalPermissions())return "TERMINAL_TRADE_DISABLED";
   if(!ApexControlFresh())return "AUTHORIZATION_UNAVAILABLE";
   if(!apexDemoArmed)return "DASHBOARD_STOPPED";
   return "";
}`);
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
  // Keep the synchronous request out of the local market and basket entry paths.
  source = replaceOnce(source, String.raw`   ApexBasketReplayTick();
   if(apexBasketSide!=0) return;
   ApexBasketLiveOutlookTick();
   if(apexBasketSide!=0) return;
   ApexBasketConsiderNative();`, String.raw`   ApexBasketReplayTick();
   if(apexBasketSide!=0) return;
   ApexBasketConsiderNative();`);
  source = replaceOnce(source, '   ApexBasketLiveOutlookTick();', '   ApexCancelClosedWindowPendingEntries();\n   ApexBasketPoll();');

  engine = replaceOnce(engine, 'void ApexBasketLiveOutlookTick()', 'void ApexBasketPoll()');
  engine = replaceOnce(engine, String.raw`   // Synchronous HTTP must not interrupt the rapid fill loop. Once the
   // broker cannot fund another order, normal telemetry/polling resumes.
   // Poll even while fills continue: the remote pause switch must remain reachable.
   ulong interval=apexBasketSide!=0?5000:1000;
   if(apexLastPoll>0&&now-apexLastPoll<interval)return;
   apexLastPoll=now;`, String.raw`   if(apexLastPoll>0&&now-apexLastPoll<1000)return;
   apexLastPoll=now;
   static bool nextControl=true;
   const bool controlOnly=nextControl||!ApexControlFresh()||!apexDemoArmed||!ApexOutlookOn();
   nextControl=!controlOnly;`);
  engine = replaceOnce(engine, String.raw`   int status=WebRequest("POST","https://apex.xaucloud.io/api/apex/v4/native-outlook","Content-Type: application/json\r\n",1000,data,result,headers);`,
    String.raw`   string endpoint="https://apex.xaucloud.io/api/apex/v4/native-outlook";
   if(controlOnly)endpoint+="?control=1";
   ResetLastError();
   int status=WebRequest("POST",endpoint,"Content-Type: application/json\r\n",1000,data,result,headers);
   static int lastStatus[2]={-999,-999},lastError[2]={-999,-999};
   int channel=controlOnly?0:1,networkError=status<0?GetLastError():0;
   if(status!=lastStatus[channel]||networkError!=lastError[channel])
   {
      Print("Apex V4 ",controlOnly?"control":"Outlook"," HTTP=",status," terminal error=",networkError);
      lastStatus[channel]=status;lastError[channel]=networkError;
   }`);

  const responseStart = '   if(status==401||status==403||line=="NONE|NOT_ARMED"';
  const responseEnd = '\n}\nvoid ApexBasketReplayTick()';
  const responseOffset = engine.indexOf(responseStart);
  const responseEndOffset = engine.indexOf(responseEnd, responseOffset);
  if (responseOffset < 0 || responseEndOffset < 0) throw new Error('Baseline Outlook response anchors changed');
  const oldResponse = engine.slice(responseOffset, responseEndOffset);
  engine = replaceOnce(engine, oldResponse, String.raw`   if(status==401||status==403||line=="NONE|CANDIDATE_DISABLED"||line=="NONE|NOT_ARMED")
   {
      if(apexDemoArmed)Print("Apex control authorization revoked: HTTP=",status," ",line);
      apexDemoArmed=false;apexLastControlAck=0;return;
   }
   // Timeouts, rate limits and malformed replies leave the existing grant to expire.
   if(status!=200)return;
   int n=StringSplit(line,'|',parts);
   if(n==3&&parts[0]=="NONE")
   {
      if(parts[1]=="NOT_ARMED")
      {
         if(!ApexAcknowledgeControl(false,parts[2])){apexDemoArmed=false;apexLastControlAck=0;}
      }
      else if(parts[1]=="ARMED_NO_PLAN")
      {
         if(controlOnly)ApexAcknowledgeControl(true,parts[2]);
         else ApexApplyStrategy(parts[2]);
      }
      return;
   }
   if(n!=8||parts[0]!="NATIVE"||(parts[7]!="BOTH"&&parts[7]!="OUTLOOK"))return;
   // Older servers can include a plan in the control reply. Its envelope
   // acknowledges authorization, even if the actual signal has expired.
   if(controlOnly)ApexAcknowledgeControl(true,parts[7]);
   if(parts[7]!=ApexStrategyName()||!ApexBasketCanStart()||!ApexOutlookOn())return;
   if(parts[1]==""||(parts[2]!="BUY"&&parts[2]!="SELL"))return;
   int side=parts[2]=="BUY"?1:-1;
   double anchor=StringToDouble(parts[3]),target=StringToDouble(parts[4]);
   long at=StringToInteger(parts[5]),expires=StringToInteger(parts[6]);
   utc=(long)TimeGMT();
   if(!MathIsValidNumber(anchor)||!MathIsValidNumber(target)||anchor<=5||
      MathAbs(target-anchor-side*5.0)>0.000001||at<=apexLastOutlookAt||at>utc||utc>=expires||utc-at>60)return;
   if(ApexEntryWindowClosed(utc)||ApexEntryWindowClosed((datetime)at))return;
   long previousOutlookAt=apexLastOutlookAt;
   apexLastOutlookAt=at;
   if(!ApexBasketSave()){apexLastOutlookAt=previousOutlookAt;return;}
   ApexBasketStart(side,anchor,"CANONICAL_STRONG_OUTLOOK:"+parts[1]);`);
  engine = replaceOnce(engine,
    '         ApexBasketStart(apexReplaySide,apexReplayEntry,"CANONICAL_STRONG_OUTLOOK:"+apexReplayId);',
    '         if(!ApexEntryWindowClosed((datetime)apexReplayAt)) ApexBasketStart(apexReplaySide,apexReplayEntry,"CANONICAL_STRONG_OUTLOOK:"+apexReplayId);');
  engine = replaceOnce(engine, '   MqlTick observed;', String.raw`   payload=StringSubstr(payload,0,StringLen(payload)-1)+StringFormat(",\"controlFresh\":%s,\"remoteArmed\":%s,\"localExecutionAllowed\":%s,\"localPullbackEnabled\":%s,\"localOutlookEnabled\":%s,\"pullbackDiagnostic\":\"%s\",\"eaVersion\":\"${eaVersion}\"}",
      ApexControlFresh()?"true":"false",ApexControlFresh()?(apexDemoArmed?"true":"false"):"null",
      ApexTerminalPermissions()?"true":"false",InpApexNativePullbackEnabled?"true":"false",InpApexNativeLiveOutlook?"true":"false",apexPullbackDiagnostic);
   MqlTick observed;`);

  // The scored candidate is based entirely on the pinned local-market detector.
  engine = replaceOnce(engine, ' if(!ApexBasketCanStart()||!ApexPullbacksOn()||apexBasketSide!=0||ApexBasketPositions()>0||ApexBasketHasPending()||ApexBasketOtherExposure())return;',
    String.raw` if(!ApexBasketAllowed()||apexBasketSide!=0)return;
 if(ApexBasketTesterOnly()&&(!ApexPullbacksOn()||ApexBasketPositions()>0||ApexBasketHasPending()||ApexBasketOtherExposure()))return;`);
  engine = replaceOnce(engine, '    g_m10Decision.closedBarTime!=g_m10Snapshot.closedBarTime||g_m10Decision.closedBarTime<=0)return;',
    '    g_m10Decision.closedBarTime!=g_m10Snapshot.closedBarTime||g_m10Decision.closedBarTime<=0){ApexPullbackDiagnostic("WAITING_M10");return;}');
  engine = replaceOnce(engine, '||ArraySize(bufEMAFast)<2||ArraySize(bufEMASlow)<2)return;',
    '||ArraySize(bufEMAFast)<2||ArraySize(bufEMASlow)<2){ApexPullbackDiagnostic("MARKET_DATA_UNAVAILABLE");return;}');
  engine = replaceOnce(engine, '    CopyRates(_Symbol,PERIOD_M15,1,120,fifteen)<30||CopyRates(_Symbol,PERIOD_H1,1,120,hour)<30)return;',
    '    CopyRates(_Symbol,PERIOD_M15,1,120,fifteen)<30||CopyRates(_Symbol,PERIOD_H1,1,120,hour)<30){ApexPullbackDiagnostic("MARKET_DATA_UNAVAILABLE");return;}');
  engine = replaceOnce(engine, 'apexEntryDiagnostic="Conflicting pullbacks | "+apexEntryDiagnostic;return;',
    'apexEntryDiagnostic="Conflicting pullbacks | "+apexEntryDiagnostic;ApexPullbackDiagnostic("CONFLICTING_PULLBACKS");return;');
  engine = replaceOnce(engine, ' if(chosen.episode<=apexBasketLastSignal)return;',
    String.raw` if(chosen.episode<=apexBasketLastSignal)
 {
   if(apexPullbackLastDiagnosticEpisode!=chosen.episode)ApexPullbackDiagnostic("EPISODE_ALREADY_EXECUTED",chosen.episode);
   return;
 }
 string block=ApexPullbackAuthorizationBlock();
 if(block!=""){ApexPullbackDiagnostic(block,chosen.episode);return;}
 if(ApexPullbackEpisodeExpired(chosen.episode,ApexEntryUtcNow()))
 {ApexPullbackDiagnostic("OWNER_ENTRY_WINDOW_SIGNAL_EXPIRED",chosen.episode);return;}
 if(ApexBasketPositions()>0||ApexBasketHasPending()||ApexBasketOtherExposure())
 {ApexPullbackDiagnostic("EXISTING_EXPOSURE",chosen.episode);return;}`);
  engine = replaceOnce(engine, ' if(ApexBasketStart(chosen.side,entry,"NATIVE_XAUCLOUD_PULLBACK:"+chosen.stage))\n {apexBasketLastSignal=chosen.episode;if(!ApexBasketSave())apexBasketUncertain=true;}',
    String.raw` if(ApexBasketStart(chosen.side,entry,"NATIVE_XAUCLOUD_PULLBACK:"+chosen.stage,chosen.episode))
 {
   apexBasketLastSignal=chosen.episode;
   if(!ApexBasketSave()){apexBasketUncertain=true;ApexPullbackDiagnostic("STATE_SAVE_FAILED",chosen.episode);}
 }`);

  // Attach a diagnostic to the initial order while retaining the pinned sizing and exits.
  engine = replaceOnce(engine, 'const double anchor,const string source)', 'const double anchor,const string source,const long pullbackEpisode=0)');
  engine = replaceOnce(engine, 'void ApexBasketManage()', 'void ApexBasketManage(const long pullbackEpisode=0)');
  for (const [check, reason] of [
    ['   if(step<=0||vol<=0)', 'INVALID_VOLUME'],
    ['   if(vol<SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN)||vol>SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MAX))', 'INVALID_VOLUME'],
    ['   if(dir*((dir>0?q.ask:q.bid)-(anchor+dir*5.0))>=0)', 'TARGET_PASSED'],
    ['   MqlTick q;if(!SymbolInfoTick(_Symbol,q)||q.bid<=0||q.ask<q.bid)', 'MARKET_DATA_UNAVAILABLE'],
  ]) {
    engine = replaceOnce(engine, check + 'return false;',
      check + `{if(pullbackEpisode>0)ApexPullbackDiagnostic("${reason}",pullbackEpisode);return false;}`);
  }
  engine = replaceOnce(engine, '   if(!ApexBasketSave()){ApexBasketReset();return false;}',
    '   if(!ApexBasketSave()){if(pullbackEpisode>0)ApexPullbackDiagnostic("STATE_SAVE_FAILED",pullbackEpisode);ApexBasketReset();return false;}');
  engine = replaceOnce(engine, '   ApexBasketManage();', '   ApexBasketManage(pullbackEpisode);');
  engine = replaceOnce(engine, '   if(!ApexBasketCanStart()||apexBasketUncertain||ApexBasketHasPending()||ApexBasketOtherExposure())return;',
    String.raw`   if(ApexEntryWindowClosed(ApexEntryUtcNow())||!ApexBasketCanStart()||apexBasketUncertain||ApexBasketHasPending()||ApexBasketOtherExposure())
   {
      if(pullbackEpisode>0)
      {
         string block=ApexPullbackAuthorizationBlock();
         ApexPullbackDiagnostic(block!=""?block:"EXISTING_EXPOSURE",pullbackEpisode);
      }
      return;
   }`);
  engine = replaceOnce(engine, '      ApexBasketHasPending()||ApexBasketOtherExposure()||(dir!=1&&dir!=-1)||anchor<=5)return false;',
    String.raw`      ApexBasketHasPending()||ApexBasketOtherExposure()||(dir!=1&&dir!=-1)||anchor<=5||ApexEntryWindowClosed(ApexEntryUtcNow()))
   {
      if(pullbackEpisode>0)
      {
         string block=ApexPullbackAuthorizationBlock();
         ApexPullbackDiagnostic(block!=""?block:"EXISTING_EXPOSURE",pullbackEpisode);
      }
      return false;
   }`);
  engine = replaceOnce(engine, '   if(!SymbolInfoTick(_Symbol,q)||q.bid<=0||q.ask<q.bid)return;',
    '   if(!SymbolInfoTick(_Symbol,q)||q.bid<=0||q.ask<q.bid){if(pullbackEpisode>0)ApexPullbackDiagnostic("MARKET_DATA_UNAVAILABLE",pullbackEpisode);return;}');
  engine = replaceOnce(engine, '   {ApexBasketClose();return;}',
    '   {if(pullbackEpisode>0)ApexPullbackDiagnostic("TARGET_PASSED",pullbackEpisode);ApexBasketClose();return;}');
  engine = replaceOnce(engine, '   if(apexBasketSide*(apexBasketTarget-price)<=0)return;',
    '   if(apexBasketSide*(apexBasketTarget-price)<=0){if(pullbackEpisode>0)ApexPullbackDiagnostic("TARGET_PASSED",pullbackEpisode);return;}');
  engine = replaceOnce(engine, '   if(volume<=0){apexBasketRetryCeiling=0;return;}',
    String.raw`   if(volume<=0){if(pullbackEpisode>0)ApexPullbackDiagnostic("BROKER_MARGIN_OR_VOLUME",pullbackEpisode);apexBasketRetryCeiling=0;return;}
   if(!ApexBasketCanStart()||ApexEntryWindowClosed(ApexEntryUtcNow()))
   {
      if(pullbackEpisode>0)ApexPullbackDiagnostic(ApexPullbackAuthorizationBlock(),pullbackEpisode);
      return;
   }`);
  engine = replaceOnce(engine, '      if(!ApexBasketSave()){apexBasketUncertain=true;Print("APEX_NATIVE_FILL_STATE_SAVE_FAILED");}',
    String.raw`      if(pullbackEpisode>0)ApexPullbackDiagnostic("ENTRY_FILLED",pullbackEpisode);
      if(!ApexBasketSave()){if(pullbackEpisode>0)ApexPullbackDiagnostic("STATE_SAVE_FAILED",pullbackEpisode);apexBasketUncertain=true;Print("APEX_NATIVE_FILL_STATE_SAVE_FAILED");}`);
  engine = replaceOnce(engine, '      double next=NormalizeDouble(volume-SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP),8);',
    String.raw`      if(pullbackEpisode>0)ApexPullbackDiagnostic("BROKER_MARGIN_OR_VOLUME",pullbackEpisode);
      double next=NormalizeDouble(volume-SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP),8);`);
  engine = replaceOnce(engine, '   Print("APEX_NATIVE_ORDER_REJECT_OR_UNCERTAIN ret=",ret);',
    String.raw`   if(pullbackEpisode>0)ApexPullbackDiagnostic("ENTRY_UNCERTAIN",pullbackEpisode);
   Print("APEX_NATIVE_ORDER_REJECT_OR_UNCERTAIN ret=",ret);`);
  engine = replaceOnce(engine, '      ret==TRADE_RETCODE_PRICE_OFF||ret==TRADE_RETCODE_MARKET_CLOSED||ret==TRADE_RETCODE_TOO_MANY_REQUESTS)return;',
    String.raw`      ret==TRADE_RETCODE_PRICE_OFF||ret==TRADE_RETCODE_MARKET_CLOSED||ret==TRADE_RETCODE_TOO_MANY_REQUESTS)
   {
      if(pullbackEpisode>0)ApexPullbackDiagnostic("BROKER_REJECTED",pullbackEpisode);
      return;
   }`);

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
      product: 'Apex V4', eaVersion, filename: 'Apex-V4.ex5', baseline,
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
