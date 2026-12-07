// Read-only explanation of the native terminal packet. Does not invent scores,
// grades, or checklist items the EA did not send.
import { nativeControlState, NATIVE_PERMISSION_DENIED_MESSAGE } from './apex4-native-basket-contract.mjs';

const WAITING = 'Waiting for closed market evidence';
const STOP_OUT = 'Broker stop-out: additional entries paused; remaining basket managed';
const GATES = Object.freeze({
  'native exhaustion/late chase': 'The native classifier did not see a trend continuation or a countertrend correction, so no weights were added.',
  'no current directional follow-through': 'M1 pressure is not with this side, and momentum and acceleration are not both supportive. No weights were added.',
  'late extended entry': 'Price is more than 2.5 ATR from the slow EMA, or RSI is extreme without a reclaim. No weights were added.',
  'continuation lacks higher-frame trend': 'A continuation needs M15 or H1 trend agreement. No weights were added.',
  'correction still accelerating against entry': 'The M5 correction is still pushing against the entry, with no reclaim or sweep. No weights were added.',
  'native continuation not yet reclaimed': 'The native classifier has not immediately confirmed, and there is no reclaim or sweep with acceleration. No weights were added.',
  'marginal native countertrend': 'Countertrend needs the original immediate confirmation: 5 of 6 exhaustion points and a reclaim. No weights were added.',
  'countertrend lacks fresh M1 structure': 'Countertrend needs an M1 reclaim, or a sweep with rejection or divergence. No weights were added.',
  'near opposing structure before basket target': 'An unbroken opposing level sits inside the $5 basket target. No weights were added.',
});
const CLASSROOM = Object.freeze({
  NONE: 'No classroom stage. The impulse was too small, too old, or the M1 extreme did not line up with the M5 impulse. This is not DEVELOPING.',
  DEVELOPING: 'A correction is measurable, but it is not an entry. None of these have printed: a liquidity sweep with recovery pressure, a structural reclaim, a rejection wick, or momentum recovery (M1 pressure with the trade and positive acceleration).',
  STRUCTURE_BROKEN: 'The correction fully retraced the impulse, or a continuation broke the parent M15 pivot. Not an entry.',
  LATE: 'Recovery is already 85% or more of the measured move. The classroom treats that as late.',
  SWEEP_RECOVERY: 'A liquidity sweep plus recovery pressure. Actionable only when recovery is not negative and the later gates pass.',
  STRUCTURE_RECLAIM: 'Price reclaimed structure in the trade direction.',
  REJECTION: 'The latest closed bar rejected with a qualifying wick.',
  MOMENTUM_RECOVERY: 'M1 pressure is with the trade and acceleration is positive. Sweep, reclaim and rejection take priority over this stage.',
});
const OUTLOOK_WHY = Object.freeze({
  MARKET_CLOSED: 'XauCloud reports the market closed. No Outlook entry.',
  WAITING_FOR_PUBLIC_OUTLOOK: 'XauCloud has not published an Outlook for this hour.',
  WAITING_FOR_GRADE: 'This hour\'s Outlook is published. The historical grade is not on this packet yet, so Apex is not entering.',
  OUTLOOK_STANDARD: 'The published Outlook is STANDARD. Only STRONG can enter.',
  OUTLOOK_WEAK: 'The published Outlook is WEAK. Only STRONG can enter.',
  OUTLOOK_EXPIRED: 'The STRONG signal is outside its freshness window.',
  SIGNAL_NOT_FRESH: 'The STRONG signal is no longer fresh.',
  STRONG_EXECUTION_DISABLED: 'STRONG execution is disabled at the source.',
  PUBLIC_OUTLOOK_NOT_ACTIONABLE: 'The public Outlook is not actionable.',
  BRIDGE_NOT_CONFIGURED: 'The XauCloud bridge is not configured. Outlook cannot be read.',
  BRIDGE_UNAVAILABLE: 'The XauCloud bridge did not return a valid Outlook.',
  INVALID_SOURCE_SIGNAL: 'The bridge payload failed validation.',
  NO_VALID_OUTLOOK: 'No valid Outlook is available.',
  INVALID_GEOMETRY: 'The signal geometry was rejected.',
  OUTLOOK_GRADE_UNAVAILABLE: 'No grade is available. Apex does not invent a STRONG grade.',
});
const PULLBACK_NOTE = Object.freeze({
  WAITING_M10: 'Waiting for a fresh closed M10 bar before a pullback can be scored.',
  MARKET_DATA_UNAVAILABLE: 'Broker candles, the quote, or ATR were not available.',
  CONFLICTING_PULLBACKS: 'Buy and sell both qualified and were too close. Neither is taken.',
  EPISODE_ALREADY_EXECUTED: 'This pullback episode was already executed.',
  PULLBACK_DISABLED: 'Pullback execution is switched off.',
  DASHBOARD_STOPPED: 'Auto trading is paused.',
  AUTHORIZATION_UNAVAILABLE: 'Terminal authorization is missing or older than the control window.',
  OWNER_ENTRY_WINDOW_CLOSED: 'New entries are paused from 21:00 to 00:00 UTC.',
  OWNER_ENTRY_WINDOW_SIGNAL_EXPIRED: 'This pullback carried over from the previous UTC trading date and has expired.',
  TERMINAL_TRADE_DISABLED: 'MT5 reported that automated execution was not permitted at the last entry check.',
  FILTER_BLOCKED: 'MT5 reported that the configured pullback filters blocked the entry.',
  FILTER_NOT_STRONG: 'MT5 reported that the pullback did not pass its STRONG filter.',
  EXISTING_EXPOSURE: 'Existing exposure blocks a new pullback basket.',
  INVALID_VOLUME: 'Broker volume rules blocked the order.',
  TARGET_PASSED: 'The quote passed the basket target before entry.',
  STATE_SAVE_FAILED: 'MT5 could not save basket state.',
  BROKER_REJECTED: 'The broker rejected the order.',
  BROKER_MARGIN_OR_VOLUME: 'Broker margin or volume rules blocked the order.',
  ENTRY_UNCERTAIN: 'MT5 has not confirmed the order.',
  ENTRY_FILLED: 'The pullback entry filled.',
});
const ORDER_CODES = new Set(['EPISODE_ALREADY_EXECUTED','PULLBACK_DISABLED','DASHBOARD_STOPPED','AUTHORIZATION_UNAVAILABLE','TERMINAL_TRADE_DISABLED','OWNER_ENTRY_WINDOW_CLOSED','OWNER_ENTRY_WINDOW_SIGNAL_EXPIRED','FILTER_BLOCKED','FILTER_NOT_STRONG','EXISTING_EXPOSURE','INVALID_VOLUME','TARGET_PASSED','STATE_SAVE_FAILED','BROKER_REJECTED','BROKER_MARGIN_OR_VOLUME','ENTRY_UNCERTAIN','CONFLICTING_PULLBACKS']);
const WEIGHTS = Object.freeze([
  ['H1 trend agrees', 2], ['M15 trend agrees', 1], ['M5 trend agrees', 1],
  ['M1 momentum', 1], ['M1 pressure', 1], ['M1 acceleration', 1],
  ['Liquidity sweep', 2], ['Rejection wick', 1], ['RSI divergence', 1],
  ['Structural reclaim', 2], ['M10 direction agrees', 1], ['Native immediate confirm', 1],
  ['Countertrend family', 2],
]);
const FULL = /^(CONTINUATION|COUNTERTREND) ([A-Z_]+) score=(\d+) native=(\d+)\/6 depth=([-+]?\d+(?:\.\d+)?) recovery=([-+]?\d+(?:\.\d+)?) room=([-+]?\d+(?:\.\d+)?) H1=(-?\d+) M15=(-?\d+) M5=(-?\d+) M1pressure=([-+]?\d+(?:\.\d+)?)$/;
const CLOSED = new Set(['DEVELOPING','STRUCTURE_BROKEN','LATE','NONE','UNRECOGNIZED']);

function trendWord(n){return n===1?'up':n===-1?'down':n===0?'flat':'unrecognized';}
function num(v){const n=Number(v);return Number.isFinite(n)?n:null;}
function iso(ms){return Number.isSafeInteger(ms)?new Date(ms).toISOString():null;}
function blank(side, scoreState, headline, detail){
  return {side, score:null, scoreState, headline, detail, classroom:null, classroomMeaning:null, conditions:[], family:null, trend:null, pressure:null, diagnosticScore:null, gate:null, unreadable:null};
}

function splitDiagnostic(diagnostic){
  if(typeof diagnostic!=='string'||!diagnostic)return {kind:'EMPTY'};
  if(diagnostic===WAITING)return {kind:'WAITING'};
  if(diagnostic===STOP_OUT)return {kind:'STOP_OUT'};
  let text=diagnostic, conflict=false;
  const prefix='Conflicting pullbacks | ';
  if(text.startsWith(prefix)){conflict=true;text=text.slice(prefix.length);}
  if(!text.startsWith('BUY '))return {kind:'OTHER', text:diagnostic};
  const marker=' | SELL ';
  const at=text.indexOf(marker);
  if(at<0)return {kind:'SIDES', conflict, buy:text.slice(4), sell:null, sellMissing:true};
  return {kind:'SIDES', conflict, buy:text.slice(4,at), sell:text.slice(at+marker.length)};
}

function parseReason(reason){
  if(reason==null)return null;
  const room=reason.match(/^classroom: (.*)$/);
  if(room){
    const stage=room[1];
    const known=stage===''?'NONE':Object.hasOwn(CLASSROOM, stage)?stage:null;
    return {path:'CLASSROOM_EXIT', classroom:known||'UNRECOGNIZED', classroomRaw:stage,
      detail:known?CLASSROOM[known]:`Classroom stage "${stage}" is not a known stage. It is shown as received.`};
  }
  if(Object.hasOwn(GATES, reason))return {path:'GATE', classroom:null, detail:GATES[reason], gate:reason};
  const m=reason.match(FULL);
  if(!m)return {path:'UNREADABLE', detail:reason};
  const [,family,stage,score,hits,depth,recovery,roomToLevel,h1,m15,m5,pressure]=m;
  return {path:'WEIGHTED', family, classroom:Object.hasOwn(CLASSROOM, stage)?stage:'UNRECOGNIZED', classroomRaw:stage,
    diagnosticScore:Number(score), nativeHits:Number(hits), depth:num(depth), recovery:num(recovery), room:num(roomToLevel),
    trend:{h1:Number(h1), m15:Number(m15), m5:Number(m5)}, pressure:num(pressure),
    detail:CLASSROOM[stage]||`Classroom stage "${stage}" is not a known stage.`};
}

function measurements(parsed, dir){
  if(parsed?.path!=='WEIGHTED')return [];
  const agrees=(frame,name)=>`${name} ${trendWord(parsed.trend[frame])} (${parsed.trend[frame]===dir?'agrees':'does not agree'})`;
  return [
    `${parsed.family==='CONTINUATION'?'Continuation':'Countertrend'} · classroom ${parsed.classroomRaw}`,
    `Native classifier ${parsed.nativeHits}/6`,
    agrees('h1','H1'), agrees('m15','M15'), agrees('m5','M5'),
    `M1 pressure ${parsed.pressure}`,
    `Impulse depth ${parsed.depth}`,
    `Recovery ${parsed.recovery}`,
    `Room to the M5 level ${parsed.room}`,
  ];
}

function sideView(name, reason, reported){
  const parsed=parseReason(reason);
  if(reported===null){
    const view=blank(name,'INVALID','Invalid','The terminal score was missing or outside 0–30. It is not shown as zero.');
    if(parsed?.path==='UNREADABLE')view.unreadable=parsed.detail;
    if(parsed&&parsed.path!=='UNREADABLE'){
      view.detail=parsed.detail;
      view.classroom=parsed.classroom;
      view.classroomMeaning=parsed.classroom?CLASSROOM[parsed.classroom]||parsed.detail:null;
      view.conditions=measurements(parsed, name==='BUY'?1:-1);
    }
    return view;
  }
  if(!parsed)return {...blank(name, reported===0?'NOT_SCANNED':'MEASURED', reported===0?'Not scanned':'Measured',
    reported===0?'No BUY/SELL diagnostic was included. This is not a measured zero.':'A score was published without a readable reason.'), score:reported};
  if(parsed.path==='UNREADABLE')return {...blank(name, reported===0?'MEASURED_ZERO':'MEASURED', reported===0?'Measured zero':'Measured','The terminal sent a score, but this side of the diagnostic could not be read completely.'),
    score:reported, unreadable:parsed.detail};
  const classroom=parsed.classroom;
  return {side:name, score:reported, scoreState:reported===0?'MEASURED_ZERO':'MEASURED', headline:reported===0?'Measured zero':'Measured',
    detail:parsed.detail, classroom, classroomMeaning:classroom?CLASSROOM[classroom]||parsed.detail:null,
    diagnosticScore:parsed.diagnosticScore??null, conditions:measurements(parsed, name==='BUY'?1:-1),
    family:parsed.family||null, trend:parsed.trend||null, pressure:parsed.pressure??null, gate:parsed.gate||null, unreadable:null};
}

function marketView(buy, sell){
  const weighted=[buy,sell].filter(s=>s.trend);
  if(!weighted.length)return {trend:null, momentum:null, pullbacks:[], trendMismatch:false,
    trendNote:'Trend was not in this packet. It is only sent after a side passes the early gates.',
    momentumNote:'Numeric M1 momentum was not sent. M1 pressure is included only on a completed weighting line.'};
  const [a,b]=weighted;
  const stages=[...new Set([buy,sell].map(s=>s.classroom).filter(s=>s&&s!=='NONE'&&s!=='UNRECOGNIZED'))];
  return {trend:a.trend, trendMismatch:!!(b&&['h1','m15','m5'].some(k=>a.trend[k]!==b.trend[k])),
    momentum:a.pressure, pullbacks:stages, trendNote:null,
    momentumNote:`M1 pressure ${a.pressure}. The separate momentum figure used as a 1-point weight is not in the packet.`};
}

const EXECUTION_WHY=Object.freeze({
  TERMINAL_UNAVAILABLE:'No current terminal report is available.',
  DASHBOARD_PAUSED:'Auto trading is paused.',
  MT5_EXECUTION_DISABLED:NATIVE_PERMISSION_DENIED_MESSAGE,
  AUTHORIZATION_STALE:'There is no fresh authorization for the saved settings.',
  AUTHORIZATION_UNREPORTED:'MT5 has not reported a current authorization.',
  REMOTE_PAUSE_ACKNOWLEDGED:'MT5 still reports a paused authorization.',
  STRATEGY_NOT_APPLIED:'Waiting for MT5 to apply the saved strategy.',
  STOP_LOSS_NOT_APPLIED:'Waiting for MT5 to apply the saved stop-loss setting.',
  MT5_PERMISSION_UNREPORTED:'MT5 has not reported whether it permits automated execution.',
  MT5_STRATEGY_UNREPORTED:'MT5 has not reported whether this strategy is enabled locally.',
  MT5_EXECUTION_UNCONFIRMED:'MT5 has not confirmed readiness for new entries.',
});

function outlookDecision({strategy, outlook, basket, fresh, availability, now}){
  const enabled=strategy==='BOTH'||strategy==='OUTLOOK';
  const status=outlook?.status||'UNKNOWN';
  const signal=outlook?.signal||null;
  const base={name:'Hourly Outlook', enabled, status, availability};
  if(basket?.active&&String(basket.entrySource||'').startsWith('CANONICAL_STRONG_OUTLOOK:')){
    const id=String(basket.entrySource).slice('CANONICAL_STRONG_OUTLOOK:'.length)||'id not included';
    if(basket.positions>0)return {...base, state:'IN_POSITION', why:`MT5 reports open positions from Hourly Outlook (${id}).`, signal:null};
    return {...base, state:'BASKET_ACTIVE', why:`MT5 reports an active Outlook basket (${id}). No open position is confirmed.`, signal:null};
  }
  if(!enabled)return {...base, state:'OFF', why:'Hourly Outlook is switched off.', signal:null};
  if(!fresh)return {...base, state:'NOT_EXECUTING', why:'No fresh terminal packet, so Outlook execution cannot be confirmed.', signal:null};
  if(availability.reason==='MT5_STRATEGY_DISABLED')return {...base, state:'SKIPPED', why:'The MT5 Outlook switch is off.', signal:null};
  if(availability.reason==='BASKET_ACTIVE')return {...base, state:'PAUSED', why:'A basket is open. Outlook does not start a second basket.', signal:null};
  if(!availability.available)return {...base, state:'SKIPPED', why:EXECUTION_WHY[availability.reason], signal:null};
  if(status!=='STRONG'||!signal)return {...base, state:'SKIPPED', why:OUTLOOK_WHY[status]||`Source status ${status} is not STRONG, so Outlook will not enter.`, signal:null};
  if(!Number.isSafeInteger(signal.expiresAt)||!Number.isSafeInteger(signal.publishedAt)||signal.publishedAt>now||signal.expiresAt<=now)
    return {...base, state:'SKIPPED', why:OUTLOOK_WHY.OUTLOOK_EXPIRED, signal:null};
  if(new Date(now).getUTCHours()>=21||new Date(signal.publishedAt).getUTCHours()>=21)
    return {...base, state:'SKIPPED', why:PULLBACK_NOTE.OWNER_ENTRY_WINDOW_CLOSED, signal:null};
  return {...base, state:'ELIGIBLE', why:`STRONG ${signal.side} is inside the freshness window. The terminal may attempt entry. This packet does not confirm a fill.`, signal};
}

function pullbackDecision({strategy, basket, fresh, availability, conflict, qualified, scanned}){
  const enabled=strategy==='BOTH'||strategy==='PULLBACK';
  const code=basket?.pullbackDiagnostic||null;
  const staleScan=scanned&&(code==='WAITING_M10'||code==='MARKET_DATA_UNAVAILABLE');
  const liveCode=staleScan?null:code;
  const note=liveCode?(PULLBACK_NOTE[liveCode]||`Execution status ${liveCode} was received and is not a known code.`):null;
  const base={name:'Pullbacks', enabled, availability, executionNote:note, executionCode:liveCode};
  if(basket?.active&&String(basket.entrySource||'').startsWith('NATIVE_XAUCLOUD_PULLBACK')){
    const stage=String(basket.entrySource).split(':')[1]||'stage not included';
    if(basket.positions>0)return {...base, state:'IN_POSITION', why:`MT5 reports open positions from a pullback (${stage}). Scoring pauses while it is open.`};
    return {...base, state:'BASKET_ACTIVE', why:`MT5 reports an active pullback basket (${stage}). No open position is confirmed.`};
  }
  if(!enabled)return {...base, state:'OFF', why:'Native pullbacks are switched off.'};
  if(!fresh)return {...base, state:'NOT_EXECUTING', why:'No fresh terminal packet, so pullback execution cannot be confirmed.'};
  if(availability.reason==='MT5_STRATEGY_DISABLED')return {...base, state:'SKIPPED', why:'The MT5 pullback switch is off.'};
  if(availability.reason==='BASKET_ACTIVE')return {...base, state:'PAUSED', why:'The pullback scanner pauses while a basket is open.'};
  if(!availability.available)return {...base, state:'SKIPPED', why:EXECUTION_WHY[availability.reason]};
  if(liveCode==='ENTRY_FILLED')return {...base, state:'ENTERED', why:'MT5’s latest execution diagnostic reports a pullback fill.'};
  if(ORDER_CODES.has(liveCode))return {...base, state:liveCode==='CONFLICTING_PULLBACKS'?'SKIPPED':'BLOCKED', why:note};
  if(liveCode==='WAITING_M10'||liveCode==='MARKET_DATA_UNAVAILABLE')return {...base, state:'WAITING', why:note};
  if(!scanned)return {...base, state:'WAITING', why:'Pullback scan has not finished. Hourly Outlook is decided separately.'};
  if(conflict)return {...base, state:'SKIPPED', why:'Both sides qualified within one point of each other. The terminal skips both.'};
  if(qualified&&basket?.strongPullbacksOnly===true)return {...base, state:'SCANNED', why:`The last scan found ${qualified} evidence. MT5 applies its STRONG filter before entry.`};
  if(qualified)return {...base, state:'QUALIFIED', why:`The last scan qualified ${qualified}. No fill is confirmed in this packet.`};
  return {...base, state:'SKIPPED', why:'Neither side qualified. The score and classroom lines are the reason.'};
}

function chosenSide(buy, sell, conflict){
  if(conflict)return null;
  const ready=[buy,sell].filter(s=>s.score!=null&&s.score>=6&&s.family&&s.classroom&&!CLOSED.has(s.classroom));
  if(ready.length===1)return ready[0].side;
  if(ready.length===2)return buy.score===sell.score?'BUY and SELL':buy.score>sell.score?'BUY':'SELL';
  return null;
}

export function explainNativeMarket({basket=null, fresh=false, strategy='OFF', outlook=null, armed=false, control, now=Date.now()}={}){
  const diagnostic=typeof basket?.diagnostic==='string'?basket.diagnostic:null;
  const truncated=!!diagnostic&&diagnostic.length>=200;
  const parts=splitDiagnostic(diagnostic);
  const errors=[];
  let buy, sell;
  if(!basket){
    buy=blank('BUY','NOT_SCANNED','Not scanned','No terminal packet, so there is no BUY score. This is not a measured zero.');
    sell=blank('SELL','NOT_SCANNED','Not scanned','No terminal packet, so there is no SELL score. This is not a measured zero.');
    errors.push('No terminal packet has been stored.');
  }else if(!fresh){
    buy=blank('BUY','WITHHELD','Hidden','The last packet is older than 8 seconds. The BUY score is hidden rather than shown as current.');
    sell=blank('SELL','WITHHELD','Hidden','The last packet is older than 8 seconds. The SELL score is hidden rather than shown as current.');
    errors.push('Telemetry is older than 8 seconds. Scores are hidden instead of being shown as current.');
  }else{
    const score=(key)=>Number.isSafeInteger(basket[key])?basket[key]:null;
    buy=sideView('BUY', parts.kind==='SIDES'?parts.buy:null, score('buyScore'));
    sell=sideView('SELL', parts.kind==='SIDES'?parts.sell:null, score('sellScore'));
    if(parts.kind==='WAITING'&&(buy.score??0)===0&&(sell.score??0)===0){
      for(const side of [buy,sell])Object.assign(side, {score:null, scoreState:'NOT_SCANNED', headline:'Not scanned', classroom:null, classroomMeaning:null, conditions:[],
        detail:'The terminal is still on its startup text, "Waiting for closed market evidence". That is not a measured zero.'});
    }else if(parts.kind==='WAITING')errors.push('The startup diagnostic is still present alongside a non-zero score. That text does not explain the score.');
    if(parts.kind==='STOP_OUT'){
      for(const side of [buy,sell]){
        side.classroom=null; side.classroomMeaning=null; side.conditions=[];
        if(side.score==null)side.detail='A broker stop-out replaced the diagnostic, and the score failed validation. It is not shown as zero.';
        else if(side.score===0){side.scoreState='UNCONFIRMED'; side.headline='Unconfirmed'; side.detail='The score is 0, but a broker stop-out replaced the scan text. This cannot be confirmed as a measured zero.';}
        else side.detail='A broker stop-out replaced the diagnostic, so the classroom text for this number is gone. The number is the last published score, not a new scan.';
      }
    }
    if(parts.sellMissing)sell.detail='The SELL half is missing. The terminal diagnostic is limited to 200 characters and this packet was cut off.';
    if(parts.kind!=='WAITING'&&(basket.buyScore==null||basket.sellScore==null))errors.push('One or both evidence scores failed validation and were rejected. They are not displayed as zero.');
    if(!basket.quote)errors.push('This packet has no usable broker quote.');
  }
  if(truncated)errors.push('The diagnostic is 200 characters, which is the terminal limit. Anything after that was cut off.');
  for(const side of [buy,sell]){
    if(side.diagnosticScore!=null&&side.score!=null&&side.diagnosticScore!==side.score)
      errors.push(`${side.side} score ${side.score} does not match diagnostic score ${side.diagnosticScore}.`);
    if((side.gate||(side.classroom&&!side.family))&&side.score>0)
      errors.push(`${side.side} score ${side.score} does not match an early exit, which leaves the score at 0.`);
    if(side.unreadable)errors.push(`${side.side} diagnostic could not be read: ${side.unreadable}`);
  }
  if(outlook&&['BRIDGE_NOT_CONFIGURED','BRIDGE_UNAVAILABLE','INVALID_SOURCE_SIGNAL'].includes(outlook.status))
    errors.push(OUTLOOK_WHY[outlook.status]);
  const market=fresh&&basket&&parts.kind==='SIDES'?marketView(buy,sell):{trend:null,momentum:null,pullbacks:[],trendMismatch:false,
    trendNote:fresh&&basket?'Trend was not in this packet. It is only sent after a side passes the early gates.':'No current scan.',
    momentumNote:fresh&&basket?'Numeric M1 momentum was not sent. M1 pressure is included only on a completed weighting line.':'No current scan.'};
  if(market.trendMismatch)errors.push('BUY and SELL trend readings in the same packet disagree.');
  const scanned=parts.kind==='SIDES';
  const engineScanning=!!(fresh&&basket&&!basket.active&&scanned);
  let engineText;
  if(!basket)engineText='The engine has not reported. There is no analysis to show.';
  else if(!fresh)engineText='The terminal is not current. Analysis from the old packet is withheld.';
  else if(basket.active)engineText='The terminal is connected. Pullback scoring does not run while a basket is open.';
  else if(parts.kind==='WAITING'&&basket.pullbackDiagnostic==='WAITING_M10')engineText='Connected. The scan has not run because M10 evidence is not fresh.';
  else if(parts.kind==='WAITING'&&basket.pullbackDiagnostic==='MARKET_DATA_UNAVAILABLE')engineText='Connected, but market data was unavailable, so no scan was published.';
  else if(parts.kind==='WAITING')engineText='Connected. A BUY/SELL scan has not been published yet.';
  else if(engineScanning)engineText='Scan complete. BUY and SELL were both scored in this packet.';
  else engineText='The terminal is connected. This packet is not a completed two-sided scan.';
  const liveBasket=fresh?basket:null;
  const {strategies}=control??nativeControlState(liveBasket,armed,strategy);
  return {
    schema:'APEX_NATIVE_ANALYSIS_V1',
    engine:{
      state:!basket?'OFFLINE':!fresh?'STALE':basket.active?'LIVE_BASKET':engineScanning?'SCANNED':parts.kind==='WAITING'?'WAITING':'LIVE',
      scanning:engineScanning, text:engineText, fresh:!!fresh,
      observedAt:iso(basket?.observedAt), quoteAt:iso(basket?.quote?.atMs),
      analysisClock:'Times shown are the terminal report and the broker quote.',
      eaVersion:basket?.eaVersion||null,
    },
    meaning:'Evidence weights from the native pullback scan, not win probabilities. A side that reaches weighting can score 0–17. A pullback needs at least 6 before it can qualify. A displayed zero is a finished scan only when the state says Measured zero.',
    checklistSent:false,
    weights:WEIGHTS.map(([label,points])=>({label,points,observed:false})),
    missing:['Individual weight checklist (which of the 13 weights fired)','Numeric M1 momentum','Dedicated analysis timestamp'],
    buy, sell, market, conflict:!!parts.conflict,
    outlook:outlookDecision({strategy,outlook,basket:liveBasket,fresh,availability:strategies.outlook,now}),
    pullback:pullbackDecision({strategy,basket:liveBasket,fresh,availability:strategies.pullback,conflict:!!parts.conflict,qualified:chosenSide(buy,sell,!!parts.conflict),scanned}),
    rawDiagnostic:diagnostic, diagnosticTruncated:truncated, errors,
  };
}
