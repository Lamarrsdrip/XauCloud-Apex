import test from 'node:test';
import assert from 'node:assert/strict';
import {nativePositionAlert,nativeSignalAlert} from '../intelligence/apex-native-alerts.mjs';
import {notificationForEvent} from '../notifications.mjs';
import fs from 'node:fs/promises';
const id={license:'A',account:'1'},a={observedAt:1000,broker:'b',environment:'DEMO',positions:0,active:false},b={...a,observedAt:2000,positions:2,active:true,side:'SELL'};
test('V4 MT5 reported positions create truthful alerts only on observed transitions',()=>{
 assert.equal(nativePositionAlert(null,b,id),null);
 assert.equal(nativePositionAlert(a,{...b,observedAt:32000},id),null);
 const opened=nativePositionAlert(a,b,id);assert.equal(opened.first,true);assert.equal(notificationForEvent(opened).preference,'tradeFired');
 assert.equal(nativePositionAlert(b,{...b,observedAt:3000},id),null);
 const closed=nativePositionAlert(b,{...a,observedAt:3000},id);assert.match(notificationForEvent(closed).body,/not yet verified/);
});
test('canonical Outlook alert has stable id and does not claim a trade',()=>{
 const s={id:'XC-1',grade:'STRONG',status:'ACTIONABLE',side:'SELL',entry:3673,publishedAt:1000};
 const e=nativeSignalAlert(s,id);assert.equal(e.eventId,nativeSignalAlert(s,id).eventId);
 assert.match(notificationForEvent(e).body,/not a broker fill/);
 // 2026-12-17: STANDARD and WEAK Outlooks also reach Apex; the alert names the grade.
 const standard=nativeSignalAlert({...s,grade:'STANDARD'},id);
 assert.equal(standard.grade,'STANDARD');assert.match(notificationForEvent(standard).title,/STANDARD Outlook/);
 assert.match(notificationForEvent(e).title,/STRONG Outlook/);
 assert.equal(nativeSignalAlert({...s,grade:'PENDING'},id),null);
});
test('native mobile notification bell is persistent and inbox backed by authenticated route',async()=>{
 const html=await fs.readFile(new URL('../public/index.html',import.meta.url),'utf8');
 const server=await fs.readFile(new URL('../server.mjs',import.meta.url),'utf8');
 const js=await fs.readFile(new URL('../public/notifications-ui.js',import.meta.url),'utf8');
 assert.match(html,/\['dashboard','campaigns','ai','history','settings'\]/);
 assert.match(html,/id="shell-notifications"/);assert.match(html,/location.hash='#notifications'/);
 assert.match(html,/id="apex-notification-inbox"/);assert.match(js,/\/api\/notifications\/inbox/);
 assert.match(server,/\/api\/notifications\/inbox[^\n]+\n\s+const s=await notificationSession/);
});
