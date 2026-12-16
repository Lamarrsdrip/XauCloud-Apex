import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import vm from 'node:vm';

const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
function load(a,b) { return html.slice(html.indexOf(a),html.indexOf(b)); }
const state={refreshFailed:false};
const ctx=vm.createContext({STATE:state,esc:String,fmtDate:String});
vm.runInContext(load('function nativeConnectionNotice','function nativeDownload')+
  load('function nativeDealHistoryRows','function wireNativeDealHistory'),ctx);

test('only first connection gets onboarding, delayed status shows last contact without asking for login',()=>{
 const stale=ctx.nativeConnectionNotice({candidate:{fresh:false},mt5:{status:'STALE',lastSeen:'2026-12-16T10:59:00Z'},license:{account:'1'}});
 assert.match(stale,/10:59:00 UTC/);
 assert.match(stale,/Connection details/);
 assert.doesNotMatch(stale,/Connect MT5/);
 assert.match(ctx.nativeConnectionNotice({candidate:{fresh:false}}),/Connect MT5/);
 assert.equal(ctx.nativeConnectionNotice({candidate:{fresh:true}}),'');
 state.refreshFailed=true;
 assert.match(ctx.nativeConnectionNotice({candidate:{fresh:true}}),/Retrying live status/);
 state.refreshFailed=false;
});
test('bound account without a verified receipt scope is not told to reinstall',()=>{
 assert.match(ctx.nativeDealHistoryRows({status:'WAITING_FOR_REPORT_SCOPE'}),/cannot verify a deal reporting scope/);
 assert.doesNotMatch(ctx.nativeDealHistoryRows({status:'WAITING_FOR_REPORT_SCOPE'}),/Connect a supported MT5 terminal/);
 assert.match(ctx.nativeDealHistoryRows({status:'AVAILABLE',deals:[]}),/No broker deal receipts/);
});

test('last reported financials require the current active and bound account',()=>{
 const report={account:'1',currency:'UST',asOf:'2026-12-16T10:59:00Z',equity:201.92,observationStatus:'LIVE'};
 const me={license:{status:'ACTIVE',account:'1'},account:report};
 assert.equal(ctx.nativeAccountSnapshot(me),report);
 assert.equal(ctx.nativeAccountSnapshot({...me,account:{...report,observationStatus:'LAST_REPORTED'}}).equity,201.92);
 assert.equal(ctx.nativeAccountSnapshot({...me,account:{...report,asOf:'invalid'}}),null);
 assert.equal(ctx.nativeAccountSnapshot({...me,license:{status:'ACTIVE',account:'2'}}),null);
 assert.equal(ctx.nativeAccountSnapshot({...me,license:{status:'EXPIRED',account:'1'}}),null);
 state.refreshFailed=true;
 assert.match(ctx.nativeConnectionNotice(me),/Showing the last MT5 report/);
 state.refreshFailed=false;
});
