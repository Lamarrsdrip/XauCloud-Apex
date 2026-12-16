import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateApexV4118 } from './build-apex-v4-118.mjs';

export const eaVersion = '4.119';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function once(source, before, after) {
  if (source.split(before).length !== 2) throw Error('Apex 4.118 anchor changed: ' + before.slice(0, 90));
  return source.replace(before, () => after);
}
function section(source, start, stop, replacement) {
  const a = source.indexOf(start), b = source.indexOf(stop, a + start.length);
  if (a < 0 || b <= a || source.indexOf(start, a + start.length) >= 0) throw Error('Apex 4.118 section changed: ' + start);
  return source.slice(0, a) + replacement + source.slice(b);
}

const orderState = String.raw`// A send intent is saved before submission. A restart never infers no fill.
long apexSendIntentAt=0;
ulong apexSendOrder=0;
string apexSendTag="";
long apexPendingOutlookAt=0,apexPendingPullbackAt=0;
bool apexRecoveryExitOnly=false;
datetime apexRejectedBuyEpisode=0,apexRejectedSellEpisode=0;
bool ApexOrderDefinitelyRejected(const uint ret)
{
   switch(ret)
   {
      case TRADE_RETCODE_REQUOTE: case TRADE_RETCODE_REJECT:
      case TRADE_RETCODE_INVALID: case TRADE_RETCODE_INVALID_VOLUME:
      case TRADE_RETCODE_INVALID_PRICE: case TRADE_RETCODE_INVALID_STOPS:
      case TRADE_RETCODE_TRADE_DISABLED: case TRADE_RETCODE_MARKET_CLOSED:
      case TRADE_RETCODE_NO_MONEY: case TRADE_RETCODE_PRICE_CHANGED:
      case TRADE_RETCODE_PRICE_OFF: case TRADE_RETCODE_TOO_MANY_REQUESTS:
      case TRADE_RETCODE_SERVER_DISABLES_AT: case TRADE_RETCODE_CLIENT_DISABLES_AT:
      case TRADE_RETCODE_INVALID_FILL: case TRADE_RETCODE_LIMIT_ORDERS:
      case TRADE_RETCODE_LIMIT_VOLUME: case TRADE_RETCODE_INVALID_ORDER:
      case TRADE_RETCODE_LIMIT_POSITIONS: return true;
   }
   return false;
}
bool ApexOrderDefinitelyUnfilled(const ulong ticket)
{
   if(ticket==0||!HistoryOrderSelect(ticket))return false;
   const ENUM_ORDER_STATE state=(ENUM_ORDER_STATE)HistoryOrderGetInteger(ticket,ORDER_STATE);
   if(state!=ORDER_STATE_REJECTED&&state!=ORDER_STATE_CANCELED&&state!=ORDER_STATE_EXPIRED)return false;
   const double initial=HistoryOrderGetDouble(ticket,ORDER_VOLUME_INITIAL);
   const double remaining=HistoryOrderGetDouble(ticket,ORDER_VOLUME_CURRENT);
   return HistoryOrderGetInteger(ticket,ORDER_MAGIC)==InpApexBasketMagic
       && HistoryOrderGetString(ticket,ORDER_SYMBOL)==_Symbol
       && initial>0 && MathAbs(initial-remaining)<1e-8;
}
`;

const controlState = String.raw`string apexTerminalInstanceId="";
long apexAppliedControlRevision=0;
bool apexVersionedControl=false;
string ApexIdentityHash(const string value)
{
   uchar data[],key[],digest[];
   int used=StringToCharArray(value,data,0,WHOLE_ARRAY,CP_UTF8);
   if(used<=1)return "";
   ArrayResize(data,used-1);
   if(CryptEncode(CRYPT_HASH_SHA256,data,key,digest)!=32)return "";
   string out="";
   for(int i=0;i<32;i++)out+=StringFormat("%02X",(uint)digest[i]);
   return out;
}
bool ApexIdentityValid(const string value)
{
   if(StringLen(value)!=64)return false;
   for(int i=0;i<64;i++)
   {
      ushort ch=StringGetCharacter(value,i);
      if(!((ch>='0'&&ch<='9')||(ch>='A'&&ch<='F')))return false;
   }
   return true;
}
bool ApexLoadTerminalIdentity()
{
   if(ApexBasketTesterOnly())return true;
   const string scope=ApexIdentityHash(AccountInfoString(ACCOUNT_SERVER)+"|"+
      (string)AccountInfoInteger(ACCOUNT_LOGIN)+"|"+_Symbol+"|"+(string)InpApexBasketMagic);
   if(scope=="")return false;
   const string path="ApexTerminalIdentity."+scope+".txt";
   if(FileIsExist(path))
   {
      const int h=FileOpen(path,FILE_READ|FILE_TXT|FILE_ANSI);
      if(h==INVALID_HANDLE)return false;
      apexTerminalInstanceId=FileReadString(h);FileClose(h);
      return ApexIdentityValid(apexTerminalInstanceId);
   }
   MathSrand((int)(GetTickCount64()^GetMicrosecondCount()^(ulong)TimeLocal()));
   const string salt=StringFormat("%I64u|%I64u|%I64d|%d|%d|%d|%d",GetTickCount64(),
      GetMicrosecondCount(),(long)TimeLocal(),MathRand(),MathRand(),MathRand(),MathRand());
   apexTerminalInstanceId=ApexIdentityHash(scope+"|"+salt);
   if(!ApexIdentityValid(apexTerminalInstanceId))return false;
   const string tmp=path+".tmp";
   const int h=FileOpen(tmp,FILE_WRITE|FILE_TXT|FILE_ANSI);
   if(h==INVALID_HANDLE)return false;
   const uint bytes=FileWriteString(h,apexTerminalInstanceId);FileFlush(h);FileClose(h);
   return bytes>0&&FileMove(tmp,0,path,FILE_REWRITE);
}
bool ApexReadControlRevision(string &parts[],int &n,long &revision)
{
   revision=-1;
   if(n<=0)return false;
   if(StringFind(parts[n-1],"REV:")!=0)return true;
   const string value=StringSubstr(parts[n-1],4);
   if(StringLen(value)<1||StringLen(value)>16)return false;
   for(int i=0;i<StringLen(value);i++)
   {
      ushort c=StringGetCharacter(value,i);
      if(c<'0'||c>'9')return false;
   }
   revision=StringToInteger(value);
   if(revision<0||revision>9007199254740991)return false;
   n--;
   return n>0;
}
bool ApexControlStopValid(const string wire)
{return wire=="SL100"||wire=="SL50"||wire=="NONE";}
`;

const reconciliation = String.raw`// Only a positive broker execution consumes either entry signal.
void ApexConfirmPendingEntry()
{
   if(apexPendingOutlookAt>apexLastOutlookAt)apexLastOutlookAt=apexPendingOutlookAt;
   if(apexPendingPullbackAt>(long)apexBasketLastSignal)apexBasketLastSignal=(datetime)apexPendingPullbackAt;
   apexPendingOutlookAt=0;apexPendingPullbackAt=0;
}
bool ApexOwnedPositionVisible(const ulong id)
{
   if(id==0)return false;
   for(int i=PositionsTotal()-1;i>=0;i--)
      if(PositionGetTicket(i)>0 && PositionGetString(POSITION_SYMBOL)==_Symbol &&
         PositionGetInteger(POSITION_MAGIC)==InpApexBasketMagic &&
         (ulong)PositionGetInteger(POSITION_IDENTIFIER)==id)return true;
   return false;
}
bool ApexOrderFillEvidence(const ulong ticket,ulong &positionId,bool &closed)
{
   positionId=0;closed=false;
   if(ticket==0||!HistoryOrderSelect(ticket))return false;
   const ENUM_ORDER_STATE state=(ENUM_ORDER_STATE)HistoryOrderGetInteger(ticket,ORDER_STATE);
   if(state!=ORDER_STATE_FILLED&&state!=ORDER_STATE_CANCELED&&state!=ORDER_STATE_EXPIRED)return false;
   const ulong pos=(ulong)HistoryOrderGetInteger(ticket,ORDER_POSITION_ID);
   if(pos==0||HistoryOrderGetInteger(ticket,ORDER_MAGIC)!=InpApexBasketMagic||
      HistoryOrderGetString(ticket,ORDER_SYMBOL)!=_Symbol||!HistorySelectByPosition(pos))return false;
   double opened=0.0,exited=0.0;
   bool exact=false,complete=true;
   for(int i=0;i<HistoryDealsTotal();i++)
   {
      const ulong deal=HistoryDealGetTicket(i);
      if(deal==0){complete=false;continue;}
      if(HistoryDealGetString(deal,DEAL_SYMBOL)!=_Symbol)continue;
      const long kind=HistoryDealGetInteger(deal,DEAL_ENTRY);
      const double volume=HistoryDealGetDouble(deal,DEAL_VOLUME);
      if(kind==DEAL_ENTRY_IN)
      {
         opened+=volume;
         if(volume>0.0&&HistoryDealGetInteger(deal,DEAL_MAGIC)==InpApexBasketMagic&&
            (ulong)HistoryDealGetInteger(deal,DEAL_ORDER)==ticket)exact=true;
      }
      if(kind==DEAL_ENTRY_OUT||kind==DEAL_ENTRY_OUT_BY)exited+=volume;
      if(kind==DEAL_ENTRY_INOUT)complete=false; // no assertion of flat netting reversals
   }
   if(!exact)return false;
   positionId=pos;
   closed=complete&&opened>0.0&&MathAbs(exited-opened)<1e-8;
   return true;
}
ulong ApexFindTaggedHistoryOrder()
{
   if(apexSendIntentAt<=0||StringLen(apexSendTag)!=12)return 0;
   const datetime now=TimeCurrent();
   if(now<apexSendIntentAt||!HistorySelect((datetime)MathMax(0.0,(double)apexSendIntentAt-60.0),now))return 0;
   const string expected="APEX_NATIVE_BASKET_"+apexSendTag;
   ulong found=0;
   for(int i=HistoryOrdersTotal()-1;i>=0;i--)
   {
      const ulong ticket=HistoryOrderGetTicket(i);
      if(ticket==0||HistoryOrderGetString(ticket,ORDER_SYMBOL)!=_Symbol||
         HistoryOrderGetInteger(ticket,ORDER_MAGIC)!=InpApexBasketMagic||
         HistoryOrderGetString(ticket,ORDER_COMMENT)!=expected)continue;
      if(found>0&&found!=ticket)return 0;
      found=ticket;
   }
   return found;
}
void ApexReconcileSendIntent()
{
   if(apexSendIntentAt<=0)return;
   static ulong last=0;
   const ulong now=GetTickCount64();
   if(last>0&&now-last<1000)return;
   last=now;
   if(ApexBasketHasPending())return;
   if(apexSendOrder==0)apexSendOrder=ApexFindTaggedHistoryOrder();
   const int positions=ApexBasketPositions();
   if(ApexOrderDefinitelyUnfilled(apexSendOrder))
   {
      if(apexBasketFilled&&positions==0)return; // contradictory visibility; retain guard
      Print("APEX_SEND_RECONCILED_UNFILLED order=",apexSendOrder);
      apexSendIntentAt=0;apexSendOrder=0;apexSendTag="";apexPendingOutlookAt=0;apexPendingPullbackAt=0;
      if(positions==0){ApexBasketReset();return;}
      if(apexRecoveryExitOnly||apexBasketClosing)apexBasketUncertain=true;
      else apexBasketUncertain=false;
      if(!ApexBasketSave())apexBasketUncertain=true;
      return;
   }
   ulong positionId=0;bool closed=false;
   if(!ApexOrderFillEvidence(apexSendOrder,positionId,closed))
   {
      if(positions>0)apexBasketFilled=true; // protect exposure, not proof of this send
      return;
   }
   const bool pendingEntry=apexPendingOutlookAt>0||apexPendingPullbackAt>0;
   ApexConfirmPendingEntry();
   const bool positionVisible=ApexOwnedPositionVisible(positionId);
   if(!positionVisible&&!closed)
   {
      // A fill may reach history before positions. Keep the durable send guard.
      if(pendingEntry&&!ApexBasketSave())apexBasketUncertain=true;
      return;
   }
   Print("APEX_SEND_RECONCILED_FILL order=",apexSendOrder," closed=",closed);
   apexSendIntentAt=0;apexSendOrder=0;apexSendTag="";
   if(!positionVisible&&positions==0){ApexBasketReset();return;}
   apexBasketFilled=true;
   if(apexRecoveryExitOnly||apexBasketClosing)apexBasketUncertain=true;
   else apexBasketUncertain=false;
   if(!ApexBasketSave())apexBasketUncertain=true;
}
`;

const rejectedBranch = String.raw`   if(ApexOrderDefinitelyRejected(ret))
   {
      apexSendIntentAt=0;apexSendOrder=0;apexSendTag="";apexPendingOutlookAt=0;apexPendingPullbackAt=0;
      if(!ApexBasketSave()){apexBasketUncertain=true;Print("APEX_NATIVE_STATE_SAVE_FAILED");}
      if(pullbackEpisode>0)ApexPullbackDiagnostic("BROKER_REJECTED",pullbackEpisode);
      Print("APEX_NATIVE_ORDER_REJECTED ret=",ret);
      if(ret==TRADE_RETCODE_NO_MONEY||ret==TRADE_RETCODE_INVALID_VOLUME||ret==TRADE_RETCODE_LIMIT_VOLUME)
      {
         double next=NormalizeDouble(volume-SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP),8);
         apexBasketRetryCeiling=next>=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN)?next:0;
      }
      return;
   }
   // PLACED and uncertain outcomes are not executions or safe retries.
   apexSendOrder=apexNativeTrade.ResultOrder();
   apexBasketUncertain=true;
   if(!ApexBasketSave())Print("APEX_NATIVE_STATE_SAVE_FAILED");
   if(pullbackEpisode>0)ApexPullbackDiagnostic("ENTRY_UNCERTAIN",pullbackEpisode);
   Print("APEX_NATIVE_ORDER_REJECT_OR_UNCERTAIN ret=",ret," order=",apexSendOrder);
}
`;

const h1 = String.raw`string apexH1ReadIssue="OWNER_H1_CONDITION_UNAVAILABLE";
bool ApexRefreshH1Condition()
{
   const datetime closed=iTime(_Symbol,PERIOD_H1,1);
   if(closed<=0){apexH1ReadIssue="OWNER_H1_CLOSED_BAR_UNAVAILABLE";return false;}
   if(closed==apexH1Condition.bar&&apexH1Condition.valid&&
      (bool)SeriesInfoInteger(_Symbol,PERIOD_H1,SERIES_SYNCHRONIZED))return true;
   MqlRates r[];
   ArraySetAsSeries(r,false);
   ResetLastError();
   const int n=CopyRates(_Symbol,PERIOD_H1,1,300,r);
   const int copyError=GetLastError();
   if(n<60)
   {
      apexH1ReadIssue=StringFormat("OWNER_H1_HISTORY_INCOMPLETE bars=%d minimum=60 error=%d",n,copyError);
      return false;
   }
   if(!(bool)SeriesInfoInteger(_Symbol,PERIOD_H1,SERIES_SYNCHRONIZED))
   {apexH1ReadIssue="OWNER_H1_HISTORY_SYNCHRONIZING";return false;}
   if(r[n-1].time!=closed||iTime(_Symbol,PERIOD_H1,1)!=closed)
   {apexH1ReadIssue="OWNER_H1_BAR_CHANGED_DURING_READ";return false;}
   const double a20=2.0/21.0,a50=2.0/51.0;
   double e20=r[0].close,e50=r[0].close;
   for(int i=1;i<n;i++){e20+=a20*(r[i].close-e20);e50+=a50*(r[i].close-e50);}
   double tr=0.0;
   for(int i=n-14;i<n;i++)
      tr+=MathMax(r[i].high-r[i].low,MathMax(MathAbs(r[i].high-r[i-1].close),MathAbs(r[i].low-r[i-1].close)));
   const double atr=tr/14.0;
   if(!MathIsValidNumber(atr)||atr<=0.0)
   {apexH1ReadIssue="OWNER_H1_ATR_INVALID";return false;}
   double path=0.0;
   for(int i=n-24;i<n;i++)path+=MathAbs(r[i].close-r[i-1].close);
   apexH1Condition.bar=closed;
   apexH1Condition.ema20=e20;
   apexH1Condition.ema50=e50;
   apexH1Condition.atr14=atr;
   apexH1Condition.efficiency24=path>0.0?MathAbs(r[n-1].close-r[n-25].close)/path:0.0;
   // Partial-but-usable history may trade under the approved 60-bar minimum,
   // but it is never cached for the entire hour as if all 300 had loaded.
   apexH1Condition.valid=n==300;
   return true;
}
// "" = allowed.
`;

const rank = String.raw` apexBuyScore=buy.score;apexSellScore=sell.score;
 apexEntryDiagnostic="BUY "+buy.reason+" | SELL "+sell.reason;
 if(!buy.valid&&!sell.valid){ApexPullbackDiagnostic("NO_PULLBACK_CANDIDATE");return;}
 const datetime utcNow=ApexEntryUtcNow();
 string block=ApexPullbackAuthorizationBlock();
 if(block!=""){ApexPullbackDiagnostic(block);return;}
 if(ApexBasketPositions()>0||ApexBasketHasPending()||ApexBasketOtherExposure())
 {ApexPullbackDiagnostic("EXISTING_EXPOSURE");return;}
 string market=ApexMarketConditionBlock();
 if(market=="")market=ApexMondayBlock(utcNow);
 if(market!=""){ApexPullbackDiagnostic(market);return;}
 long brokerOffset=(long)MathRound(((ApexBasketTesterOnly()?TimeCurrent():TimeTradeServer())-utcNow)/60.0)*60;
 string buyBlock=ApexCandidateGate(buy,h1.trend,g_m10Decision.confidence,q.bid,utcNow,brokerOffset);
 string sellBlock=ApexCandidateGate(sell,h1.trend,g_m10Decision.confidence,q.bid,utcNow,brokerOffset);
 bool rememberBuy=ApexRememberRejectedCandidate(buy,buyBlock);
 bool rememberSell=ApexRememberRejectedCandidate(sell,sellBlock);
 if(rememberBuy||rememberSell)
 {if(!ApexBasketSave()){ApexPullbackDiagnostic("STATE_SAVE_FAILED");return;}}
 if(buyBlock!=""&&sellBlock!="")
 {
   ApexPullbackDiagnostic("NO_ELIGIBLE_PULLBACK BUY="+buyBlock+" SELL="+sellBlock,
      (long)MathMax((double)buy.episode,(double)sell.episode));return;
 }
 if(buyBlock==""&&sellBlock==""&&MathAbs(buy.score-sell.score)<2)
 {ApexPullbackDiagnostic("CONFLICTING_PULLBACKS");return;}
 if(buyBlock==""&&(sellBlock!=""||buy.score>sell.score))chosen=buy;
 else chosen=sell;
 Print("APEX_PULLBACK_ELIGIBLE side=",chosen.side," stage=",chosen.stage," score=",chosen.score," episode=",chosen.episode);
 `;

const candidateGate = String.raw`bool ApexRememberRejectedCandidate(const ApexPullbackCandidate &candidate,const string reason)
{
   if(!candidate.valid||!(reason=="OWNER_APEX_BUY_WEAK"||StringFind(reason,"BLOCK_")==0||StringFind(reason,"NOT_STRONG")==0))return false;
   if(candidate.side>0)apexRejectedBuyEpisode=candidate.episode;
   else apexRejectedSellEpisode=candidate.episode;
   return true;
}
string ApexCandidateGate(const ApexPullbackCandidate &candidate,const int h1Trend,const double confidence,
                         const double bid,const datetime utc,const long brokerOffset)
{
   if(!candidate.valid)return "NO_CANDIDATE";
   if(candidate.episode<=apexBasketLastSignal||candidate.episode<=(candidate.side>0?apexRejectedBuyEpisode:apexRejectedSellEpisode))
      return "EPISODE_ALREADY_HANDLED";
   if(ApexPullbackEpisodeExpired(candidate.episode,utc))return "OWNER_ENTRY_WINDOW_SIGNAL_EXPIRED";
   if(ApexBuyWeak(candidate.side,h1Trend,confidence))return "OWNER_APEX_BUY_WEAK";
   if(InpApexStrongPullbacksOnly)
      return ApexStrongPullbackVerdict(candidate.stage,candidate.oppositeImpulse,bid,utc,brokerOffset,confidence);
   return "";
}
`;

const dealReporting=String.raw`void ApexReportDeals()
{
   if(ApexBasketTesterOnly()||!ApexControlFresh()||apexTerminalInstanceId==""||
      !(bool)TerminalInfoInteger(TERMINAL_CONNECTED))return;
   static ulong last=0;
   const ulong now=GetTickCount64();
   if(last>0&&now-last<15000)return;
   last=now;
   const long magic=InpApexBasketMagic;
   const string deals=ApexDealsWire(magic);
   if(deals=="[]")return;
   const string payload="{\"license\":"+ApexDealQuote(InpApexNativeLicense)+
      ",\"account\":"+ApexDealQuote((string)AccountInfoInteger(ACCOUNT_LOGIN))+
      ",\"environment\":"+ApexDealQuote(ApexAccountEnvironment())+
      ",\"terminalInstanceId\":"+ApexDealQuote(apexTerminalInstanceId)+
      ",\"brokerServer\":"+ApexDealQuote(AccountInfoString(ACCOUNT_SERVER))+
      ",\"symbol\":"+ApexDealQuote(_Symbol)+",\"magic\":"+ApexDealQuote((string)magic)+",\"deals\":"+deals+"}";
   char data[],response[];string headers;
   int used=StringToCharArray(payload,data,0,WHOLE_ARRAY,CP_UTF8);
   if(used<=1)return;
   ArrayResize(data,used-1);
   // This endpoint can acknowledge receipts but cannot authorize trading.
   const int status=WebRequest("POST","https://apex.xaucloud.io/api/apex/v4/native-deals",
      "Content-Type: application/json\r\n",400,data,response,headers);
   if(status==200)ApexDealsAcknowledge(headers,magic);
}
`;

export function applyApexV4119(files) {
  let source = files['Apex-V4.mq5'].toString('utf8');
  let engine = files['Apex-V4-Engine.mqh'].toString('utf8');

  source = once(source, '#property version   "4.118"', '#property version   "4.119"');
  if(!files['Apex4-DealReceipts.mqh'])throw Error('4.119 source requires the deal receipt include');
  source = once(source, '   ApexBasketPoll();','   ApexBasketPoll();\n   ApexReportDeals();');
  engine = once(engine, '#include <Trade/Trade.mqh>', '#include <Trade/Trade.mqh>\n#include "Apex4-DealReceipts.mqh"');
  engine = once(engine, 'void ApexBasketReplayTick()',dealReporting + 'void ApexBasketReplayTick()');
  engine = once(engine, ' if(!owned)return false;',' if(!owned)return false;\n if(!ApexBasketTesterOnly())ApexDealsCapture(deal,InpApexBasketMagic);');
  engine = once(engine, 'Print("Apex V4.118 | "', 'Print("Apex V4.119 | "');
  engine = once(engine, String.raw`\"eaVersion\":\"4.118\"}`, String.raw`\"eaVersion\":\"4.119\"}`);

  engine = once(engine, 'CTrade apexNativeTrade;', 'CTrade apexNativeTrade;\n' + orderState);
  engine = once(engine, '(int)apexBasketClosing,apexBasketStopDistance);',
    '(int)apexBasketClosing,apexBasketStopDistance,apexSendIntentAt,(string)apexSendOrder,(long)apexRejectedBuyEpisode,(long)apexRejectedSellEpisode,apexSendTag,apexPendingOutlookAt,apexPendingPullbackAt);');
  engine = once(engine, 'double stopDistance=(FileIsLineEnding(h)||FileIsEnding(h))?0:FileReadNumber(h);\n   FileClose(h);',
    'double stopDistance=(FileIsLineEnding(h)||FileIsEnding(h))?0:FileReadNumber(h);\n' +
    '   long intentAt=(FileIsLineEnding(h)||FileIsEnding(h))?0:(long)FileReadNumber(h);\n' +
    '   ulong intentOrder=(FileIsLineEnding(h)||FileIsEnding(h))?0:(ulong)StringToInteger(FileReadString(h));\n' +
    '   datetime rejectedBuy=(FileIsLineEnding(h)||FileIsEnding(h))?0:(datetime)FileReadNumber(h);\n' +
    '   datetime rejectedSell=(FileIsLineEnding(h)||FileIsEnding(h))?0:(datetime)FileReadNumber(h);\n' +
    '   string intentTag=(FileIsLineEnding(h)||FileIsEnding(h))?"":FileReadString(h);\n' +
    '   long pendingOutlookAt=(FileIsLineEnding(h)||FileIsEnding(h))?0:(long)FileReadNumber(h);\n' +
    '   long pendingPullbackAt=(FileIsLineEnding(h)||FileIsEnding(h))?0:(long)FileReadNumber(h);\n   FileClose(h);');
  engine = once(engine, '   if(ApexBasketPositions()>0||ApexBasketHasPending())\n   {\n      if(side==0)return false;',
    '   if(intentAt<0||pendingOutlookAt<0||pendingPullbackAt<0||(pendingOutlookAt>0&&pendingPullbackAt>0)||(intentAt>0&&side==0))return false;\n' +
    '   apexSendIntentAt=intentAt;apexSendOrder=intentOrder;apexRejectedBuyEpisode=rejectedBuy;apexRejectedSellEpisode=rejectedSell;apexSendTag=intentTag;apexPendingOutlookAt=intentAt>0?pendingOutlookAt:0;apexPendingPullbackAt=intentAt>0?pendingPullbackAt:0;\n' +
    '   if(intentAt>0||ApexBasketPositions()>0||ApexBasketHasPending())\n   {\n      if(side==0)return false;');
  engine = once(engine, '      apexBasketUncertain=true;\n   }\n   return true;',
    '      apexBasketUncertain=intentAt>0;apexRecoveryExitOnly=true;\n   }\n   return true;');
  engine = once(engine, '   apexBasketStop=0;apexBasketStopDistance=0;\n',
    '   apexBasketStop=0;apexBasketStopDistance=0;apexSendIntentAt=0;apexSendOrder=0;apexSendTag="";apexPendingOutlookAt=0;apexPendingPullbackAt=0;apexRecoveryExitOnly=false;\n');
  engine = once(engine, 'if(ApexBasketPositions()==0&&!ApexBasketHasPending())\n   {\n      Print("APEX_NATIVE_BASKET_END target="',
    'if(apexSendIntentAt<=0&&ApexBasketPositions()==0&&!ApexBasketHasPending())\n   {\n      Print("APEX_NATIVE_BASKET_END target="');
  engine = once(engine, 'void ApexBasketManage(const long pullbackEpisode=0)\n{\n   if(!ApexBasketAllowed()||apexBasketSide==0)return;',
    reconciliation + 'void ApexBasketManage(const long pullbackEpisode=0)\n{\n   if(!ApexBasketAllowed()||apexBasketSide==0)return;\n   ApexReconcileSendIntent();\n   if(apexBasketSide==0)return;');
  engine = once(engine, 'if(apexBasketFilled&&ApexBasketPositions()==0&&!ApexBasketHasPending())',
    'if(apexSendIntentAt<=0&&apexBasketFilled&&ApexBasketPositions()==0&&!ApexBasketHasPending())');
  engine = once(engine, '||apexBasketUncertain||ApexBasketHasPending()||ApexBasketOtherExposure())',
    '||apexBasketUncertain||apexSendIntentAt>0||apexRecoveryExitOnly||ApexBasketHasPending()||ApexBasketOtherExposure())');
  engine = once(engine, '   bool sent=apexNativeTrade.PositionOpen(_Symbol,type,volume,price,sl,0.0,"APEX_NATIVE_BASKET");',
    '   string sendComment="APEX_NATIVE_BASKET";\n' +
    '   if(!ApexBasketTesterOnly())\n   {\n' +
    '      apexSendIntentAt=(long)TimeTradeServer();apexSendOrder=0;\n' +
    '      apexSendTag=StringSubstr(ApexIdentityHash(apexTerminalInstanceId+"|"+(string)apexSendIntentAt+' +
    '"|"+(string)GetTickCount64()+"|"+(string)GetMicrosecondCount()),0,12);\n' +
    '      if(apexSendIntentAt<=0||StringLen(apexSendTag)!=12||!ApexBasketSave())\n' +
    '      {apexSendIntentAt=0;apexSendTag="";apexBasketUncertain=true;ApexPullbackDiagnostic("STATE_SAVE_FAILED",pullbackEpisode);return;}\n' +
    '      sendComment+="_"+apexSendTag;\n   }\n' +
    '   bool sent=apexNativeTrade.PositionOpen(_Symbol,type,volume,price,sl,0.0,sendComment);');
  engine = once(engine, '      apexBasketFilled=true;apexBasketOrders++;',
    String.raw`      ApexConfirmPendingEntry();
      if(apexSendIntentAt>0)
      {
         apexSendOrder=apexNativeTrade.ResultOrder();
         const ulong deal=apexNativeTrade.ResultDeal();
         if(HistoryDealSelect(deal)&&ApexOwnedPositionVisible((ulong)HistoryDealGetInteger(deal,DEAL_POSITION_ID)))
         {apexSendIntentAt=0;apexSendOrder=0;apexSendTag="";}
      }
      apexBasketFilled=true;apexBasketOrders++;`);
  engine = section(engine,
    '   if(ret==TRADE_RETCODE_NO_MONEY||ret==TRADE_RETCODE_INVALID_VOLUME||ret==TRADE_RETCODE_LIMIT_VOLUME)\n   {\n      if(pullbackEpisode>0)',
    'bool ApexBasketStart(', rejectedBranch);
  engine = once(engine, 'int ApexBasketPositions()\n{', controlState + 'int ApexBasketPositions()\n{');
  engine = once(engine, '      apexDemoLockHeld=true;\n      if(FileIsExist(apexDemoState))',
    '      apexDemoLockHeld=true;\n      if(!ApexLoadTerminalIdentity()){apexTerminalInstanceId="";Print("APEX_TERMINAL_IDENTITY_UNAVAILABLE; exits remain managed");}\n' +
    '      if(FileIsExist(apexDemoState))');
  engine = once(engine,
    String.raw`      payload=StringSubstr(payload,0,StringLen(payload)-1)+",\"brokerServer\":\""+` + '\n' +
    String.raw`        BotMonitorJsonSafe(AccountInfoString(ACCOUNT_SERVER),80)+"\",\"nativeEvidence\":"+apexNativeEvidencePacket+`,
    String.raw`      payload=StringSubstr(payload,0,StringLen(payload)-1)+",\"nativeEvidence\":"+apexNativeEvidencePacket+`);
  engine = once(engine, 'void ApexBasketPoll()\n{', 'void ApexBasketPoll()\n{\n   if(apexTerminalInstanceId=="")return;');
  engine = once(engine, '   char data[],result[];string headers;',
    String.raw`   payload=StringSubstr(payload,0,StringLen(payload)-1)+StringFormat(",\"controlRevisionSupport\":true,\"controlRevision\":%I64d,\"terminalInstanceId\":\"%s\",\"brokerServer\":\"%s\",\"symbol\":\"%s\",\"magic\":\"%I64d\"}",`+'\n' +
    '      apexAppliedControlRevision,apexTerminalInstanceId,BotMonitorJsonSafe(AccountInfoString(ACCOUNT_SERVER),120),BotMonitorJsonSafe(_Symbol,32),(long)InpApexBasketMagic);\n' +
    '   char data[],result[];string headers;');
  engine = section(engine, "   int n=StringSplit(line,'|',parts);", '   if(parts[1]==""||(parts[2]!="BUY"&&parts[2]!="SELL"))return;',
    String.raw`   int n=StringSplit(line,'|',parts);
   // Revocation is fail-closed, even if an older server omitted a revision or
   // the reply otherwise failed validation. Exit management is independent.
   const bool disarm=n>=2&&parts[0]=="NONE"&&parts[1]=="NOT_ARMED";
   if(disarm){apexDemoArmed=false;apexLastControlAck=0;}
   long revision=-1;
   if(!ApexReadControlRevision(parts,n,revision))return;
   if(apexVersionedControl&&(revision<0||revision<apexAppliedControlRevision))return;
   const bool isNone=n>=2&&parts[0]=="NONE";
   const bool isPlan=n>=2&&parts[0]=="NATIVE";
   string stopWire="";
   if((isNone&&n==4)||(isPlan&&n==9))
   {
      stopWire=parts[n-1];
      if(!ApexControlStopValid(stopWire))return;
      n--;
   }
   if(isNone&&n==3&&(disarm||parts[1]=="ARMED_NO_PLAN"))
   {
      if(!controlOnly)return;
      if(!ApexAcknowledgeControl(!disarm,parts[2])){apexDemoArmed=false;apexLastControlAck=0;return;}
      if(stopWire!="")ApexApplyStopLoss(stopWire);
      if(revision>=0){apexVersionedControl=true;apexAppliedControlRevision=revision;}
      return;
   }
   if(!isPlan||n!=8||(parts[7]!="BOTH"&&parts[7]!="OUTLOOK"))return;
   if(controlOnly)
   {
      // Legacy control may carry a plan; revision-capable control never does.
      if(revision>=0||apexVersionedControl||!ApexAcknowledgeControl(true,parts[7]))return;
      if(stopWire!="")ApexApplyStopLoss(stopWire);
   }
   else if((apexVersionedControl&&revision!=apexAppliedControlRevision)||(!apexVersionedControl&&revision>=0))return;
   if(parts[7]!=ApexStrategyName()||!ApexBasketCanStart()||!ApexOutlookOn())return;
`);
  engine = once(engine,
    '   long previousOutlookAt=apexLastOutlookAt;\n   apexLastOutlookAt=at;\n   if(!ApexBasketSave()){apexLastOutlookAt=previousOutlookAt;return;}\n   ApexBasketStart(side,anchor,"CANONICAL_STRONG_OUTLOOK:"+parts[1]);',
    '   ApexBasketStart(side,anchor,"CANONICAL_STRONG_OUTLOOK:"+parts[1],0,at);');
  engine = once(engine, 'const string source,const long pullbackEpisode=0)',
    'const string source,const long pullbackEpisode=0,const long outlookAt=0)');
  engine = once(engine, 'apexBasketVolume=vol;apexEntrySource=source;',
    'apexBasketVolume=vol;apexEntrySource=source;apexPendingOutlookAt=outlookAt;apexPendingPullbackAt=pullbackEpisode;');
  // Preserve the exit-only safety latch even if an earlier send later reconciles.
  engine = once(engine, '   apexBasketUncertain=true;\n   apexEntryDiagnostic="Broker stop-out:',
    '   apexBasketUncertain=true;apexRecoveryExitOnly=true;\n   apexEntryDiagnostic="Broker stop-out:');
  engine = section(engine, 'bool ApexRefreshH1Condition()\n{', 'string ApexMarketConditionBlock()', h1);
  engine = engine.replaceAll('if(!ApexRefreshH1Condition())return "OWNER_H1_CONDITION_UNAVAILABLE";',
    'if(!ApexRefreshH1Condition())return apexH1ReadIssue;');
  // Count the actual synchronized bars in the requested interval. Do not
  // insist on 420 bars: already-known broker session gaps can be legitimate.
  engine = once(engine, '   MqlRates r[];\n   int n=CopyRates(_Symbol,PERIOD_M1,start,stop,r);\n   if(n<=0)return false;\n   asiaHigh=r[0].high;asiaLow=r[0].low;',
    String.raw`   MqlRates r[];
   ArraySetAsSeries(r,false);
   // Request missing history first so the terminal can synchronize it on a cold chart.
   const int n=CopyRates(_Symbol,PERIOD_M1,start,stop,r);
   if(n<=0||!(bool)SeriesInfoInteger(_Symbol,PERIOD_M1,SERIES_SYNCHRONIZED))return false;
   const datetime current=iTime(_Symbol,PERIOD_M1,0);
   const int before=iBarShift(_Symbol,PERIOD_M1,start-1,false);
   const int after=iBarShift(_Symbol,PERIOD_M1,stop,false);
   if(current<=0||before<=after||after<1)return false;
   const datetime firstBar=iTime(_Symbol,PERIOD_M1,before-1);
   const datetime lastBar=iTime(_Symbol,PERIOD_M1,after);
   if(firstBar<start||lastBar>stop||firstBar>lastBar)return false;
   if(n!=before-after||r[0].time!=firstBar||r[n-1].time!=lastBar||
      current!=iTime(_Symbol,PERIOD_M1,0)||!(bool)SeriesInfoInteger(_Symbol,PERIOD_M1,SERIES_SYNCHRONIZED))return false;
   asiaHigh=r[0].high;asiaLow=r[0].low;`);
  engine = once(engine,
    '   if(ApexAsiaRange(utcNow,brokerOffsetSec,asiaHigh,asiaLow)&&bid>=asiaLow&&bid<=asiaHigh)\n      return StringFormat("BLOCK_INSIDE_ASIA_RANGE bid=%.3f asia=%.3f-%.3f",bid,asiaLow,asiaHigh);',
    String.raw`   if(utcNow%86400>=7*3600)
   {
      if(!ApexAsiaRange(utcNow,brokerOffsetSec,asiaHigh,asiaLow))return "WAITING_ASIA_HISTORY";
      if(bid>=asiaLow&&bid<=asiaHigh)
         return StringFormat("BLOCK_INSIDE_ASIA_RANGE bid=%.3f asia=%.3f-%.3f",bid,asiaLow,asiaHigh);
   }`);
  engine = once(engine, 'void ApexBasketConsiderNative()\n{', candidateGate + 'void ApexBasketConsiderNative()\n{');
  engine = section(engine, ' apexBuyScore=buy.score;apexSellScore=sell.score;', 'double entry=chosen.side>0?q.ask:q.bid;', rank);
  engine = once(engine, String.raw` if(ApexBasketStart(chosen.side,entry,"NATIVE_XAUCLOUD_PULLBACK:"+chosen.stage,chosen.episode))
 {
   apexBasketLastSignal=chosen.episode;
   if(!ApexBasketSave()){apexBasketUncertain=true;ApexPullbackDiagnostic("STATE_SAVE_FAILED",chosen.episode);}
 }`, ' ApexBasketStart(chosen.side,entry,"NATIVE_XAUCLOUD_PULLBACK:"+chosen.stage,chosen.episode);');
    engine = once(engine, 'bool ApexBasketInit()\n{', "int apexVirtualLeverage=0;\nbool ApexSupportedAccountCurrency()\n{\n   string currency=AccountInfoString(ACCOUNT_CURRENCY),server=AccountInfoString(ACCOUNT_SERVER);\n   StringToUpper(currency);StringToUpper(server);\n   return currency==\"USD\"||(StringFind(server,\"BYBIT-\")==0&&(currency==\"UST\"||currency==\"USDT\"||currency==\"USDX\"));\n}\nbool ApexVirtualGold(const string symbol)\n{\n   string name=symbol;StringToUpper(name);\n   string profit=SymbolInfoString(symbol,SYMBOL_CURRENCY_PROFIT),server=AccountInfoString(ACCOUNT_SERVER);\n   StringToUpper(profit);StringToUpper(server);\n   return (StringFind(name,\"XAUUSD\")==0||StringFind(name,\"GOLD\")==0)&&\n     (profit==\"USD\"||(StringFind(server,\"BYBIT-\")==0&&(profit==\"UST\"||profit==\"USDT\"||profit==\"USDX\")));\n}\ndouble ApexVirtualCeiling(const double price,const double ceiling)\n{\n   if(apexVirtualLeverage==0)return ceiling;\n   if(!ApexVirtualGold(_Symbol)||price<=0)return 0;\n   double contract=SymbolInfoDouble(_Symbol,SYMBOL_TRADE_CONTRACT_SIZE);\n   if(contract<=0||!MathIsValidNumber(contract))return 0;\n   // Gross gold exposure is counted even when the broker discounts hedges.\n   // Other instruments retain an estimated broker margin reservation.\n   const double equity=AccountInfoDouble(ACCOUNT_EQUITY),free=AccountInfoDouble(ACCOUNT_MARGIN_FREE);\n   if(!MathIsValidNumber(equity)||!MathIsValidNumber(free)||equity<=0||free<=0)return 0;\n   double used=0;\n   for(int i=PositionsTotal()-1;i>=0;i--)\n   {\n      if(PositionGetTicket(i)==0)return 0;\n      string symbol=PositionGetString(POSITION_SYMBOL);\n      MqlTick q;if(!SymbolInfoTick(symbol,q)||q.ask<=0||q.bid<=0)return 0;\n      const double volume=PositionGetDouble(POSITION_VOLUME);\n      if(ApexVirtualGold(symbol))\n      {\n         double size=SymbolInfoDouble(symbol,SYMBOL_TRADE_CONTRACT_SIZE);\n         if(size<=0||!MathIsValidNumber(size))return 0;\n         used+=volume*size*q.ask/apexVirtualLeverage;\n      }\n      else\n      {\n         double margin=0;\n         ENUM_ORDER_TYPE side=PositionGetInteger(POSITION_TYPE)==POSITION_TYPE_BUY?ORDER_TYPE_BUY:ORDER_TYPE_SELL;\n         if(!OrderCalcMargin(side,symbol,volume,side==ORDER_TYPE_BUY?q.ask:q.bid,margin)||!MathIsValidNumber(margin)||margin<0)return 0;\n         used+=margin;\n      }\n   }\n   for(int i=OrdersTotal()-1;i>=0;i--)\n   {\n      if(OrderGetTicket(i)==0)return 0;\n      string symbol=OrderGetString(ORDER_SYMBOL);\n      MqlTick q;if(!SymbolInfoTick(symbol,q)||q.ask<=0)return 0;\n      const double volume=OrderGetDouble(ORDER_VOLUME_CURRENT),orderPrice=OrderGetDouble(ORDER_PRICE_OPEN);\n      if(ApexVirtualGold(symbol))\n      {\n         double size=SymbolInfoDouble(symbol,SYMBOL_TRADE_CONTRACT_SIZE);\n         if(size<=0||!MathIsValidNumber(size))return 0;\n         used+=volume*size*MathMax(q.ask,orderPrice)/apexVirtualLeverage;\n      }\n      else\n      {\n         double margin=0;\n         ENUM_ORDER_TYPE type=(ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE);\n         if(!OrderCalcMargin(type,symbol,volume,orderPrice,margin)||!MathIsValidNumber(margin)||margin<0)return 0;\n         used+=margin;\n      }\n   }\n   double budget=MathMin(free,equity-used);\n   MqlTick current;if(!SymbolInfoTick(_Symbol,current)||current.ask<=0)return 0;\n   // Virtual mode deliberately uses legal minimum-size clips so the basket\n   // can build multiple positions rather than consuming the cap in one order.\n   double clip=MathMin(ceiling,SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN));\n   return MathMax(0,MathMin(clip,budget*apexVirtualLeverage/(MathMax(price,current.ask)*contract)));\n}\n"+'bool ApexBasketInit()\n{');
  engine = once(engine, 'AccountInfoString(ACCOUNT_CURRENCY)!="USD"', '!ApexSupportedAccountCurrency()');
  engine = once(engine, 'requires a USD hedging demo or real account', 'requires a supported USD or Bybit USD-equivalent hedging account');
  engine = once(engine, 'double ApexBasketAffordableVolume(const ENUM_ORDER_TYPE type,const double price,const double ceiling)', 'double ApexBasketAffordableVolume(const ENUM_ORDER_TYPE type,const double price,const double requestedCeiling)');
  engine = once(engine, '   double step=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP);\n   double minimum=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN);', '   double ceiling=ApexVirtualCeiling(price,requestedCeiling);\n   double step=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP);\n   double minimum=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN);');
  engine = once(engine, '   char data[],result[];string headers;', '   payload=StringSubstr(payload,0,StringLen(payload)-1)+StringFormat(",\\"virtualLeverageControl\\":true,\\"virtualLeverage\\":%d}",apexVirtualLeverage);\n   char data[],result[];string headers;');
  engine = once(engine, "   const bool isNone=n>=2&&parts[0]==\"NONE\";", "   int leverageWire=-1;\n   if(n>0&&StringFind(parts[n-1],\"LEV:\")==0)\n   {\n      string value=StringSubstr(parts[n-1],4);\n      if(value!=\"0\"&&value!=\"100\"&&value!=\"200\"&&value!=\"500\"){apexDemoArmed=false;apexLastControlAck=0;return;}\n      leverageWire=(int)StringToInteger(value);n--;\n   }\n   if(leverageWire<0){apexDemoArmed=false;apexLastControlAck=0;return;}\n   const bool isNone=n>=2&&parts[0]==\"NONE\";");
  engine = once(engine, '       if(stopWire!="")ApexApplyStopLoss(stopWire);\n       if(revision>=0)', '       if(stopWire!="")ApexApplyStopLoss(stopWire);\n       if(leverageWire>=0)apexVirtualLeverage=leverageWire;\n       if(revision>=0)');
  engine = once(engine, '   if(parts[7]!=ApexStrategyName()||!ApexBasketCanStart()||!ApexOutlookOn())return;', '   if(leverageWire>=0&&leverageWire!=apexVirtualLeverage)return;\n   if(parts[7]!=ApexStrategyName()||!ApexBasketCanStart()||!ApexOutlookOn())return;');
  return {...files,'Apex-V4.mq5':Buffer.from(source),'Apex-V4-Engine.mqh':Buffer.from(engine)};
}

export async function generateApexV4119(upstream, destination) {
  const work=await mkdtemp(join(tmpdir(),'apex-v4119-'));
  try {
    const base=await generateApexV4118(upstream,work);
    const files={};
    for(const [name, digest] of Object.entries(base.productionSources)){
      files[name]=await readFile(join(work,name));
      if(hash(files[name])!==digest)throw Error('4.118 source digest mismatch: '+name);
    }
    files['Apex4-DealReceipts.mqh']=await readFile(new URL('../ea/Apex4-DealReceipts.mqh',import.meta.url));
    const candidate=applyApexV4119(files);
    for(const [name, bytes] of Object.entries(candidate)){
      const output=join(destination,name);await mkdir(dirname(output),{recursive:true});await writeFile(output,bytes);
    }
    const receipt={product:'Apex V4',eaVersion,status:'UNPUBLISHED_SOURCE_CANDIDATE',filename:'Apex-V4.ex5',
      base:{eaVersion:base.eaVersion,productionSources:base.productionSources},
      productionSources:Object.fromEntries(Object.entries(candidate).map(([name, bytes])=>[name,hash(bytes)]))};
    await writeFile(join(destination,'Apex-V4.source.json'),JSON.stringify(receipt,null,2)+'\n');
    return receipt;
  } finally {await rm(work,{recursive:true,force:true});}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [source,output]=process.argv.slice(2);
  if(!source||!output||resolve(source)===resolve(output))
    throw Error('Usage: node scripts/build-apex-v4-119.mjs <pinned XauCloud ea_code> <candidate output directory>');
  console.log(JSON.stringify(await generateApexV4119(resolve(source),resolve(output)),null,2));
}
