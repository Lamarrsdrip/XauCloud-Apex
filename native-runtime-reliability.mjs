// Standalone Apex native control storage helpers. Keep existing JSON storage readable
// while making each in-process read/modify/write use a single lock per backing file.
export function createSerialByKey() {
  const tails = new Map();
  return async function run(key, operation) {
    const prior = tails.get(key) || Promise.resolve();
    let release;
    const active = new Promise(resolve => { release = resolve; });
    const tail = prior.then(() => active);
    tails.set(key, tail);
    await prior;
    try { return await operation(); }
    finally { release(); if (tails.get(key) === tail) tails.delete(key); }
  };
}

export function parseLicenseExpiry(value) {
  if (value == null || value === "") return { ok:true, value:null };
  if (typeof value !== "string") return { ok:false, value:null };
  const str=value.trim();
  if (!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d))?$/.test(str))
    return { ok:false, value:null };
  const datePart=str.slice(0,10), midnight=Date.parse(datePart+"T00:00:00Z"), time=Date.parse(str);
  if(!Number.isFinite(midnight)||!Number.isFinite(time)||new Date(midnight).toISOString().slice(0,10)!==datePart)
    return { ok:false, value:null };
  return { ok:true, value:new Date(time).toISOString(), time };
}

export const NATIVE_CONTROL_LEASE_MS=30_000;
const safeStr=(v,max)=>typeof v==="string"&&v.trim().length<=max?v.trim():"";

export function readNativeControlEcho(body) {
  if (body.controlRevisionSupport!==true) return null;
  const instanceId=safeStr(body.terminalInstanceId,96);
  const brokerServer=safeStr(body.brokerServer,96);
  const appliedRevision=body.controlRevision;
  if (!/^[A-Za-z0-9_-]{12,96}$/.test(instanceId)||!brokerServer||
      !Number.isSafeInteger(appliedRevision)||appliedRevision<0) return false;
  return { instanceId, brokerServer, appliedRevision };
}

export function nativeTerminalGrant({licenses,key,current,echo,account,allowAcquire,now}) {
  // Existing open positions are never closed by this server grant. Rejected
  // owners get a disarmed response; the EA remains in charge of exits.
  const owner=current.nativeOwner;
  const sameOwner=owner&&echo&&owner.instanceId===echo.instanceId&&owner.brokerServer===echo.brokerServer;
  if (!echo&&owner) return {allowed:false,reason:"NATIVE_UPGRADE_REQUIRED"};
  if (!echo) {
    if(Object.values(licenses).some(lic=>lic.account===account&&lic.nativeOwner?.expiresAt>now))
      return {allowed:false,reason:"NATIVE_OWNER_ALREADY_ACTIVE"};
    return {allowed:true,owner:null};
  }
  if(owner&&owner.brokerServer!==echo.brokerServer) return {allowed:false,reason:"BROKER_BINDING_MISMATCH"};
  if(owner&&owner.expiresAt>now&&!sameOwner) return {allowed:false,reason:"NATIVE_OWNER_ALREADY_ACTIVE"};
  // Do not overlap a legacy terminal's remaining local authorization window
  // when the new terminal first takes over.
  if(!sameOwner&&!owner&&current.nativeBasket&&!current.nativeBasket.controlRevisionSupported&&
     current.nativeBasket.observedAt+16_000>now)
    return {allowed:false,reason:"WAITING_FOR_LEGACY_GRANT_TO_EXPIRE"};
  if(Object.entries(licenses).some(([other,lic])=>other!==key&&lic.account===account&&
      ((lic.nativeOwner?.brokerServer===echo.brokerServer&&lic.nativeOwner.expiresAt>now)||
       (!lic.nativeOwner&&lic.nativeBasket?.observedAt+16_000>now))))
    return {allowed:false,reason:"NATIVE_OWNER_ALREADY_ACTIVE"};
  if(!allowAcquire&&!sameOwner) return {allowed:false,reason:"CONTROL_POLL_REQUIRED"};
  if(!allowAcquire&&owner?.expiresAt<=now) return {allowed:false,reason:"CONTROL_POLL_REQUIRED"};
  return {allowed:true,owner:sameOwner&&(!allowAcquire||owner.expiresAt-now>20_000)?owner:
    {instanceId:echo.instanceId,brokerServer:echo.brokerServer,expiresAt:now+NATIVE_CONTROL_LEASE_MS}};
}

export function nativeControlReceipt(snapshot,revision,config,strategy,stopLoss,virtualLeverage=0) {
  if(!snapshot?.controlRevisionSupported)return {supported:false,appliedRevision:null,inSync:false,
    armedInSync:false,strategyInSync:false,stopLossInSync:false,virtualLeverageInSync:false};
  const appliedRevision=Number.isSafeInteger(snapshot.controlRevision)?snapshot.controlRevision:null;
  const exact=revision>0&&appliedRevision===revision;
  const armedInSync=exact&&snapshot.terminalArmed===(config.armed===true);
  const strategyInSync=exact&&snapshot.strategy===strategy;
  const stopLossInSync=exact&&snapshot.stopLossControl===true&&snapshot.stopLossMode===stopLoss;
  const virtualLeverageInSync=exact&&(snapshot.virtualLeverageControl===true?snapshot.virtualLeverage===virtualLeverage:virtualLeverage===0);
  return {supported:true,appliedRevision,inSync:armedInSync&&strategyInSync&&stopLossInSync&&virtualLeverageInSync,virtualLeverageInSync,
    armedInSync,strategyInSync,stopLossInSync};
}

export function nativeReportScope(input) {
  const symbol=safeStr(input?.symbol,40);
  const magic=String(input?.magic??"");
  if(!/^[A-Za-z0-9_.#+-]{1,40}$/.test(symbol)||!/^[1-9][0-9]{0,19}$/.test(magic))return null;
  return {symbol,magic};
}
