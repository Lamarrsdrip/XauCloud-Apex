import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {createReleaseStore} from '../release-store.mjs';

const first=Buffer.alloc(8200,1), second=Buffer.alloc(8200,2);
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const pin=(version,file)=>({version,sha256:hash(file)});
const earlier=pin('4.118',first), next=pin('4.119',second);
function store(dir,current,fallbacks=[]){
  return createReleaseStore({dataDir:dir,expectedVersion:current.version,nativeRelease:{
    filename:'Apex-V4.ex5',sha256:current.sha256,approvedFallbacks:fallbacks
  }});
}
const publish=(store,pin,file)=>store.publish({version:pin.version,fileBase64:file.toString('base64'),confirmed:true});
const binary=(dir,pin)=>path.join(dir,'bot-releases','apex-v4','Apex-V4-'+pin.sha256+'.ex5');

test('real approved native fallback is served and promotion preserves validated history',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'apex-release-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const original=store(dir,earlier);
  await publish(original,earlier,first);
  const pending=store(dir,next,[earlier]);
  const interim=await pending.status();
  assert.equal(interim.version,'4.118');
  assert.equal(interim.expectedVersion,'4.119');
  assert.equal(interim.fallback,true);
  assert.deepEqual((await pending.binary()).data,first);
  await assert.rejects(publish(pending,next,first),/compiled_release_is_not_approved_build/);
  assert.deepEqual((await pending.binary()).data,first);
  assert.equal((await publish(pending,next,second)).version,next.version);
  assert.deepEqual((await pending.binary()).data,second);
  assert.deepEqual((await original.binary()).data,first);
  await assert.rejects(publish(original,earlier,first),/newer_release_already_published/);
  await fs.writeFile(binary(dir,next),Buffer.alloc(8200,3));
  assert.deepEqual((await pending.binary()).data,first);
  const revoked=store(dir,next);
  assert.equal((await revoked.status()).available,false);
  await assert.rejects(revoked.binary(),/compiled_release_not_published/);
});

test('a previous version without an explicit current SHA approval remains unavailable',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'apex-release-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  await publish(store(dir,earlier),earlier,first);
  const nextStore=store(dir,next,[pin('4.118',Buffer.alloc(8200,7))]);
  assert.equal((await nextStore.status()).available,false);
  assert.throws(()=>store(dir,next,[pin('4.120',first)]),/invalid_approved_release_fallbacks/);
});
