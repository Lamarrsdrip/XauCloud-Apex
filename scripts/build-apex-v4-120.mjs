import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {generateApexV4119} from './build-apex-v4-119.mjs';

export const eaVersion='4.120';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

export const perOrderSizing=String.raw`double ApexRequestedOrderVolume(const double approvedClip)
{
   if(apexVirtualLeverage==0)return approvedClip;
   const double minimum=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN);
   if(!MathIsValidNumber(approvedClip)||!MathIsValidNumber(minimum)||minimum<=0||approvedClip<minimum)return 0;
   const long brokerLeverage=AccountInfoInteger(ACCOUNT_LEVERAGE);
   if(brokerLeverage<=0)return minimum; // unknown ratio: only try the smallest legal lot
   double ratio=MathMin(1.0,(double)apexVirtualLeverage/(double)brokerLeverage);
   // An enabled strategy's signal reaches the real margin check even when
   // its scaled lot is fractional below the broker minimum. This cannot
   // raise the original strategy clip or a smaller broker-retry ceiling.
   return MathMin(approvedClip,MathMax(minimum,approvedClip*ratio));
}
`;

function once(source,before,after){
  if(source.split(before).length!==2)throw Error('Apex 4.119 source anchor changed: '+before);
  return source.replace(before,()=>after);
}

export function applyApexV4120(files){
  const source=once(String(files['Apex-V4.mq5']),'#property version   "4.119"','#property version   "4.120"');
  let engine=String(files['Apex-V4-Engine.mqh']);
  engine=once(engine,'Print("Apex V4.119 | "','Print("Apex V4.120 | "');
  engine=once(engine,String.raw`\"eaVersion\":\"4.119\"}`,String.raw`\"eaVersion\":\"4.120\"}`);
  const start=engine.indexOf('bool ApexVirtualGold('),end=engine.indexOf('bool ApexBasketInit()');
  if(start<0||end<=start||engine.indexOf('bool ApexVirtualGold(',start+1)>=0)throw Error('Apex 4.119 sizing section changed');
  engine=engine.slice(0,start)+perOrderSizing+engine.slice(end);
  engine=once(engine,'double ceiling=ApexVirtualCeiling(price,requestedCeiling);','double ceiling=requestedCeiling;');
  engine=once(engine,'double ceiling=apexBasketRetryCeiling>0?MathMin(apexBasketVolume,apexBasketRetryCeiling):apexBasketVolume;',
    'double preferred=ApexRequestedOrderVolume(apexBasketVolume);\n   double ceiling=apexBasketRetryCeiling>0?MathMin(preferred,apexBasketRetryCeiling):preferred;');
  return {...files,'Apex-V4.mq5':Buffer.from(source),'Apex-V4-Engine.mqh':Buffer.from(engine)};
}

export async function generateApexV4120(upstream,destination){
  const work=await mkdtemp(join(tmpdir(),'apex-v4120-'));
  try{
    const base=await generateApexV4119(upstream,work), files={};
    for(const [name,digest] of Object.entries(base.productionSources)){
      files[name]=await readFile(join(work,name));
      if(hash(files[name])!==digest)throw Error('4.119 source digest mismatch: '+name);
    }
    const candidate=applyApexV4120(files);
    for(const [name,bytes] of Object.entries(candidate)){
      const output=join(destination,name);await mkdir(dirname(output),{recursive:true});await writeFile(output,bytes);
    }
    const receipt={product:'Apex V4',eaVersion,status:'UNPUBLISHED_SOURCE_CANDIDATE',filename:'Apex-V4.ex5',
      base:{eaVersion:base.eaVersion,productionSources:base.productionSources},
      productionSources:Object.fromEntries(Object.entries(candidate).map(([name,bytes])=>[name,hash(bytes)]))};
    await writeFile(join(destination,'Apex-V4.source.json'),JSON.stringify(receipt,null,2)+'\n');
    return receipt;
  }finally{await rm(work,{recursive:true,force:true});}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [source,output]=process.argv.slice(2);
  if(!source||!output||resolve(source)===resolve(output))throw Error('Usage: node scripts/build-apex-v4-120.mjs <pinned XauCloud ea_code> <candidate output directory>');
  console.log(JSON.stringify(await generateApexV4120(resolve(source),resolve(output)),null,2));
}
