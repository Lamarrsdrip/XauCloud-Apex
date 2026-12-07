// One shared, short-lived read for all terminals. Never reuse a signal
// after its source expiry or on a bridge failure. No synthetic signal.
export const PUBLIC_OUTLOOK_HOURS=Object.freeze(Array.from({length:24},(_,i)=>i));
const none=status=>({status,signal:null});
export function normalizePublicOutlook(body,now=Date.now()){
 if(body?.ok!==true||body.source!=='XAUCLOUD_PUBLIC_OUTLOOK'||typeof body.status!=='string')return none('BRIDGE_UNAVAILABLE');
 if(body.status!=='STRONG')return none(body.status);
 const s=body.signal;
 if(!s||s.grade!=='STRONG'||s.status!=='ACTIONABLE'||!['BUY','SELL'].includes(s.side)||typeof s.id!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(s.id)||!Number.isFinite(s.entry)||s.entry<=5||!Number.isSafeInteger(s.publishedAt)||!Number.isSafeInteger(s.expiresAt))return none('INVALID_SOURCE_SIGNAL');
 if(s.publishedAt>now||s.expiresAt<=now||now-s.publishedAt>=60000||s.expiresAt>s.publishedAt+60000)return none('OUTLOOK_EXPIRED');
 return {status:'STRONG',signal:{id:s.id,grade:s.grade,status:s.status,side:s.side,entry:s.entry,publishedAt:s.publishedAt,expiresAt:s.expiresAt}};
}
export function createPublicOutlookReader(request,{clock=Date.now,cacheMs=300}={}){
 let pending=null,cached=null;
 return async({signal}={})=>{
  if(signal?.aborted)return none('CANONICAL_OUTLOOK_UNAVAILABLE');
  const now=clock();
  if(!pending&&(!cached||now-cached.at>=cacheMs)){
   pending=Promise.resolve().then(request).then(body=>{cached={at:clock(),body};},()=>{cached={at:clock(),body:null};}).finally(()=>{pending=null;});
  }
  if(pending&&signal){
   let abort;
   const deadline=new Promise(resolve=>{
    abort=()=>resolve(false);
    signal.addEventListener('abort',abort,{once:true});
   });
   try{
    if(!await Promise.race([pending.then(()=>true),deadline]))return none('CANONICAL_OUTLOOK_UNAVAILABLE');
   }finally{signal.removeEventListener('abort',abort);}
  }else if(pending)await pending;
  return normalizePublicOutlook(cached?.body,clock());
 };
}
