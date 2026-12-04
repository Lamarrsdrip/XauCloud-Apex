// Apex V4 Shadow: pure arithmetic of the virtual basket simulator.
// No MT5 API calls: this file is compiled unchanged by the native C++ harness
// (tests/native/shadow_core_test.cpp) as well as by MetaEditor.
// It mirrors ApexBasketStart / ApexBasketManage (Apex-V4-Engine.mqh) on a
// virtual account; it never talks to the broker.

#define SHADOW_MAX_POS 10000

#define SHADOW_RES_NONE 0
#define SHADOW_RES_WIN 1
#define SHADOW_RES_WIN_AFTER_STOPOUT 2
#define SHADOW_RES_BLOWN 3

#define SHADOW_START_OK 0
#define SHADOW_REJECT_WINDOW 1
#define SHADOW_REJECT_INVALID_VOLUME 2
#define SHADOW_REJECT_TARGET_PASSED 3

struct ShadowSpec
{
   double contract;     // SYMBOL_TRADE_CONTRACT_SIZE
   double step;         // SYMBOL_VOLUME_STEP
   double vmin;         // SYMBOL_VOLUME_MIN
   double vmax;         // SYMBOL_VOLUME_MAX
   double volLimit;     // SYMBOL_VOLUME_LIMIT (max open volume in one direction, 0 = none)
   double k;            // per-lot margin at leverage 1 per unit of price: margin = lots*k*price/lev
   double lev;          // leverage of this profile
   double soLevel;      // stop-out margin level in %
   double commission;   // USD per lot per side
   long   gapMs;        // InpApexOrderGapMilliseconds
};

struct ShadowQuote
{
   long   ms;           // tick time in milliseconds (tester time)
   double bid;
   double ask;
   bool   windowClosed; // ApexEntryWindowClosed(ApexEntryUtcNow())
};

struct ShadowBasket
{
   int    side;
   double anchor;
   double target;
   double clip;
   double balance;
   double startBalance;
   int    n;
   double fill[SHADOW_MAX_POS];
   double lots[SHADOW_MAX_POS];
   double sumLots;
   double sumFillLots;
   long   lastAttempt;
   bool   addsFrozen;
   bool   filled;
   bool   posCap;
   int    stopouts;
   int    fills;
   double lotsTotal;
   double lotsPeak;
   double sumAllFillLots;
   long   startMs;
   long   firstFillMs;
   long   lastFillMs;
   long   firstSoMs;
   long   tAdv2Ms;
   long   tAdv5Ms;
   double minMarginLevel;
   double minEquity;
   double maxEquity;
   double commissionPaid;
   double swapPaid;
   double peakProfit;
   double lotsAtPeak;
   bool   soNow;        // set by ShadowCoreStep when the first stop-out happened on this tick
   int    lastEvent;    // 0 none, 1 add, 2 stop-out, 3 target close (for fills logging)
   double lastEventPrice;
   double lastEventLots;
};

void ShadowCoreReset(ShadowBasket &b)
{
   ZeroMemory(b);
   b.lastAttempt=-1;
   b.firstFillMs=-1;
   b.lastFillMs=-1;
   b.firstSoMs=-1;
   b.tAdv2Ms=-1;
   b.tAdv5Ms=-1;
   b.minMarginLevel=-1;
}

double ShadowCoreExitPrice(const ShadowBasket &b,const ShadowQuote &q){return b.side>0?q.bid:q.ask;}
double ShadowCoreEntryPrice(const ShadowBasket &b,const ShadowQuote &q){return b.side>0?q.ask:q.bid;}

double ShadowCoreFloating(const ShadowBasket &b,const ShadowQuote &q,const ShadowSpec &s)
{
   return b.side*(ShadowCoreExitPrice(b,q)*b.sumLots-b.sumFillLots)*s.contract;
}
double ShadowCoreEquity(const ShadowBasket &b,const ShadowQuote &q,const ShadowSpec &s)
{
   return b.balance+ShadowCoreFloating(b,q,s);
}
// Margin is recomputed on every tick at the current entry-side price.
double ShadowCoreUsedMargin(const ShadowBasket &b,const ShadowQuote &q,const ShadowSpec &s)
{
   return b.sumLots*s.k*ShadowCoreEntryPrice(b,q)/s.lev;
}
// -1 means "no margin in use" (infinite level); a negative equity gives a
// negative level, so stop-out logic must test used margin, not this sentinel.
double ShadowCoreMarginLevel(const ShadowBasket &b,const ShadowQuote &q,const ShadowSpec &s)
{
   double used=ShadowCoreUsedMargin(b,q,s);
   if(used<=0)return -1;
   return ShadowCoreEquity(b,q,s)/used*100.0;
}

// Mirrors ApexBasketStart: vol=min(clip,max), floor to the volume step, then range check.
double ShadowCoreNormalizeClip(const double clip,const ShadowSpec &s)
{
   double vol=MathMin(clip,s.vmax);
   if(s.step<=0||vol<=0)return 0;
   vol=NormalizeDouble(MathFloor((vol+1e-9)/s.step)*s.step,8);
   if(vol<s.vmin||vol>s.vmax)return 0;
   return vol;
}

// Mirrors ApexBasketAffordableVolume: the largest step multiple <= clip for
// which projected free margin (equity - used margin - new margin) is >= 0.
double ShadowCoreAffordable(const ShadowBasket &b,const ShadowQuote &q,const ShadowSpec &s)
{
   if(s.step<=0||s.vmin<=0||s.vmax<s.vmin||b.clip<s.vmin)return 0;
   long low=(long)MathCeil((s.vmin-1e-9)/s.step);
   double ceiling=MathMin(s.vmax,b.clip);
   // A broker volume limit rejects with LIMIT_VOLUME; production then steps down.
   if(s.volLimit>0)ceiling=MathMin(ceiling,s.volLimit-b.sumLots);
   long high=(long)MathFloor((ceiling+1e-9)/s.step);
   double price=ShadowCoreEntryPrice(b,q);
   double free=ShadowCoreEquity(b,q,s)-ShadowCoreUsedMargin(b,q,s);
   for(long units=high;units>=low;units--)
   {
      double vol=NormalizeDouble(units*s.step,8);
      if(free-vol*s.k*price/s.lev>=-1e-8)return vol;
   }
   return 0;
}

void ShadowCoreAdd(ShadowBasket &b,const double vol,const double price,const long ms,const ShadowSpec &s)
{
   b.fill[b.n]=price;b.lots[b.n]=vol;b.n++;
   b.sumLots+=vol;b.sumFillLots+=vol*price;
   b.sumAllFillLots+=vol*price;b.lotsTotal+=vol;
   if(b.sumLots>b.lotsPeak)b.lotsPeak=b.sumLots;
   double fee=vol*s.commission;
   b.balance-=fee;b.commissionPaid+=fee;
   b.fills++;b.filled=true;
   if(b.firstFillMs<0)b.firstFillMs=ms;
   b.lastFillMs=ms;
   b.lastEvent=1;b.lastEventPrice=price;b.lastEventLots=vol;
}

// Realizes position i at the current exit price and removes it.
void ShadowCoreClosePos(ShadowBasket &b,const int i,const ShadowQuote &q,const ShadowSpec &s)
{
   double px=ShadowCoreExitPrice(b,q);
   double fee=b.lots[i]*s.commission;
   b.balance+=b.side*(px-b.fill[i])*b.lots[i]*s.contract-fee;
   b.commissionPaid+=fee;
   b.sumLots-=b.lots[i];b.sumFillLots-=b.lots[i]*b.fill[i];
   b.n--;
   b.fill[i]=b.fill[b.n];b.lots[i]=b.lots[b.n];
   if(b.n==0){b.sumLots=0;b.sumFillLots=0;}
}

void ShadowCoreCloseAll(ShadowBasket &b,const ShadowQuote &q,const ShadowSpec &s)
{
   double lots=b.sumLots;
   while(b.n>0)ShadowCoreClosePos(b,b.n-1,q,s);
   b.lastEvent=3;b.lastEventPrice=ShadowCoreExitPrice(b,q);b.lastEventLots=lots;
}

// Swap is charged per lot in USD; the caller converts the symbol's swap mode.
void ShadowCoreApplySwap(ShadowBasket &b,const double usdPerLot)
{
   if(b.n<=0)return;
   double amount=usdPerLot*b.sumLots;
   b.balance+=amount;b.swapPaid+=amount;
}

// Start mirrors ApexBasketStart's checks. The caller then runs ShadowCoreStep
// on the same tick to place the first order, exactly as ApexBasketStart
// calls ApexBasketManage once.
int ShadowCoreStart(ShadowBasket &b,const int side,const double anchor,const double rawClip,
                    const double balance,const ShadowQuote &q,const ShadowSpec &s)
{
   ShadowCoreReset(b);
   b.side=side;b.anchor=anchor;b.target=anchor+side*5.0;
   b.balance=balance;b.startBalance=balance;b.startMs=q.ms;
   b.minEquity=balance;b.maxEquity=balance;
   if(q.windowClosed)return SHADOW_REJECT_WINDOW;
   double vol=ShadowCoreNormalizeClip(rawClip,s);
   if(vol<=0)return SHADOW_REJECT_INVALID_VOLUME;
   if(side*((side>0?q.ask:q.bid)-(anchor+side*5.0))>=0)return SHADOW_REJECT_TARGET_PASSED;
   b.clip=vol;
   return SHADOW_START_OK;
}

void ShadowCoreStats(ShadowBasket &b,const ShadowQuote &q,const ShadowSpec &s)
{
   double eq=ShadowCoreEquity(b,q,s);
   if(eq<b.minEquity)b.minEquity=eq;
   if(eq>b.maxEquity)b.maxEquity=eq;
   double ml=ShadowCoreMarginLevel(b,q,s);
   if(ShadowCoreUsedMargin(b,q,s)>0&&(b.minMarginLevel<0||ml<b.minMarginLevel))b.minMarginLevel=ml;
   double profit=eq-b.startBalance;
   if(b.filled&&b.n>0&&profit>b.peakProfit){b.peakProfit=profit;b.lotsAtPeak=b.sumLots;}
   if(b.firstFillMs>=0)
   {
      double adverse=b.side*(b.anchor-ShadowCoreExitPrice(b,q));
      if(b.tAdv2Ms<0&&adverse>=2.0)b.tAdv2Ms=q.ms;
      if(b.tAdv5Ms<0&&adverse>=5.0)b.tAdv5Ms=q.ms;
   }
}

// One tick for one basket, in the order of section 6.3:
// stop-out, target, add. (Swap is applied by the caller before this.)
int ShadowCoreStep(ShadowBasket &b,const ShadowQuote &q,const ShadowSpec &s)
{
   b.soNow=false;b.lastEvent=0;
   // Stop-out: liquidate the largest floating loss first while level <= SO.
   while(b.n>0)
   {
      double used=ShadowCoreUsedMargin(b,q,s);
      if(used<=0||ShadowCoreEquity(b,q,s)/used*100.0>s.soLevel)break;
      double px=ShadowCoreExitPrice(b,q);
      int worst=0;double worstPl=0;
      for(int i=0;i<b.n;i++)
      {
         double pl=b.side*(px-b.fill[i])*b.lots[i];
         if(i==0||pl<worstPl){worst=i;worstPl=pl;}
      }
      double lots=b.lots[worst];
      ShadowCoreClosePos(b,worst,q,s);
      b.stopouts++;
      if(b.firstSoMs<0){b.firstSoMs=q.ms;b.soNow=true;}
      b.addsFrozen=true;
      b.lastEvent=2;b.lastEventPrice=px;b.lastEventLots=lots;
   }
   if(b.filled&&b.n==0)return SHADOW_RES_BLOWN;
   ShadowCoreStats(b,q,s);
   // Target: exit-side price reached.
   if(b.filled&&b.side*(ShadowCoreExitPrice(b,q)-b.target)>=0)
   {
      ShadowCoreCloseAll(b,q,s);
      return b.stopouts>0?SHADOW_RES_WIN_AFTER_STOPOUT:SHADOW_RES_WIN;
   }
   // Add step (ApexBasketManage steps 3-7).
   if(q.windowClosed||b.addsFrozen)return SHADOW_RES_NONE;
   if(b.lastAttempt>=0&&q.ms-b.lastAttempt<s.gapMs)return SHADOW_RES_NONE;
   b.lastAttempt=q.ms;
   double price=ShadowCoreEntryPrice(b,q);
   if(b.side*(b.target-price)<=0)return SHADOW_RES_NONE;
   if(b.n>=SHADOW_MAX_POS){b.posCap=true;return SHADOW_RES_NONE;}
   double vol=ShadowCoreAffordable(b,q,s);
   if(vol<=0)return SHADOW_RES_NONE;
   ShadowCoreAdd(b,vol,price,q.ms,s);
   ShadowCoreStats(b,q,s);
   return SHADOW_RES_NONE;
}
