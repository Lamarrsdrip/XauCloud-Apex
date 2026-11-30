import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
test('notification access is available from global bell, native settings and router',async()=>{
 const page=await fs.readFile(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(page,/id="shell-notifications"/);
 assert.match(page,/location.hash='#notifications'/);
 assert.match(page,/{id:'notifications',label:'Notifications'}/);
 assert.match(page,/STATE.page==='notifications'[^\n]+id="apex-notifications-card"/);
 assert.match(page,/nativeSetup\(me,true\)[^\n]+href="#notifications"/);
 const scripts=[...page.matchAll(/<script>([\s\S]*?)<\/script>/g)];
 for(const s of scripts)new vm.Script(s[1]);
 const notifications=await fs.readFile(new URL('../public/notifications-ui.js',import.meta.url),'utf8');
 new vm.Script(notifications);
 assert.match(notifications,/slot.querySelector\('#apn-enable'\)/);
 assert.match(notifications,/\/api\/notifications\/subscribe/);
});
