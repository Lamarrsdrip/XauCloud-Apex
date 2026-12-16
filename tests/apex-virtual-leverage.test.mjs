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
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';

test('execute the exact MQL virtual sizing function against broker API stubs',async t=>{
 const builder=await readFile(new URL('../scripts/build-apex-v4-119.mjs',import.meta.url),'utf8');
 const line=builder.split('\n').find(l=>l.includes('"int apexVirtualLeverage=0;')&&l.includes('engine = once'));
 assert.ok(line);
 const mql=JSON.parse(line.slice(line.indexOf('"int apexVirtualLeverage=0;'),line.lastIndexOf("+'bool ApexBasketInit()")));
 const cpp=await readFile(new URL('./native/virtual-leverage-shim.cpp',import.meta.url),'utf8');
 const dir=await mkdtemp(join(tmpdir(),'apex-virtual-margin-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 await writeFile(join(dir,'sizing.cpp'),cpp.replace('// EXACT_MQL_SIZING',()=>mql));
 execFileSync(process.env.CXX||'c++',['-std=c++17','-O2',join(dir,'sizing.cpp'),'-o',join(dir,'check')],{stdio:'pipe'});
 assert.equal(execFileSync(join(dir,'check'),{encoding:'utf8'}).trim(),'virtual margin checks passed');
});
