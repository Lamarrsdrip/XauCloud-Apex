import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const html = await fs.readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const css = await fs.readFile(new URL('../public/premium.css', import.meta.url), 'utf8');
const astra = await fs.readFile(new URL('../public/astra-ui.js', import.meta.url), 'utf8');
const notifications = await fs.readFile(new URL('../public/notifications-ui.js', import.meta.url), 'utf8');

function browserFunctions(){
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, 'Apex customer app script must be present');
  const code = script.replace(/\nboot\(\);\s*\}\)\(\);\s*$/, '\nwindow.__test={pageDashboard,pageSettings,pageAccount,pageHistory,pageCampaigns,pageLearning,releaseCard,renderNav,renderStatusPills,settingsTabs,activateSettingsTab,STATE,NAV};\n})();');
  assert.match(code, /window\.__test/, 'Test app must omit live boot and expose render functions');
  const targets = new Map();
  const context={
    window:{addEventListener(){},AstraUI:{card:()=>'<div id="astra-control">Astra controls</div>'}},
    document:{addEventListener(){},getElementById(id){if(!targets.has(id))targets.set(id,{innerHTML:'',style:{},addEventListener(){},setAttribute(){}});return targets.get(id);},querySelectorAll(){return [];}},
    location:{hash:''},console,
    setTimeout(){},clearTimeout(){},setInterval(){},clearInterval(){}
  };
  vm.runInNewContext(code,context,{timeout:1000,filename:'apex-index-inline.js'});
  return {app:context.window.__test,targets};
}

const sample={
  dataAvailable:true,
  license:{key:'APEX-EXAMPLE',status:'ACTIVE',account:'12345678',accountProfile:'NORMAL'},
  account:{balance:1000,equity:1020,freeMargin:930,broker:'ExampleBroker',account:'12345678',currency:'USD',asOf:new Date().toISOString()},
  mt5:{status:'CONNECTED',lastSeen:new Date().toISOString()},
  control:{desired:{armed:true,revision:2},applied:{revision:2,inSync:true}},
  settings:{accountProfile:'NORMAL',normalTargetProfitPct:0,normalL1MarginPct:15,normalL2MarginPct:50,
    normalL3PlusMarginPct:100,normalReferenceLeverage:200,normalFixedSLGoldMove:12,maxLayers:5,
    masterBreakEvenEnabled:true,masterBreakEvenTriggerPct:2,recoveryExitEnabled:true,recoveryExitArmPctOfSL:40,
    profitRatchetEnabled:true,ratchetTriggerPct:5,ratchetLockPct:2,ratchetStepPct:1,ratchetLockStepPct:1,advanced:{}},
  release:{available:true,version:'3.10.0',sha256:'a'.repeat(64),publishedAt:new Date().toISOString()},
  recentHuman:[{ts:new Date().toISOString(),text:'Broker confirmed the position'}]
};

test('download is available ONLY inside Settings, never Overview or Account',()=>{
  const {app}=browserFunctions();
  const overview=app.pageDashboard(sample);
  const account=app.pageAccount(sample);
  const settings=app.pageSettings(sample);
  assert.doesNotMatch(overview,/href="\/api\/session\/bot\/download"/);
  assert.doesNotMatch(account,/href="\/api\/session\/bot\/download"/);
  assert.match(settings,/href="\/api\/session\/bot\/download"/);
  assert.match(settings,/Download Apex \.ex5/);
  assert.match(account,/Open setup & updates/);
  assert.match(overview,/Account balance/);
  assert.match(overview,/Open trade P\/L/);
  assert.doesNotMatch(overview,/Score components|CONFIG REVISION|ASTRA BRAIN|Effective EA Configuration/);
});

test('dashboard with no heartbeat offers setup without presenting an obsolete binary',()=>{
  const {app}=browserFunctions();
  const overview=app.pageDashboard({...sample,dataAvailable:false,release:{available:false,version:'3.10.0'}});
  assert.match(overview,/Get Apex connected/);
  assert.match(overview,/Setup guide/);
  assert.doesNotMatch(overview,/Download Apex \.ex5/);
});

test('Settings separates common setup from risk controls and optional AI',()=>{
  const {app}=browserFunctions();
  const settings=app.pageSettings(sample);
  for(const tab of ['setup','trading','protection','astra','more']){
    assert.ok(settings.includes('data-settings-tab="'+tab+'"'),tab+' tab missing');
    assert.ok(settings.includes('data-settings-panel="'+tab+'"'),tab+' panel missing');
  }
  for(const id of ['arm-toggle','f-change-license','f-normalTargetProfitPct','f-normalL1MarginPct',
    'f-normalFixedSLGoldMove','f-masterBreakEvenEnabled','f-recoveryExitEnabled',
    'f-profitRatchetEnabled','f-entryScore','apex-notifications-card']){
    assert.ok(settings.includes('id="'+id+'"'),id+' control lost');
  }
  assert.match(settings,/Setup & updates/);
  assert.match(settings,/https:\/\/xaucloud\.io/);
  assert.match(settings,/https:\/\/apex\.xaucloud\.io/);
  assert.match(settings,/id="astra-control"/);
  assert.match(astra,/id="astra-key" type="password"/);
  assert.match(settings,/settings-details/);
});

test('mobile navigation retains Account and Settings; Insights remains accessible in History',()=>{
  const {app,targets:browserNavTargets}=browserFunctions();
  const ids=Array.from(app.NAV,part=>part.id);
  assert.ok(ids.includes('account'));
  assert.ok(ids.includes('settings'));
  assert.ok(app.pageHistory({...sample,history:[]}).includes('history-insights-link'));
  assert.ok(ids.includes('lab'));assert.match(html,/id="shell-account"/);assert.match(app.pageCampaigns(sample),/href="#history"/);
  for(const account of [sample,{...sample,candidate:{mode:'APEX4_NATIVE_BASKET'}},{...sample,candidate:{mode:'APEX4_DEMO'}}]){
    app.STATE.me=account;
    app.renderNav();
    const nav=browserNavTargets.get("bottomnav").innerHTML;
    assert.deepEqual(Array.from(nav.matchAll(/data-nav="([^"]+)"/g),match=>match[1]),['dashboard','campaigns','ai','history','settings']);
    assert.deepEqual(Array.from(nav.matchAll(/<span>([^<]+)<\/span><\/button>/g),match=>match[1]),['Home','Trades','AI','History','Settings']);
  }
});

test('status pills do not claim trading is running with disconnected MT5',()=>{
  const {app,targets}=browserFunctions();
  app.STATE.me={...sample,mt5:{status:'DISCONNECTED',lastSeen:null}};
  app.renderStatusPills();
  const status=targets.get('status-pills').innerHTML;
  assert.match(status,/MT5 offline/);
  assert.doesNotMatch(status,/Trading enabled/);
});

test('UI stylesheet and Astra / notification scripts remain linked and parsable',()=>{
  assert.match(html,/href="\/premium\.css\?v=/);
  for(const [name,src] of [['astra-ui.js',astra],['notifications-ui.js',notifications]])
    assert.doesNotThrow(()=>new vm.Script(src,{filename:name}));
  for(const cls of ['settings-panel','settings-tabs','balance-hero','overview-layout','overview-inline-control'])
    assert.match(css,new RegExp('\\.'+cls.replace(/-/g,'\\-')));
});

test('AI route versioned assets and graceful reload fallback',()=>{assert.match(html,/astra-ui\.js\?v=apex-v4-terminal-ai-status-3/);assert.match(html,/typeof window\.AstraUI\.chatPage/);assert.match(html,/reload-ai/);assert.match(astra,/apex-chat-welcome/);});

test('command desk places balances before intelligence and keeps execution separate',()=>{
 const {app}=browserFunctions(),out=app.pageDashboard(sample);
 assert.ok(out.indexOf('desk-account-strip')<out.indexOf('Market intelligence'));
 assert.match(out,/desk-primary/);assert.match(out,/desk-secondary/);
 assert.match(out,/id="arm-toggle"/);
 assert.doesNotMatch(app.pageCampaigns(sample),/Market &amp; campaign desk|class="apex-intel"/);
 assert.match(app.pageLearning(sample),/AI learning ledger/);
});

test('Apex AI settings omit internal token usage explanation',()=>{assert.ok(!astra.includes('Only chat and explicit connection tests may consume API tokens.'));});

test('native market analysis stays on Trades and does not render on Home',()=>{
 const {app}=browserFunctions();
 const analysis={schema:'APEX_NATIVE_ANALYSIS_V1',engine:{scanning:true,fresh:true,state:'SCANNED',text:'Analyzing. Scan included.',observedAt:'2026-11-30T18:00:00Z',quoteAt:'2026-11-30T18:00:00Z',analysisClock:'No separate analysis clock.',eaVersion:'4.110'},
  meaning:'Evidence weights, not probabilities.',checklistSent:false,weights:[{label:'H1 trend agrees',points:2,observed:false}],missing:['Numeric M1 momentum'],
  buy:{side:'BUY',score:0,scoreState:'MEASURED_ZERO',headline:'Measured zero',detail:'No weights were added.',classroom:'DEVELOPING',classroomMeaning:'A correction is measurable, but it is not an entry.',conditions:['Classroom returned before weights.']},
  sell:{side:'SELL',score:null,scoreState:'NOT_SCANNED',headline:'Not scanned',detail:'Not a measured zero.',classroom:null,conditions:[]},
  market:{trend:null,trendNote:'Trend was not in this packet.',momentumNote:'Numeric M1 momentum was not sent.',pullbacks:['DEVELOPING']},
  outlook:{name:'Hourly Outlook',state:'SKIPPED',why:'The published Outlook is STANDARD. Only STRONG can enter.',signal:null},
  pullback:{name:'Pullbacks',state:'SKIPPED',why:'Neither side qualified.',executionNote:null},
  rawDiagnostic:'BUY classroom: DEVELOPING | SELL classroom: ',errors:['The diagnostic is 200 characters, which is the terminal limit.']};
 const me={...sample,candidate:{mode:'APEX4_NATIVE_BASKET',fresh:true,strategy:'BOTH',basket:{active:false,currency:'USD',equity:1000,balance:1000,freeMargin:800,floatingPL:0},marketAnalysis:analysis},control:{desired:{armed:true},applied:{inSync:true}}};
 const home=app.pageDashboard(me),trades=app.pageCampaigns(me);
 assert.doesNotMatch(home,/Market analysis/);
 assert.match(home,/Trading strategies/);
 assert.match(trades,/Market analysis/);
 assert.match(trades,/Measured zero/);
 assert.match(trades,/Not scanned/);
 assert.match(trades,/DEVELOPING/);
 assert.match(trades,/not an entry/);
 assert.match(trades,/Hourly Outlook/);
 assert.match(trades,/Pullbacks/);
 assert.match(trades,/not observed in this packet/);
 assert.doesNotMatch(trades,/id="apx-outlook-toggle"/);
 assert.match(app.pageCampaigns({...me,candidate:{mode:'APEX4_NATIVE_BASKET',fresh:false,basket:null}}),/Nothing is inferred/);
});

test('native performance shows verified receipt totals, exact currency, seven bins and missing states',()=>{
 const {app}=browserFunctions(),now=Date.UTC(2026,11,16,10);
 const me={...sample,candidate:{mode:'APEX4_NATIVE_BASKET',fresh:true,virtualLeverage:200,basket:{currency:'UST',equity:201.36}},performance:{status:'RECORDED',currency:'UST',asOf:now,day:{net:12.5,deals:3,closes:2},week:{net:-8.25,deals:16,closes:8},daily:Array.from({length:7},(_,i)=>({start:now-(7-i)*86400000,net:i-3,deals:1}))}};
 const out=app.pageDashboard(me);
 assert.match(out,/Last 24 hours/);assert.match(out,/Last 7 days/);
 assert.match(out,/\+12\.50 UST/);assert.match(out,/−8\.25 UST/);
 assert.equal((out.match(/class="apx-pnl-col"/g)||[]).length,7);
 assert.match(out,/value="200" selected/);
 const missing=app.pageDashboard({...me,performance:{status:'CURRENCY_UNVERIFIED'}});
 assert.match(missing,/currencies are missing or inconsistent/);
 assert.doesNotMatch(missing,/\+12\.50/);
});

test('native Apex keeps AI centered between Trades and History with notification access intact',()=>{
 assert.match(html,/bottomnav.innerHTML=\['dashboard','campaigns','ai','history','settings'\]\.map/);
 assert.match(html,/id="shell-notifications"/);
 assert.match(html,/location.hash='#notifications'/);
});
