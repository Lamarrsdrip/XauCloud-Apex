(function(){
  'use strict';
  function esc(v){return String(v==null?'':v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function pct(v){return typeof v==='number'?Math.round(v*100)+'%':'—';}
  function row(k,v){return '<div class="row"><span class="k">'+esc(k)+'</span><span class="v">'+esc(v==null?'—':v)+'</span></div>';}
  function label(v){return String(v||'NO SETUP').replace(/_/g,' ');}
  function chatOnlyCard(me,editing){
    var a=me.astra||{},html='<section class="card" aria-label="Apex AI chat settings"><div class="release-head"><div><h3>Apex AI</h3><p class="settings-subtle">Chat only. The independent trading engine does not require an API key.</p></div><span class="overview-pill">'+(a.hasKey?'Key saved':'Optional')+'</span></div>';
    if(!editing)return html+'</section>';
    return html+'<div class="field"><label for="astra4-key">Chat API key</label><input type="password" id="astra4-key" autocomplete="new-password" placeholder="'+esc(a.maskedKey||'Optional API key')+'"></div><div class="field"><label for="astra4-model">Chat model</label><input id="astra4-model" value="'+esc(a.researchModel||a.model||'gpt-6-luna')+'" autocomplete="off"></div><div class="release-actions"><button class="btn btn-primary" id="astra4-save">Save chat settings</button><button class="btn btn-ghost" id="astra4-test" '+(!a.hasKey?'disabled':'')+'>Test connection</button><button class="btn btn-danger" id="astra4-remove" '+(!a.hasKey?'disabled':'')+'>Remove keys</button></div><p class="hint">Only chat and explicit connection tests may consume API tokens. No background strategy requests.</p><p id="astra4-result" role="status"></p></section>';
  }
  function card(me,editing){
    if(me.candidate)return chatOnlyCard(me,editing);
    var a=me.astra||{},d=a.lastDecision||{};
    var connected=a.status==='ASTRA_ACTIVE',hasKey=a.hasKey===true,enabled=a.enabled===true;
    var state=connected?'Connected':enabled?(hasKey?'Checking connection':'Finish setup'):'Off';
    var html='<section class="card" aria-label="Apex AI settings">'
      +'<div class="release-head"><div><h3 style="margin:0 0 5px">Apex AI</h3>'
      +'<div class="settings-subtle">Optional AI decisions, managed from your Apex account.</div></div>'
      +'<span class="overview-pill '+(connected?'ok':enabled?'':'off')+'">'+esc(state)+'</span></div>';
    if(!editing){
      html+='<div class="settings-subtle" style="margin-top:13px">'+(connected?'Apex AI is connected.':'Apex is using its native trading strategy.')+'</div>';
      return html+'</section>';
    }
    html+='<p class="settings-section-intro" style="margin:18px 0">Apex AI can evaluate trade setups. If it is switched off or unavailable, Apex uses its native trading rules. Enabling AI does not guarantee profitable trades.</p>';
    html+='<div class="overview-inline-control" style="margin:0 0 21px"><div>'
      +'<label class="control-title" for="astra-enabled" style="display:block;cursor:pointer">Use Apex AI</label>'
      +'<div class="control-desc">'+(hasKey?'A key is securely saved for this license.':'Connect your OpenAI or Anthropic API key to enable Apex AI.')+'</div>'
      +'</div><label class="switch"><input id="astra-enabled" type="checkbox" aria-label="Enable Apex AI" '+(enabled?'checked':'')+'>'
      +'<span class="track"></span><span class="knob"></span></label></div>';
    html+='<div class="field"><label for="astra-key">Model API key</label>'
      +'<input id="astra-key" type="password" autocomplete="new-password" spellcheck="false" autocapitalize="none" placeholder="'+esc(a.maskedKey||'Paste your API key here')+'">'
      +'<div class="hint">Save a key for each provider separately; choosing a model switches to its saved provider key. Use <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener noreferrer">OpenAI</a> or <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener noreferrer">Anthropic</a> and enable API billing. Your key is encrypted on Apex and never goes into MT5. Leave this empty to keep an existing key.</div></div>';
    var selectedModel=a.model||'gpt-6-luna';
    html+='<div class="ai-model-duo"><div class="ai-model-heading"><span class="intel-kicker">MODEL</span><h3>Choose your Apex intelligence</h3><p>One model for bot execution, deep research, chat and historical replay by default.</p></div></div>'
      +'<div class="ai-model-choices" role="group" aria-label="Choose AI model">'+[
        ['gpt-6-luna','Luna 6','Default · economical','$0.10','$0.50','$0.01','$1.45'],
        ['gpt-6.2-sol','Sol 6.2','Balanced reasoning','$2','$10','$0.10','$29'],
        ['gpt-6.2-astra','Astra 6.2','Advanced reasoning','$8','$40','$0.40','$116']
      ].map(function(x){return '<button type="button" class="ai-model-choice'+(selectedModel===x[0]?' selected':'')+'" data-model-choice="'+x[0]+'" aria-pressed="'+(selectedModel===x[0]?'true':'false')+'"><strong>'+x[1]+'</strong><small>'+x[2]+'</small><span class="ai-model-cost">'+x[6]+'<small> / example day</small></span><span class="ai-model-rate">Input '+x[3]+' · Output '+x[4]+'<br>Cached input '+x[5]+'</span></button>';}).join('')+'</div><p class="hint ai-model-price-note">USD per 1M tokens. Example day: 400 execution requests (20k input / 1k output each) and 100 research requests (25k input / 4k output each), before caching, extra chat or lab use. Not a fixed fee or a measured bill. Your API provider bills actual usage. <a href="https://developers.openai.com/api/docs/pricing" target="_blank" rel="noopener noreferrer">OpenAI Standard rates</a> · checked Nov 25, 2026.</p>'
      +'<div class="field"><label for="astra-model">Selected model</label><input id="astra-model" list="astra-model-options" value="'+esc(selectedModel)+'" autocomplete="off" spellcheck="false"><datalist id="astra-model-options"></datalist><div class="hint">Choose a model above or enter a supported custom model ID.</div></div>'
      +'<details class="settings-details" '+(a.researchModel?'open':'')+' style="margin-bottom:14px"><summary><span><span class="details-name">Advanced model routing</span><span class="details-desc">'+(a.researchModel?'Separate research model is configured':'Same model for all tasks')+'</span></span></summary><div class="details-content"><div class="field"><label for="astra-research-model">Optional research model override</label><input id="astra-research-model" list="astra-model-options" value="'+esc(a.researchModel||'')+'" placeholder="Same as selected model" autocomplete="off" spellcheck="false"><div class="hint">Leave blank to use the selected model for every task. Choosing a model above clears this override.</div></div></div></details>'
      +'<details class="settings-details" style="margin-bottom:18px"><summary><span>'
      +'<span class="details-name">Reasoning &amp; optional spending controls</span>'
      +'<span class="details-desc" style="display:block">Choose a supported model and control API requests.</span>'
      +'</span></summary><div class="details-content" style="padding-top:21px">'
      +'<div class="field"><label class="ai-check"><input id="astra-unlimited" type="checkbox" '+(a.dailyRequestLimit===null?'checked':'')+'> No Apex daily trading cap</label><label for="astra-limit">Optional daily trading request budget</label><input id="astra-limit" type="number" min="10" max="20000" step="10" value="'+esc(a.dailyRequestLimit??2000)+'" '+(a.dailyRequestLimit===null?'disabled':'')+'><div class="hint">No cap permits requests whenever trading conditions qualify. Your API provider still bills and enforces its own limits. A capped account falls back to native trading when its budget is spent.</div></div>';
    var efforts=['low','medium','high','xhigh','max','none','default'],eff=a.reasoningEffort||'low';
    html+='<div class="field"><label for="astra-effort">Reasoning effort</label><select id="astra-effort">'
      +efforts.map(function(x){return '<option value="'+x+'"'+(x===eff?' selected':'')+'>'+esc(x==='default'?'Model default':x)+'</option>';}).join('')
      +'</select><div class="hint">Higher effort may respond too slowly for live decisions. Apex falls back to native trading when a decision times out.</div></div>'
      +'<div class="field"><label for="astra-research-effort">Research reasoning effort</label><select id="astra-research-effort">'+efforts.map(function(x){return '<option value="'+x+'"'+(x===(a.researchEffort||'high')?' selected':'')+'>'+esc(x)+'</option>';}).join('')+'</select></div><div class="field"><label class="ai-check"><input id="astra-research-unlimited" type="checkbox" '+(a.researchDailyLimit===null?'checked':'')+'> No Apex daily research cap</label><label for="astra-research-limit">Optional daily research budget</label><input id="astra-research-limit" type="number" min="0" max="5000" value="'+esc(a.researchDailyLimit??300)+'" '+(a.researchDailyLimit===null?'disabled':'')+'></div><label class="ai-check"><input id="astra-research-enabled" type="checkbox" '+(a.researchEnabled?'checked':'')+'> Background deep research</label>'
      +'</div></details>';
    html+='<div class="release-actions" style="margin-top:8px">'
      +'<button class="btn btn-primary" id="astra-save" style="width:auto">Save AI settings</button>'
      +'<button class="btn btn-ghost" id="astra-test" style="width:auto" '+(!hasKey?'disabled':'')+'>Test connection</button></div>';
    html+='<details class="settings-details" style="margin-top:18px"><summary><span>'
      +'<span class="details-name">Diagnostics &amp; tests</span>'
      +'<span class="details-desc" style="display:block">Run strategy checks, review diagnostics or remove your saved key.</span>'
      +'</span></summary><div class="details-content" style="padding-top:14px">'
      +row('Last decision',d.action?label(d.action):'No decision yet')
      +row('AI requests today',(a.requestsToday==null?'—':a.requestsToday)+' / '+(a.dailyRequestLimit===null?'No cap':a.dailyRequestLimit??'—'))
      +row('Saved providers',(a.availableProviders||[]).join(', ')||'—')+row('Research requests today',(a.researchToday??'—')+' / '+(a.researchDailyLimit===null?'No cap':a.researchDailyLimit??'—'))+row('Input / output tokens',a.tokensToday?(a.tokensToday.input+' / '+a.tokensToday.output):'—')+row('Last model latency',a.latencyMs==null?'—':a.latencyMs+' ms')
      +row('Last connection issue',a.lastFallbackReason?label(a.lastFallbackReason):'None reported')
      +'<div class="release-actions" style="margin-top:15px">'
      +'<button class="btn btn-ghost" style="width:auto" id="astra-checks" '+(!hasKey?'disabled':'')+'>Run strategy checks</button><button class="btn btn-ghost" style="width:auto" id="astra-text-test" '+(!hasKey?'disabled':'')+'>Text test</button><button class="btn btn-ghost" style="width:auto" id="astra-vision-test" '+(!hasKey?'disabled':'')+'>Vision test</button>'
      +'<button class="btn btn-danger" style="width:auto" id="astra-remove" '+(!hasKey?'disabled':'')+'>Remove all API keys</button></div>'
      +'<div class="hint" style="margin-top:10px">Both tests use your saved key and may incur API charges. A successful connection is not proof of trading performance.</div></div></details>'
      +'<div id="astra-result" role="status" aria-live="polite" class="settings-subtle" style="margin-top:13px"></div>'
      +'</section>';
    return html;
  }
  async function request(method,route,body){
    var response=await fetch(route,{method:method,credentials:'same-origin',headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    var data=await response.json();if(!response.ok)throw new Error(data.error||'ASTRA_REQUEST_FAILED');return data;
  }
  function bind(refresh){
    var chatSave=document.getElementById('astra4-save');
    if(chatSave){
      var out=document.getElementById('astra4-result');
      async function runChat(fn){chatSave.disabled=true;try{await fn();}catch(e){out.textContent=label(e.message);}finally{chatSave.disabled=false;}}
      chatSave.onclick=function(){runChat(async function(){var key=document.getElementById('astra4-key'),model=document.getElementById('astra4-model').value.trim();if(!model)throw Error('MODEL_REQUIRED');var patch={model:model,researchModel:model,enabled:false,researchEnabled:false};if(key.value.trim())patch.apiKey=key.value.trim();try{await request('POST','/api/session/astra',patch);}finally{key.value='';delete patch.apiKey;}await refresh();});};
      document.getElementById('astra4-test').onclick=function(){runChat(async function(){var result=await request('POST','/api/session/astra/test',{scope:'connection'});out.textContent=label(result.status);});};
      document.getElementById('astra4-remove').onclick=function(){if(confirm('Remove all chat API keys?'))runChat(async function(){await request('DELETE','/api/session/astra',{});await refresh();});};
      return;
    }
    var save=document.getElementById('astra-save');if(!save)return;
    var result=document.getElementById('astra-result');
    var buttons=['astra-save','astra-test','astra-checks','astra-text-test','astra-vision-test','astra-remove'].map(function(id){return document.getElementById(id);});
    async function run(fn){buttons.forEach(function(b){b.disabled=true;});result.textContent='Working…';
      try{await fn();}catch(e){result.textContent=label(e.message);}finally{buttons.forEach(function(b){b.disabled=false;});}}
    function bindCap(check,field){var c=document.getElementById(check),v=document.getElementById(field);c.onchange=function(){v.disabled=c.checked;};}
    bindCap('astra-unlimited','astra-limit');bindCap('astra-research-unlimited','astra-research-limit');
    var modelInput=document.getElementById('astra-model'),researchInput=document.getElementById('astra-research-model'),choices=Array.from(document.querySelectorAll('[data-model-choice]'));
    function syncChoices(){choices.forEach(function(b){var active=b.dataset.modelChoice===modelInput.value.trim();b.classList.toggle('selected',active);b.setAttribute('aria-pressed',String(active));});}
    choices.forEach(function(b){b.onclick=function(){modelInput.value=b.dataset.modelChoice;researchInput.value='';syncChoices();result.textContent='One model for all tasks. Save AI settings to apply.';};});
    modelInput.addEventListener('input',function(){researchInput.value='';syncChoices();});
    save.onclick=function(){run(async function(){
      var input=document.getElementById('astra-key'),patch={enabled:document.getElementById('astra-enabled').checked,model:document.getElementById('astra-model').value.trim(),reasoningEffort:document.getElementById('astra-effort').value,dailyRequestLimit:document.getElementById('astra-unlimited').checked?null:parseInt(document.getElementById('astra-limit').value,10)};
      patch.researchEnabled=document.getElementById('astra-research-enabled').checked;patch.researchEffort=document.getElementById('astra-research-effort').value;patch.researchModel=document.getElementById('astra-research-model').value.trim()||null;patch.researchDailyLimit=document.getElementById('astra-research-unlimited').checked?null:parseInt(document.getElementById('astra-research-limit').value,10);
      if((patch.dailyRequestLimit===null||patch.researchDailyLimit===null)&&!confirm('No Apex spending cap means your API provider may charge for all qualifying requests. Save these settings?'))return;
      if(input.value.trim()){patch.apiKey=input.value.trim();var anthropic=patch.apiKey.startsWith('sk-ant-');if(anthropic!==/^claude-/i.test(patch.model)){patch.model=anthropic?'claude-opus-5-5':'gpt-6-luna';patch.researchModel=null;}}
      try{await request('POST','/api/session/astra',patch);}finally{input.value='';delete patch.apiKey;}
      await refresh();
    });};
    document.getElementById('astra-remove').onclick=function(){if(!confirm('Remove both saved provider keys and disable AI decisions?'))return;run(async function(){await request('DELETE','/api/session/astra',{});document.getElementById('astra-key').value='';await refresh();});};
    function test(scope){run(async function(){
      var data=await request('POST','/api/session/astra/test',{scope:scope});
      result.textContent='';var heading=document.createElement('strong');heading.textContent=label(data.status);result.appendChild(heading);
      var list=document.createElement('div');list.className='ai-test-results';
      (data.results||[]).forEach(function(r){
        var item=document.createElement('div');item.className='ai-test-row';
        var title=document.createElement('strong');title.textContent=label(r.name);item.appendChild(title);
        var outcome=document.createElement('span');outcome.className=r.passed?'test-ok':'test-fail';
        outcome.textContent=r.error?label(r.error):r.passed?'PASS':'Mismatch: '+label(r.action);item.appendChild(outcome);
        var detail=document.createElement('small');detail.textContent=(r.expected?'Expected '+r.expected.join(' / ')+' · ':'')+(r.latencyMs!=null?r.latencyMs+' ms':'')+(r.withinDecisionBudget===false?' · too slow for live use':'')+(r.reasonCodes?' · '+r.reasonCodes.map(label).join(', '):'');item.appendChild(detail);
        list.appendChild(item);
      });result.appendChild(list);
    });}
    document.getElementById('astra-test').onclick=function(){test('connection');};
    document.getElementById('astra-checks').onclick=function(){test('strategy');};
    document.getElementById('astra-text-test').onclick=function(){test('text');};
    document.getElementById('astra-vision-test').onclick=function(){test('vision');};
    request('GET','/api/session/astra/models').then(function(d){var list=document.getElementById('astra-model-options');if(!list)return;(d.models||[]).filter(function(m){return !m.legacy;}).forEach(function(m){var o=document.createElement('option');o.value=m.id;o.label=m.label+' · '+m.provider;list.appendChild(o);});}).catch(function(){});
  }
  const chatIcons={
    history:'<path d="M3 12a9 9 0 1 1 2.6 6.4M3 7v5h5M12 7v5l3 2"/>',
    newChat:'<path d="M20 11v5a2 2 0 0 1-2 2H8l-4 3V6a2 2 0 0 1 2-2h7M18 3v6m-3-3h6"/>',
    attach:'<path d="m9 13 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l8-8" stroke-linecap="round"/>',
    send:'<path d="M12 20V4m-6 6 6-6 6 6"/>',
    close:'<path d="m6 6 12 12M18 6 6 18"/>',
    latest:'<path d="M12 4v16m-6-6 6 6 6-6"/>'
  };
  function chatIcon(name){
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+chatIcons[name]+'</svg>';
  }
  var state={identity:null,history:[],busy:false,epoch:0,refresh:null,status:'',conversationId:null,workspace:'chat',episode:null,loaded:false,stream:'',draft:'',image:null};
  let detachChat=null;
  function resetChat(){
    if(detachChat)detachChat();
    Object.assign(state,{epoch:state.epoch+1,identity:null,history:[],busy:false,refresh:null,status:'',conversationId:null,workspace:'chat',episode:null,benchmarkId:null,loaded:false,stream:'',draft:'',image:null});
  }
  function feedStatus(me){
    if(me.candidate)return me.candidate.fresh
      ? {label:'Recent Apex M1 broker data',tone:'fresh'}
      : {label:'Awaiting fresh Apex M1 broker data',tone:'muted'};
    const freshness=me.astra?.investigation?.freshness;
    if(freshness==='RECENT')return {label:'Recent broker snapshot',tone:'fresh'};
    if(freshness==='HISTORICAL')return {label:'Historical broker snapshot',tone:'historical'};
    return {label:'Broker data unavailable',tone:'muted'};
  }
  function refreshMarket(me){
    const badge=document.querySelector('.apex-chat-heading .apex-market-state');
    if(!badge)return;
    const feed=feedStatus(me);
    badge.dataset.feed=feed.tone;
    badge.title=feed.label;
    badge.lastChild.textContent=feed.label;
  }
  function chatPage(me,workspace){
    const id=String(me.license?.key||me.license?.account||'session');
    if(state.identity!==id){resetChat();state.identity=id;}
    if(workspace)state.workspace=workspace;
    if(state.workspace==='lab'&&me.candidate)state.workspace='chat';
    if(state.workspace==='lab')return labPage(me);
    const feed=feedStatus(me),disabled=me.astra?.hasKey?'':' disabled';
    return '<section class="apex-ai-chat" aria-labelledby="apex-ai-title"><header class="apex-chat-header"><div class="apex-ai-mark" aria-hidden="true">A</div><div class="apex-chat-heading"><h2 id="apex-ai-title">Apex AI</h2><p class="apex-market-state" data-feed="'+feed.tone+'" title="'+esc(feed.label)+'"><span aria-hidden="true"></span>'+esc(feed.label)+'</p></div><div class="apex-chat-actions"><button type="button" id="apex-history-open" class="apex-chat-tool" aria-label="Conversation history" aria-haspopup="dialog" aria-expanded="false" title="Conversation history">'+chatIcon('history')+'<span>History</span></button><button type="button" id="apex-chat-clear" class="apex-chat-tool" aria-label="New chat" title="New chat">'+chatIcon('newChat')+'<span>New chat</span></button></div></header>'
      +'<div class="apex-chat-window"><div class="apex-chat-thread" id="apex-chat-thread" role="log" aria-label="Conversation" aria-live="polite"><div class="apex-chat-messages"></div></div><button type="button" id="apex-chat-latest" class="apex-chat-tool" aria-label="Jump to latest message" hidden>'+chatIcon('latest')+'</button></div>'
      +'<form id="apex-chat-form"><div class="apex-chat-form-inner">'
      +(disabled?'<p class="apex-chat-note"><a href="#settings-ai">Connect Apex AI</a> to send messages.</p>':'')
      +'<div id="apex-chat-preview" class="apex-chat-file" hidden><img id="apex-chat-thumb" alt="Chart preview"><span id="apex-chat-name"></span><button id="apex-chat-remove" type="button" class="apex-chat-tool" aria-label="Remove chart">'+chatIcon('close')+'</button></div><div class="apex-chat-compose"><button type="button" id="apex-chat-attach" class="apex-chat-tool" aria-label="Attach a chart" title="Attach a PNG or JPEG chart"'+disabled+'>'+chatIcon('attach')+'</button><input type="file" id="apex-chat-image" accept="image/png,image/jpeg" hidden><textarea id="apex-chat-message" aria-label="Message Apex AI" placeholder="Message Apex AI" rows="1" maxlength="4000"'+disabled+'></textarea><button id="apex-chat-send" type="submit" class="apex-chat-tool" aria-label="Send message" title="Send message" disabled>'+chatIcon('send')+'</button></div><p id="apex-chat-status" role="status"></p></div></form>'
      +'<dialog class="apex-chat-history" id="apex-chat-history" aria-labelledby="apex-history-title"><div class="apex-history-header"><h3 id="apex-history-title">Conversation history</h3><button type="button" id="apex-history-close" class="apex-chat-tool" aria-label="Close conversation history">'+chatIcon('close')+'</button></div><div id="apex-history-list" aria-live="polite"></div><div id="apex-history-actions" class="apex-history-actions" hidden><button type="button" id="apex-chat-rename" class="apex-chat-tool">Rename</button><button type="button" id="apex-chat-delete" class="apex-chat-tool">Delete</button></div><form id="apex-chat-rename-form" hidden><label for="apex-chat-title">Conversation name</label><input id="apex-chat-title" maxlength="200"><div><button type="submit" class="apex-chat-tool">Save</button><button type="button" id="apex-rename-cancel" class="apex-chat-tool">Cancel</button></div></form><p id="apex-history-status" role="status"></p></dialog></section>';
  }
  function markedChatText(text){
    return esc(text).replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>');
  }
  function recommendation(text){
    const lines=text.split('\n');
    const normalized=line=>line.trim().replace(/^#{1,6}\s+|^[-*]\s+/,'').replace(/\*\*/g,'');
    const headingIndex=lines.findIndex(line=>/^(BUY|SELL)(?:\s+NOW)?(?:\s+[—–-]\s+.+)?$/i.test(normalized(line)));
    if(headingIndex<0)return null;
    const anchors=[];
    let end=headingIndex+1;
    for(;end<lines.length;end++){
      const line=normalized(lines[end]);
      if(!line)continue;
      const field=line.match(/^(Entry|Stop(?: loss)?|SL|Invalidation|TP\s*[1-9]|Target\s*[1-9]):\s*(\S.*)$/i);
      if(!field||!/^\$?\d/.test(field[2]))break;
      anchors.push({label:field[1],value:field[2]});
    }
    if(anchors.length<2||!anchors.some(x=>/^entry$/i.test(x.label)))return null;
    const heading=normalized(lines[headingIndex]);
    return {heading,side:heading.split(/\s/)[0].toLowerCase(),anchors,before:lines.slice(0,headingIndex).join('\n').trim(),after:lines.slice(end).join('\n').trim()};
  }
  function appendChatText(node,text){
    const idea=recommendation(text);
    if(!idea){node.innerHTML=markedChatText(text);return;}
    function prose(value){
      if(!value)return;
      const part=document.createElement('div');
      part.innerHTML=markedChatText(value);
      node.append(part);
    }
    prose(idea.before);
    const levels=document.createElement('section');
    levels.className='apex-trade-levels';
    levels.dataset.side=idea.side;
    const heading=document.createElement('h3');
    heading.textContent=idea.heading;
    const grid=document.createElement('dl');
    for(const item of idea.anchors){
      const pair=document.createElement('div');
      const term=document.createElement('dt'),value=document.createElement('dd');
      term.textContent=item.label;value.textContent=item.value;
      pair.append(term,value);grid.append(pair);
    }
    levels.append(heading,grid);
    node.append(levels);
    prose(idea.after);
  }
  function sourceNote(record){
    const status=record.marketStatus;
    if(!status){
      const saved=new Date(record.savedAt);
      return record.savedAt&&Number.isFinite(saved.getTime())?'Saved response · '+saved.toISOString().slice(0,16).replace('T',' ')+' UTC':'';
    }
    if(status==='UNAVAILABLE')return 'Broker data unavailable for this response';
    const at=new Date(record.observedAt);
    const time=record.observedAt&&Number.isFinite(at.getTime())?' · '+at.toISOString().slice(11,16)+' UTC':'';
    if(status==='RECENT_SNAPSHOT')return 'Broker snapshot at request'+time;
    if(status==='HISTORICAL_SNAPSHOT')return 'Historical broker snapshot'+time;
    return '';
  }
  function fitChat(pane,message){
    const viewport=window.visualViewport;
    const bottomNav=document.querySelector('.bottomnav');
    const topbar=document.querySelector('.topbar');
    const observer=new ResizeObserver(measure);
    let focusHeight=0;
    function measure(){
      if(!pane.isConnected){cleanup();return;}
      const height=viewport?.height||window.innerHeight;
      const mobile=matchMedia('(max-width:899px)').matches;
      const keyboard=mobile&&document.activeElement===message&&Math.max(window.innerHeight,focusHeight)-height>100;
      document.body.classList.toggle('apex-chat-keyboard',keyboard);
      const bottom=bottomNav?.getBoundingClientRect().height||0;
      pane.style.setProperty('--apex-chat-height',Math.max(160,height+(viewport?.offsetTop||0)-pane.getBoundingClientRect().top-bottom)+'px');
    }
    function focus(){focusHeight=viewport?.height||window.innerHeight;measure();}
    function blur(){focusHeight=0;measure();}
    const cleanup=()=>{
      observer.disconnect();
      window.removeEventListener('resize',measure);
      viewport?.removeEventListener('resize',measure);
      viewport?.removeEventListener('scroll',measure);
      message.removeEventListener('focus',focus);
      message.removeEventListener('blur',blur);
      document.body.classList.remove('apex-chat-keyboard');
      if(detachChat===cleanup)detachChat=null;
    };
    if(topbar)observer.observe(topbar);
    if(bottomNav)observer.observe(bottomNav);
    window.addEventListener('resize',measure);
    viewport?.addEventListener('resize',measure);
    viewport?.addEventListener('scroll',measure);
    message.addEventListener('focus',focus);
    message.addEventListener('blur',blur);
    measure();
    return cleanup;
  }
  window.addEventListener('hashchange',()=>{if(detachChat)detachChat();});
  function bindChat(me){
    if(state.workspace==='lab'){bindLab(me);return;}
    if(detachChat)detachChat();
    const pane=document.querySelector('.apex-ai-chat');
    if(!pane)return;
    const byId=id=>pane.querySelector('#'+id);
    const thread=byId('apex-chat-thread'),messages=thread.querySelector('.apex-chat-messages');
    const form=byId('apex-chat-form'),message=byId('apex-chat-message'),status=byId('apex-chat-status');
    const attachment=byId('apex-chat-image'),attach=byId('apex-chat-attach'),send=byId('apex-chat-send');
    const clear=byId('apex-chat-clear'),preview=byId('apex-chat-preview'),thumb=byId('apex-chat-thumb');
    const latest=byId('apex-chat-latest'),dialog=byId('apex-chat-history'),openHistory=byId('apex-history-open');
    const historyList=byId('apex-history-list'),historyActions=byId('apex-history-actions'),historyStatus=byId('apex-history-status');
    const renameForm=byId('apex-chat-rename-form'),title=byId('apex-chat-title');
    const key=Boolean(me.astra?.hasKey);
    const epoch=state.epoch;
    let selection=0,loadingImage=false,historyPending=false,savedChats=[],pendingBody=null;
    detachChat=fitChat(pane,message);
    function active(){return pane.isConnected&&state.epoch===epoch;}
    function nearBottom(){return thread.scrollHeight-thread.scrollTop-thread.clientHeight<48;}
    function jump(animate=false){
      thread.scrollTo({top:thread.scrollHeight,behavior:animate&&!matchMedia('(prefers-reduced-motion:reduce)').matches?'smooth':'auto'});
    }
    function scrollState(){latest.hidden=nearBottom()||!state.history.length;}
    thread.addEventListener('scroll',scrollState,{passive:true});
    latest.onclick=()=>jump(true);
    function updateInput(){
      message.style.height='auto';
      message.style.height=Math.min(message.scrollHeight,120)+'px';
      send.disabled=!key||state.busy||loadingImage||(!message.value.trim()&&!state.image);
      attach.disabled=!key||state.busy;
      clear.disabled=state.busy;
      status.textContent=state.status;
    }
    function showAttachment(){
      preview.hidden=!state.image;
      thumb.onload=()=>{if(nearBottom())jump();};
      if(state.image)thumb.src=state.image.url;
      else thumb.removeAttribute('src');
      byId('apex-chat-name').textContent=state.image?.name||'';
      updateInput();
    }
    function append(record,pending=false){
      const {role,text,image}=record;
      const article=document.createElement('article');
      article.className='apex-chat-'+role;
      const body=document.createElement('div');
      if(typeof image==='string'&&/^data:image\/(jpeg|png);base64,/.test(image)){
        const img=document.createElement('img');
        img.src=image;img.alt='Attached Gold chart';img.className='apex-chat-chart';
        article.append(img);
      }else if(record.hadImage){
        const note=document.createElement('span');
        note.className='apex-chat-source';note.textContent='Chart attached';article.append(note);
      }
      if(role==='assistant'&&!pending)appendChatText(body,text);
      else body.textContent=text;
      article.append(body);
      if(role==='assistant'&&!pending){
        const actions=document.createElement('div');actions.className='apex-chat-message-meta';
        const source=sourceNote(record);
        if(source){
          const note=document.createElement('span');note.className='apex-chat-source';note.textContent=source;actions.append(note);
        }
        if(navigator.clipboard){
          const copy=document.createElement('button');
          copy.type='button';copy.className='apex-copy';copy.textContent='Copy';
          copy.onclick=()=>navigator.clipboard.writeText(text).then(()=>{copy.textContent='Copied';}).catch(()=>{copy.textContent='Copy unavailable';});
          actions.append(copy);
        }
        if(actions.childNodes.length)article.append(actions);
      }
      if(pending)article.classList.add('apex-chat-pending');
      messages.append(article);
      return body;
    }
    function render(forceBottom=false){
      if(!active())return;
      const follow=forceBottom||nearBottom(),top=thread.scrollTop;
      messages.replaceChildren();pendingBody=null;
      if(!state.history.length&&!state.busy){
        const welcome=document.createElement('div');
        welcome.className='apex-chat-welcome';
        welcome.innerHTML='<p>Ask about Gold, a pullback setup, or a trading chart.</p>';
        if(key){
          const prompts=document.createElement('div');prompts.className='apex-chat-prompts';
          for(const question of ['Read the current market','Explain the last Apex decision']){
            const button=document.createElement('button');button.type='button';button.textContent=question;
            button.onclick=()=>{message.value=question;state.draft=question;updateInput();message.focus();};
            prompts.append(button);
          }
          welcome.append(prompts);
        }
        messages.append(welcome);
      }
      for(const record of state.history)append(record);
      if(state.busy)pendingBody=append({role:'assistant',text:state.stream||'Reading the market…'},true);
      updateInput();
      if(follow)jump();else thread.scrollTop=top;
      scrollState();
    }
    function updateStream(){
      if(!active())return;
      if(!pendingBody){render();return;}
      const follow=nearBottom();
      pendingBody.textContent=state.stream;
      if(follow)jump();
      scrollState();
    }
    state.refresh={render,stream:updateStream};
    message.value=state.draft;
    message.oninput=()=>{state.draft=message.value;updateInput();};
    message.onkeydown=event=>{
      if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&matchMedia('(pointer:fine)').matches){
        event.preventDefault();
        if(!send.disabled)form.requestSubmit();
      }
    };
    function clearImage(){
      selection++;loadingImage=false;state.image=null;attachment.value='';showAttachment();
    }
    function loadImage(file){
      if(!file||!key||state.busy)return;
      const current=++selection;
      state.image=null;
      state.status='';
      if(file.size>1000000||!['image/png','image/jpeg'].includes(file.type)){
        clearImage();state.status='Choose a PNG or JPEG under 1 MB.';updateInput();return;
      }
      loadingImage=true;showAttachment();
      const reader=new FileReader();
      reader.onload=()=>{
        if(current!==selection||!active())return;
        state.image={url:reader.result,name:file.name||'Chart'};
        loadingImage=false;showAttachment();
      };
      reader.onerror=()=>{
        if(current!==selection||!active())return;
        clearImage();state.status='Unable to read the chart.';updateInput();
      };
      reader.readAsDataURL(file);
    }
    attach.onclick=()=>attachment.click();
    attachment.onchange=()=>loadImage(attachment.files[0]);
    message.onpaste=event=>{
      const imageFile=Array.from(event.clipboardData?.files||[]).find(f=>f.type.startsWith('image/'));
      if(imageFile&&key&&!state.busy){event.preventDefault();loadImage(imageFile);}
    };
    byId('apex-chat-remove').onclick=clearImage;
    clear.onclick=()=>{
      if(state.busy||historyPending)return;
      state.history=[];state.conversationId=null;state.status='';state.draft='';
      message.value='';clearImage();render(true);
      if(key&&matchMedia('(pointer:fine)').matches)message.focus();
    };
    function historyError(text){historyStatus.textContent=text;}
    function renderHistory(){
      if(!active())return;
      historyList.replaceChildren();
      if(!savedChats.length){
        const empty=document.createElement('p');empty.textContent='No saved conversations';historyList.append(empty);
      }
      for(const chat of savedChats){
        const item=document.createElement('button');item.type='button';item.className='apex-history-item';
        item.disabled=historyPending||state.busy;
        if(chat.id===state.conversationId)item.setAttribute('aria-current','true');
        const name=document.createElement('strong');name.textContent=chat.title||'Untitled conversation';
        const timestamp=document.createElement('time'),updated=new Date(chat.updatedAt);
        if(chat.updatedAt&&Number.isFinite(updated.getTime())){
          timestamp.dateTime=updated.toISOString();
          timestamp.textContent=updated.toLocaleDateString(undefined,{month:'short',day:'numeric'});
        }
        item.append(name,timestamp);item.onclick=()=>selectChat(chat.id);
        historyList.append(item);
      }
      historyActions.hidden=!state.conversationId||state.busy||historyPending||!renameForm.hidden;
    }
    async function refreshHistory(){
      historyPending=true;historyError('Loading conversations…');renderHistory();
      try{
        const data=await request('GET','/api/session/astra/conversations');
        if(!active())return;
        savedChats=data.conversations||[];historyError('');
      }catch{
        if(active())historyError('Conversation history is unavailable.');
      }finally{historyPending=false;if(active())renderHistory();}
    }
    async function selectChat(id){
      if(historyPending||state.busy)return;
      historyPending=true;historyError('Opening conversation…');renderHistory();
      try{
        const chat=await request('GET','/api/session/astra/conversations/'+encodeURIComponent(id));
        if(!active())return;
        state.conversationId=id;state.status='';state.draft='';message.value='';clearImage();
        state.history=(chat.messages||[]).filter(m=>m.role==='user'||m.role==='assistant').map(m=>({role:m.role,text:m.text,hadImage:m.image===true,savedAt:m.at}));
        render(true);historyError('');dialog.close();
      }catch{
        if(active())historyError('Unable to open this conversation.');
      }finally{historyPending=false;if(active())renderHistory();}
    }
    openHistory.onclick=()=>{
      dialog.showModal();openHistory.setAttribute('aria-expanded','true');refreshHistory();
    };
    byId('apex-history-close').onclick=()=>dialog.close();
    dialog.onclick=event=>{if(event.target===dialog){const box=dialog.getBoundingClientRect();if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)dialog.close();}};
    dialog.addEventListener('close',()=>{
      openHistory.setAttribute('aria-expanded','false');renameForm.hidden=true;historyError('');renderHistory();
    });
    byId('apex-chat-rename').onclick=()=>{
      if(!state.conversationId||historyPending)return;
      title.value=savedChats.find(c=>c.id===state.conversationId)?.title||'';
      renameForm.hidden=false;renderHistory();title.focus();title.select();
    };
    byId('apex-rename-cancel').onclick=()=>{
      renameForm.hidden=true;renderHistory();byId('apex-chat-rename').focus();
    };
    renameForm.onsubmit=async event=>{
      event.preventDefault();
      if(historyPending||!state.conversationId||!title.value.trim())return;
      historyPending=true;historyError('Saving conversation name…');
      try{
        await request('PATCH','/api/session/astra/conversations/'+encodeURIComponent(state.conversationId),{title:title.value.trim()});
        if(!active())return;
        renameForm.hidden=true;await refreshHistory();
      }catch{
        if(active())historyError('Unable to rename this conversation.');
      }finally{historyPending=false;if(active())renderHistory();}
    };
    byId('apex-chat-delete').onclick=async()=>{
      if(historyPending||!state.conversationId||!confirm('Delete this conversation?'))return;
      historyPending=true;historyError('Deleting conversation…');renderHistory();
      try{
        await request('DELETE','/api/session/astra/conversations/'+encodeURIComponent(state.conversationId),{});
        if(!active())return;
        state.conversationId=null;state.history=[];state.status='';state.draft='';message.value='';clearImage();
        render(true);await refreshHistory();
      }catch{
        if(active())historyError('Unable to delete this conversation.');
      }finally{historyPending=false;if(active())renderHistory();}
    };
    form.onsubmit=async event=>{
      event.preventDefault();
      const selected=state.image;
      const value=message.value.trim()||(selected?'Analyze this Gold chart and identify the developing setup.':'');
      if(!value||state.busy||!key||loadingImage||historyPending)return;
      const history=state.history.slice(-24).map(m=>({role:m.role,text:m.text.slice(0,6000)}));
      state.busy=true;state.stream='';state.status='';state.draft='';
      state.history.push({role:'user',text:value,image:selected?.url});
      message.value='';clearImage();render(true);
      try{
        const result=await streamChat({message:value,image:selected?.url||null,history,conversationId:state.conversationId},delta=>{
          if(state.epoch!==epoch)return;
          state.stream+=delta;state.refresh?.stream();
        });
        if(state.epoch!==epoch)return;
        if(typeof result?.answer!=='string'||!result.answer.trim())throw new Error('INVALID_CHAT_RESPONSE');
        state.conversationId=result.conversationId||null;
        state.history.push({role:'assistant',text:result.answer,marketStatus:result.marketStatus,observedAt:result.observedAt});
      }catch(error){
        if(state.epoch!==epoch)return;
        state.history.pop();
        if(!state.draft){state.draft=value;state.image=selected;}
        state.status=error.message==='NO_API_KEY'?'Connect Apex AI in settings to try again.':'Apex AI couldn’t reply. Please try again.';
        if(active()){message.value=state.draft;showAttachment();}
      }finally{
        if(state.epoch===epoch){state.busy=false;state.stream='';state.history=state.history.slice(-200);state.refresh?.render();}
      }
    };
    showAttachment();render(true);
  }
  async function streamChat(payload,onDelta){
    var r=await fetch('/api/session/astra/chat',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json',accept:'text/event-stream'},body:JSON.stringify(payload)});
    if(!r.ok){var e=await r.json();throw new Error(e.error||'CHAT_FAILED');}
    if(!String(r.headers.get('content-type')).includes('text/event-stream'))return r.json();
    var reader=r.body.getReader(),decoder=new TextDecoder(),buf='',result=null;
    try{while(true){var chunk=await reader.read();if(chunk.done)break;buf+=decoder.decode(chunk.value,{stream:true});var i;while((i=buf.indexOf('\n\n'))>=0){var frame=buf.slice(0,i);buf=buf.slice(i+2);var event=frame.split('\n').find(function(x){return x.startsWith('event: ');}),data=frame.split('\n').find(function(x){return x.startsWith('data: ');});if(!event||!data)continue;var d=JSON.parse(data.slice(6));if(event==='event: delta')onDelta(d.delta);else if(event==='event: done')result=d;else if(event==='event: error')throw new Error(d.error||'CHAT_FAILED');}}}finally{reader.releaseLock();}
    if(!result)throw new Error('CHAT_STREAM_INTERRUPTED');return result;
  }
  function labPage(me){
    return '<section class="apex-lab"><div class="intel-heading"><div><span class="intel-kicker">HISTORICAL / BLIND REPLAY</span><h2>Strategy Research Lab</h2></div><button id="lab-back" class="btn btn-ghost">Back to AI</button></div><p class="settings-subtle">Price and date are masked until reveal. Compare decisions on the same historical prefix; no live orders.</p><div class="lab-controls"><label>Dataset <select id="lab-split"><option value="VALIDATION">Validation · 2025</option><option value="HELD_OUT">Held-out · 2026</option></select></label><label>Sampling <select id="lab-mode"><option value="setup">Developing setups</option><option value="random">Random windows</option></select></label><button id="lab-new" class="btn btn-primary">New episode</button></div><div id="lab-content"></div><details class="settings-details lab-benchmark"><summary>Benchmark on identical blind windows</summary><div class="lab-controls"><label>Episodes <input id="lab-n" type="number" min="1" max="100" value="10"></label><label><input type="checkbox" id="lab-model"> Include configured AI</label><label>Compare saved-provider models <select id="lab-models" multiple aria-label="Models to benchmark"></select></label><button id="lab-benchmark" class="btn btn-ghost">Run benchmark</button></div><div id="lab-benchmark-results" role="status"></div></details><div id="lab-status" class="settings-subtle" role="status" aria-live="polite"></div></section>';
  }
  function bindLab(me){
    var root=document.getElementById('lab-content'),status=document.getElementById('lab-status'),busy=false;
    document.getElementById('lab-back').onclick=function(){if(busy)return;location.hash='#ai';};
    function draw(canvas,bars,cut){
      var w=canvas.width=900,h=canvas.height=330,ctx=canvas.getContext('2d'),hi=Math.max.apply(null,bars.map(function(b){return b.h;})),lo=Math.min.apply(null,bars.map(function(b){return b.l;})),pad=(hi-lo)*.08||1,y=function(v){return 10+(hi+pad-v)/(hi-lo+2*pad)*(h-30);},step=(w-75)/bars.length;
      ctx.fillStyle='#101720';ctx.fillRect(0,0,w,h);ctx.font='12px system-ui';ctx.strokeStyle='#293442';ctx.fillStyle='#a8b2bf';for(var j=0;j<5;j++){var p=hi-(hi-lo)*j/4;ctx.beginPath();ctx.moveTo(0,y(p));ctx.lineTo(w-65,y(p));ctx.stroke();ctx.fillText(p.toFixed(2),w-61,y(p)+4);}
      bars.forEach(function(b,i){var x=4+i*step+step/2;ctx.fillStyle=ctx.strokeStyle=b.c>=b.o?'#35c792':'#ef7181';ctx.beginPath();ctx.moveTo(x,y(b.h));ctx.lineTo(x,y(b.l));ctx.stroke();ctx.fillRect(x-Math.max(1,step*.3),Math.min(y(b.o),y(b.c)),Math.max(1,step*.6),Math.max(1,Math.abs(y(b.o)-y(b.c))));});
      if(cut){ctx.strokeStyle='#d8b477';ctx.setLineDash([5,4]);ctx.beginPath();ctx.moveTo(4+cut*step,0);ctx.lineTo(4+cut*step,h);ctx.stroke();ctx.setLineDash([]);}
    }
    function render(){
      if(!root.isConnected)return;var e=state.episode;
      if(!e){root.innerHTML='<div class="lab-empty">Create a blind episode to begin. The chart will contain only closed historical candles available before the decision.</div>';return;}
      var sealed=e.predictions||[],sources=sealed.map(function(p){return p.source;});
      root.innerHTML='<div class="lab-chart"><div class="lab-chart-head"><strong>XAUUSD · M1 · masked prices</strong><span>'+esc(e.revealed?'Revealed':'Future hidden')+'</span></div><canvas id="lab-chart" aria-label="Historical candlestick chart"></canvas><div class="settings-subtle">Bid '+e.quote.bid.toFixed(2)+' · Ask '+e.quote.ask.toFixed(2)+' · M3 ATR '+e.atr.toFixed(2)+'</div></div>'
        +'<div class="lab-controls">'+['ENGINE','NATIVE','MODEL'].map(function(s){return '<button class="btn btn-ghost lab-predict" data-source="'+s+'" '+(e.revealed||sources.includes(s)||(s==='MODEL'&&!(me.astra&&me.astra.hasKey))?'disabled':'')+'>'+({ENGINE:'Pattern engine',NATIVE:'Native bot',MODEL:'Apex AI · uses API'})[s]+'</button>';}).join('')+'<button id="lab-reveal" class="btn btn-primary" '+(e.revealed||!sealed.length?'disabled':'')+'>Reveal outcome</button></div>'
        +sealed.map(function(p){var a=p.prediction;return '<article class="lab-pred"><strong>'+esc(p.source)+' · '+esc(a.direction)+' · '+esc(a.stage)+'</strong><p>'+esc(a.reasoning)+'</p><div class="settings-subtle">Entry: '+esc(a.entryCondition)+' · Invalidation '+esc(a.invalidationPrice)+' · Target '+esc(a.targetPrice)+' · '+esc(a.confidence)+'% (uncalibrated)</div><small>Sealed '+esc(p.hash.slice(0,12))+'</small></article>';}).join('')
        +(e.revealed?'<h3>Outcome</h3><p class="settings-subtle">Archive cutoff '+esc(e.archiveCutoff)+' · 1 ATR first-touch scoring, spread approximation; same-bar ambiguity adverse.</p>'+e.scores.map(function(s){return '<article class="lab-pred"><strong>'+esc(s.source)+' · '+esc(label(s.result))+'</strong><div>MFE '+esc(s.mfePts==null?'—':s.mfePts.toFixed(2))+' · MAE '+esc(s.maePts==null?'—':s.maePts.toFixed(2))+'</div></article>';}).join(''):'');
      draw(document.getElementById('lab-chart'),e.prefix.concat(e.future||[]),e.revealed?180:0);
      root.querySelectorAll('.lab-predict').forEach(function(b){b.onclick=function(){run(function(){return request('POST','/api/session/lab/'+e.id+'/predict',{source:b.dataset.source});});};});
      document.getElementById('lab-reveal').onclick=function(){run(function(){return request('POST','/api/session/lab/'+e.id+'/reveal',{});});};
    }
    async function run(fn){if(busy)return;busy=true;status.textContent='Working…';root.setAttribute('aria-busy','true');try{state.episode=await fn();status.textContent='';render();}catch(e){status.textContent=label(e.message);}finally{busy=false;root.removeAttribute('aria-busy');}}
    document.getElementById('lab-new').onclick=function(){run(function(){return request('POST','/api/session/lab/new',{split:document.getElementById('lab-split').value,mode:document.getElementById('lab-mode').value});});};
    var bench=document.getElementById('lab-benchmark-results'),benchButton=document.getElementById('lab-benchmark'),modelSelect=document.getElementById('lab-models');
    request('GET','/api/session/astra/models').then(function(d){if(!modelSelect.isConnected)return;var providers=(me.astra&&me.astra.availableProviders)||[];(d.models||[]).filter(function(m){return !m.legacy&&providers.includes(m.provider);}).forEach(function(m){var o=document.createElement('option');o.value=m.id;o.textContent=m.label+' · '+m.provider;modelSelect.appendChild(o);});}).catch(function(){});

    function showBenchmark(j){
      if(!bench.isConnected)return;
      bench.innerHTML='<p class="settings-subtle">'+esc(j.status)+' · '+j.completed+' / '+j.n+' episodes'+(j.errors.length?' · '+j.errors.length+' provider failures':'')+'</p>'+Object.keys(j.results||{}).map(function(k){var x=j.results[k];return '<article class="lab-pred"><strong>'+esc(k)+'</strong><div>Entries '+x.entered+' · Abstentions '+x.abstained+' · Resolved win rate '+(x.winRateResolved==null?'—':(x.winRateResolved*100).toFixed(1)+'%')+'</div><div class="settings-subtle">Coverage '+(x.coverage*100).toFixed(0)+'% · MFE '+(x.avgMfeAtr==null?'—':x.avgMfeAtr.toFixed(2))+' ATR · MAE '+(x.avgMaeAtr==null?'—':x.avgMaeAtr.toFixed(2))+' ATR</div></article>';}).join('');
    }
    async function pollBenchmark(id){if(!bench.isConnected)return;try{var j=await request('GET','/api/session/lab/benchmark/'+id);showBenchmark(j);if(j.status==='RUNNING')setTimeout(function(){pollBenchmark(id);},3500);else benchButton.disabled=false;}catch(e){bench.textContent=label(e.message);benchButton.disabled=false;}}
    benchButton.onclick=async function(){if(benchButton.disabled)return;var model=document.getElementById('lab-model').checked,n=Number(document.getElementById('lab-n').value),models=Array.from(modelSelect.selectedOptions).map(function(o){return o.value;}),paid=n*(models.length||(model?1:0));if(paid&&!confirm('This benchmark may make up to '+paid+' paid model requests using your keys. Continue?'))return;benchButton.disabled=true;try{var j=await request('POST','/api/session/lab/benchmark',{n:n,includeModel:model,models:models,split:document.getElementById('lab-split').value,mode:document.getElementById('lab-mode').value});state.benchmarkId=j.id;showBenchmark(j);pollBenchmark(j.id);}catch(e){bench.textContent=label(e.message);benchButton.disabled=false;}};
    if(state.benchmarkId){benchButton.disabled=true;pollBenchmark(state.benchmarkId);}render();
  }
  window.AstraUI={card:card,bind:bind,chatPage:chatPage,bindChat:bindChat,resetChat:resetChat,refreshMarket:refreshMarket};
})();
