// Scenario tests for ea/Apex-V4-Shadow-Core.mqh. The core file and the real
// ApexBasketClip (ea/Apex4-NativeBasket-Tester.mqh) are compiled verbatim via
// shadow_extracted.h, which tests/native/shadow_core.mjs generates.
#include <cstdio>
#include <cmath>
#include <cstring>
inline double MathMin(double a,double b){return a<b?a:b;}
inline double MathMax(double a,double b){return a>b?a:b;}
inline double MathFloor(double v){return std::floor(v);}
inline double MathCeil(double v){return std::ceil(v);}
inline double MathAbs(double v){return std::fabs(v);}
inline double NormalizeDouble(double v,int d){double f=std::pow(10.0,d);return std::floor(v*f+0.5)/f;}
template<class T> void ZeroMemory(T &x){memset((void*)&x,0,sizeof(T));}
#include "shadow_extracted.h"

static int failures=0;
#define CHECK(cond,msg) do{ if(cond) std::printf("PASS %s\n",msg); else {std::printf("FAIL %s (line %d)\n",msg,__LINE__); failures++;} }while(0)

static ShadowSpec spec(double lev,double so){
  ShadowSpec s; s.contract=100; s.step=0.01; s.vmin=0.01; s.vmax=100; s.volLimit=0; s.k=100; // margin per lot = 100*price/lev
  s.lev=lev; s.soLevel=so; s.commission=0; s.gapMs=100; return s;
}
static ShadowQuote quote(long ms,double bid,double ask,bool closed=false){ShadowQuote q;q.ms=ms;q.bid=bid;q.ask=ask;q.windowClosed=closed;return q;}
static ShadowBasket B; // ~32 KB, keep off the stack

static void fillFlat(ShadowBasket &b,const ShadowSpec &s,double px,long &ms,int ticks){
  for(int i=0;i<ticks;i++){ms+=100;ShadowCoreStep(b,quote(ms,px,px),s);}
}

int main(){
  // 1) 1:500, $1,000, gold 4450, zero spread, then a jump to +$5.
  //    Fill-to-margin gives floor(1000*500/(100*4450)/0.01)*0.01 = 1.12 lots,
  //    so the win is 5 * 1.12 * 100 = $560 = +56.0%. Tolerance 0.5 pct-points
  //    covers only rounding of the last affordable step (0.01 lot = 0.5%).
  {
    ShadowSpec s=spec(500,0); long ms=0;
    int st=ShadowCoreStart(B,1,4450,ApexBasketClip(1000),1000,quote(ms,4450,4450),s);
    CHECK(st==SHADOW_START_OK&&std::fabs(B.clip-0.5)<1e-9,"start ok with $1000 clip 0.50");
    ShadowCoreStep(B,quote(ms,4450,4450),s);
    CHECK(B.filled&&B.fills==1,"first order fills on the signal tick");
    fillFlat(B,s,4450,ms,10);
    CHECK(std::fabs(B.sumLots-1.12)<1e-9,"fill-to-margin reaches 1.12 lots");
    int r=ShadowCoreStep(B,quote(ms+100,4455,4455),s);
    double pct=(B.balance-1000)/1000*100;
    std::printf("  win pnl %.3f%%\n",pct);
    CHECK(r==SHADOW_RES_WIN&&std::fabs(pct-56.0)<0.5,"WIN at +$5 with pnl close to +56%");
  }
  // 2) Same basket, adverse move of ~$8.93 with a 0% stop-out -> BLOWN.
  {
    ShadowSpec s=spec(500,0); long ms=0;
    ShadowCoreStart(B,1,4450,0.5,1000,quote(ms,4450,4450),s);
    ShadowCoreStep(B,quote(ms,4450,4450),s); fillFlat(B,s,4450,ms,10);
    int r=ShadowCoreStep(B,quote(ms+=100,4441.2,4441.2),s);
    CHECK(r==SHADOW_RES_NONE,"still alive $8.80 against");
    r=ShadowCoreStep(B,quote(ms+=100,4441.0,4441.0),s);
    CHECK(r==SHADOW_RES_BLOWN&&B.n==0,"BLOWN about $8.9 against at 1:500 with 0% stop-out");
    CHECK(B.balance<=0.0+1e-6,"blown balance is <= 0 and recorded as-is");
  }
  // 3) 50% stop-out liquidates the worst position first and leaves the rest open.
  {
    ShadowSpec s=spec(500,50); long ms=0;
    ShadowCoreStart(B,1,4450,0.5,1000,quote(ms,4450,4450),s);
    ShadowCoreAdd(B,0.4,4450,ms,s); ShadowCoreAdd(B,0.4,4452,ms,s); ShadowCoreAdd(B,0.4,4451,ms,s);
    // At 4446: losses $160/$240/$200, equity 400, used 1.2*100*4446/500 = 1067 -> 37% <= 50.
    // Closing the $240 loser leaves equity 400 on used 711 -> 56% > 50, so two positions stay open.
    int r=ShadowCoreStep(B,quote(ms+=100,4446,4446),s);
    CHECK(r==SHADOW_RES_NONE&&B.stopouts==1&&B.n==2,"partial stop-out closes one and leaves two open");
    bool worstGone=true; for(int i=0;i<B.n;i++) if(std::fabs(B.fill[i]-4452)<1e-9) worstGone=false;
    CHECK(worstGone,"largest floating loss (fill 4452) closed first");
    CHECK(B.addsFrozen&&B.soNow,"adds frozen after the first stop-out");
    long before=B.fills; ShadowCoreStep(B,quote(ms+=1000,4449,4449),s);
    CHECK(B.fills==before,"no adds after a stop-out even with margin free");
  }
  // 4) Floating profit frees margin: extra adds raise total lots.
  {
    ShadowSpec s=spec(500,0); long ms=0;
    ShadowCoreStart(B,1,4450,0.5,1000,quote(ms,4450,4450),s);
    ShadowCoreStep(B,quote(ms,4450,4450),s); fillFlat(B,s,4450,ms,10);
    double flat=B.sumLots;
    for(int i=1;i<=30;i++){ms+=100;ShadowCoreStep(B,quote(ms,4450+i*0.1,4450+i*0.1),s);}
    std::printf("  lots flat %.2f -> after +$3 %.2f\n",flat,B.sumLots);
    CHECK(B.sumLots>flat+0.2,"floating profit allows extra adds");
  }
  // 5) Window closed: no adds.
  {
    ShadowSpec s=spec(500,0); long ms=0;
    ShadowCoreStart(B,1,4450,0.5,1000,quote(ms,4450,4450),s);
    ShadowCoreStep(B,quote(ms,4450,4450),s);
    long before=B.fills;
    for(int i=0;i<5;i++)ShadowCoreStep(B,quote(ms+=100,4450,4450,true),s);
    CHECK(B.fills==before,"no adds while the entry window is closed");
    int st=ShadowCoreStart(B,1,4450,0.5,1000,quote(0,4450,4450,true),s);
    CHECK(st==SHADOW_REJECT_WINDOW,"start rejected while the window is closed");
  }
  // 6) Pacing uses tick time; lastAttempt is set before the volume check.
  {
    ShadowSpec s=spec(500,0); long ms=1000;
    ShadowCoreStart(B,1,4450,0.5,1000,quote(ms,4450,4450),s);
    ShadowCoreStep(B,quote(ms,4450,4450),s);
    CHECK(B.fills==1&&B.lastAttempt==1000,"first attempt at signal tick");
    ShadowCoreStep(B,quote(1050,4450,4450),s);
    CHECK(B.fills==1&&B.lastAttempt==1000,"no attempt 50 ms later");
    ShadowCoreStep(B,quote(1100,4450,4450),s);
    CHECK(B.fills==2&&B.lastAttempt==1100,"attempt and add at +100 ms");
    fillFlat(B,s,4450,ms=1100,10);  // margin now exhausted
    long lastFilled=B.fills; long attempt=B.lastAttempt;
    CHECK(B.lastAttempt==ms,"exhausted-margin attempt still sets lastAttempt");
    ShadowCoreStep(B,quote(attempt+60,4453,4453),s); // profit frees margin, but only 60 ms later
    CHECK(B.fills==lastFilled,"pacing blocks the add 60 ms after a failed attempt");
    ShadowCoreStep(B,quote(attempt+100,4453,4453),s);
    CHECK(B.fills==lastFilled+1,"add happens once 100 ms have passed");
  }
  // 7) Clip tiers and volume-step rounding match ApexBasketClip / ApexBasketStart.
  {
    CHECK(ApexBasketClip(19.99)==0&&ApexBasketClip(20)==0.01&&ApexBasketClip(50)==0.02&&ApexBasketClip(100)==0.05&&
          ApexBasketClip(200)==0.10&&ApexBasketClip(500)==0.20&&ApexBasketClip(1000)==0.50&&ApexBasketClip(1e6)==0.50,"clip tiers");
    ShadowSpec s=spec(500,0); s.step=0.1; s.vmin=0.1;
    CHECK(std::fabs(ShadowCoreNormalizeClip(0.5,s)-0.5)<1e-9,"0.50 on a 0.1 step stays 0.50");
    CHECK(ShadowCoreNormalizeClip(0.05,s)==0,"0.05 below a 0.1 minimum is rejected");
    s.vmax=0.3;
    CHECK(std::fabs(ShadowCoreNormalizeClip(0.5,s)-0.3)<1e-9,"clip capped at volume max");
    s=spec(500,0);
    CHECK(ShadowCoreStart(B,1,4450,ApexBasketClip(10),10,quote(0,4450,4450),s)==SHADOW_REJECT_INVALID_VOLUME,"equity under $20 rejects INVALID_VOLUME");
    CHECK(ShadowCoreStart(B,1,4450,0.5,1000,quote(0,4455,4455),s)==SHADOW_REJECT_TARGET_PASSED,"price beyond target rejects TARGET_PASSED");
  }
  // 7b) Broker volume limit caps total open lots (OrderCheck LIMIT_VOLUME -> smaller order).
  {
    ShadowSpec s=spec(2000,0); s.volLimit=1.2; long ms=0;
    ShadowCoreStart(B,1,4450,0.5,1000,quote(ms,4450,4450),s);
    ShadowCoreStep(B,quote(ms,4450,4450),s); fillFlat(B,s,4450,ms,10);
    CHECK(std::fabs(B.sumLots-1.2)<1e-9,"volume limit caps open lots at 1.20");
  }
  // 8) Sell basket mirrors: exit at ask, target anchor-5.
  {
    ShadowSpec s=spec(500,0); long ms=0;
    ShadowCoreStart(B,-1,4450,0.5,1000,quote(ms,4450,4450),s);
    ShadowCoreStep(B,quote(ms,4450,4450),s); fillFlat(B,s,4450,ms,10);
    int r=ShadowCoreStep(B,quote(ms+100,4444.9,4445.0),s);
    CHECK(r==SHADOW_RES_WIN&&std::fabs((B.balance-1000)/10-56.0)<0.5,"sell WIN when ask reaches anchor-5");
  }
  std::printf(failures?"FAILURES %d\n":"ALL PASS\n",failures);
  return failures?1:0;
}
