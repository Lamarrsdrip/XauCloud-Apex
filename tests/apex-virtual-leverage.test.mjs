import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeVirtualLeverage, NATIVE_VIRTUAL_LEVERAGES } from '../intelligence/apex4-native-basket-contract.mjs';
import { nativeControlReceipt, nativeReportScope } from '../native-runtime-reliability.mjs';
test('valid leverage and Bybit symbol',()=>{
 assert.deepEqual(NATIVE_VIRTUAL_LEVERAGES,[0,100,200,500]);
 assert.equal(nativeVirtualLeverage('200'),0);
 assert.equal(nativeVirtualLeverage(200),200);
 assert.deepEqual(nativeReportScope({symbol:'XAUUSD+',magic:'90410001'}),{symbol:'XAUUSD+',magic:'90410001'});
});
test('selected leverage must be acknowledged',()=>{
 const b={controlRevisionSupported:true,controlRevision:2,terminalArmed:true,strategy:'BOTH',stopLossControl:true,stopLossMode:'NONE'};
 assert.equal(nativeControlReceipt(b,2,{armed:true},'BOTH','NONE',200).inSync,false);
 assert.equal(nativeControlReceipt({...b,virtualLeverageControl:true,virtualLeverage:100},2,{armed:true},'BOTH','NONE',200).inSync,false);
 assert.equal(nativeControlReceipt({...b,virtualLeverageControl:true,virtualLeverage:200},2,{armed:true},'BOTH','NONE',200).inSync,true);
});