import { createHash } from 'node:crypto';
const digest=(...v)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export function nativePositionAlert(prev,next,identity){
 if(!prev||!next||prev.broker!==next.broker||prev.environment!==next.environment||next.observedAt<=prev.observedAt||next.observedAt-prev.observedAt>30_000)return null;
 if(!Number.isInteger(prev.positions)||!Number.isInteger(next.positions))return null;
 const common={...identity,ts:new Date(next.observedAt).toISOString(),symbol:'XAUUSD',side:next.side||prev.side,positions:next.positions};
 if(next.positions>prev.positions)return {...common,type:'NATIVE_POSITIONS_OBSERVED',first:prev.positions===0,eventId:digest(identity,next.observedAt,'positions',next.positions)};
 if(prev.positions>0&&next.positions===0&&!next.active)return {...common,type:'NATIVE_BASKET_FLAT',eventId:digest(identity,next.observedAt,'flat')};
 return null;
}
export function nativeSignalAlert(signal,identity){
 if(!signal||!['STRONG','STANDARD','WEAK'].includes(signal.grade)||signal.status!=='ACTIONABLE')return null;
 // One alert type for every grade (existing preference key); the grade is carried for the text.
 return {...identity,type:'NATIVE_STRONG_OUTLOOK_RECEIVED',grade:signal.grade,eventId:digest(identity,signal.id,'strong-outlook'),signalId:signal.id,side:signal.side,price:signal.entry,symbol:'XAUUSD',ts:new Date(signal.publishedAt).toISOString()};
}
