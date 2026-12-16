import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {generateApexV4120,perOrderSizing} from '../scripts/build-apex-v4-120.mjs';

test('same approved clip reaches per-account sizing, including minimum legal fallback', async t=>{
 const work=await mkdtemp(join(tmpdir(),'apex-per-order-sizing-'));
 t.after(()=>rm(work,{recursive:true,force:true}));
 const cpp=`
#include <algorithm>
#include <cassert>
#include <cmath>
#include <limits>
#include <string>
using string=std::string;
long report=500;
double minimum=.01;
int apexVirtualLeverage=0;
string _Symbol="XAUUSD+";
enum {SYMBOL_VOLUME_MIN,ACCOUNT_LEVERAGE};
long AccountInfoInteger(int){return report;}
double SymbolInfoDouble(const string&,int){return minimum;}
bool MathIsValidNumber(double x){return std::isfinite(x);}
double MathMin(double a,double b){return std::min(a,b);}
double MathMax(double a,double b){return std::max(a,b);}
${perOrderSizing}
void equal(double actual,double expected){assert(std::abs(actual-expected)<1e-9);}
int main(){
 for(int config:{0,100,200,500}){
   apexVirtualLeverage=config;
   // Same eligible BUY/SELL leads here, with only the lot size changing.
   equal(ApexRequestedOrderVolume(.1),config==0?.1:.1*config/500.0);
 }
 apexVirtualLeverage=100;
 equal(ApexRequestedOrderVolume(.03),.01);
 equal(ApexRequestedOrderVolume(.01),.01);
 equal(ApexRequestedOrderVolume(.005),0); // never exceed existing strategy/retry ceiling
 equal(ApexRequestedOrderVolume(0),0);
 equal(ApexRequestedOrderVolume(std::numeric_limits<double>::quiet_NaN()),0);
 apexVirtualLeverage=500;report=200;equal(ApexRequestedOrderVolume(.1),.1); // never increase approved clip
 apexVirtualLeverage=200;report=0;equal(ApexRequestedOrderVolume(.1),.01);
 minimum=0;equal(ApexRequestedOrderVolume(.1),0);
}
`;
 await writeFile(join(work,'check.cpp'),cpp);
 execFileSync(process.env.CXX||'c++',['-std=c++17',join(work,'check.cpp'),'-o',join(work,'check')],{stdio:'pipe'});
 execFileSync(join(work,'check'),[],{stdio:'pipe'});
 assert.doesNotMatch(perOrderSizing,/PositionsTotal|OrdersTotal|ACCOUNT_MARGIN_FREE|ACCOUNT_EQUITY|OrderCalcMargin/);
});

test('pinned candidate changes lot sizing only, keeping broker and signal gates intact',{
 skip:!process.env.APEX_PINNED_XAUCLOUD
},async t=>{
 const work=await mkdtemp(join(tmpdir(),'apex-4120-source-'));
 t.after(()=>rm(work,{recursive:true,force:true}));
 const result=await generateApexV4120(process.env.APEX_PINNED_XAUCLOUD,work);
 assert.equal(result.eaVersion,'4.120');
 assert.equal(result.status,'UNPUBLISHED_SOURCE_CANDIDATE');
 assert.deepEqual(Object.keys(result.productionSources).filter(k=>result.productionSources[k]!==result.base.productionSources[k]).sort(),['Apex-V4-Engine.mqh','Apex-V4.mq5']);
 const engine=await readFile(join(work,'Apex-V4-Engine.mqh'),'utf8');
 assert.match(engine,/double preferred=ApexRequestedOrderVolume\(apexBasketVolume\);/);
 assert.match(engine,/MathMin\(preferred,apexBasketRetryCeiling\)/);
 assert.match(engine,/double ceiling=requestedCeiling;/);
 assert.match(engine,/bool checked=OrderCheck\(req,check\);/);
 assert.match(engine,/if\(check\.margin_free>=-1e-8\)return vol;/);
 assert.match(engine,/TRADE_RETCODE_NO_MONEY.*TRADE_RETCODE_INVALID_VOLUME.*TRADE_RETCODE_LIMIT_VOLUME/);
 assert.match(engine,/ApexBasketStart\(side,anchor,"CANONICAL_STRONG_OUTLOOK:/);
 assert.match(engine,/ApexBasketStart\(chosen.side,entry,"NATIVE_XAUCLOUD_PULLBACK:/);
 assert.match(engine,/if\(volume<=0\).*BROKER_MARGIN_OR_VOLUME/);
 assert.match(engine,/if\(leverageWire>=0&&leverageWire!=apexVirtualLeverage\)return;/);
 assert.doesNotMatch(engine,/ApexVirtualCeiling|equity-used/);
});
