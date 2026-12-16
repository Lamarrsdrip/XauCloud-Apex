import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { eaVersion, generateApexV4119 } from '../scripts/build-apex-v4-119.mjs';

test('Apex 4.119 is declared as a separate candidate', async () => {
  assert.equal(eaVersion,'4.119');
  const text=await readFile(new URL('../scripts/build-apex-v4-119.mjs',import.meta.url),'utf8');
  assert.match(text,/UNPUBLISHED_SOURCE_CANDIDATE/);
  assert.match(text,/generateApexV4118\(upstream,work\)/);
});

test('pinned candidate integrates broker reconciliation, filters, control and receipt transport',
    {skip:!process.env.APEX_PINNED_XAUCLOUD},async()=>{
  const work=await mkdtemp(join(tmpdir(),'apex-119-test-'));
  try {
    const receipt=await generateApexV4119(process.env.APEX_PINNED_XAUCLOUD,work);
    assert.equal(receipt.eaVersion,'4.119');
    assert.equal(receipt.base.eaVersion,'4.118');
    assert.equal(receipt.status,'UNPUBLISHED_SOURCE_CANDIDATE');
    assert.ok(receipt.productionSources['Apex4-DealReceipts.mqh']);
    const e=await readFile(join(work,'Apex-V4-Engine.mqh'),'utf8');
    const mq5=await readFile(join(work,'Apex-V4.mq5'),'utf8');
    const manage=e.slice(e.indexOf('void ApexBasketManage('),e.indexOf('bool ApexBasketStart('));
    const candidate=e.slice(e.indexOf('void ApexBasketConsiderNative()'),e.indexOf('void ApexNativeDisplay()'));
    const outlook=e.slice(e.indexOf('void ApexBasketPoll()'),e.indexOf('void ApexReportDeals()'));
    const report=e.slice(e.indexOf('void ApexReportDeals()'),e.indexOf('void ApexBasketReplayTick()'));
    const rejection=e.slice(e.indexOf('bool ApexOrderDefinitelyRejected('),e.indexOf('bool ApexOrderDefinitelyUnfilled('));
    assert.match(mq5,/#property version\s+"4\.119"/);
    assert.match(mq5,/ApexBasketPoll\(\);\s+ApexReportDeals\(\);/);
    assert.match(rejection,/TRADE_RETCODE_INVALID_STOPS/);
    assert.match(rejection,/TRADE_RETCODE_INVALID_FILL/);
    assert.doesNotMatch(rejection,/TRADE_RETCODE_TIMEOUT|TRADE_RETCODE_PLACED/);
    assert.match(manage,/ApexReconcileSendIntent\(\);/);
    assert.match(e,/HistoryOrderSelect\(ticket\)/);
    assert.match(e,/HistoryOrderGetString\(ticket,ORDER_COMMENT\)!=expected/);
    assert.match(manage,/PositionOpen\(_Symbol,type,volume,price,sl,0\.0,sendComment\)/);
    assert.match(e,/HistorySelectByPosition\(pos\)/);
    assert.ok(manage.indexOf('if(apexSendIntentAt<=0||StringLen(apexSendTag)!=12||!ApexBasketSave())')<manage.indexOf('PositionOpen('));
    assert.ok(manage.indexOf('ApexBasketClose();return;')<manage.indexOf('||apexBasketUncertain||apexRecoveryExitOnly'));
    assert.ok(outlook.indexOf('if(ApexBasketStart(side,anchor')<outlook.indexOf('apexLastOutlookAt=at'));
    assert.match(outlook,/apexVersionedControl&&revision!=apexAppliedControlRevision/);
    assert.match(outlook,/if\(disarm\)\{apexDemoArmed=false;apexLastControlAck=0;\}/);
    assert.ok(outlook.includes('terminalInstanceId')&&outlook.includes('brokerServer')&&outlook.includes('controlRevisionSupport'));
    assert.match(report,/native-deals/);
    assert.match(report,/if\(status==200\)ApexDealsAcknowledge/);
    assert.doesNotMatch(report,/ApexAcknowledgeControl|ApexBasketStart|apexLastControlAck=/);
    assert.match(e,/if\(n<60\)/);
    assert.match(e,/apexH1Condition\.valid=n==300;/);
    assert.ok(candidate.indexOf('string buyBlock=ApexCandidateGate(')<candidate.indexOf('if(buyBlock==""&&(sellBlock!=""||buy.score>sell.score))'));
    assert.ok(candidate.indexOf('string sellBlock=ApexCandidateGate(')<candidate.indexOf('if(buyBlock==""&&(sellBlock!=""||buy.score>sell.score))'));
    assert.match(candidate,/ApexRememberRejectedCandidate\(sell,sellBlock\)/);
    assert.match(e,/n!=before-after\|\|r\[0\]\.time!=firstBar\|\|r\[n-1\]\.time!=lastBar/);
    assert.match(e,/if\(!ApexAsiaRange\(utcNow,brokerOffsetSec,asiaHigh,asiaLow\)\)return "WAITING_ASIA_HISTORY"/);
    const terminalDecisions=e.slice(e.indexOf('bool ApexRememberRejectedCandidate('),e.indexOf('string ApexCandidateGate('));
    assert.doesNotMatch(terminalDecisions,/WAITING_ASIA_HISTORY/);
  } finally {
    await rm(work,{recursive:true,force:true});
  }
});
