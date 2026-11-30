// Read-only production education export. No provider requests, no orders,
// no fabricated labels. Output must be a new private file.
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {trainKnowledge} from '../intelligence/apex4-engine.ts';
import {rollingSplits} from '../intelligence/xaucloud/aiTradingEducation.ts';

const [rootArg,outArg,fromArg='2021-11-01',toArg=new Date().toISOString()]=process.argv.slice(2);
if(!rootArg||!outArg)throw Error('Usage: node --experimental-strip-types scripts/provision-apex4-outlook.mjs XauCloud/backend_node NEW_OUTPUT_FILE [FROM_UTC] [TO_UTC]');
const root=path.resolve(rootArg),out=path.resolve(outArg),from=Date.parse(fromArg),to=Date.parse(toArg);
if(!(from<to&&to<=Date.now()))throw Error('INVALID_DATES');
process.chdir(root);
const {connectDb,closeDb}=await import(pathToFileURL(path.join(root,'dist/db.js')).href);
let rows;
try{
 const db=await connectDb();
 rows=await db.collection('ai_trading_cases').find({version:'TRADING_EDUCATION_V2_2026_11_27',at:{$gte:new Date(from).toISOString(),$lt:new Date(to).toISOString()}},{projection:{_id:0,case:1}}).sort({at:1}).toArray();
}finally{await closeDb();}
const slots=new Set();
const cases=[];
for(const {case:c} of rows){
 if(!c||c.engine!=='OUTLOOK'||!['BUY','SELL'].includes(c.side)||!c.features||!c.outcome?.first60||!Number.isFinite(c.outcome.published_r))continue;
 const t=Date.parse(c.at);
 if(!Number.isFinite(t)||t<from||t+270*60_000>to)continue;
 const slot=Math.floor(t/3600000);
 if(slots.has(slot))continue;
 slots.add(slot);
 cases.push({...c,id:createHash('sha256').update(String(c.id)).digest('hex'),at:new Date(t).toISOString()});
}
if(cases.length<200)throw Error('INSUFFICIENT_RESOLVED_OUTLOOK_CASES: '+cases.length);
const splits=rollingSplits(cases);
if(splits.method!=='ROLLING_60_20_20')throw Error('INSUFFICIENT_CHRONOLOGICAL_COVERAGE: '+splits.method);
const through=Math.min(to,Date.parse(cases.at(-1).at)+270*60_000);
const k=trainKnowledge(cases,[],Date.parse(splits.train_end),Date.parse(splits.validation_end),through);
if(!k.rules.length||!k.history.STRONG.signals)throw Error('NO_VALID_STRONG_CALIBRATION: '+JSON.stringify({rules:k.rules.length,strongCases:k.history.STRONG.signals}));
k.diagnostics.source={collection:'ai_trading_cases',version:'TRADING_EDUCATION_V2_2026_11_27',outlookOnly:true,split:splits.method};
const tmp=out+'.'+randomUUID()+'.tmp';
try{
 await fs.writeFile(tmp,JSON.stringify(k,null,2),{flag:'wx',mode:0o600});
 // Link is atomic and refuses to replace existing pullback or Outlook knowledge.
 await fs.link(tmp,out);
}finally{await fs.rm(tmp,{force:true});}
console.log(JSON.stringify({output:out,through:new Date(through).toISOString(),cases:k.diagnostics.caseCount,rules:k.rules.length,strongCases:k.history.STRONG.signals,holdout:k.diagnostics.outlookHoldout},null,2));
