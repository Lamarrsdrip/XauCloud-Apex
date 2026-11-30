import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

let cached=null, pending=null;
const fail=reason=>({knowledge:null,reason});
export async function loadOutlookKnowledge(env=process.env,now=Date.now()){
 const file=env.APEX4_KNOWLEDGE_FILE||(env.DATA_DIR?path.join(env.DATA_DIR,'apex4-knowledge.json'):null);
 if(!file)return fail('NOT_CONFIGURED');
 // Share same-file work only; path and file identity are part of the cache key.
 if(pending?.file===file&&pending.now===now)return pending.promise;
 const promise=(async()=>{
  try{
   const st=await fs.stat(file);
   if(!st.isFile())return fail('FILE_UNREADABLE');
   if(st.size>20_000_000)return fail('KNOWLEDGE_TOO_LARGE');
   const key=JSON.stringify([file,st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs]);
   let k=cached?.key===key?cached.knowledge:null;
   if(!k){
    let parsed;
    try{parsed=JSON.parse(await fs.readFile(file,'utf8'));}catch(e){return fail(e instanceof SyntaxError?'INVALID_KNOWLEDGE':'FILE_UNREADABLE');}
    if(!parsed||parsed.version!=='APEX4_XAUCLOUD_DETERMINISTIC_V1'||!Number.isFinite(parsed.dataThrough)||parsed.dataThrough<=0||parsed.dataThrough>8640000000000000||!Array.isArray(parsed.rules)||!parsed.history||!Array.isArray(parsed.hours)||!Array.isArray(parsed.pullbacks))return fail('INVALID_KNOWLEDGE');
    if(!['STRONG','STANDARD','WEAK'].every(g=>Number.isInteger(parsed.history[g]?.signals)&&parsed.history[g].signals>=0))return fail('INVALID_KNOWLEDGE');
    if(!parsed.rules.every(r=>r&&typeof r.feature==='string'&&typeof r.bucket==='string'&&typeof r.good==='boolean'&&Number.isFinite(r.train?.mean_r)&&Number.isFinite(r.validation?.mean_r)))return fail('INVALID_KNOWLEDGE');
    k={...parsed,digest:crypto.createHash('sha256').update(JSON.stringify(parsed)).digest('hex')};
    cached={key,knowledge:k};
   }
   if(k.dataThrough>now)return fail('FUTURE_KNOWLEDGE');
   return {knowledge:k,reason:!k.rules.length?'NO_RULES':!k.history.STRONG.signals?'NO_STRONG_CASES':null};
  }catch(e){return fail(e?.code==='ENOENT'?'FILE_MISSING':'FILE_UNREADABLE');}
 })();
 pending={file,now,promise};
 try{return await promise;}finally{if(pending?.promise===promise)pending=null;}
}
export async function outlookKnowledgeStatus(env=process.env,now=Date.now()){
 const {knowledge:k,reason}=await loadOutlookKnowledge(env,now);
 return {status:reason?'OUTLOOK_GRADE_UNAVAILABLE':'CALIBRATED_RULES_AVAILABLE',reason,rules:k?.rules.length??0,strongCases:k?.history.STRONG.signals??0,through:k?new Date(k.dataThrough).toISOString():null};
}
