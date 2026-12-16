import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { eaVersion, generateApexV4119 } from '../scripts/build-apex-v4-119.mjs';

// Run the actual generated reconciliation body with deterministic broker read
// fixtures. Only MQL declarations and by-reference out-parameters are adapted.
function driveReconciliation(e, fixture) {
  const confirm=e.match(/void ApexConfirmPendingEntry\(\)\n\{[\s\S]*?\n\}/)?.[0];
  const reconcile=e.match(/void ApexReconcileSendIntent\(\)\n\{[\s\S]*?\n\}/)?.[0];
  assert.ok(confirm&&reconcile);
  const translated=(confirm+'\n'+reconcile)
    .replaceAll('void Apex','function Apex')
    .replace('static ulong last=0;','let last=0;')
    .replace(/\bconst (?:ulong|int|bool) /g,'const ')
    .replace('ulong positionId=0;bool closed=false;','let { positionId, closed } = fixture;')
    .replace(/\((?:long|datetime)\)(?=\w)/g,'')
    .replace('ApexOrderFillEvidence(apexSendOrder,positionId,closed)','fixture.filled');
  return Function('fixture',translated+'\n'+String.raw`
    let {apexSendIntentAt,apexSendOrder,apexSendTag,apexPendingOutlookAt,apexPendingPullbackAt,apexLastOutlookAt,apexBasketLastSignal,
      apexBasketFilled,apexBasketUncertain,apexRecoveryExitOnly,apexBasketClosing}=fixture.state;
    let reset=0,saves=0;
    const GetTickCount64=()=>2001, ApexBasketHasPending=()=>fixture.pending,
      ApexFindTaggedHistoryOrder=()=>fixture.taggedOrder,
      ApexOrderDefinitelyUnfilled=(ticket)=>ticket===fixture.reportOrder&&fixture.unfilled,
      ApexBasketPositions=()=>fixture.positions, ApexOwnedPositionVisible=()=>fixture.visible,
      Print=()=>{},ApexBasketReset=()=>{reset++;apexBasketFilled=false;ApexBasketSave();},
      ApexBasketSave=()=>{saves++;return true;};
    ApexReconcileSendIntent();
    return {apexSendIntentAt,apexSendOrder,apexSendTag,apexPendingOutlookAt,apexPendingPullbackAt,
      apexLastOutlookAt,apexBasketLastSignal,apexBasketFilled,apexBasketUncertain,apexRecoveryExitOnly,
      apexBasketClosing,reset,saves};
  `)(fixture);
}

function assertReconciliationCases(e) {
  const order=100;
  const state={apexSendIntentAt:1000,apexSendOrder:0,apexSendTag:'ab01ab02ab03',
    apexPendingOutlookAt:900,apexPendingPullbackAt:0,apexLastOutlookAt:800,apexBasketLastSignal:700,apexBasketFilled:false,
    apexBasketUncertain:true,apexRecoveryExitOnly:true,apexBasketClosing:false};
  const fixture={state,taggedOrder:order,reportOrder:order,positionId:14,positions:0};
  const unknown=driveReconciliation(e,fixture);
  assert.equal(unknown.apexSendIntentAt,1000);
  assert.equal(unknown.apexPendingOutlookAt,900);
  assert.equal(unknown.apexLastOutlookAt,800);
  const placed=driveReconciliation(e,{...fixture,pending:true,filled:true,visible:true});
  assert.equal(placed.apexLastOutlookAt,800);
  assert.equal(placed.apexSendIntentAt,1000);
  const retriable=driveReconciliation(e,{...fixture,state:unknown,unfilled:true});
  assert.equal(retriable.apexLastOutlookAt,800);
  assert.equal(retriable.apexPendingOutlookAt,0);
  assert.equal(retriable.apexSendIntentAt,0);
  assert.equal(retriable.reset,1);
  assert.equal(retriable.saves,1);
  const visibilityLag=driveReconciliation(e,{...fixture,filled:true});
  assert.equal(visibilityLag.apexLastOutlookAt,900);
  assert.equal(visibilityLag.apexSendIntentAt,1000);
  assert.equal(visibilityLag.reset,0);
  assert.equal(visibilityLag.saves,1);
  const visible=driveReconciliation(e,{...fixture,state:visibilityLag,filled:true,visible:true,positions:1});
  assert.equal(visible.apexLastOutlookAt,900);
  assert.equal(visible.apexSendIntentAt,0);
  assert.equal(visible.apexBasketFilled,true);
  assert.equal(visible.apexBasketUncertain,true); // existing restart exit-only policy
  const closed=driveReconciliation(e,{...fixture,filled:true,closed:true});
  assert.equal(closed.apexLastOutlookAt,900);
  assert.equal(closed.apexSendIntentAt,0);
  assert.equal(closed.reset,1);
  const unrelated=driveReconciliation(e,{...fixture,positions:1});
  assert.equal(unrelated.apexLastOutlookAt,800);
  assert.equal(unrelated.apexSendIntentAt,1000);
  assert.equal(unrelated.apexBasketFilled,true);

  const pullback={...fixture,state:{...state,apexPendingOutlookAt:0,apexPendingPullbackAt:901}};
  const pendingPullback=driveReconciliation(e,{...pullback,pending:true});
  assert.equal(pendingPullback.apexBasketLastSignal,700);
  assert.equal(pendingPullback.apexPendingPullbackAt,901);
  const retryPullback=driveReconciliation(e,{...pullback,state:pendingPullback,unfilled:true});
  assert.equal(retryPullback.apexBasketLastSignal,700);
  assert.equal(retryPullback.apexPendingPullbackAt,0);
  assert.equal(retryPullback.apexSendIntentAt,0);
  assert.equal(retryPullback.reset,1);
  const laggedPullback=driveReconciliation(e,{...pullback,filled:true});
  assert.equal(laggedPullback.apexBasketLastSignal,901);
  assert.equal(laggedPullback.apexLastOutlookAt,800);
  assert.equal(laggedPullback.apexPendingPullbackAt,0);
  assert.equal(laggedPullback.apexSendIntentAt,1000);
  const filledPullback=driveReconciliation(e,{...pullback,state:laggedPullback,filled:true,visible:true,positions:1});
  assert.equal(filledPullback.apexBasketLastSignal,901);
  assert.equal(filledPullback.apexSendIntentAt,0);
  assert.equal(filledPullback.apexBasketFilled,true);
  const closedPullback=driveReconciliation(e,{...pullback,filled:true,closed:true});
  assert.equal(closedPullback.apexBasketLastSignal,901);
  assert.equal(closedPullback.apexSendIntentAt,0);
  assert.equal(closedPullback.reset,1);
}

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
    assertReconciliationCases(e);
    assert.match(mq5,/#property version\s+"4\.119"/);
    assert.match(mq5,/ApexBasketPoll\(\);\s+ApexReportDeals\(\);/);
    assert.match(rejection,/TRADE_RETCODE_INVALID_STOPS/);
    assert.match(rejection,/TRADE_RETCODE_INVALID_FILL/);
    assert.doesNotMatch(rejection,/TRADE_RETCODE_TIMEOUT|TRADE_RETCODE_PLACED/);
    assert.match(manage,/ApexReconcileSendIntent\(\);/);
    assert.match(e,/ApexSupportedAccountCurrency\(\)/);
    assert.match(e,/double ceiling=ApexVirtualCeiling\(price,requestedCeiling\)/);
    assert.match(e,/double clip=MathMin\(ceiling,SymbolInfoDouble\(_Symbol,SYMBOL_VOLUME_MIN\)\)/);
    assert.match(outlook,/apexVirtualLeverage=leverageWire/);
    assert.match(e,/HistoryOrderSelect\(ticket\)/);
    assert.match(e,/HistoryOrderGetString\(ticket,ORDER_COMMENT\)!=expected/);
    assert.match(manage,/PositionOpen\(_Symbol,type,volume,price,sl,0\.0,sendComment\)/);
    assert.match(e,/HistorySelectByPosition\(pos\)/);
    assert.ok(manage.indexOf('if(apexSendIntentAt<=0||StringLen(apexSendTag)!=12||!ApexBasketSave())')<manage.indexOf('PositionOpen('));
    assert.ok(manage.indexOf('ApexBasketClose();return;')<manage.indexOf('||apexBasketUncertain||apexSendIntentAt>0||apexRecoveryExitOnly'));
    assert.match(outlook,/ApexBasketStart\(side,anchor,"CANONICAL_STRONG_OUTLOOK:"\+parts\[1\],0,at\)/);
    assert.doesNotMatch(outlook,/apexLastOutlookAt\s*=|ApexConfirmPendingEntry/);
    const reconcile=e.slice(e.indexOf('void ApexReconcileSendIntent()'),e.indexOf('void ApexBasketManage('));
    assert.ok(reconcile.indexOf('if(ApexOrderDefinitelyUnfilled(apexSendOrder))')<reconcile.indexOf('ApexConfirmPendingEntry();'));
    assert.match(reconcile,/if\(positions==0\)\{ApexBasketReset\(\);return;\}/);
    assert.match(reconcile,/if\(!ApexOrderFillEvidence\(apexSendOrder,positionId,closed\)\)/);
    assert.match(reconcile,/if\(!positionVisible&&!closed\)/);
    assert.match(manage,/ApexConfirmPendingEntry\(\);\s+if\(apexSendIntentAt>0\)/);
    assert.match(manage,/\|\|apexBasketUncertain\|\|apexSendIntentAt>0/);
    assert.match(e,/apexSendTag,apexPendingOutlookAt,apexPendingPullbackAt\)/);
    assert.match(e,/apexPendingPullbackAt=intentAt>0\?pendingPullbackAt:0/);
    assert.match(candidate,/ApexBasketStart\(chosen\.side,entry,"NATIVE_XAUCLOUD_PULLBACK:"\+chosen.stage,chosen.episode\)/);
    assert.doesNotMatch(candidate,/apexBasketLastSignal\s*=/);
    assert.match(e,/apexPendingOutlookAt=intentAt>0\?pendingOutlookAt:0/);
    const start=e.slice(e.indexOf('bool ApexBasketStart('),e.indexOf('string ApexBasketBarsJson()'));
    assert.ok(start.indexOf('apexPendingOutlookAt=outlookAt;')<start.indexOf('ApexBasketManage(pullbackEpisode);'));
    assert.ok(start.indexOf('apexPendingPullbackAt=pullbackEpisode;')<start.indexOf('ApexBasketManage(pullbackEpisode);'));
    assert.match(outlook,/apexVersionedControl&&revision!=apexAppliedControlRevision/);
    assert.match(outlook,/if\(disarm\)\{apexDemoArmed=false;apexLastControlAck=0;\}/);
    assert.ok(outlook.includes('terminalInstanceId')&&outlook.includes('brokerServer')&&outlook.includes('controlRevisionSupport'));
    assert.match(report,/native-deals/);
    assert.match(report,/if\(status==200\)ApexDealsAcknowledge/);
    assert.doesNotMatch(report,/ApexAcknowledgeControl|ApexBasketStart|apexLastControlAck=/);
    assert.match(e,/if\(n<60\)/);
    assert.match(e,/apexH1Condition\.valid=n==300;/);
    const h1=e.slice(e.indexOf('bool ApexRefreshH1Condition()'),e.indexOf('string ApexMarketConditionBlock()'));
    assert.ok(h1.indexOf('CopyRates(')<h1.indexOf('OWNER_H1_HISTORY_SYNCHRONIZING'));
    const asia=e.slice(e.indexOf('bool ApexAsiaRange('),e.indexOf('asiaHigh=r[0].high;'));
    assert.ok(asia.indexOf('CopyRates(')>0&&asia.indexOf('CopyRates(')<asia.indexOf('SERIES_SYNCHRONIZED'));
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
