import test from 'node:test';
import assert from 'node:assert/strict';
import {readReleaseEngineApproval} from '../release-store.mjs';

test('a beta or fallback remains distinct from a release with exact engine approval', () => {
  const evidenceProfile={commit:'a'.repeat(40),sha256:'b'.repeat(64),buildHash:'source-build',eaVersion:'XauCloud_v6.30.8'};
  const release={engineVersion:'6.30.8',evidenceProfile};
  assert.equal(readReleaseEngineApproval({version:'4.120'},{}),null);
  assert.equal(readReleaseEngineApproval(release,{APEX4_APPROVED_ENGINE_PROFILE:'bad JSON'}).ready,false);
  const env={APEX4_APPROVED_ENGINE_PROFILE:JSON.stringify(evidenceProfile),APEX4_CANONICAL_SOURCE_COMMIT:evidenceProfile.commit};
  for(const key of Object.keys(evidenceProfile)) {
    assert.equal(readReleaseEngineApproval(release,{...env,APEX4_APPROVED_ENGINE_PROFILE:JSON.stringify({...evidenceProfile,[key]:'wrong'})}).ready,false);
  }
  assert.equal(readReleaseEngineApproval(release,{...env,APEX4_CANONICAL_SOURCE_COMMIT:'old-commit'}).ready,false);
  assert.deepEqual(readReleaseEngineApproval(release,env),{
    engineVersion:'6.30.8',sourceCommit:evidenceProfile.commit,profileMatches:true,sourceMatches:true,ready:true,
  });
});
