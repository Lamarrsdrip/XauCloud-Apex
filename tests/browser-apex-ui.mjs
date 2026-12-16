import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const browser=await chromium.launch({headless:true});
const savedChatId='5ef30eb6-1abe-4daa-b3e1-5944d788973b';
const chart=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+WQagAAAAASUVORK5CYII=','base64');
const recommendation='**SELL — Bearish pullback**\n\n**Entry:** 3654.20\nStop loss: 3658.50\nTP1: 3650.00\nTP2: 3646.00\nTP3: 3640.00\n\n**Reason:** Bearish structure is intact.';
const sample={dataAvailable:true,license:{key:'TEST-LICENSE',status:'ACTIVE',account:'123'},account:{balance:1000,equity:1010,freeMargin:800,currency:'USD',broker:'Demo'},mt5:{status:'CONNECTED'},control:{desired:{armed:true},applied:{inSync:true}},astra:{hasKey:true,enabled:true,status:'ASTRA_READY'},history:[],recentHuman:[]};
try{
 for(const size of [{width:390,height:844},{width:360,height:800},{width:1366,height:900}]){
  let dashboard=sample;
  let savedChat={id:savedChatId,title:'Gold pullback notes',updatedAt:'2026-11-28T15:04:00Z',messages:[{role:'user',text:'What happened at the sweep?',image:true},{role:'assistant',text:'The archived setup reversed after the sweep.'}]};
  const sent=[];
  const mobile=size.width<600;
  const page=await browser.newPage({viewport:size,isMobile:mobile,hasTouch:mobile}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://apex.test/**',async route=>{
    const u=new URL(route.request().url());
    if(u.pathname==='/api/auth/me')return route.fulfill({json:dashboard});
    if(u.pathname==='/api/session/native-strategy'){
      const {strategy}=route.request().postDataJSON();
      dashboard={...dashboard,candidate:{...dashboard.candidate,strategy,appliedStrategy:strategy}};
      return route.fulfill({json:{ok:true,strategy}});
    }
    if(u.pathname==='/api/session/native-virtual-leverage'){
      const {virtualLeverage}=route.request().postDataJSON();
      dashboard={...dashboard,candidate:{...dashboard.candidate,virtualLeverage,appliedVirtualLeverage:virtualLeverage}};
      return route.fulfill({json:{ok:true,virtualLeverage}});
    }
    if(u.pathname==='/api/session/config'){
      const {armed}=route.request().postDataJSON();
      dashboard={...dashboard,control:{desired:{armed},applied:{inSync:true}}};
      return route.fulfill({json:{ok:true,inSync:true}});
    }
    if(u.pathname==='/api/session/astra/chat'){
      const input=route.request().postDataJSON();sent.push(input);
      const answer=input.image?recommendation:'Reference setup research response';
      const result={answer,conversationId:savedChatId,marketStatus:input.image?'RECENT_SNAPSHOT':'UNAVAILABLE',observedAt:input.image?'2026-11-28T15:04:00Z':null};
      return route.fulfill({contentType:'text/event-stream',body:'event: delta\ndata: '+JSON.stringify({delta:answer})+'\n\nevent: done\ndata: '+JSON.stringify(result)+'\n\n'});
    }
    if(u.pathname==='/api/session/astra/conversations')return route.fulfill({json:{conversations:savedChat?[savedChat]:[]}});
    if(u.pathname==='/api/session/astra/conversations/'+savedChatId){
      if(route.request().method()==='PATCH')savedChat={...savedChat,title:route.request().postDataJSON().title};
      if(route.request().method()==='DELETE')savedChat=null;
      return route.fulfill({json:savedChat||{removed:true}});
    }
    const episode={id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',prefix:Array.from({length:180},(_,i)=>({o:1000+i*.1,h:1000+i*.1+.2,l:1000+i*.1-.2,c:1000+i*.1+.1})),quote:{bid:1017.9,ask:1018.1},atr:1,predictions:[]};
    if(u.pathname==='/api/session/lab/new')return route.fulfill({json:episode});
    if(u.pathname.endsWith('/predict'))return route.fulfill({json:{...episode,predictions:[{source:'ENGINE',hash:'a'.repeat(64),prediction:{direction:'SELL',stage:'READY',reasoning:'Test setup',entryCondition:'Now',invalidationPrice:1020,targetPrice:1016,confidence:50}}]}});
    if(u.pathname.endsWith('/reveal'))return route.fulfill({json:{...episode,revealed:true,archiveCutoff:'2025-01-03T00:00:00Z',future:episode.prefix.slice(0,120),scores:[{source:'ENGINE',result:'FAVOURABLE_FIRST',mfePts:2,maePts:.5}]}});

    if(u.pathname.startsWith('/api/'))return route.fulfill({json:{}});
    const file=u.pathname==='/'?'index.html':u.pathname.slice(1);
    const mime=file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':file.endsWith('.html')?'text/html':'application/octet-stream';
    try{return route.fulfill({body:await fs.readFile(new URL('../public/'+file,import.meta.url)),contentType:mime});}catch{return route.fulfill({status:404,body:''});}
  });
  await page.goto('https://apex.test/');
  await page.getByRole('heading',{name:'Command center'}).waitFor();
  await page.locator('.desk-account-strip').waitFor();
  assert.deepEqual(await page.locator('#bottomnav [data-nav] > span:last-child').allTextContents(),['Home','Trades','AI','History','Settings']);
  assert.equal(await page.locator('.desk-secondary').count(),1);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.screenshot({path:'apex-overview-'+size.width+'.png'});
  await page.locator('[data-nav="campaigns"]:visible').click();
  await page.getByRole('heading',{name:'Trades',exact:true}).waitFor();
  await page.getByRole('link',{name:'Trade history ↗'}).click();
  await page.getByRole('heading',{name:'Trade history'}).waitFor();
  await page.locator('#shell-account').click();
  await page.getByRole('heading',{name:'Your account'}).waitFor();
  await page.locator('[data-nav="settings"]:visible').click();
  await page.getByRole('heading',{name:'Settings',exact:true}).waitFor();
  await page.screenshot({path:'apex-settings-'+size.width+'.png'});
  await page.locator('[data-settings-tab="astra"]').click();
  assert.equal(await page.locator('#astra-model').inputValue(),'gpt-6-luna');
  for(const [id,price] of [['gpt-6-luna','$1.45'],['gpt-6.2-sol','$29'],['gpt-6.2-astra','$116']])assert.ok((await page.locator('[data-model-choice="'+id+'"]').innerText()).includes(price));
  assert.equal(await page.locator('#astra-research-model').inputValue(),'');
  await page.locator('[data-model-choice="gpt-6.2-sol"]').click();
  assert.equal(await page.locator('#astra-model').inputValue(),'gpt-6.2-sol');
  assert.equal(await page.locator('#astra-research-model').inputValue(),'');
  await page.locator('[data-model-choice="gpt-6.2-astra"]').click();
  assert.equal(await page.locator('#astra-model').inputValue(),'gpt-6.2-astra');
  await page.locator('[data-model-choice="gpt-6-luna"]').click();
  assert.equal(await page.locator('#astra-model').inputValue(),'gpt-6-luna');
  await page.screenshot({path:'apex-ai-connection-'+size.width+'.png'});
  await page.locator('[data-nav="ai"]:visible').click();
  await page.getByRole('heading',{name:'Apex AI',exact:true}).waitFor();
  await page.getByRole('textbox',{name:'Message Apex AI'}).fill('Explain the chart');
  await page.locator('#apex-chat-send').click();
  await page.getByText('Reference setup research response',{exact:true}).waitFor();
  await page.locator('[data-nav="dashboard"]:visible').click();
  await page.locator('[data-nav="ai"]:visible').click();
  await page.getByText('Reference setup research response',{exact:true}).waitFor();
  const composer=page.getByRole('textbox',{name:'Message Apex AI'});
  await composer.fill('Draft Gold question');
  dashboard={...sample,astra:{...sample.astra,investigation:{freshness:'RECENT'}}};
  await page.getByText('Recent broker snapshot',{exact:true}).waitFor();
  assert.equal(await composer.inputValue(),'Draft Gold question');
  await page.locator('[data-nav="dashboard"]:visible').click();
  await page.locator('[data-nav="ai"]:visible').click();
  assert.equal(await composer.inputValue(),'Draft Gold question');
  const history=page.getByRole('button',{name:'Conversation history',exact:true});
  await history.click();
  await page.getByRole('button',{name:/Gold pullback notes/}).click();
  await page.getByText('The archived setup reversed after the sweep.',{exact:true}).waitFor();
  await page.getByText('Chart attached',{exact:true}).waitFor();
  await history.click();
  await page.getByRole('button',{name:'Rename',exact:true}).click();
  await page.getByRole('textbox',{name:'Conversation name'}).fill('Reviewed Gold setup');
  await page.getByRole('button',{name:'Save',exact:true}).click();
  await page.getByRole('button',{name:/Reviewed Gold setup/}).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#apex-chat-image').setInputFiles({name:'gold-chart.png',mimeType:'image/png',buffer:chart});
  await page.getByText('gold-chart.png',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Remove chart'}).click();
  assert.equal(await page.locator('#apex-chat-preview').isVisible(),false);
  await page.locator('#apex-chat-image').setInputFiles({name:'gold-chart.png',mimeType:'image/png',buffer:chart});
  await page.getByText('gold-chart.png',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Send message'}).click();
  const levels=page.locator('.apex-trade-levels');
  await levels.getByRole('heading',{name:'SELL — Bearish pullback'}).waitFor();
  assert.deepEqual(await levels.locator('dd').allTextContents(),['3654.20','3658.50','3650.00','3646.00','3640.00']);
  await page.getByText('Broker snapshot at request · 15:04 UTC',{exact:true}).waitFor();
  assert.equal(sent.at(-1).image,'data:image/png;base64,'+chart.toString('base64'));
  assert.equal(sent.at(-1).conversationId,savedChatId);
  if(mobile){
    await composer.focus();
    await page.setViewportSize({width:size.width,height:550});
    await page.waitForFunction(()=>document.body.classList.contains('apex-chat-keyboard'));
    const sendBounds=await page.getByRole('button',{name:'Send message'}).boundingBox();
    assert.ok(sendBounds.y+sendBounds.height<=552);
    await composer.evaluate(input=>input.blur());
    await page.setViewportSize(size);
    await page.waitForFunction(()=>!document.body.classList.contains('apex-chat-keyboard'));
  }
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.screenshot({path:'apex-ai-'+size.width+'.png'});
  await history.click();
  await page.getByRole('button',{name:/Reviewed Gold setup/}).waitFor();
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Delete',exact:true}).click();
  await page.getByText('No saved conversations',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await page.getByText('Ask about Gold, a pullback setup, or a trading chart.',{exact:true}).waitFor();
  if(mobile){
    await page.locator('[data-nav="history"]:visible').click();
    await page.locator('#history-insights-link').click();
    await page.getByRole('link',{name:'Research Lab ↗'}).click();
  }else await page.locator('[data-nav="lab"]:visible').click();
  await page.getByRole('heading',{name:'Strategy Research Lab'}).waitFor();
  await page.getByRole('button',{name:'New episode'}).click();
  await page.getByRole('button',{name:'Pattern engine'}).click();
  await page.getByText('Test setup',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Reveal outcome'}).click();
  await page.getByText('ENGINE · FAVOURABLE FIRST',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.screenshot({path:'apex-lab-'+size.width+'.png'});
  dashboard={...sample,candidate:{
    status:'UNQUALIFIED_PULLBACK_PATTERN',knowledge:{loaded:true,hoursWAT:[]},
    education:{status:'FORWARD_NOT_QUALIFIED',version:'8'.repeat(64),through:'2025-01-02T00:00:00Z',
      samples:{lessons:234},exam:{count:5},executionGroups:0},
    latestDecision:{pullbackEvidence:{stage:'SWEEP_RECOVERY'}},learning:{status:'COLLECTING'},
  }};
  await page.goto('https://apex.test/');
  await page.getByRole('heading',{name:'Outlook & pullbacks'}).waitFor();
  await page.getByText('234 pullback lessons',{exact:true}).waitFor();
  await page.getByText('5 simulated cases · 0 qualified groups',{exact:true}).waitFor();
  await page.getByText('SWEEP RECOVERY',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.screenshot({path:'apex-pullback-education-'+size.width+'.png'});
  await page.locator('[data-nav="ai"]:visible').click();
  await page.getByRole('heading',{name:'Apex AI',exact:true}).waitFor();
  await page.getByText('Awaiting fresh Apex M1 broker data',{exact:false}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Research Lab'}).count(),0);
  const perfNow=Date.UTC(2026,11,16,10);
  dashboard={...sample,candidate:{mode:'APEX4_NATIVE_BASKET',status:'ARMED',strategy:'BOTH',fresh:true,basket:{currency:'UST',equity:201.36,balance:201.47,freeMargin:199.53,floatingPL:-.11,broker:'Bybit-Live-4'},virtualLeverage:100,appliedVirtualLeverage:100,virtualLeverageControl:true,appliedStrategy:null,hoursWAT:[8,9],outlookKnowledge:{status:'OUTLOOK_GRADE_UNAVAILABLE'}},account:{...sample.account,leverage:2000},performance:{status:'RECORDED',currency:'UST',asOf:perfNow,day:{net:12.5,deals:3,closes:2},week:{net:-8.25,deals:16,closes:8},daily:[-4,-5,2,-5,-3,-5.75,12.5].map((net,i)=>({start:perfNow-(7-i)*86400000,net,deals:2}))},release:{available:true}};
  await page.goto('https://apex.test/');
  await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
  assert.deepEqual(await page.locator('#bottomnav [data-nav]').evaluateAll(nodes=>nodes.map(n=>n.dataset.nav)),['dashboard','campaigns','ai','history','settings']);
  assert.deepEqual(await page.locator('#sidebar [data-nav]').evaluateAll(nodes=>nodes.map(n=>n.dataset.nav)),['dashboard','campaigns','ai','history','notifications','settings','account']);
  await page.locator('#shell-notifications').click();
  await page.getByRole('heading',{name:'Notifications',exact:true}).waitFor();
  await page.locator('[data-nav="history"]:visible').click();
  await page.getByRole('heading',{name:'History',exact:true}).waitFor();
  assert.equal(await page.locator('[data-nav="history"]:visible').getAttribute('aria-current'),'page');
  assert.equal(await page.locator('[data-nav="campaigns"]:visible').getAttribute('aria-current'),null);
  await page.locator('[data-nav="dashboard"]:visible').click();
  await page.getByText('+12.50 UST',{exact:true}).waitFor();
  await page.getByText('−8.25 UST',{exact:true}).waitFor();
  assert.equal(await page.locator('.apx-pnl-col').count(),7);
  assert.equal(await page.locator('#apx-virtual-leverage').inputValue(),'100');
  await page.locator('#apx-virtual-leverage').selectOption('200');
  await page.waitForFunction(()=>!document.getElementById('apx-virtual-leverage').disabled);
  assert.equal(dashboard.candidate.virtualLeverage,200);
  assert.equal(await page.locator('#apx-virtual-leverage').inputValue(),'200');
  assert.equal(await page.locator('#apx-outlook-toggle').isChecked(),true);
  assert.equal(await page.locator('#apx-pullback-toggle').isChecked(),true);
  await page.locator('#apx-outlook-toggle').uncheck();
  await page.waitForFunction(()=>!document.getElementById('apx-outlook-toggle').disabled);
  assert.equal(dashboard.candidate.strategy,'PULLBACK');
  await page.locator('#apx-pullback-toggle').uncheck();
  await page.waitForFunction(()=>!document.getElementById('apx-pullback-toggle').disabled);
  assert.equal(dashboard.candidate.strategy,'OFF');
  await page.locator('#apx-outlook-toggle').check();
  await page.waitForFunction(()=>!document.getElementById('apx-outlook-toggle').disabled);
  assert.equal(dashboard.candidate.strategy,'OUTLOOK');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.screenshot({path:'apex-native-overview-'+size.width+'.png'});
  await page.locator('[data-nav="settings"]:visible').click();
  await page.getByRole('heading',{name:'MT5 connection',exact:true}).waitFor();
  assert.equal(await page.locator('#apx-copy-license').count(),1);
  const download=page.getByRole('link',{name:'Download Apex-V4.ex5',exact:true});
  assert.equal(await download.getAttribute('href'),'/api/session/bot/download');
  await page.getByText('Installation instructions',{exact:true}).click();
  await page.locator('#main').getByText('License key',{exact:true}).waitFor();
  await page.getByText('Enable Apex execution',{exact:true}).waitFor();
  assert.equal(await page.locator('#apx-outlook-toggle').count(),0);
  assert.equal(await page.locator('#astra4-key').count(),1);
  assert.equal(await page.getByText('Apex 4 demo preview',{exact:true}).count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.screenshot({path:'apex-native-settings-'+size.width+'.png'});
  await page.locator('[data-nav="campaigns"]:visible').click();
  await page.getByRole('heading',{name:'Trades',exact:true}).waitFor();
  assert.equal(await page.locator('#apx-outlook-toggle').count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.screenshot({path:'apex-native-trades-'+size.width+'.png'});
  // Reproduce the delayed native snapshot on an already-bound account.
  dashboard={...dashboard,candidate:{...dashboard.candidate,fresh:false,basket:null},
    mt5:{status:'STALE',lastSeen:new Date(perfNow).toISOString()},
    account:{...dashboard.account,observationStatus:'LAST_REPORTED',account:dashboard.license.account,asOf:new Date(perfNow).toISOString(),equity:201.36,balance:201.47,currency:'UST',freeMargin:null}};
  await page.goto('https://apex.test/');
  await page.getByText('Last reported account equity',{exact:true}).waitFor();
  assert.equal(await page.locator('.apx-account-hero .apx-number').innerText(),'201.36 UST');
  await page.getByText('Connection delayed',{exact:true}).waitFor();
  await page.getByText('no need to enter your license again',{exact:false}).waitFor();
  assert.equal(await page.getByRole('link',{name:'Connect MT5 ↗',exact:true}).count(),0);
  assert.equal(await page.locator('#bottomnav [data-nav]').count(),5);
  await page.screenshot({path:'apex-delayed-overview-'+size.width+'.png'});
  assert.deepEqual(errors,[]);
  await page.close();
 }
}finally{await browser.close();}
