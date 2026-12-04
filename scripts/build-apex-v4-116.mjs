// Apex V4.116 = the verified 4.115 production build plus two owner changes:
//  1. Pullbacks trade only the STRONG groups from the Oct–Nov 2026 shadow study,
//     with its 3 extra blocks. Detection, scoring and Outlook are unchanged.
//  2. A basket stop loss chosen on the dashboard: 100 pips (default), 50 pips or none.
// Every edit is an exact anchored substitution on the 4.115 output, so a change
// to the verified baseline fails the build instead of silently drifting.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateApexV4 } from './build-apex-v4-production.mjs';

export const eaVersion = '4.116';
// Shadow study (Oct–Nov 2026, 340 pullback signals): STRONG = any of the three
// conditions; BLOCK = any of the three. 103 signals were STRONG and not blocked.
export const strongPullbackPolicy = Object.freeze({
  strongUtcHour: 8,              // 09:00–09:59 WAT
  confidenceLow: 55.07,          // M10 decision confidence, inclusive
  confidenceHigh: 62.83,         // exclusive
  range60Below: 11.69,           // high-low of the last 60 closed M1 bars, $
  asiaRangeEndUtcHour: 7,        // Asian range = 00:00–06:59 UTC; checked from 07:00 UTC
  blocks: Object.freeze(['SWEEP_RECOVERY stage', 'opposite M5 impulse', 'price inside the Asian range']),
});
export const stopLossModes = Object.freeze({ SL100: 10, SL50: 5, NONE: 0 });

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function replaceOnce(source, before, after) {
  const parts = source.split(before);
  if (parts.length !== 2) throw new Error('Apex 4.115 anchor changed: ' + before.slice(0, 120));
  return parts[0] + after + parts[1];
}

const p = strongPullbackPolicy;

const inputsAndFilter = String.raw`
// ---- 4.116 owner settings -------------------------------------------------
enum ENUM_APEX_STOP_LOSS
{
   APEX_SL_100_PIPS=0, // 100 pips ($10)
   APEX_SL_50_PIPS=1,  // 50 pips ($5)
   APEX_SL_NONE=2      // No stop loss
};
input ENUM_APEX_STOP_LOSS InpApexStopLoss = APEX_SL_100_PIPS; // Stop loss (the dashboard choice replaces this when connected)
input bool InpApexStrongPullbacksOnly = true; // Pullbacks: STRONG signals only, with the 3 blocks
ENUM_APEX_STOP_LOSS apexStopLossMode=APEX_SL_100_PIPS;
double ApexStopLossDistance(const ENUM_APEX_STOP_LOSS mode){return mode==APEX_SL_50_PIPS?5.0:mode==APEX_SL_NONE?0.0:10.0;}
string ApexStopLossName(const ENUM_APEX_STOP_LOSS mode){return mode==APEX_SL_50_PIPS?"SL50":mode==APEX_SL_NONE?"NONE":"SL100";}
bool ApexApplyStopLoss(const string wire)
{
   ENUM_APEX_STOP_LOSS before=apexStopLossMode;
   if(wire=="SL100")apexStopLossMode=APEX_SL_100_PIPS;
   else if(wire=="SL50")apexStopLossMode=APEX_SL_50_PIPS;
   else if(wire=="NONE")apexStopLossMode=APEX_SL_NONE;
   else return false;
   if(before!=apexStopLossMode)Print("Apex control | stop loss=",ApexStopLossName(apexStopLossMode)," (applies to new baskets)");
   return true;
}
// STRONG + 3 blocks, from the Oct–Nov 2026 shadow study. Evidence only reads
// closed bars and the current quote; it never changes how a pullback is found.
const double APEX_STRONG_CONF_LOW=${p.confidenceLow};
const double APEX_STRONG_CONF_HIGH=${p.confidenceHigh};
const double APEX_STRONG_RANGE60=${p.range60Below};
double ApexRangeLast60m()
{
   double hi[],lo[];
   if(CopyHigh(_Symbol,PERIOD_M1,1,60,hi)!=60||CopyLow(_Symbol,PERIOD_M1,1,60,lo)!=60)return -1;
   return hi[ArrayMaximum(hi)]-lo[ArrayMinimum(lo)];
}
// Asian range: M1 bars opened 00:00–06:59 UTC today. Known only from 07:00 UTC.
bool ApexAsiaRange(const datetime utcNow,const long brokerOffsetSec,double &asiaHigh,double &asiaLow)
{
   asiaHigh=0;asiaLow=0;
   if(utcNow<=0||utcNow%86400<${p.asiaRangeEndUtcHour}*3600)return false;
   datetime start=(datetime)(utcNow-utcNow%86400+brokerOffsetSec);
   datetime stop=(datetime)(start+${p.asiaRangeEndUtcHour}*3600-60);
   MqlRates r[];
   int n=CopyRates(_Symbol,PERIOD_M1,start,stop,r);
   if(n<=0)return false;
   asiaHigh=r[0].high;asiaLow=r[0].low;
   for(int i=1;i<n;i++){asiaHigh=MathMax(asiaHigh,r[i].high);asiaLow=MathMin(asiaLow,r[i].low);}
   return asiaHigh>0&&asiaLow>0;
}
// "" = trade it. Otherwise the reason it is not traded.
string ApexStrongPullbackVerdict(const string stage,const bool oppositeImpulse,const double bid,
                                 const datetime utcNow,const long brokerOffsetSec,const double m10Confidence)
{
   if(stage=="SWEEP_RECOVERY")return "BLOCK_SWEEP_RECOVERY";
   if(oppositeImpulse)return "BLOCK_OPPOSITE_IMPULSE";
   double asiaHigh,asiaLow;
   if(ApexAsiaRange(utcNow,brokerOffsetSec,asiaHigh,asiaLow)&&bid>=asiaLow&&bid<=asiaHigh)
      return StringFormat("BLOCK_INSIDE_ASIA_RANGE bid=%.3f asia=%.3f-%.3f",bid,asiaLow,asiaHigh);
   int utcHour=(int)((utcNow%86400)/3600);
   if(utcHour==${p.strongUtcHour})return "";
   if(m10Confidence>=APEX_STRONG_CONF_LOW&&m10Confidence<APEX_STRONG_CONF_HIGH)return "";
   double range60=ApexRangeLast60m();
   if(range60>=0&&range60<APEX_STRONG_RANGE60)return "";
   return StringFormat("NOT_STRONG utcHour=%d m10Confidence=%.2f range60=%.2f",utcHour,m10Confidence,range60);
}
// ---------------------------------------------------------------------------
`;

export function applyApexV4116(files) {
  let source = files['Apex-V4.mq5'].toString('utf8');
  let engine = files['Apex-V4-Engine.mqh'].toString('utf8');

  source = replaceOnce(source, '#property version   "4.115"', `#property version   "${eaVersion}"`);

  engine = replaceOnce(engine, 'input bool InpApexNativePullbackEnabled = true;\n',
    'input bool InpApexNativePullbackEnabled = true;\n' + inputsAndFilter);

  engine = replaceOnce(engine, 'double apexBasketAnchor=0,apexBasketTarget=0,apexBasketVolume=0;\n',
    'double apexBasketAnchor=0,apexBasketTarget=0,apexBasketVolume=0;\n' +
    'double apexBasketStop=0,apexBasketStopDistance=0; // 0 = basket has no stop\n');

  // State file: the stop distance is appended, so 4.115 files still load.
  engine = replaceOnce(engine,
    '      (long)apexBasketLastSignal,apexLastOutlookAt,apexBasketOrders,(int)apexBasketClosing);',
    '      (long)apexBasketLastSignal,apexLastOutlookAt,apexBasketOrders,(int)apexBasketClosing,apexBasketStopDistance);');
  engine = replaceOnce(engine,
    '   int orders=(int)FileReadNumber(h);bool closing=FileReadNumber(h)!=0;\n   FileClose(h);\n',
    '   int orders=(int)FileReadNumber(h);bool closing=FileReadNumber(h)!=0;\n' +
    '   // A 4.115 state file ends here: a basket opened without a stop keeps no stop.\n' +
    '   double stopDistance=(FileIsLineEnding(h)||FileIsEnding(h))?0:FileReadNumber(h);\n' +
    '   FileClose(h);\n' +
    '   if(!MathIsValidNumber(stopDistance)||stopDistance<0||stopDistance>10.000001)return false;\n');
  engine = replaceOnce(engine,
    '      apexBasketSide=side;apexBasketAnchor=anchor;apexBasketTarget=target;apexBasketVolume=volume;\n',
    '      apexBasketSide=side;apexBasketAnchor=anchor;apexBasketTarget=target;apexBasketVolume=volume;\n' +
    '      apexBasketStopDistance=stopDistance;apexBasketStop=stopDistance>0?NormalizeDouble(anchor-side*stopDistance,_Digits):0;\n');
  engine = replaceOnce(engine,
    '   apexBasketSide=0;apexBasketAnchor=0;apexBasketTarget=0;apexBasketVolume=0;apexEntrySource="";\n',
    '   apexBasketSide=0;apexBasketAnchor=0;apexBasketTarget=0;apexBasketVolume=0;apexEntrySource="";\n' +
    '   apexBasketStop=0;apexBasketStopDistance=0;\n');

  engine = replaceOnce(engine, '   apexStrategy=InpApexStrategy;\n',
    '   apexStrategy=InpApexStrategy;\n   apexStopLossMode=InpApexStopLoss;\n');
  engine = replaceOnce(engine,
    'Print("Apex V4.115 | ",ApexBasketTesterOnly()?"historical replay":ApexAccountEnvironment()," | strategy=",ApexStrategyName()," | fixed $5 basket target | pacing=",InpApexOrderGapMilliseconds,"ms");',
    `Print("Apex V${eaVersion} | ",ApexBasketTesterOnly()?"historical replay":ApexAccountEnvironment()," | strategy=",ApexStrategyName()," | fixed $5 basket target | stop loss=",ApexStopLossName(apexStopLossMode)," | strong pullbacks only=",InpApexStrongPullbacksOnly?"true":"false"," | pacing=",InpApexOrderGapMilliseconds,"ms");`);

  // Basket stop: software check every tick, plus the broker stop on every order.
  engine = replaceOnce(engine,
    '   {if(pullbackEpisode>0)ApexPullbackDiagnostic("TARGET_PASSED",pullbackEpisode);ApexBasketClose();return;}\n',
    '   {if(pullbackEpisode>0)ApexPullbackDiagnostic("TARGET_PASSED",pullbackEpisode);ApexBasketClose();return;}\n' +
    '   if(apexBasketStopDistance>0&&apexBasketSide*((apexBasketSide>0?q.bid:q.ask)-apexBasketStop)<=0)\n' +
    '   {\n' +
    '      Print("APEX_NATIVE_STOP_LOSS stop=",apexBasketStop," bid=",q.bid," ask=",q.ask," orders=",apexBasketOrders);\n' +
    '      if(pullbackEpisode>0)ApexPullbackDiagnostic("STOP_LOSS_HIT",pullbackEpisode);\n' +
    '      ApexBasketClose();return;\n' +
    '   }\n');
  engine = replaceOnce(engine,
    '   // No SL, broker TP, arbitrary holding deadline, or software layer/risk cap.\n' +
    '   // The basket owns its fixed exit. Broker restrictions and stop-out still apply.\n' +
    '   bool sent=apexNativeTrade.PositionOpen(_Symbol,type,volume,price,0.0,0.0,"APEX_NATIVE_BASKET");',
    '   // 4.116: every basket order carries the basket stop chosen on the dashboard\n' +
    '   // (100 pips default, 50 pips, or none). No broker TP: the basket still owns\n' +
    '   // its fixed $5 exit. Broker restrictions and stop-out still apply.\n' +
    '   double sl=0.0;\n' +
    '   if(apexBasketStopDistance>0)\n' +
    '   {\n' +
    '      double gap=(MathMax((double)SymbolInfoInteger(_Symbol,SYMBOL_TRADE_STOPS_LEVEL),(double)SymbolInfoInteger(_Symbol,SYMBOL_TRADE_FREEZE_LEVEL))+1)*_Point;\n' +
    '      if(apexBasketSide*((apexBasketSide>0?q.bid:q.ask)-apexBasketStop)<=gap){if(pullbackEpisode>0)ApexPullbackDiagnostic("NEAR_STOP_LOSS",pullbackEpisode);return;}\n' +
    '      sl=apexBasketStop;\n' +
    '   }\n' +
    '   bool sent=apexNativeTrade.PositionOpen(_Symbol,type,volume,price,sl,0.0,"APEX_NATIVE_BASKET");');
  engine = replaceOnce(engine,
    '   apexBasketSide=dir;apexBasketAnchor=anchor;apexBasketTarget=anchor+dir*5.0;apexBasketVolume=vol;apexEntrySource=source;\n',
    '   apexBasketSide=dir;apexBasketAnchor=anchor;apexBasketTarget=anchor+dir*5.0;apexBasketVolume=vol;apexEntrySource=source;\n' +
    '   apexBasketStopDistance=ApexStopLossDistance(apexStopLossMode);\n' +
    '   apexBasketStop=apexBasketStopDistance>0?NormalizeDouble(anchor-dir*apexBasketStopDistance,_Digits):0;\n');
  engine = replaceOnce(engine,
    '   Print("APEX_NATIVE_PLAN ",source," dir=",dir," anchor=",apexBasketAnchor," target=",apexBasketTarget," preferred clip=",vol);',
    '   Print("APEX_NATIVE_PLAN ",source," dir=",dir," anchor=",apexBasketAnchor," target=",apexBasketTarget," stop=",apexBasketStopDistance>0?DoubleToString(apexBasketStop,_Digits):"NONE"," preferred clip=",vol);');

  // Dashboard: report the applied stop; read the chosen stop from the control reply.
  engine = replaceOnce(engine, String.raw`\"eaVersion\":\"4.115\"}",`, String.raw`\"eaVersion\":\"` + eaVersion + String.raw`\"}",`);
  engine = replaceOnce(engine,
    'InpApexNativeLiveOutlook?"true":"false",apexPullbackDiagnostic);\n',
    'InpApexNativeLiveOutlook?"true":"false",apexPullbackDiagnostic);\n' +
    String.raw`   payload=StringSubstr(payload,0,StringLen(payload)-1)+StringFormat(",\"stopLossMode\":\"%s\",\"stopLossControl\":true,\"strongPullbacksOnly\":%s}",ApexStopLossName(apexStopLossMode),InpApexStrongPullbacksOnly?"true":"false");` + '\n');
  engine = replaceOnce(engine,
    "   int n=StringSplit(line,'|',parts);\n",
    "   int n=StringSplit(line,'|',parts);\n" +
    '   // 4.116 servers append the chosen stop loss (SL100, SL50 or NONE).\n' +
    '   if(n==4&&parts[0]=="NONE"&&ApexApplyStopLoss(parts[3]))n=3;\n' +
    '   else if(n==9&&parts[0]=="NATIVE"&&ApexApplyStopLoss(parts[8]))n=8;\n');

  // STRONG + 3 blocks, pullbacks only.
  engine = replaceOnce(engine,
    ' int side,score;datetime episode;string stage,reason;\n double depth,recovery,room;\n bool valid;\n};',
    ' int side,score;datetime episode;string stage,reason;\n double depth,recovery,room;\n bool valid,oppositeImpulse;\n};');
  engine = replaceOnce(engine,
    ' p.side=dir;p.score=0;p.valid=false;p.episode=0;p.depth=0;p.recovery=0;p.room=0;p.stage="";p.reason="";\n',
    ' p.side=dir;p.score=0;p.valid=false;p.episode=0;p.depth=0;p.recovery=0;p.room=0;p.stage="";p.reason="";p.oppositeImpulse=false;\n');
  engine = replaceOnce(engine,
    ' bool oppositeImpulse=dir*m5.momentum<-.3&&dir*m5.pressure<-.15;\n',
    ' bool oppositeImpulse=dir*m5.momentum<-.3&&dir*m5.pressure<-.15;\n p.oppositeImpulse=oppositeImpulse;\n');
  engine = replaceOnce(engine,
    ' {ApexPullbackDiagnostic("EXISTING_EXPOSURE",chosen.episode);return;}\n double entry=chosen.side>0?q.ask:q.bid;\n',
    ' {ApexPullbackDiagnostic("EXISTING_EXPOSURE",chosen.episode);return;}\n' +
    ' if(InpApexStrongPullbacksOnly)\n' +
    ' {\n' +
    '   // The episode is used up either way, so a filtered signal is never retried later in the same move.\n' +
    '   datetime utcNow=ApexEntryUtcNow();\n' +
    '   long brokerOffset=(long)MathRound(((ApexBasketTesterOnly()?TimeCurrent():TimeTradeServer())-utcNow)/60.0)*60;\n' +
    '   string verdict=ApexStrongPullbackVerdict(chosen.stage,chosen.oppositeImpulse,q.bid,utcNow,brokerOffset,g_m10Decision.confidence);\n' +
    '   if(verdict!="")\n' +
    '   {\n' +
    '     Print("APEX_PULLBACK_FILTERED ",verdict," side=",chosen.side," stage=",chosen.stage," score=",chosen.score," episode=",chosen.episode);\n' +
    '     apexBasketLastSignal=chosen.episode;\n' +
    '     if(!ApexBasketSave())Print("APEX_NATIVE_STATE_SAVE_FAILED");\n' +
    '     apexEntryDiagnostic="Not traded ("+verdict+") | "+apexEntryDiagnostic;\n' +
    '     ApexPullbackDiagnostic(StringFind(verdict,"BLOCK_")==0?"FILTER_BLOCKED":"FILTER_NOT_STRONG",chosen.episode);\n' +
    '     return;\n' +
    '   }\n' +
    '   Print("APEX_PULLBACK_STRONG side=",chosen.side," stage=",chosen.stage," score=",chosen.score," m10Confidence=",DoubleToString(g_m10Decision.confidence,2)," episode=",chosen.episode);\n' +
    ' }\n' +
    ' double entry=chosen.side>0?q.ask:q.bid;\n');

  engine = replaceOnce(engine,
    '"\\nBuy evidence: ",apexBuyScore," | Sell evidence: ",apexSellScore,"\\n",apexEntryDiagnostic);',
    '"\\nStop loss: ",ApexStopLossName(apexStopLossMode),apexBasketStop>0?" @ "+DoubleToString(apexBasketStop,_Digits):"",' +
    '" | Pullbacks: ",InpApexStrongPullbacksOnly?"STRONG only":"all",' +
    '"\\nBuy evidence: ",apexBuyScore," | Sell evidence: ",apexSellScore,"\\n",apexEntryDiagnostic);');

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

export async function generateApexV4116(upstream, destination) {
  const work = await mkdtemp(join(tmpdir(), 'apex-v4116-'));
  try {
    const base = await generateApexV4(upstream, work);
    const files = await readTree(work);
    delete files['Apex-V4.source.json'];
    for (const [name, digest] of Object.entries(base.productionSources)) {
      if (!files[name] || hash(files[name]) !== digest) throw new Error('4.115 output mismatch: ' + name);
    }
    const adapted = applyApexV4116(files);
    await mkdir(join(destination, 'lease'), { recursive: true });
    await Promise.all(Object.entries(adapted).map(([name, bytes]) => writeFile(join(destination, name), bytes)));
    const receipt = {
      product: 'Apex V4', eaVersion, filename: 'Apex-V4.ex5',
      base: { eaVersion: base.eaVersion, productionSources: base.productionSources },
      changes: { strongPullbackPolicy, stopLossModes, defaultStopLoss: 'SL100' },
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
    throw new Error('Usage: node scripts/build-apex-v4-116.mjs <pinned XauCloud ea_code> <output directory>');
  }
  const receipt = await generateApexV4116(resolve(source), resolve(output));
  console.log(JSON.stringify(receipt.productionSources, null, 2));
}
