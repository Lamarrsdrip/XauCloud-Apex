// One shared, short-lived read for all terminals. Never reuse a signal
// after its source expiry or on a bridge failure. No synthetic signal.
export const PUBLIC_OUTLOOK_HOURS=Object.freeze(Array.from({length:24},(_,i)=>i));
// 2026-12-17: Apex follows every graded XauCloud Outlook (same grading as XauCloud).
export const APEX_OUTLOOK_GRADES=Object.freeze(['STRONG','STANDARD','WEAK']);
// 2026-12-17: Apex enters only an Outlook that XauCloud marks as having passed
// XauCloud's four permanent M10 rules (Asia below A+, A+ reset pending, Grade B
// reversal, Grade B reset pending). No mark = no entry.
const none=status=>({status,signal:null});
export function normalizePublicOutlook(body,now=Date.now()){
 if(body?.ok!==true||body.source!=='XAUCLOUD_PUBLIC_OUTLOOK'||typeof body.status!=='string')return none('BRIDGE_UNAVAILABLE');
 if(!APEX_OUTLOOK_GRADES.includes(body.status))return none(body.status);
 const s=body.signal;
 if(!s||s.grade!==body.status||s.status!=='ACTIONABLE'||!['BUY','SELL'].includes(s.side)||typeof s.id!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(s.id)||!Number.isFinite(s.entry)||s.entry<=5||!Number.isSafeInteger(s.publishedAt)||!Number.isSafeInteger(s.expiresAt))return none('INVALID_SOURCE_SIGNAL');
 // 2026-12-17: no Apex-only 60 s cutoff. XauCloud's expiresAt is the authority:
 // it ends when the target or stop is touched, the Outlook window ends, or a
 // newer Outlook replaces it. Apex follows exactly that, never longer.
 if(s.publishedAt>now||s.expiresAt<=now||s.expiresAt<=s.publishedAt)return none('OUTLOOK_EXPIRED');
 if(s.m10!=='PASSED')return none('M10_RULES_NOT_CHECKED');
 return {status:s.grade,signal:{id:s.id,grade:s.grade,status:s.status,side:s.side,entry:s.entry,publishedAt:s.publishedAt,expiresAt:s.expiresAt}};
}
export function createPublicOutlookReader(request,{clock=Date.now,cacheMs=300}={}){
 let pending=null,cached=null;
 return async()=>{
  const now=clock();
  if(!pending&&(!cached||now-cached.at>=cacheMs)){
   pending=Promise.resolve().then(request).then(body=>{cached={at:clock(),body};},()=>{cached={at:clock(),body:null};}).finally(()=>{pending=null;});
  }
  if(pending)await pending;
  return normalizePublicOutlook(cached?.body,clock());
 };
}
