// Apex V4 Shadow - Strategy Tester only.
// Runs the unchanged production signal logic, sends nothing to the broker and
// simulates every basket the bot would have opened on virtual accounts.
// Generated into Apex-V4-Shadow.mq5 by scripts/build-apex-v4-shadow.mjs.
// See docs/APEX_V4_SHADOW_MODE.md.
#include "Apex-V4-Shadow-Core.mqh"
#include "Apex-V4-Shadow-Receipt.mqh"

input group "Apex V4 Shadow (Strategy Tester only)"
input string InpShadowRunTag = "";                 // Run folder under ApexShadow\ (empty = <symbol>_<first tick date>)
input string InpShadowLeverages = "500";           // 1-6 leverages; the first is the LIVE (primary) profile
input double InpShadowStartEquity = 1000.0;        // Starting balance of every account (USD)
input double InpShadowStopOutLevel = -1.0;         // Stop-out margin level % (-1 = tester account's)
input double InpShadowCommissionPerLotSide = 0.0;  // USD per lot on each fill and each close
input bool   InpShadowSwap = true;                 // Apply the symbol's swap at server rollover
input bool   InpShadowMirror = true;               // Also simulate the opposite direction (control)
input bool   InpShadowLiveGating = true;           // true = live-identical trade list (default)
input bool   InpShadowLogCandidates = true;         // Write candidates.csv (one row per closed M1 bar)
input bool   InpShadowLogFills = false;            // Write every simulated fill to fills.csv
input int    InpShadowPathHorizonMinutes = 480;    // How long to track each signal's price path
input int    InpShadowMaxOpenBaskets = 400;        // Cap on concurrent IND/MIRROR baskets

#define SHADOW_BOOK_LIVE 0
#define SHADOW_BOOK_SEQ 1
#define SHADOW_BOOK_IND 2
#define SHADOW_BOOK_MIRROR 3
#define SHADOW_MAX_PROFILES 6
#define SHADOW_TICK_RING 65536

const double SHADOW_FAV_LEVELS[8]={1,2,3,4,5,6,8,10};
const double SHADOW_ADV_LEVELS[11]={1,2,3,4,5,6,8,10,15,20,30};

//------------------------------------------------------------------ state
struct ShadowSlot
{
   bool   active;
   int    book;
   int    profile;
   long   sid;
   long   sigMs;
   long   lastMs;
   int    lastDay;
   bool   rollover;
   bool   weekend;
   double maxSpread;
   long   soMs;
   double soPrice;
   double soSpread;
   int    soTicks1m;
   double soMove60;
};

struct ShadowAccount
{
   double balance;
   double peak;
   double maxDdPct;
   int    ruins;
   int    slot;      // open basket slot or -1
   int    baskets;
   long   lastEndMs;
};

struct ShadowPath
{
   bool   active;
   long   sid;
   int    side;
   double anchor;
   long   startMs;
   long   endMs;
   long   lastMs;
   int    lastDay;
   double mfe;
   double mae;
   long   tMfe;
   long   tMae;
   long   tFav[8];
   long   tAdv[11];
   double maxSpread;
   bool   rollover;
   bool   weekend;
};

struct ShadowCap
{
   bool   hasClass;
   bool   hasScore;
   string type;
   int    reversalHits;
   bool   reclaimSeen;
   bool   structBroken;
   bool   immediateConfirm;
   string oldTrendBias;
   string freshStructureBias;
   double m10atr;
   int    comp[13];
   bool   continuation;
   bool   correction;
   bool   oppositeImpulse;
   int    score;
   string stage;
   double depth;
   double recovery;
   double room;
   long   episode;
   double fr[52];
};

struct ShadowMkt
{
   bool   ok;
   int    utcHour,utcMinute,utcWeekday,utcDom,daysToMonthEnd,minutesSinceMidnight;
   bool   hasDay;
   double dayOpen,dayHigh,dayLow,dayRange,distDayHigh,distDayLow,dayChange;
   bool   hasAdr;
   double dayRangeVsAdr20;
   bool   hasPrev;
   double prevHigh,prevLow,prevClose,distPrevHigh,distPrevLow;
   int    abovePrevHigh,belowPrevLow;
   bool   hasAsia;
   double asiaHigh,asiaLow,asiaSize;
   string priceVsAsia;
   int    h4Trend,d1Trend,tradeWithH4,tradeWithD1;
   bool   hasH1Gap;
   double h1EmaGap,h4EmaGap;
   double atrM1,atrM5,atrH1,atrD1;
   bool   hasAtrPct;
   double atrM5Pct20d;
   double range15,range60,chg5,chg15,chg60;
   int    m1With15;
   int    ticks1m,ticks5m;
   bool   hasTickVol;
   double tickVolRatio;
   double spreadNow,spreadAvg60,spreadMax60,spreadVsAvg;
   double round10,round50,round100;
};

struct ShadowSig
{
   long   sid;
   string source;
   string sourceDetail;
   long   episode;
   long   ms;
   int    side;
   double anchor,bid,ask;
   bool   hasCand;
   int    buyScore,sellScore,chosenScore;
   bool   buyValid,sellValid;
   string stage;
   double depth,recovery,room;
   double minsPrevSignal,minsPrevLiveEnd;
   bool   hasPrevSignal,hasPrevLiveEnd;
   int    live;
   int    seqTaken[SHADOW_MAX_PROFILES];
};

bool   g_shReady=false,g_shFirstTick=true,g_shCalibrated=false,g_shSwapOn=false,g_shFailed=false;
string g_shDir="",g_shTag="";
int    g_shProfiles=0;
double g_shLev[SHADOW_MAX_PROFILES];
ShadowSpec g_shSpec[SHADOW_MAX_PROFILES];
ShadowAccount g_shAcct[SHADOW_MAX_PROFILES];
ShadowBasket g_shBaskets[];
ShadowSlot g_shSlots[];
int    g_shSlotCount=0,g_shAuxOpen=0;
ShadowPath g_shPaths[];
ShadowCap g_shCap[2];
long   g_shNextSid=1;
long   g_shFirstMs=0,g_shLastMs=0,g_shLastSignalMs=-1;
int    g_shLastDay=-1;
long   g_shPrevTickMs=0;
double g_shSoLevel=0,g_shK=0;
string g_shSwapNote="";
long   g_shDropped=0,g_shPosCapEvents=0,g_shLiveRejected=0;
long   g_shCounts[4][10];
int    g_hSig=INVALID_HANDLE,g_hOut=INVALID_HANDLE,g_hPath=INVALID_HANDLE,g_hCand=INVALID_HANDLE,g_hFill=INVALID_HANDLE,g_hEvt=INVALID_HANDLE;
datetime g_shLastFlushBar=0,g_shLastCandBar=0;
// Tick ring (ticks already seen) and per-minute spread ring.
long   g_shTickMs[SHADOW_TICK_RING];
double g_shTickBid[SHADOW_TICK_RING];
double g_shTickAsk[SHADOW_TICK_RING];
long   g_shTickN=0;
long   g_shSpMinute[60];
double g_shSpSum[60],g_shSpMax[60];
long   g_shSpCnt[60];
// Cached per closed bar (deterministic: keyed by bar time).
datetime g_shAtrPctBar=0,g_shTickVolBar=0;
double g_shAtrPct=-1,g_shTickVolMedian=-1;

//------------------------------------------------------------------ text helpers
string ShadowClean(string s)
{
   StringReplace(s,",",";");StringReplace(s,"\"","'");
   StringReplace(s,"\r"," ");StringReplace(s,"\n"," ");
   return s;
}
string ShadowIso(const long ms)
{
   MqlDateTime t;TimeToStruct((datetime)(ms/1000),t);
   return StringFormat("%04d-%02d-%02dT%02d:%02d:%02d.%03d",t.year,t.mon,t.day,t.hour,t.min,t.sec,(int)(ms%1000));
}
string ShadowD(const double v,const int digits=5){return DoubleToString(v,digits);}
string ShadowB(const bool v){return v?"1":"0";}
string ShadowSecs(const long fromMs,const long toMs){return toMs<0||fromMs<0?"":DoubleToString((toMs-fromMs)/1000.0,3);}
string ShadowBookName(const int book){return book==SHADOW_BOOK_LIVE?"LIVE":book==SHADOW_BOOK_SEQ?"SEQ":book==SHADOW_BOOK_IND?"IND":"MIRROR";}
string ShadowResultName(const int r)
{
   switch(r)
   {
      case SHADOW_RES_WIN: return "WIN";
      case SHADOW_RES_WIN_AFTER_STOPOUT: return "WIN_AFTER_STOPOUT";
      case SHADOW_RES_BLOWN: return "BLOWN";
      case 4: return "OPEN_AT_END";
      case 5: return "NOT_FILLED";
      case 6: return "REJECT_WINDOW";
      case 7: return "REJECT_INVALID_VOLUME";
      case 8: return "REJECT_TARGET_PASSED";
      case 9: return "REJECT_LIVE_BUSY";
   }
   return "UNKNOWN";
}
int ShadowRejectResult(const int code){return code==SHADOW_REJECT_WINDOW?6:code==SHADOW_REJECT_INVALID_VOLUME?7:8;}

// Column builder: the header and every row are produced by the same code
// path, so a header can never drift from its rows.
bool   g_shHdrMode=false;
string g_shHdr="",g_shRow="";
void ShadowCol(const string name,const string value)
{
   if(g_shHdrMode){g_shHdr+=(g_shHdr==""?"":",")+name;return;}
   g_shRow+=(g_shRow==""?"":",")+value;
}
void ShadowColsBegin(const bool header){g_shHdrMode=header;g_shHdr="";g_shRow="";}
void ShadowWrite(const int h,const string line){if(h!=INVALID_HANDLE)FileWriteString(h,line+"\r\n");}

//------------------------------------------------------------------ tick and spread rings
void ShadowRingPush(const MqlTick &q)
{
   int i=(int)(g_shTickN%SHADOW_TICK_RING);
   g_shTickMs[i]=q.time_msc;g_shTickBid[i]=q.bid;g_shTickAsk[i]=q.ask;g_shTickN++;
   long minute=q.time_msc/60000;int m=(int)(minute%60);
   double spread=q.ask-q.bid;
   if(g_shSpMinute[m]!=minute){g_shSpMinute[m]=minute;g_shSpSum[m]=0;g_shSpMax[m]=0;g_shSpCnt[m]=0;}
   g_shSpSum[m]+=spread;g_shSpCnt[m]++;if(spread>g_shSpMax[m])g_shSpMax[m]=spread;
}
int ShadowTicksSince(const long ms,const long windowMs)
{
   int n=0;
   for(long j=g_shTickN-1;j>=0&&j>=g_shTickN-SHADOW_TICK_RING;j--)
   {
      if(g_shTickMs[(int)(j%SHADOW_TICK_RING)]<=ms-windowMs)break;
      n++;
   }
   return n;
}
// Bid of the last tick at or before ms-windowMs (0 if not in the ring).
double ShadowBidAgo(const long ms,const long windowMs)
{
   for(long j=g_shTickN-1;j>=0&&j>=g_shTickN-SHADOW_TICK_RING;j--)
   {
      int i=(int)(j%SHADOW_TICK_RING);
      if(g_shTickMs[i]<=ms-windowMs)return g_shTickBid[i];
   }
   return 0;
}
void ShadowSpreadStats(const long ms,double &avg,double &mx)
{
   long now=ms/60000;double sum=0;long cnt=0;mx=0;
   for(int m=0;m<60;m++)
   {
      if(g_shSpCnt[m]<=0||g_shSpMinute[m]<=now-60||g_shSpMinute[m]>now)continue;
      sum+=g_shSpSum[m];cnt+=g_shSpCnt[m];if(g_shSpMax[m]>mx)mx=g_shSpMax[m];
   }
   avg=cnt>0?sum/cnt:0;
}

//------------------------------------------------------------------ captures (hooks E1, E2, E3)
int ShadowCapIndex(const int dir){return dir>0?0:1;}
void ApexShadowCaptureClass(const int dir,const double atr,const XAU_SetupClassification &c)
{
   int i=ShadowCapIndex(dir);
   g_shCap[i].hasClass=true;g_shCap[i].hasScore=false;
   g_shCap[i].type=EnumToString(c.type);
   g_shCap[i].reversalHits=c.reversalHits;g_shCap[i].reclaimSeen=c.reclaimSeen;
   g_shCap[i].structBroken=c.structBroken;g_shCap[i].immediateConfirm=c.immediateConfirm;
   g_shCap[i].oldTrendBias=c.oldTrendBias;g_shCap[i].freshStructureBias=c.freshStructureBias;
   g_shCap[i].m10atr=atr;
   g_shCap[i].score=0;g_shCap[i].stage="";g_shCap[i].depth=0;g_shCap[i].recovery=0;g_shCap[i].room=0;g_shCap[i].episode=0;
   ArrayInitialize(g_shCap[i].comp,0);ArrayInitialize(g_shCap[i].fr,0);
}
void ShadowCaptureFrame(const int i,const int slot,const ApexClassroomFrame &f)
{
   int b=slot*13;
   g_shCap[i].fr[b+0]=f.trend;g_shCap[i].fr[b+1]=f.atr;g_shCap[i].fr[b+2]=f.pressure;
   g_shCap[i].fr[b+3]=f.acceleration;g_shCap[i].fr[b+4]=f.momentum;g_shCap[i].fr[b+5]=f.extension;
   g_shCap[i].fr[b+6]=f.rsi;g_shCap[i].fr[b+7]=f.sweptHigh?1:0;g_shCap[i].fr[b+8]=f.sweptLow?1:0;
   g_shCap[i].fr[b+9]=f.upperRejection?1:0;g_shCap[i].fr[b+10]=f.lowerRejection?1:0;
   g_shCap[i].fr[b+11]=f.brokeUp?1:0;g_shCap[i].fr[b+12]=f.brokeDown?1:0;
}
void ApexShadowCaptureScore(const int dir,const bool continuation,const bool correction,const bool higher,const bool mid,
   const bool local,const bool momentum,const bool pressure,const bool acceleration,const bool sweep,const bool rejection,
   const bool divergence,const bool reclaim,const bool nativeAgrees,const bool oppositeImpulse,const XAU_SetupClassification &c,
   const ApexClassroomFrame &m1,const ApexClassroomFrame &m5,const ApexClassroomFrame &m15,const ApexClassroomFrame &h1,
   const ApexPullbackCandidate &p)
{
   int i=ShadowCapIndex(dir);
   g_shCap[i].hasScore=true;
   // Same weights as the production score line; stored as earned points.
   g_shCap[i].comp[0]=higher?2:0;g_shCap[i].comp[1]=mid?1:0;g_shCap[i].comp[2]=local?1:0;
   g_shCap[i].comp[3]=momentum?1:0;g_shCap[i].comp[4]=pressure?1:0;g_shCap[i].comp[5]=acceleration?1:0;
   g_shCap[i].comp[6]=sweep?2:0;g_shCap[i].comp[7]=rejection?1:0;g_shCap[i].comp[8]=divergence?1:0;
   g_shCap[i].comp[9]=reclaim?2:0;g_shCap[i].comp[10]=nativeAgrees?1:0;g_shCap[i].comp[11]=c.immediateConfirm?1:0;
   g_shCap[i].comp[12]=correction?2:0;
   g_shCap[i].continuation=continuation;g_shCap[i].correction=correction;g_shCap[i].oppositeImpulse=oppositeImpulse;
   g_shCap[i].score=p.score;g_shCap[i].stage=p.stage;g_shCap[i].depth=p.depth;g_shCap[i].recovery=p.recovery;
   g_shCap[i].room=p.room;g_shCap[i].episode=(long)p.episode;
   ShadowCaptureFrame(i,0,m1);ShadowCaptureFrame(i,1,m5);ShadowCaptureFrame(i,2,m15);ShadowCaptureFrame(i,3,h1);
}
const string SHADOW_COMP_NAMES[13]={"c_higher","c_mid","c_local","c_momentum","c_pressure","c_acceleration","c_sweep","c_rejection","c_divergence","c_reclaim","c_native_agrees","c_immediate_confirm","c_correction"};
const string SHADOW_FRAME_FIELDS[13]={"trend","atr","pressure","acceleration","momentum","extension","rsi","sweptHigh","sweptLow","upperRejection","lowerRejection","brokeUp","brokeDown"};
const string SHADOW_FRAMES[4]={"m1","m5","m15","h1"};
void ShadowCapCols(const string prefix,const ShadowCap &c,const bool withFrames)
{
   ShadowCol(prefix+"setup_type",c.hasClass?c.type:"");
   ShadowCol(prefix+"reversal_hits",c.hasClass?IntegerToString(c.reversalHits):"");
   ShadowCol(prefix+"reclaim_seen",c.hasClass?ShadowB(c.reclaimSeen):"");
   ShadowCol(prefix+"struct_broken",c.hasClass?ShadowB(c.structBroken):"");
   ShadowCol(prefix+"immediate_confirm",c.hasClass?ShadowB(c.immediateConfirm):"");
   ShadowCol(prefix+"old_trend_bias",c.hasClass?ShadowClean(c.oldTrendBias):"");
   ShadowCol(prefix+"fresh_structure_bias",c.hasClass?ShadowClean(c.freshStructureBias):"");
   ShadowCol(prefix+"m10_atr",c.hasClass?ShadowD(c.m10atr,5):"");
   for(int k=0;k<13;k++)ShadowCol(prefix+SHADOW_COMP_NAMES[k],c.hasScore?IntegerToString(c.comp[k]):"");
   ShadowCol(prefix+"continuation",c.hasScore?ShadowB(c.continuation):"");
   ShadowCol(prefix+"opposite_impulse",c.hasScore?ShadowB(c.oppositeImpulse):"");
   if(!withFrames)return;
   for(int f=0;f<4;f++)
      for(int k=0;k<13;k++)
         ShadowCol(prefix+SHADOW_FRAMES[f]+"_"+SHADOW_FRAME_FIELDS[k],c.hasScore?ShadowD(c.fr[f*13+k],5):"");
}
void ApexShadowLogAssessment(const MqlTick &q,const ApexPullbackCandidate &buy,const ApexPullbackCandidate &sell)
{
   if(!g_shReady||!InpShadowLogCandidates||g_hCand==INVALID_HANDLE)return;
   datetime bar=iTime(_Symbol,PERIOD_M1,0);
   if(bar==g_shLastCandBar)return;
   g_shLastCandBar=bar;
   ShadowColsBegin(false);
   ShadowCandidateCols(q,buy,sell);
   ShadowWrite(g_hCand,g_shRow);
}
void ShadowCandidateCols(const MqlTick &q,const ApexPullbackCandidate &buy,const ApexPullbackCandidate &sell)
{
   ShadowCol("broker_time_ms",IntegerToString(q.time_msc));
   ShadowCol("broker_time_iso",ShadowIso(q.time_msc));
   ShadowCol("bid",ShadowD(q.bid,_Digits));ShadowCol("ask",ShadowD(q.ask,_Digits));
   ShadowCol("buy_valid",ShadowB(buy.valid));ShadowCol("buy_score",IntegerToString(buy.score));
   ShadowCol("buy_stage",ShadowClean(buy.stage));ShadowCol("buy_reason",ShadowClean(buy.reason));
   ShadowCapCols("buy_",g_shCap[0],false);
   ShadowCol("sell_valid",ShadowB(sell.valid));ShadowCol("sell_score",IntegerToString(sell.score));
   ShadowCol("sell_stage",ShadowClean(sell.stage));ShadowCol("sell_reason",ShadowClean(sell.reason));
   ShadowCapCols("sell_",g_shCap[1],false);
}

//------------------------------------------------------------------ market condition at entry (no look-ahead)
// Every CopyRates/CopyBuffer below starts at index 1: closed bars only.
double ShadowAtr14(const MqlRates &r[],const int n)
{
   if(n<15)return 0;
   double s=0;
   for(int i=n-14;i<n;i++)s+=MathMax(r[i].high-r[i].low,MathMax(MathAbs(r[i].high-r[i-1].close),MathAbs(r[i].low-r[i-1].close)));
   return s/14.0;
}
// EMA fast(50) vs slow(200) of closed bars; returns sign and fills the $ gap.
int ShadowEmaTrend(const ENUM_TIMEFRAMES tf,const int count,double &gap)
{
   MqlRates r[];ArraySetAsSeries(r,false);gap=0;
   int n=CopyRates(_Symbol,tf,1,count,r); // closed bars only
   if(n<50)return 0;
   double f=r[0].close,s=r[0].close;
   for(int i=1;i<n;i++){f=r[i].close*(2.0/51.0)+f*(49.0/51.0);s=r[i].close*(2.0/201.0)+s*(199.0/201.0);}
   gap=f-s;
   return gap>0?1:gap<0?-1:0;
}
long ShadowDayIndex(const long utc){return utc>=0?utc/86400:(utc-86399)/86400;}
double ShadowAtrPct20d()
{
   datetime bar=iTime(_Symbol,PERIOD_M5,1);
   if(bar==g_shAtrPctBar)return g_shAtrPct;
   g_shAtrPctBar=bar;g_shAtrPct=-1;
   MqlRates r[];ArraySetAsSeries(r,false);
   int n=CopyRates(_Symbol,PERIOD_M5,1,5760+15,r); // closed bars only
   if(n<15+288)return g_shAtrPct;
   double tr[];ArrayResize(tr,n);tr[0]=r[0].high-r[0].low;
   for(int i=1;i<n;i++)tr[i]=MathMax(r[i].high-r[i].low,MathMax(MathAbs(r[i].high-r[i-1].close),MathAbs(r[i].low-r[i-1].close)));
   double sum=0;for(int i=n-14;i<n;i++)sum+=tr[i];
   double cur=sum/14.0;
   int below=0,total=0;double win=0;
   for(int i=1;i<n;i++)
   {
      win+=tr[i];if(i>14)win-=tr[i-14];
      if(i<14)continue;
      total++;if(win/14.0<=cur+1e-12)below++;
   }
   if(total>0)g_shAtrPct=100.0*below/total;
   return g_shAtrPct;
}
int ShadowFindBar(const MqlRates &r[],const int n,const datetime t)
{
   int lo=0,hi=n-1;
   while(lo<=hi){int m=(lo+hi)/2;if(r[m].time==t)return m;if(r[m].time<t)lo=m+1;else hi=m-1;}
   return -1;
}
// Median tick volume of the same 5 broker minutes over the last 20 trading days.
double ShadowTickVolMedian()
{
   datetime bar=iTime(_Symbol,PERIOD_M1,1);
   if(bar==g_shTickVolBar)return g_shTickVolMedian;
   g_shTickVolBar=bar;g_shTickVolMedian=-1;
   MqlRates r[];ArraySetAsSeries(r,false);
   int n=CopyRates(_Symbol,PERIOD_M1,1,29*1440,r); // closed bars only
   if(n<10)return g_shTickVolMedian;
   double sums[];int days=0;ArrayResize(sums,0);
   for(int d=1;d<=28&&days<20;d++)
   {
      double s=0;int found=0;
      for(int k=0;k<5;k++)
      {
         int j=ShadowFindBar(r,n,(datetime)(r[n-1-k].time-d*86400));
         if(j>=0){s+=(double)r[j].tick_volume;found++;}
      }
      if(found==5){ArrayResize(sums,days+1);sums[days++]=s;}
   }
   if(days<5)return g_shTickVolMedian;
   ArraySort(sums);
   g_shTickVolMedian=days%2==1?sums[days/2]:(sums[days/2-1]+sums[days/2])/2.0;
   return g_shTickVolMedian;
}
double ShadowRoundDist(const double px,const double unit){double r=MathRound(px/unit)*unit;return MathAbs(px-r);}
void ShadowComputeMarket(const int side,const MqlTick &q,ShadowMkt &m)
{
   ZeroMemory(m);m.priceVsAsia="";
   long offset=(long)InpApexReplayBrokerUtcOffsetMinutes*60;
   long utc=(long)ApexEntryUtcNow();
   MqlDateTime u;TimeToStruct((datetime)utc,u);
   m.utcHour=u.hour;m.utcMinute=u.min;m.utcWeekday=u.day_of_week;m.utcDom=u.day;
   m.minutesSinceMidnight=u.hour*60+u.min;
   MqlDateTime nx=u;nx.day=1;nx.hour=0;nx.min=0;nx.sec=0;nx.mon++;if(nx.mon>12){nx.mon=1;nx.year++;}
   m.daysToMonthEnd=(int)((StructToTime(nx)-1-utc)/86400);
   double px=q.bid;
   long today=ShadowDayIndex(utc),dayStart=today*86400;
   // Today so far, Asian range, recent ranges and momentum from closed M1 bars plus the current bid.
   MqlRates one[];ArraySetAsSeries(one,false);
   int n1=CopyRates(_Symbol,PERIOD_M1,1,1500,one); // closed bars only
   if(n1>=61)
   {
      bool started=false;double ah=0,al=0;bool asia=false;
      for(int i=0;i<n1;i++)
      {
         long bu=(long)one[i].time-offset;
         if(bu<dayStart)continue;
         if(!started){m.dayOpen=one[i].open;m.dayHigh=one[i].high;m.dayLow=one[i].low;started=true;}
         m.dayHigh=MathMax(m.dayHigh,one[i].high);m.dayLow=MathMin(m.dayLow,one[i].low);
         if(bu<dayStart+7*3600){if(!asia){ah=one[i].high;al=one[i].low;asia=true;}ah=MathMax(ah,one[i].high);al=MathMin(al,one[i].low);}
      }
      if(started)
      {
         m.hasDay=true;m.dayHigh=MathMax(m.dayHigh,px);m.dayLow=MathMin(m.dayLow,px);
         m.dayRange=m.dayHigh-m.dayLow;m.distDayHigh=m.dayHigh-px;m.distDayLow=px-m.dayLow;m.dayChange=side*(px-m.dayOpen);
      }
      if(asia&&utc>=dayStart+7*3600)
      {
         m.hasAsia=true;m.asiaHigh=ah;m.asiaLow=al;m.asiaSize=ah-al;
         m.priceVsAsia=px>ah?"ABOVE":px<al?"BELOW":"INSIDE";
      }
      double h15=one[n1-15].high,l15=one[n1-15].low,h60=one[n1-60].high,l60=one[n1-60].low;
      for(int i=n1-60;i<n1;i++){h60=MathMax(h60,one[i].high);l60=MathMin(l60,one[i].low);if(i>=n1-15){h15=MathMax(h15,one[i].high);l15=MathMin(l15,one[i].low);}}
      m.range15=h15-l15;m.range60=h60-l60;
      m.chg5=side*(px-one[n1-5].open);m.chg15=side*(px-one[n1-15].open);m.chg60=side*(px-one[n1-60].open);
      for(int i=n1-15;i<n1;i++)if(side*(one[i].close-one[i].open)>0)m.m1With15++;
      m.atrM1=ShadowAtr14(one,n1);
   }
   // Yesterday and the 20-day average daily range from closed M5 bars.
   MqlRates five[];ArraySetAsSeries(five,false);
   int n5=CopyRates(_Symbol,PERIOD_M5,1,30*288,five); // closed bars only
   if(n5>15)
   {
      m.atrM5=ShadowAtr14(five,n5);
      long ids[];double dh[],dl[],dc[];int nd=0;
      for(int i=0;i<n5;i++)
      {
         long d=ShadowDayIndex((long)five[i].time-offset);
         if(d>=today)break;
         if(nd==0||ids[nd-1]!=d)
         {
            nd++;ArrayResize(ids,nd);ArrayResize(dh,nd);ArrayResize(dl,nd);ArrayResize(dc,nd);
            ids[nd-1]=d;dh[nd-1]=five[i].high;dl[nd-1]=five[i].low;
         }
         dh[nd-1]=MathMax(dh[nd-1],five[i].high);dl[nd-1]=MathMin(dl[nd-1],five[i].low);dc[nd-1]=five[i].close;
      }
      if(nd>0)
      {
         m.hasPrev=true;m.prevHigh=dh[nd-1];m.prevLow=dl[nd-1];m.prevClose=dc[nd-1];
         m.distPrevHigh=m.prevHigh-px;m.distPrevLow=px-m.prevLow;
         m.abovePrevHigh=px>m.prevHigh?1:0;m.belowPrevLow=px<m.prevLow?1:0;
      }
      if(nd>=5&&m.hasDay)
      {
         double s=0;int c=0;
         for(int i=nd-1;i>=0&&c<20;i--){s+=dh[i]-dl[i];c++;}
         if(s>0){m.hasAdr=true;m.dayRangeVsAdr20=m.dayRange/(s/c);}
      }
   }
   m.atrM5Pct20d=ShadowAtrPct20d();m.hasAtrPct=m.atrM5Pct20d>=0;
   MqlRates hr[];ArraySetAsSeries(hr,false);
   int nh=CopyRates(_Symbol,PERIOD_H1,1,20,hr); // closed bars only
   m.atrH1=ShadowAtr14(hr,nh);
   MqlRates dr[];ArraySetAsSeries(dr,false);
   int ndr=CopyRates(_Symbol,PERIOD_D1,1,20,dr); // closed bars only
   m.atrD1=ShadowAtr14(dr,ndr);
   // Trend: H1 from the bot's own EMA handles (index 1 = last closed bar);
   // H4 and D1 from closed bars (the bot's *_H4 handles run on M10).
   double f1[1],s1[1];
   if(CopyBuffer(hEMAFast_H1,0,1,1,f1)==1&&CopyBuffer(hEMASlow_H1,0,1,1,s1)==1){m.hasH1Gap=true;m.h1EmaGap=f1[0]-s1[0];} // closed bar only
   double g4=0,gd=0;
   m.h4Trend=ShadowEmaTrend(PERIOD_H4,800,g4);m.h4EmaGap=g4;
   m.d1Trend=ShadowEmaTrend(PERIOD_D1,400,gd);
   m.tradeWithH4=m.h4Trend==side?1:0;m.tradeWithD1=m.d1Trend==side?1:0;
   // Activity and spread from ticks already seen.
   m.ticks1m=ShadowTicksSince(q.time_msc,60000);m.ticks5m=ShadowTicksSince(q.time_msc,300000);
   double med=ShadowTickVolMedian();
   if(med>0&&n1>=5)
   {
      double cur=0;for(int i=n1-5;i<n1;i++)cur+=(double)one[i].tick_volume;
      m.hasTickVol=true;m.tickVolRatio=cur/med;
   }
   m.spreadNow=q.ask-q.bid;
   ShadowSpreadStats(q.time_msc,m.spreadAvg60,m.spreadMax60);
   m.spreadVsAvg=m.spreadAvg60>0?m.spreadNow/m.spreadAvg60:0;
   m.round10=ShadowRoundDist(px,10);m.round50=ShadowRoundDist(px,50);m.round100=ShadowRoundDist(px,100);
   m.ok=true;
}
string ShadowOpt(const bool has,const double v,const int d=5){return has?ShadowD(v,d):"";}
void ShadowMktCols(const ShadowMkt &m)
{
   ShadowCol("utc_hour",IntegerToString(m.utcHour));ShadowCol("utc_minute",IntegerToString(m.utcMinute));
   ShadowCol("utc_weekday",IntegerToString(m.utcWeekday));ShadowCol("utc_day_of_month",IntegerToString(m.utcDom));
   ShadowCol("days_to_month_end",IntegerToString(m.daysToMonthEnd));ShadowCol("minutes_since_utc_midnight",IntegerToString(m.minutesSinceMidnight));
   ShadowCol("day_open",ShadowOpt(m.hasDay,m.dayOpen,_Digits));ShadowCol("day_high",ShadowOpt(m.hasDay,m.dayHigh,_Digits));
   ShadowCol("day_low",ShadowOpt(m.hasDay,m.dayLow,_Digits));ShadowCol("day_range",ShadowOpt(m.hasDay,m.dayRange,3));
   ShadowCol("dist_to_day_high",ShadowOpt(m.hasDay,m.distDayHigh,3));ShadowCol("dist_to_day_low",ShadowOpt(m.hasDay,m.distDayLow,3));
   ShadowCol("day_change",ShadowOpt(m.hasDay,m.dayChange,3));ShadowCol("day_range_vs_adr20",ShadowOpt(m.hasAdr,m.dayRangeVsAdr20,4));
   ShadowCol("prev_high",ShadowOpt(m.hasPrev,m.prevHigh,_Digits));ShadowCol("prev_low",ShadowOpt(m.hasPrev,m.prevLow,_Digits));
   ShadowCol("prev_close",ShadowOpt(m.hasPrev,m.prevClose,_Digits));ShadowCol("dist_to_prev_high",ShadowOpt(m.hasPrev,m.distPrevHigh,3));
   ShadowCol("dist_to_prev_low",ShadowOpt(m.hasPrev,m.distPrevLow,3));
   ShadowCol("above_prev_high",m.hasPrev?IntegerToString(m.abovePrevHigh):"");ShadowCol("below_prev_low",m.hasPrev?IntegerToString(m.belowPrevLow):"");
   ShadowCol("asia_high",ShadowOpt(m.hasAsia,m.asiaHigh,_Digits));ShadowCol("asia_low",ShadowOpt(m.hasAsia,m.asiaLow,_Digits));
   ShadowCol("asia_size",ShadowOpt(m.hasAsia,m.asiaSize,3));ShadowCol("price_vs_asia",m.priceVsAsia);
   ShadowCol("h4_trend",IntegerToString(m.h4Trend));ShadowCol("d1_trend",IntegerToString(m.d1Trend));
   ShadowCol("h1_ema_gap",ShadowOpt(m.hasH1Gap,m.h1EmaGap,3));ShadowCol("h4_ema_gap",ShadowD(m.h4EmaGap,3));
   ShadowCol("trade_with_h4",IntegerToString(m.tradeWithH4));ShadowCol("trade_with_d1",IntegerToString(m.tradeWithD1));
   ShadowCol("atr_m1",ShadowD(m.atrM1,4));ShadowCol("atr_m5",ShadowD(m.atrM5,4));ShadowCol("atr_h1",ShadowD(m.atrH1,4));ShadowCol("atr_d1",ShadowD(m.atrD1,4));
   ShadowCol("atr_m5_pct20d",ShadowOpt(m.hasAtrPct,m.atrM5Pct20d,2));
   ShadowCol("range_last_15m",ShadowD(m.range15,3));ShadowCol("range_last_60m",ShadowD(m.range60,3));
   ShadowCol("chg_5m",ShadowD(m.chg5,3));ShadowCol("chg_15m",ShadowD(m.chg15,3));ShadowCol("chg_60m",ShadowD(m.chg60,3));
   ShadowCol("m1_closes_with_trade_15",IntegerToString(m.m1With15));
   ShadowCol("ticks_last_1m",IntegerToString(m.ticks1m));ShadowCol("ticks_last_5m",IntegerToString(m.ticks5m));
   ShadowCol("tickvol_5m_vs_20d",ShadowOpt(m.hasTickVol,m.tickVolRatio,4));
   ShadowCol("spread_now",ShadowD(m.spreadNow,_Digits));ShadowCol("spread_avg_60m",ShadowD(m.spreadAvg60,5));
   ShadowCol("spread_max_60m",ShadowD(m.spreadMax60,_Digits));ShadowCol("spread_vs_avg",ShadowD(m.spreadVsAvg,4));
   ShadowCol("dist_round_10",ShadowD(m.round10,3));ShadowCol("dist_round_50",ShadowD(m.round50,3));ShadowCol("dist_round_100",ShadowD(m.round100,3));
}

//------------------------------------------------------------------ files
bool ShadowOpen(int &h,const string name)
{
   h=FileOpen(g_shDir+name,FILE_COMMON|FILE_WRITE|FILE_TXT|FILE_ANSI);
   if(h==INVALID_HANDLE){Print("APEX_SHADOW cannot open ",g_shDir+name," error=",GetLastError());return false;}
   return true;
}
void ShadowFlush()
{
   if(g_hSig!=INVALID_HANDLE)FileFlush(g_hSig);
   if(g_hOut!=INVALID_HANDLE)FileFlush(g_hOut);
   if(g_hPath!=INVALID_HANDLE)FileFlush(g_hPath);
   if(g_hCand!=INVALID_HANDLE)FileFlush(g_hCand);
   if(g_hFill!=INVALID_HANDLE)FileFlush(g_hFill);
   if(g_hEvt!=INVALID_HANDLE)FileFlush(g_hEvt);
}
void ShadowEvent(const long ms,const string type,const int profile,const int book,const long sid,const string detail)
{
   ShadowWrite(g_hEvt,IntegerToString(ms)+","+ShadowIso(ms)+","+type+","+(profile>=0?DoubleToString(g_shLev[profile],0):"")+","+
      (book>=0?ShadowBookName(book):"")+","+(sid>0?IntegerToString(sid):"")+","+ShadowClean(detail));
}

//------------------------------------------------------------------ signal row
void ShadowSignalCols(const ShadowSig &s,const ShadowCap &c,const ShadowMkt &m)
{
   ShadowCol("signal_id",IntegerToString(s.sid));ShadowCol("run_tag",g_shTag);
   ShadowCol("source",s.source);ShadowCol("source_detail",ShadowClean(s.sourceDetail));
   ShadowCol("episode_broker",s.episode>0?IntegerToString(s.episode):"");
   ShadowCol("broker_time_ms",IntegerToString(s.ms));ShadowCol("broker_time_iso",ShadowIso(s.ms));
   ShadowCol("bot_utc_iso",ShadowIso(s.ms-(long)InpApexReplayBrokerUtcOffsetMinutes*60000));
   ShadowCol("utc_offset_min",IntegerToString(InpApexReplayBrokerUtcOffsetMinutes));
   ShadowCol("side",s.side>0?"BUY":"SELL");
   ShadowCol("anchor",ShadowD(s.anchor,_Digits));ShadowCol("target",ShadowD(s.anchor+s.side*5.0,_Digits));
   ShadowCol("bid",ShadowD(s.bid,_Digits));ShadowCol("ask",ShadowD(s.ask,_Digits));ShadowCol("spread",ShadowD(s.ask-s.bid,_Digits));
   ShadowCol("buy_score",s.hasCand?IntegerToString(s.buyScore):"");ShadowCol("sell_score",s.hasCand?IntegerToString(s.sellScore):"");
   ShadowCol("chosen_score",s.hasCand?IntegerToString(s.chosenScore):"");
   ShadowCol("score_gap",s.hasCand?IntegerToString(s.chosenScore-(s.side>0?s.sellScore:s.buyScore)):"");
   // Distance from the production conflict skip (both valid and |buy-sell|<2); empty unless both sides were valid.
   ShadowCol("conflict_rule_margin",s.hasCand&&s.buyValid&&s.sellValid?IntegerToString((int)MathAbs(s.buyScore-s.sellScore)-2):"");
   ShadowCol("stage",ShadowClean(s.stage));
   ShadowCol("depth",s.hasCand?ShadowD(s.depth,4):"");ShadowCol("recovery",s.hasCand?ShadowD(s.recovery,4):"");
   ShadowCol("room",s.hasCand?ShadowD(s.room,3):"");
   ShadowCapCols("",c,true);
   ShadowCol("m10_pref_dir",IntegerToString(g_m10Decision.preferredDirection));
   ShadowCol("m10_decision_type",EnumToString(g_m10Decision.decisionType));
   ShadowCol("m10_buy_case",ShadowD(g_m10Decision.buyCaseScore,4));ShadowCol("m10_sell_case",ShadowD(g_m10Decision.sellCaseScore,4));
   ShadowCol("m10_confidence",ShadowD(g_m10Decision.confidence,4));ShadowCol("m10_timing_state",ShadowClean(g_m10Decision.timingState));
   ShadowCol("m10_retrace_required",ShadowB(g_m10Decision.retracementRequired));ShadowCol("m10_reason",ShadowClean(g_m10Decision.exactReason));
   ShadowCol("snap_trend_dir",IntegerToString(g_m10Snapshot.trendDirection));ShadowCol("snap_trend_strength",ShadowD(g_m10Snapshot.trendStrength,4));
   ShadowCol("snap_trend_state",ShadowClean(g_m10Snapshot.trendState));ShadowCol("snap_continuation",ShadowD(g_m10Snapshot.continuationScore,4));
   ShadowCol("snap_exhaustion",ShadowD(g_m10Snapshot.exhaustionScore,4));ShadowCol("snap_structure_state",ShadowClean(g_m10Snapshot.structureState));
   ShadowCol("snap_pullback_state",ShadowClean(g_m10Snapshot.pullbackState));ShadowCol("snap_location_state",ShadowClean(g_m10Snapshot.locationState));
   ShadowCol("snap_buy_room_pips",ShadowD(g_m10Snapshot.buyRoomPips,2));ShadowCol("snap_sell_room_pips",ShadowD(g_m10Snapshot.sellRoomPips,2));
   ShadowCol("snap_volatility_state",ShadowClean(g_m10Snapshot.volatilityState));ShadowCol("snap_news_state",ShadowClean(g_m10Snapshot.newsState));
   ShadowCol("minutes_since_prev_signal",s.hasPrevSignal?ShadowD(s.minsPrevSignal,3):"");
   ShadowCol("minutes_since_prev_live_end",s.hasPrevLiveEnd?ShadowD(s.minsPrevLiveEnd,3):"");
   ShadowCol("live",IntegerToString(s.live));
   for(int p=1;p<g_shProfiles;p++)ShadowCol("seq_taken_"+DoubleToString(g_shLev[p],0),IntegerToString(s.seqTaken[p]));
   ShadowMktCols(m);
}

//------------------------------------------------------------------ outcomes
void ShadowOutcomeCols(const long sid,const int profile,const int book,const bool taken,const string reject,const int result,
   const ShadowBasket &b,const ShadowSlot &sl,const long endMs,const double endEquity,const long sigMs)
{
   ShadowCol("signal_id",IntegerToString(sid));ShadowCol("leverage",DoubleToString(g_shLev[profile],0));
   ShadowCol("book",ShadowBookName(book));ShadowCol("taken",ShadowB(taken));ShadowCol("reject_reason",reject);
   ShadowCol("side",b.side>0?"BUY":b.side<0?"SELL":"");ShadowCol("anchor",ShadowD(b.anchor,_Digits));
   ShadowCol("start_equity",ShadowD(b.startBalance,2));ShadowCol("clip",ShadowD(b.clip,2));
   ShadowCol("result",ShadowResultName(result));
   ShadowCol("end_time_ms",IntegerToString(endMs));ShadowCol("end_time_iso",ShadowIso(endMs));
   ShadowCol("seconds_to_result",ShadowSecs(sigMs,endMs));
   ShadowCol("fills",IntegerToString(b.fills));ShadowCol("lots_total",ShadowD(b.lotsTotal,2));ShadowCol("lots_peak",ShadowD(b.lotsPeak,2));
   ShadowCol("avg_entry",b.lotsTotal>0?ShadowD(b.sumAllFillLots/b.lotsTotal,_Digits):"");
   ShadowCol("first_fill_ms_after_signal",b.firstFillMs>=0?IntegerToString(b.firstFillMs-sigMs):"");
   ShadowCol("last_fill_s_after_signal",ShadowSecs(sigMs,b.lastFillMs));
   ShadowCol("min_margin_level",b.minMarginLevel>=0?ShadowD(b.minMarginLevel,2):"");
   ShadowCol("min_equity",ShadowD(b.minEquity,2));ShadowCol("max_equity",ShadowD(b.maxEquity,2));
   double pnl=endEquity-b.startBalance;
   ShadowCol("pnl_usd",ShadowD(pnl,2));ShadowCol("pnl_pct",b.startBalance>0?ShadowD(pnl/b.startBalance*100.0,3):"");
   ShadowCol("stopout_events",IntegerToString(b.stopouts));ShadowCol("first_stopout_s",ShadowSecs(sigMs,b.firstSoMs));
   ShadowCol("commission",ShadowD(b.commissionPaid,2));ShadowCol("swap",ShadowD(b.swapPaid,2));
   ShadowCol("end_equity",ShadowD(endEquity,2));ShadowCol("negative_balance_usd",ShadowD(endEquity<0?-endEquity:0,2));
   ShadowCol("t_adv_2_s",ShadowSecs(b.firstFillMs,b.tAdv2Ms));ShadowCol("t_adv_5_s",ShadowSecs(b.firstFillMs,b.tAdv5Ms));
   ShadowCol("peak_profit_usd",ShadowD(b.peakProfit,2));ShadowCol("lots_at_peak_profit",ShadowD(b.lotsAtPeak,2));
   ShadowCol("gave_back_from_peak_usd",taken?ShadowD(b.peakProfit-pnl,2):"");
   bool so=sl.soMs>0;
   ShadowCol("so_time_iso",so?ShadowIso(sl.soMs):"");ShadowCol("so_price",so?ShadowD(sl.soPrice,_Digits):"");
   ShadowCol("so_spread",so?ShadowD(sl.soSpread,_Digits):"");ShadowCol("so_ticks_last_1m",so?IntegerToString(sl.soTicks1m):"");
   ShadowCol("so_move_last_60s",so?ShadowD(sl.soMove60,3):"");
   ShadowCol("max_spread_during",taken?ShadowD(sl.maxSpread,_Digits):"");
   ShadowCol("held_through_rollover",ShadowB(sl.rollover));ShadowCol("held_through_weekend",ShadowB(sl.weekend));
   ShadowCol("position_cap_hit",ShadowB(b.posCap));
}
void ShadowCount(const int book,const int result){if(book>=0&&book<4&&result>=0&&result<10)g_shCounts[book][result]++;}
void ShadowWriteOutcome(const int slot,const int result,const long endMs,const double endEquity)
{
   ShadowSlot sl=g_shSlots[slot];
   ShadowColsBegin(false);
   ShadowOutcomeCols(sl.sid,sl.profile,sl.book,true,"",result,g_shBaskets[slot],sl,endMs,endEquity,sl.sigMs);
   ShadowWrite(g_hOut,g_shRow);
   ShadowCount(sl.book,result);
}
void ShadowWriteReject(const long sid,const int profile,const int book,const int result,const int side,const double anchor,
   const double balance,const long ms)
{
   ShadowBasket tmp;ShadowCoreReset(tmp);tmp.side=side;tmp.anchor=anchor;tmp.startBalance=balance;tmp.minEquity=balance;tmp.maxEquity=balance;
   ShadowSlot sl;ZeroMemory(sl);
   ShadowColsBegin(false);
   ShadowOutcomeCols(sid,profile,book,false,ShadowResultName(result),result,tmp,sl,ms,balance,ms);
   ShadowWrite(g_hOut,g_shRow);
   ShadowCount(book,result);
}

//------------------------------------------------------------------ fills
void ShadowLogFill(const int slot,const long ms)
{
   if(!InpShadowLogFills||g_hFill==INVALID_HANDLE||g_shBaskets[slot].lastEvent==0||g_shTickN<=0)return;
   int p=g_shSlots[slot].profile;
   ShadowQuote q;q.ms=ms;q.bid=g_shTickBid[(int)((g_shTickN-1)%SHADOW_TICK_RING)];q.ask=g_shTickAsk[(int)((g_shTickN-1)%SHADOW_TICK_RING)];q.windowClosed=false;
   int e=g_shBaskets[slot].lastEvent;
   double ml=ShadowCoreMarginLevel(g_shBaskets[slot],q,g_shSpec[p]);
   ShadowWrite(g_hFill,IntegerToString(g_shSlots[slot].sid)+","+DoubleToString(g_shLev[p],0)+","+ShadowBookName(g_shSlots[slot].book)+","+
      IntegerToString(g_shBaskets[slot].fills)+","+IntegerToString(ms)+","+ShadowD(g_shBaskets[slot].lastEventPrice,_Digits)+","+
      ShadowD(g_shBaskets[slot].lastEventLots,2)+","+(e==1?"ADD":e==2?"STOPOUT":"TARGET")+","+
      ShadowD(ShadowCoreEquity(g_shBaskets[slot],q,g_shSpec[p]),2)+","+(ml>=0?ShadowD(ml,2):""));
}

//------------------------------------------------------------------ paths
void ShadowPathStart(const long sid,const int side,const double anchor,const MqlTick &q)
{
   int n=ArraySize(g_shPaths),slot=-1;
   for(int i=0;i<n;i++)if(!g_shPaths[i].active){slot=i;break;}
   if(slot<0){slot=n;ArrayResize(g_shPaths,n+1);}
   ZeroMemory(g_shPaths[slot]);
   g_shPaths[slot].active=true;g_shPaths[slot].sid=sid;g_shPaths[slot].side=side;g_shPaths[slot].anchor=anchor;
   g_shPaths[slot].startMs=q.time_msc;g_shPaths[slot].endMs=q.time_msc+(long)InpShadowPathHorizonMinutes*60000;
   g_shPaths[slot].lastMs=q.time_msc;g_shPaths[slot].lastDay=(int)(q.time/86400);
   g_shPaths[slot].mfe=-1e18;g_shPaths[slot].mae=1e18;
   for(int k=0;k<8;k++)g_shPaths[slot].tFav[k]=-1;
   for(int k=0;k<11;k++)g_shPaths[slot].tAdv[k]=-1;
}
void ShadowPathWrite(const int i,const bool truncated)
{
   ShadowPath p=g_shPaths[i];
   string s=IntegerToString(p.sid)+","+(p.side>0?"BUY":"SELL")+","+ShadowD(p.anchor,_Digits)+","+IntegerToString(p.startMs)+","+
      ShadowD(p.mfe>-1e17?p.mfe:0,3)+","+ShadowSecs(p.startMs,p.tMfe)+","+ShadowD(p.mae<1e17?p.mae:0,3)+","+ShadowSecs(p.startMs,p.tMae);
   for(int k=0;k<8;k++)s+=","+ShadowSecs(p.startMs,p.tFav[k]);
   for(int k=0;k<11;k++)s+=","+ShadowSecs(p.startMs,p.tAdv[k]);
   s+=","+ShadowD(p.maxSpread,_Digits)+","+ShadowB(p.rollover)+","+ShadowB(p.weekend)+","+ShadowB(truncated);
   ShadowWrite(g_hPath,s);
   g_shPaths[i].active=false;
}
string ShadowPathHeader()
{
   string s="signal_id,side,anchor,start_ms,mfe,t_mfe_s,mae,t_mae_s";
   for(int k=0;k<8;k++)s+=",t_fav_"+DoubleToString(SHADOW_FAV_LEVELS[k],0);
   for(int k=0;k<11;k++)s+=",t_adv_"+DoubleToString(SHADOW_ADV_LEVELS[k],0);
   return s+",max_spread,crossed_rollover,crossed_weekend,truncated_at_test_end";
}
void ShadowPathsTick(const MqlTick &q,const bool rollover,const bool weekend)
{
   int n=ArraySize(g_shPaths);
   for(int i=0;i<n;i++)
   {
      if(!g_shPaths[i].active)continue;
      if(q.time_msc>g_shPaths[i].endMs){ShadowPathWrite(i,false);continue;}
      if(rollover)g_shPaths[i].rollover=true;
      if(weekend)g_shPaths[i].weekend=true;
      double fav=g_shPaths[i].side*((g_shPaths[i].side>0?q.bid:q.ask)-g_shPaths[i].anchor);
      if(fav>g_shPaths[i].mfe){g_shPaths[i].mfe=fav;g_shPaths[i].tMfe=q.time_msc;}
      if(fav<g_shPaths[i].mae){g_shPaths[i].mae=fav;g_shPaths[i].tMae=q.time_msc;}
      for(int k=0;k<8;k++)if(g_shPaths[i].tFav[k]<0&&fav>=SHADOW_FAV_LEVELS[k])g_shPaths[i].tFav[k]=q.time_msc;
      for(int k=0;k<11;k++)if(g_shPaths[i].tAdv[k]<0&&-fav>=SHADOW_ADV_LEVELS[k])g_shPaths[i].tAdv[k]=q.time_msc;
      if(q.ask-q.bid>g_shPaths[i].maxSpread)g_shPaths[i].maxSpread=q.ask-q.bid;
   }
}

//------------------------------------------------------------------ books
bool ApexShadowGateActive(){return g_shReady&&InpShadowLiveGating&&g_shAcct[0].slot>=0;}

int ShadowAllocSlot(const int book)
{
   bool aux=book==SHADOW_BOOK_IND||book==SHADOW_BOOK_MIRROR;
   if(aux&&g_shAuxOpen>=InpShadowMaxOpenBaskets)return -1;
   for(int i=0;i<g_shSlotCount;i++)if(!g_shSlots[i].active)return i;
   return -1;
}
ShadowQuote ShadowMakeQuote(const MqlTick &q)
{
   ShadowQuote s;s.ms=q.time_msc;s.bid=q.bid;s.ask=q.ask;s.windowClosed=ApexEntryWindowClosed(ApexEntryUtcNow());
   return s;
}
// Starts one virtual basket. Returns its slot, or -1 when it did not open
// (the rejection or NOT_FILLED row has then already been written).
int ShadowStartBook(const int book,const int profile,const long sid,const int side,const double anchor,const double balance,const MqlTick &q)
{
   int slot=ShadowAllocSlot(book);
   if(slot<0)
   {
      g_shDropped++;
      ShadowEvent(q.time_msc,"DROPPED_BASKET",profile,book,sid,"open basket cap reached");
      return -1;
   }
   ShadowQuote sq=ShadowMakeQuote(q);
   int code=ShadowCoreStart(g_shBaskets[slot],side,anchor,ApexBasketClip(balance),balance,sq,g_shSpec[profile]);
   if(code!=SHADOW_START_OK){ShadowWriteReject(sid,profile,book,ShadowRejectResult(code),side,anchor,balance,q.time_msc);return -1;}
   ZeroMemory(g_shSlots[slot]);
   g_shSlots[slot].active=true;g_shSlots[slot].book=book;g_shSlots[slot].profile=profile;g_shSlots[slot].sid=sid;
   g_shSlots[slot].sigMs=q.time_msc;g_shSlots[slot].lastMs=q.time_msc;g_shSlots[slot].lastDay=(int)(q.time/86400);
   g_shSlots[slot].maxSpread=q.ask-q.bid;
   ShadowCoreStep(g_shBaskets[slot],sq,g_shSpec[profile]);
   if(!g_shBaskets[slot].filled)
   {
      g_shSlots[slot].active=false;
      ShadowColsBegin(false);
      ShadowOutcomeCols(sid,profile,book,false,"NOT_FILLED",5,g_shBaskets[slot],g_shSlots[slot],q.time_msc,balance,q.time_msc);
      ShadowWrite(g_hOut,g_shRow);ShadowCount(book,5);
      return -1;
   }
   ShadowLogFill(slot,q.time_msc);
   if(book==SHADOW_BOOK_IND||book==SHADOW_BOOK_MIRROR)g_shAuxOpen++;
   return slot;
}
void ShadowAccountReset(const int p)
{
   g_shAcct[p].balance=InpShadowStartEquity;g_shAcct[p].peak=InpShadowStartEquity;g_shAcct[p].slot=-1;
}
void ShadowResolve(const int slot,const int result,const long ms,const double endEquity)
{
   ShadowWriteOutcome(slot,result,ms,endEquity);
   int book=g_shSlots[slot].book,p=g_shSlots[slot].profile;
   g_shSlots[slot].active=false;
   if(book==SHADOW_BOOK_IND||book==SHADOW_BOOK_MIRROR){g_shAuxOpen--;return;}
   // Compounding books: carry the balance, floor a negative balance at 0,
   // then refill after a ruin (the real bot would stop here).
   ShadowAccount a=g_shAcct[p];
   double minEq=g_shBaskets[slot].minEquity;
   if(a.peak>0)a.maxDdPct=MathMax(a.maxDdPct,(a.peak-MathMax(minEq,0))/a.peak*100.0);
   a.balance=MathMax(endEquity,0);a.slot=-1;a.baskets++;a.lastEndMs=ms;
   if(a.balance>a.peak)a.peak=a.balance;
   if(a.balance<20)
   {
      a.ruins++;
      ShadowEvent(ms,"RUIN",p,book,g_shSlots[slot].sid,StringFormat("equity=%.2f refill=%.2f ruin#=%d",a.balance,InpShadowStartEquity,a.ruins));
      a.balance=InpShadowStartEquity;a.peak=InpShadowStartEquity;
   }
   g_shAcct[p]=a;
}

void ShadowHandleSignal(const string kind,const string detail,const long episode,const int side,const double anchor,const MqlTick &q,
   const bool hasCand,const ApexPullbackCandidate &chosen,const ApexPullbackCandidate &buy,const ApexPullbackCandidate &sell)
{
   ShadowSig s;ZeroMemory(s);
   s.sid=g_shNextSid++;s.source=kind;s.sourceDetail=detail;s.episode=episode;s.ms=q.time_msc;s.side=side;s.anchor=anchor;
   s.bid=q.bid;s.ask=q.ask;s.hasCand=hasCand;
   if(hasCand)
   {
      s.buyScore=buy.score;s.sellScore=sell.score;s.chosenScore=chosen.score;s.buyValid=buy.valid;s.sellValid=sell.valid;
      s.stage=chosen.stage;s.depth=chosen.depth;s.recovery=chosen.recovery;s.room=chosen.room;
   }
   if(g_shLastSignalMs>=0){s.hasPrevSignal=true;s.minsPrevSignal=(q.time_msc-g_shLastSignalMs)/60000.0;}
   if(g_shAcct[0].lastEndMs>0){s.hasPrevLiveEnd=true;s.minsPrevLiveEnd=(q.time_msc-g_shAcct[0].lastEndMs)/60000.0;}
   g_shLastSignalMs=q.time_msc;
   // LIVE (primary profile, compounding, one basket at a time).
   if(g_shAcct[0].slot<0)
   {
      int slot=ShadowStartBook(SHADOW_BOOK_LIVE,0,s.sid,side,anchor,g_shAcct[0].balance,q);
      if(slot>=0){g_shAcct[0].slot=slot;s.live=1;}
      else
      {
         g_shLiveRejected++;
         ShadowEvent(q.time_msc,"LIVE_START_REJECTED",0,SHADOW_BOOK_LIVE,s.sid,"production would retry this episode on later ticks");
      }
   }
   else ShadowWriteReject(s.sid,0,SHADOW_BOOK_LIVE,9,side,anchor,g_shAcct[0].balance,q.time_msc);
   // SEQ (other profiles, own compounding account, only when free).
   for(int p=1;p<g_shProfiles;p++)
   {
      if(g_shAcct[p].slot>=0){ShadowWriteReject(s.sid,p,SHADOW_BOOK_SEQ,9,side,anchor,g_shAcct[p].balance,q.time_msc);continue;}
      int slot=ShadowStartBook(SHADOW_BOOK_SEQ,p,s.sid,side,anchor,g_shAcct[p].balance,q);
      if(slot>=0){g_shAcct[p].slot=slot;s.seqTaken[p]=1;}
   }
   // IND and MIRROR: fresh accounts on every profile; never affect gating.
   for(int p=0;p<g_shProfiles;p++)
      ShadowStartBook(SHADOW_BOOK_IND,p,s.sid,side,anchor,InpShadowStartEquity,q);
   if(InpShadowMirror)
   {
      double mirrorAnchor=side>0?q.bid:q.ask;
      for(int p=0;p<g_shProfiles;p++)
         ShadowStartBook(SHADOW_BOOK_MIRROR,p,s.sid,-side,mirrorAnchor,InpShadowStartEquity,q);
      ShadowPathStart(s.sid,-side,mirrorAnchor,q);
   }
   ShadowPathStart(s.sid,side,anchor,q);
   ShadowMkt m;ShadowComputeMarket(side,q,m);
   ShadowCap empty;ZeroMemory(empty);
   ShadowColsBegin(false);
   ShadowSignalCols(s,hasCand?g_shCap[ShadowCapIndex(side)]:empty,m);
   ShadowWrite(g_hSig,g_shRow);
}

// Hook E4: replaces ApexBasketStart for native pullbacks. Returns true once
// the signal is recorded, so production de-duplication marks the episode.
bool ApexShadowOnSignal(const ApexPullbackCandidate &chosen,const ApexPullbackCandidate &buy,const ApexPullbackCandidate &sell,
   const MqlTick &q,const double entry,const string source)
{
   if(!g_shReady)return false;
   ShadowHandleSignal("PULLBACK",source,(long)chosen.episode,chosen.side,entry,q,true,chosen,buy,sell);
   return true;
}
// Hook E5: replaces ApexBasketStart for replayed Outlook signals.
bool ApexShadowOnOutlook(const int side,const double entry,const string source)
{
   if(!g_shReady)return false;
   MqlTick q;if(!SymbolInfoTick(_Symbol,q)||q.bid<=0||q.ask<q.bid)return false;
   // In live-identical mode an open LIVE basket blocks the start, exactly
   // like ApexBasketStart rejecting while a basket is open.
   if(InpShadowLiveGating&&g_shAcct[0].slot>=0)return false;
   ApexPullbackCandidate none;ZeroMemory(none);
   ShadowHandleSignal("OUTLOOK",source,0,side,entry,q,false,none,none,none);
   return true;
}

//------------------------------------------------------------------ per tick
double ShadowSwapPerLot(const int side)
{
   double v=SymbolInfoDouble(_Symbol,side>0?SYMBOL_SWAP_LONG:SYMBOL_SWAP_SHORT);
   ENUM_SYMBOL_SWAP_MODE mode=(ENUM_SYMBOL_SWAP_MODE)SymbolInfoInteger(_Symbol,SYMBOL_SWAP_MODE);
   if(mode==SYMBOL_SWAP_MODE_POINTS)return v*SymbolInfoDouble(_Symbol,SYMBOL_POINT)*SymbolInfoDouble(_Symbol,SYMBOL_TRADE_CONTRACT_SIZE);
   return v; // CURRENCY_DEPOSIT or CURRENCY_SYMBOL (USD), validated at calibration
}
bool ShadowCalibrate(const MqlTick &q)
{
   double p0=q.ask,m0=0,m1=0;
   if(!OrderCalcMargin(ORDER_TYPE_BUY,_Symbol,1.0,p0,m0)||m0<=0){Print("APEX_SHADOW margin calibration failed error=",GetLastError());return false;}
   long calc=SymbolInfoInteger(_Symbol,SYMBOL_TRADE_CALC_MODE);
   if(!OrderCalcMargin(ORDER_TYPE_BUY,_Symbol,1.0,p0*2.0,m1)){Print("APEX_SHADOW margin calibration failed error=",GetLastError());return false;}
   // Brokers round margin to cents, so allow 1e-4 relative (plus one cent).
   if(MathAbs(m1-2.0*m0)>1e-4*m1+0.011)
   {
      // FOREX mode converts the base-currency margin at the market rate and
      // ignores the requested price; it is still linear in the market price.
      if(!(calc==SYMBOL_CALC_MODE_FOREX&&MathAbs(m1-m0)<=1e-9*m0))
      {Print("APEX_SHADOW margin is not linear in price (",m0," at ",p0,", ",m1," at ",2*p0,")");return false;}
      ShadowEvent(q.time_msc,"MARGIN_FOREX_MODE",-1,-1,0,"OrderCalcMargin ignores the price argument; calibrated at the market ask");
   }
   g_shK=m0*(double)AccountInfoInteger(ACCOUNT_LEVERAGE)/p0;
   for(int p=0;p<g_shProfiles;p++)g_shSpec[p].k=g_shK;
   ENUM_SYMBOL_SWAP_MODE mode=(ENUM_SYMBOL_SWAP_MODE)SymbolInfoInteger(_Symbol,SYMBOL_SWAP_MODE);
   g_shSwapOn=InpShadowSwap;
   if(g_shSwapOn&&mode!=SYMBOL_SWAP_MODE_POINTS&&mode!=SYMBOL_SWAP_MODE_CURRENCY_DEPOSIT&&
      !(mode==SYMBOL_SWAP_MODE_CURRENCY_SYMBOL&&SymbolInfoString(_Symbol,SYMBOL_CURRENCY_PROFIT)=="USD")&&mode!=SYMBOL_SWAP_MODE_DISABLED)
   {
      g_shSwapOn=false;g_shSwapNote="unsupported swap mode "+EnumToString(mode)+"; swap disabled";
      ShadowEvent(q.time_msc,"SWAP_MODE_UNSUPPORTED",-1,-1,0,g_shSwapNote);
   }
   if(mode==SYMBOL_SWAP_MODE_DISABLED)g_shSwapOn=false;
   return true;
}
bool ShadowOpenFiles(const MqlTick &q)
{
   MqlDateTime t;TimeToStruct(q.time,t);
   g_shTag=InpShadowRunTag!=""?InpShadowRunTag:StringFormat("%s_%04d%02d%02d",_Symbol,t.year,t.mon,t.day);
   StringReplace(g_shTag,"\\","_");StringReplace(g_shTag,"/","_");StringReplace(g_shTag,":","_");
   g_shDir="ApexShadow\\"+g_shTag+"\\";
   if(!ShadowOpen(g_hSig,"signals.csv")||!ShadowOpen(g_hOut,"outcomes.csv")||!ShadowOpen(g_hPath,"paths.csv")||!ShadowOpen(g_hEvt,"events.csv"))return false;
   if(InpShadowLogCandidates&&!ShadowOpen(g_hCand,"candidates.csv"))return false;
   if(InpShadowLogFills&&!ShadowOpen(g_hFill,"fills.csv"))return false;
   // Headers come from the same column builders as the rows.
   ShadowSig s;ZeroMemory(s);ShadowCap c;ZeroMemory(c);ShadowMkt m;ZeroMemory(m);
   ShadowColsBegin(true);ShadowSignalCols(s,c,m);ShadowWrite(g_hSig,g_shHdr);
   ShadowBasket b;ShadowCoreReset(b);ShadowSlot sl;ZeroMemory(sl);
   ShadowColsBegin(true);ShadowOutcomeCols(0,0,0,false,"",0,b,sl,0,0,0);ShadowWrite(g_hOut,g_shHdr);
   ShadowWrite(g_hPath,ShadowPathHeader());
   ShadowWrite(g_hEvt,"time_ms,time_iso,type,leverage,book,signal_id,detail");
   if(g_hCand!=INVALID_HANDLE)
   {
      ApexPullbackCandidate none;ZeroMemory(none);MqlTick z;ZeroMemory(z);
      ShadowColsBegin(true);ShadowCandidateCols(z,none,none);ShadowWrite(g_hCand,g_shHdr);
   }
   if(g_hFill!=INVALID_HANDLE)ShadowWrite(g_hFill,"signal_id,leverage,book,n,time_ms,price,lots,reason,equity_after,margin_level_after");
   return true;
}
// Called first in OnTick (hook M3), before ApexBasketManage.
void ApexShadowTick()
{
   if(!g_shReady||g_shFailed)return;
   MqlTick q;if(!SymbolInfoTick(_Symbol,q)||q.bid<=0||q.ask<q.bid)return;
   if(g_shFirstTick)
   {
      g_shFirstTick=false;g_shFirstMs=q.time_msc;g_shLastDay=(int)(q.time/86400);g_shPrevTickMs=q.time_msc;
      if(!ShadowOpenFiles(q)||!ShadowCalibrate(q)){g_shFailed=true;g_shReady=false;Print("APEX_SHADOW stopped: setup failed");ExpertRemove();return;}
      Print("APEX_SHADOW run=",g_shTag," k=",g_shK," stop-out=",g_shSoLevel,"% profiles=",InpShadowLeverages," gating=",InpShadowLiveGating);
   }
   ShadowRingPush(q);
   int day=(int)(q.time/86400);
   bool rollover=day!=g_shLastDay;
   MqlDateTime wd;TimeToStruct(q.time,wd);
   bool weekend=q.time_msc-g_shPrevTickMs>86400000||wd.day_of_week==0||wd.day_of_week==6;
   // Triple swap when the rolled-over day is the broker's triple-swap weekday.
   int mult=1;
   if(rollover)
   {
      MqlDateTime pd;TimeToStruct((datetime)((long)g_shLastDay*86400),pd);
      if(pd.day_of_week==(int)SymbolInfoInteger(_Symbol,SYMBOL_SWAP_ROLLOVER3DAYS))mult=3;
   }
   g_shLastDay=day;g_shPrevTickMs=q.time_msc;g_shLastMs=q.time_msc;
   ShadowQuote sq=ShadowMakeQuote(q);
   for(int i=0;i<g_shSlotCount;i++)
   {
      if(!g_shSlots[i].active)continue;
      int p=g_shSlots[i].profile;
      if(rollover){g_shSlots[i].rollover=true;if(g_shSwapOn)ShadowCoreApplySwap(g_shBaskets[i],mult*ShadowSwapPerLot(g_shBaskets[i].side));}
      if(weekend)g_shSlots[i].weekend=true;
      if(q.ask-q.bid>g_shSlots[i].maxSpread)g_shSlots[i].maxSpread=q.ask-q.bid;
      int r=ShadowCoreStep(g_shBaskets[i],sq,g_shSpec[p]);
      if(g_shBaskets[i].soNow)
      {
         g_shSlots[i].soMs=q.time_msc;g_shSlots[i].soPrice=g_shBaskets[i].side>0?q.bid:q.ask;g_shSlots[i].soSpread=q.ask-q.bid;
         g_shSlots[i].soTicks1m=ShadowTicksSince(q.time_msc,60000);
         double ago=ShadowBidAgo(q.time_msc,60000);
         g_shSlots[i].soMove60=ago>0?g_shBaskets[i].side*(q.bid-ago):0;
      }
      ShadowLogFill(i,q.time_msc);
      if(r!=SHADOW_RES_NONE)ShadowResolve(i,r,q.time_msc,g_shBaskets[i].balance);
      else if(g_shBaskets[i].posCap&&!g_shBaskets[i].addsFrozen)
      {
         g_shBaskets[i].addsFrozen=true;g_shPosCapEvents++;
         ShadowEvent(q.time_msc,"POSITION_CAP",p,g_shSlots[i].book,g_shSlots[i].sid,"virtual position cap reached; further adds stopped");
      }
   }
   ShadowPathsTick(q,rollover,weekend);
   datetime bar=iTime(_Symbol,PERIOD_M1,0);
   if(bar!=g_shLastFlushBar){g_shLastFlushBar=bar;ShadowFlush();}
}

//------------------------------------------------------------------ init / finalize
bool ShadowParseLeverages()
{
   string parts[];int n=StringSplit(InpShadowLeverages,',',parts);
   if(n<1||n>SHADOW_MAX_PROFILES)return false;
   g_shProfiles=0;
   for(int i=0;i<n;i++)
   {
      string t=parts[i];StringTrimLeft(t);StringTrimRight(t);
      if(t=="")return false;
      for(int k=0;k<StringLen(t);k++){ushort ch=StringGetCharacter(t,k);if(ch<'0'||ch>'9')return false;}
      long v=StringToInteger(t);
      if(v<1||v>5000)return false;
      for(int j=0;j<g_shProfiles;j++)if(g_shLev[j]==(double)v)return false;
      g_shLev[g_shProfiles++]=(double)v;
   }
   return true;
}
// Hook M2: runs before ApexBasketInit. Strategy Tester only.
bool ApexShadowInit()
{
   if(!MQLInfoInteger(MQL_TESTER)){Print("APEX_SHADOW refuses to run outside the Strategy Tester");return false;}
   if(!ShadowParseLeverages()){Print("APEX_SHADOW invalid InpShadowLeverages: 1-6 distinct integers 1..5000");return false;}
   if(InpShadowStartEquity<20||InpShadowPathHorizonMinutes<1||InpShadowMaxOpenBaskets<1||InpShadowCommissionPerLotSide<0)
   {Print("APEX_SHADOW invalid inputs");return false;}
   long calc=SymbolInfoInteger(_Symbol,SYMBOL_TRADE_CALC_MODE);
   if(calc!=SYMBOL_CALC_MODE_FOREX&&calc!=SYMBOL_CALC_MODE_CFDLEVERAGE){Print("APEX_SHADOW unsupported margin calc mode ",calc);return false;}
   if(SymbolInfoString(_Symbol,SYMBOL_CURRENCY_PROFIT)!="USD"){Print("APEX_SHADOW profit currency must be USD");return false;}
   g_shSoLevel=InpShadowStopOutLevel;
   if(g_shSoLevel<0)
   {
      if(AccountInfoInteger(ACCOUNT_MARGIN_SO_MODE)!=ACCOUNT_STOPOUT_MODE_PERCENT)
      {Print("APEX_SHADOW tester stop-out is not in percent; set InpShadowStopOutLevel explicitly");return false;}
      g_shSoLevel=AccountInfoDouble(ACCOUNT_MARGIN_SO_SO);
   }
   for(int p=0;p<g_shProfiles;p++)
   {
      g_shSpec[p].contract=SymbolInfoDouble(_Symbol,SYMBOL_TRADE_CONTRACT_SIZE);
      g_shSpec[p].step=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP);
      g_shSpec[p].vmin=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN);
      g_shSpec[p].vmax=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MAX);
      g_shSpec[p].volLimit=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_LIMIT);
      g_shSpec[p].lev=g_shLev[p];g_shSpec[p].soLevel=g_shSoLevel;
      g_shSpec[p].commission=InpShadowCommissionPerLotSide;g_shSpec[p].gapMs=InpApexOrderGapMilliseconds;
      g_shSpec[p].k=0;
      ZeroMemory(g_shAcct[p]);ShadowAccountReset(p);
   }
   g_shSlotCount=InpShadowMaxOpenBaskets+g_shProfiles;
   if(ArrayResize(g_shBaskets,g_shSlotCount)!=g_shSlotCount||ArrayResize(g_shSlots,g_shSlotCount)!=g_shSlotCount)
   {Print("APEX_SHADOW cannot allocate ",g_shSlotCount," baskets");return false;}
   for(int i=0;i<g_shSlotCount;i++){ShadowCoreReset(g_shBaskets[i]);ZeroMemory(g_shSlots[i]);}
   ArrayResize(g_shPaths,0);
   ArrayInitialize(g_shSpMinute,-1);
   ZeroMemory(g_shCap[0]);ZeroMemory(g_shCap[1]);
   ArrayInitialize(g_shCounts,0);
   g_shReady=true;
   Print("APEX_SHADOW Strategy Tester shadow mode: no orders are sent. build=",SHADOW_RECEIPT_SHADOW_MQ5);
   return true;
}
string ShadowJsonStr(string s){StringReplace(s,"\\","\\\\");StringReplace(s,"\"","\\\"");return "\""+s+"\"";}
void ShadowWriteRunJson()
{
   int h=FileOpen(g_shDir+"run.json",FILE_COMMON|FILE_WRITE|FILE_TXT|FILE_ANSI);
   if(h==INVALID_HANDLE)return;
   string j="{\n";
   j+="  \"product\": \"Apex V4 Shadow\",\n  \"runTag\": "+ShadowJsonStr(g_shTag)+",\n";
   j+="  \"inputs\": {\"InpShadowRunTag\": "+ShadowJsonStr(InpShadowRunTag)+", \"InpShadowLeverages\": "+ShadowJsonStr(InpShadowLeverages)+
      ", \"InpShadowStartEquity\": "+ShadowD(InpShadowStartEquity,2)+", \"InpShadowStopOutLevel\": "+ShadowD(InpShadowStopOutLevel,2)+
      ", \"InpShadowCommissionPerLotSide\": "+ShadowD(InpShadowCommissionPerLotSide,4)+", \"InpShadowSwap\": "+(InpShadowSwap?"true":"false")+
      ", \"InpShadowMirror\": "+(InpShadowMirror?"true":"false")+", \"InpShadowLiveGating\": "+(InpShadowLiveGating?"true":"false")+
      ", \"InpShadowLogCandidates\": "+(InpShadowLogCandidates?"true":"false")+", \"InpShadowLogFills\": "+(InpShadowLogFills?"true":"false")+
      ", \"InpShadowPathHorizonMinutes\": "+IntegerToString(InpShadowPathHorizonMinutes)+", \"InpShadowMaxOpenBaskets\": "+IntegerToString(InpShadowMaxOpenBaskets)+
      ", \"InpApexOrderGapMilliseconds\": "+IntegerToString(InpApexOrderGapMilliseconds)+", \"InpApexReplayBrokerUtcOffsetMinutes\": "+IntegerToString(InpApexReplayBrokerUtcOffsetMinutes)+
      ", \"InpApexReplayStrongOutlook\": "+(InpApexReplayStrongOutlook?"true":"false")+"},\n";
   j+="  \"symbol\": {\"name\": "+ShadowJsonStr(_Symbol)+", \"contractSize\": "+ShadowD(SymbolInfoDouble(_Symbol,SYMBOL_TRADE_CONTRACT_SIZE),4)+
      ", \"volumeMin\": "+ShadowD(SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN),4)+", \"volumeStep\": "+ShadowD(SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP),4)+
      ", \"volumeMax\": "+ShadowD(SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MAX),4)+", \"volumeLimit\": "+ShadowD(SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_LIMIT),4)+
      ", \"virtualPositionCapPerBasket\": "+IntegerToString(SHADOW_MAX_POS)+", \"digits\": "+IntegerToString(_Digits)+", \"point\": "+ShadowD(_Point,8)+
      ", \"calcMode\": "+ShadowJsonStr(EnumToString((ENUM_SYMBOL_CALC_MODE)SymbolInfoInteger(_Symbol,SYMBOL_TRADE_CALC_MODE)))+
      ", \"swapMode\": "+ShadowJsonStr(EnumToString((ENUM_SYMBOL_SWAP_MODE)SymbolInfoInteger(_Symbol,SYMBOL_SWAP_MODE)))+
      ", \"swapLong\": "+ShadowD(SymbolInfoDouble(_Symbol,SYMBOL_SWAP_LONG),4)+", \"swapShort\": "+ShadowD(SymbolInfoDouble(_Symbol,SYMBOL_SWAP_SHORT),4)+
      ", \"tripleSwapDay\": "+IntegerToString(SymbolInfoInteger(_Symbol,SYMBOL_SWAP_ROLLOVER3DAYS))+
      ", \"swapApplied\": "+(g_shSwapOn?"true":"false")+", \"swapNote\": "+ShadowJsonStr(g_shSwapNote)+
      ", \"marginPerLotPerPriceAtLeverage1\": "+ShadowD(g_shK,8)+"},\n";
   j+="  \"testerAccount\": {\"leverage\": "+IntegerToString(AccountInfoInteger(ACCOUNT_LEVERAGE))+", \"deposit\": "+ShadowD(AccountInfoDouble(ACCOUNT_BALANCE),2)+
      ", \"stopOutPct\": "+ShadowD(AccountInfoDouble(ACCOUNT_MARGIN_SO_SO),2)+", \"stopOutUsed\": "+ShadowD(g_shSoLevel,2)+", \"limitOrders\": "+IntegerToString(AccountInfoInteger(ACCOUNT_LIMIT_ORDERS))+"},\n";
   j+="  \"firstTickMs\": "+IntegerToString(g_shFirstMs)+", \"firstTickIso\": "+ShadowJsonStr(ShadowIso(g_shFirstMs))+
      ", \"lastTickMs\": "+IntegerToString(g_shLastMs)+", \"lastTickIso\": "+ShadowJsonStr(ShadowIso(g_shLastMs))+",\n";
   j+="  \"signals\": "+IntegerToString(g_shNextSid-1)+", \"droppedBaskets\": "+IntegerToString(g_shDropped)+
      ", \"positionCapEvents\": "+IntegerToString(g_shPosCapEvents)+", \"liveStartRejected\": "+IntegerToString(g_shLiveRejected)+",\n";
   j+="  \"counts\": {";
   for(int b=0;b<4;b++)
   {
      j+=(b>0?", ":"")+ShadowJsonStr(ShadowBookName(b))+": {";
      for(int r=1;r<10;r++)j+=(r>1?", ":"")+ShadowJsonStr(ShadowResultName(r))+": "+IntegerToString(g_shCounts[b][r]);
      j+="}";
   }
   j+="},\n  \"accounts\": [";
   for(int p=0;p<g_shProfiles;p++)
      j+=(p>0?", ":"")+"{\"leverage\": "+DoubleToString(g_shLev[p],0)+", \"book\": "+ShadowJsonStr(p==0?"LIVE":"SEQ")+
         ", \"endEquity\": "+ShadowD(g_shAcct[p].balance,2)+", \"peak\": "+ShadowD(g_shAcct[p].peak,2)+
         ", \"maxDrawdownPct\": "+ShadowD(g_shAcct[p].maxDdPct,2)+", \"ruins\": "+IntegerToString(g_shAcct[p].ruins)+
         ", \"baskets\": "+IntegerToString(g_shAcct[p].baskets)+"}";
   j+="],\n  \"build\": {\"xauCloudCommit\": "+ShadowJsonStr(SHADOW_RECEIPT_XAUCLOUD_COMMIT)+
      ", \"productionMq5\": "+ShadowJsonStr(SHADOW_RECEIPT_PROD_MQ5)+", \"productionEngine\": "+ShadowJsonStr(SHADOW_RECEIPT_PROD_ENGINE)+
      ", \"productionEvidence\": "+ShadowJsonStr(SHADOW_RECEIPT_PROD_EVIDENCE)+", \"shadowMq5\": "+ShadowJsonStr(SHADOW_RECEIPT_SHADOW_MQ5)+
      ", \"shadowEngine\": "+ShadowJsonStr(SHADOW_RECEIPT_SHADOW_ENGINE)+", \"shadowMqh\": "+ShadowJsonStr(SHADOW_RECEIPT_SHADOW_MQH)+
      ", \"shadowCore\": "+ShadowJsonStr(SHADOW_RECEIPT_SHADOW_CORE)+"}\n}\n";
   FileWriteString(h,j);FileClose(h);
}
// Hook M5: runs before ApexBasketShutdown in OnDeinit.
void ApexShadowFinalize()
{
   if(g_shFirstTick||g_hOut==INVALID_HANDLE||g_shTickN<=0){g_shReady=false;return;}
   ShadowQuote sq;sq.ms=g_shLastMs;sq.windowClosed=false;
   int last=(int)((g_shTickN-1)%SHADOW_TICK_RING);
   sq.bid=g_shTickBid[last];sq.ask=g_shTickAsk[last];
   for(int i=0;i<g_shSlotCount;i++)
   {
      if(!g_shSlots[i].active)continue;
      double eq=ShadowCoreEquity(g_shBaskets[i],sq,g_shSpec[g_shSlots[i].profile]);
      ShadowWriteOutcome(i,4,g_shLastMs,eq);
      g_shSlots[i].active=false;
   }
   for(int i=0;i<ArraySize(g_shPaths);i++)if(g_shPaths[i].active)ShadowPathWrite(i,true);
   ShadowWriteRunJson();
   ShadowFlush();
   int hs[6];hs[0]=g_hSig;hs[1]=g_hOut;hs[2]=g_hPath;hs[3]=g_hCand;hs[4]=g_hFill;hs[5]=g_hEvt;
   for(int i=0;i<6;i++)if(hs[i]!=INVALID_HANDLE)FileClose(hs[i]);
   g_hSig=g_hOut=g_hPath=g_hCand=g_hFill=g_hEvt=INVALID_HANDLE;
   g_shReady=false;
   Print("APEX_SHADOW finished run=",g_shTag," signals=",g_shNextSid-1," LIVE ruins=",g_shAcct[0].ruins,
      " files in Common\\Files\\ApexShadow\\",g_shTag);
}
