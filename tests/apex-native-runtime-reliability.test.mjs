import assert from "node:assert/strict";
import test from "node:test";
import {createSerialByKey, parseLicenseExpiry, readNativeControlEcho, nativeTerminalGrant, nativeControlReceipt} from "../native-runtime-reliability.mjs";

test("expiry is validated and impossible calendar days fail closed",()=>{
  assert.equal(parseLicenseExpiry("2026-02-30").ok,false);
  assert.equal(parseLicenseExpiry("not-a-date").ok,false);
  assert.equal(parseLicenseExpiry("2027-01-01").value,"2027-01-01T00:00:00.000Z");
  assert.equal(parseLicenseExpiry("2027-01-01T01:00:00+01:00").value,"2027-01-01T00:00:00.000Z");
  assert.deepEqual(parseLicenseExpiry(null),{ok:true,value:null});
});

test("serialization protects a whole-file transaction even when the licences are distinct",async()=>{
  const withLock=createSerialByKey();
  let rows={}; const gates=[];
  for(const key of ["a","b","c"])gates.push(withLock("licences",async()=>{
    const old={...rows};await Promise.resolve();rows={...old,[key]:"saved"};
  }));
  await Promise.all(gates);assert.deepEqual(rows,{a:"saved",b:"saved",c:"saved"});
});

const current={account:"21",status:"ACTIVE"};
const terminal={instanceId:"terminal-test-123",brokerServer:"Broker-Test",appliedRevision:4};
const other={...terminal,instanceId:"terminal-other-123"};
const check=(extra={})=>nativeTerminalGrant({licenses:{a:current},key:"a",current,echo:terminal,account:"21",allowAcquire:true,now:10000,...extra});

test("native terminal receipt parses explicit capability without changing legacy mode",()=>{
  assert.equal(readNativeControlEcho({}),null);
  assert.equal(readNativeControlEcho({controlRevisionSupport:true,controlRevision:4}),false);
  assert.deepEqual(readNativeControlEcho({controlRevisionSupport:true,terminalInstanceId:terminal.instanceId,brokerServer:terminal.brokerServer,controlRevision:4}),terminal);
});

test("a newer terminal must wait out a legacy entry authorization",()=>{
  const legacy={...current,nativeBasket:{observedAt:8000}};
  assert.equal(check({current:legacy}).reason,"WAITING_FOR_LEGACY_GRANT_TO_EXPIRE");
  assert.equal(check({current:legacy,now:26000}).allowed,true);
  assert.equal(check({allowAcquire:false}).reason,"CONTROL_POLL_REQUIRED");
});

test("one active owner for a broker account, and Outlook cannot extend its lease",()=>{
  const first=check().owner,owned={...current,nativeOwner:first};
  assert.equal(check({current:owned,echo:other}).reason,"NATIVE_OWNER_ALREADY_ACTIVE");
  assert.equal(check({current:owned,echo:null}).reason,"NATIVE_UPGRADE_REQUIRED");
  assert.equal(check({current:owned,echo:{...terminal,brokerServer:"Other-Test"}}).reason,"BROKER_BINDING_MISMATCH");
  assert.equal(check({licenses:{a:current,b:owned},echo:other}).reason,"NATIVE_OWNER_ALREADY_ACTIVE");
  assert.equal(check({current:owned,allowAcquire:false,now:20000}).owner.expiresAt,first.expiresAt);
  assert.equal(check({current:owned,allowAcquire:false,now:first.expiresAt}).allowed,false);
  assert.equal(check({current:owned,echo:other,now:first.expiresAt}).owner.instanceId,other.instanceId);
});

test("matching values do not acknowledge a new or legacy command",()=>{
  let s={controlRevisionSupported:true,controlRevision:4,terminalArmed:true,strategy:"BOTH",stopLossControl:true,stopLossMode:"SL100"};
  assert.equal(nativeControlReceipt(s,5,{armed:true},"BOTH","SL100").inSync,false);
  assert.equal(nativeControlReceipt(s,4,{armed:true},"BOTH","SL50").inSync,false);
  assert.equal(nativeControlReceipt(s,4,{armed:true},"BOTH","SL100").inSync,true);
  assert.deepEqual(nativeControlReceipt({...s,controlRevisionSupported:false},4,{armed:true},"BOTH","SL100"),{supported:false,appliedRevision:null,inSync:false,armedInSync:false,strategyInSync:false,stopLossInSync:false,virtualLeverageInSync:false});
});

test("a confirmed pause is not confirmation of an unapplied strategy or stop",()=>{
  const receipt=nativeControlReceipt({controlRevisionSupported:true,controlRevision:7,
    terminalArmed:false,strategy:'BOTH',stopLossControl:true,stopLossMode:'SL100'},7,{armed:false},'PULLBACK','SL50');
  assert.equal(receipt.armedInSync,true);
  assert.equal(receipt.strategyInSync,false);
  assert.equal(receipt.stopLossInSync,false);
  assert.equal(receipt.inSync,false);
});
