import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,webkit} from 'playwright';

const state={license:{key:'TEST-APEX',status:'ACTIVE',account:'123'},mt5:{status:'CONNECTED'},
 account:{account:'123',observationStatus:'LIVE',asOf:new Date().toISOString(),equity:201.92,balance:201.92,broker:'Bybit-Live-4',currency:'UST',leverage:500},
 candidate:{mode:'APEX4_NATIVE_BASKET',fresh:true,status:'ARMED',strategy:'BOTH',virtualLeverage:200,appliedVirtualLeverage:200,virtualLeverageControl:true,
  basket:{equity:201.92,balance:201.92,freeMargin:199.94,floatingPL:1.55,currency:'UST',broker:'Bybit-Live-4'}},
 control:{desired:{armed:true,revision:7},receipt:{supported:true,inSync:true,virtualLeverageInSync:true}},
 performance:{status:'WAITING_FOR_REPORT_SCOPE'}};
for(const engine of process.env.CI?[chromium]:[webkit,chromium]){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
  let response=200,requests=0;
  const pageErrors=[];
  page.on('pageerror',err=>pageErrors.push(err.message));
  await page.route('https://apex.test/**',async route=>{
   const {pathname}=new URL(route.request().url());
   if(pathname==='/api/auth/me'){
    requests++;
    if(response==='malformed')return route.fulfill({body:'<html>temporary proxy page</html>',contentType:'text/html'});
    if(response!==200)return route.fulfill({status:response,json:{error:'test'}});
    return route.fulfill({json:state});
   }
   if(pathname.startsWith('/api/'))return route.fulfill({json:{}});
   const file=pathname==='/'?'index.html':pathname.slice(1);
   const contentType=file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':'application/octet-stream';
   try{return route.fulfill({body:await readFile(new URL('../public/'+file,import.meta.url)),contentType});}catch{return route.fulfill({status:404});}
  });
  await page.goto('https://apex.test');
  const equity=page.locator('.apx-account-hero .apx-number');
  await equity.waitFor();
  assert.equal(await equity.innerText(),'201.92 UST');
  await page.getByText('MT5 confirmed the saved settings').waitFor();
  response=503;
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.getByText('Dashboard refresh interrupted. Showing the last MT5 report while reconnecting.').waitFor();
  assert.match(await page.locator('.apx-account-hero').innerText(),/Last reported account equity[\s\S]*201.92 UST[\s\S]*last reported\): 1:500/);
  assert.equal(await equity.innerText(),'201.92 UST');
  assert.doesNotMatch(await page.locator('.apx-account-hero').innerText(),/199.94 UST|1.55 UST/);
  assert.equal(await page.getByText('MT5 confirmed the saved settings').count(),0);
  assert.equal(await page.getByText('MT5 confirmed for new orders.',{exact:false}).count(),0);
  const priorRequests=requests;
  response=200;
  await page.getByText('MT5 confirmed the saved settings').waitFor({timeout:3500});
  assert.equal(requests,priorRequests+1);
  response='malformed';
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.getByText('Reconnecting dashboard',{exact:true}).waitFor();
  assert.equal(await equity.innerText(),'201.92 UST');
  response=401;
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.locator('#app-shell').waitFor({state:'hidden'});
  assert.equal(await equity.count(),0);
  assert.deepEqual(pageErrors,[]);
  console.log(engine.name()+': 503, retry, malformed proxy response and revoked session passed');
 }finally{await browser.close();}
}
