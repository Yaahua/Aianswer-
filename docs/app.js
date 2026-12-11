'use strict';
const $=id=>document.getElementById(id);
let timer,dialog='',previousFocus;
function notify(msg){
  clearTimeout(timer);$('toast').textContent=msg;$('toast').hidden=false;
  timer=setTimeout(()=>$('toast').hidden=true,2100);
}
function fit(){
  const q=$('question');
  q.style.height='auto';q.style.height=q.scrollHeight+'px';
  $('send').disabled=!q.value.trim();
}
function viewport(){
  const v=window.visualViewport;
  if(v&&v.scale===1)document.documentElement.style.setProperty('--height',v.height+'px');
  if(dialog==='task'&&document.activeElement===$('reply'))$('reply').scrollIntoView({block:'nearest'});
}
window.visualViewport?.addEventListener('resize',viewport);
window.addEventListener('resize',()=>{viewport();fit()});
viewport();
function openPanel(id,focus){
  if(!dialog)previousFocus=document.activeElement;
  dialog=id;
  $('overlay').classList.toggle('side',id==='drawer');
  $('overlay').hidden=false;$('app').inert=true;
  document.querySelectorAll('.panel').forEach(el=>el.hidden=el.id!==id);
  $(id).scrollTop=0;$(focus).focus({preventScroll:true});
}
function closePanel(){
  if(dialog)$(dialog).hidden=true;
  dialog='';$('overlay').hidden=true;$('app').inert=false;
  if(previousFocus?.tagName==='BUTTON'&&previousFocus.isConnected)previousFocus.focus({preventScroll:true});
}
$('overlay').onclick=e=>{if(e.target===$('overlay'))cancel()};
document.addEventListener('keydown',e=>{
  if(e.isComposing||!dialog)return;
  if(e.key==='Escape'){e.preventDefault();cancel()}
  if(e.key==='Tab'){
    const els=$(dialog).querySelectorAll('button:not([hidden]):not(:disabled),textarea');
    const first=els[0],last=els[els.length-1];
    if(e.shiftKey&&document.activeElement===first){last.focus();e.preventDefault()}
    else if(!e.shiftKey&&document.activeElement===last){first.focus();e.preventDefault()}
  }
});
function el(tag,cls,txt){
  const node=document.createElement(tag);node.className=cls;
  if(txt!==undefined)node.textContent=txt;
  return node;
}
function icon(name){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  const use=document.createElementNS(svg.namespaceURI,'use');
  use.setAttribute('href','#'+name);svg.setAttribute('aria-hidden','true');svg.append(use);return svg;
}
function control(name,label,click){
  const b=el('button','');b.type='button';b.title=label;b.setAttribute('aria-label',label);b.append(icon(name));b.onclick=click;return b;
}
async function copy(text){
  try{await navigator.clipboard.writeText(text);notify('已复制')}
  catch{
    const a=el('textarea','');a.value=text;a.readOnly=true;
    a.style.cssText='position:fixed;top:0;left:0;opacity:0';
    document.body.append(a);a.select();a.setSelectionRange(0,a.value.length);
    try{notify(document.execCommand('copy')?'已复制':'请长按文字复制')}catch{notify('请长按文字复制')}
    a.remove();
  }
}
function on(id){return $(id).getAttribute('aria-pressed')==='true'}
for(const id of ['search','deep'])$(id).onclick=()=>$(id).setAttribute('aria-pressed',String(!on(id)));
$('question').oninput=fit;
$('question').onkeydown=e=>{
  if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229&&!e.shiftKey&&matchMedia('(pointer:fine)').matches){
    e.preventDefault();$('send').click();
  }
};

let state={active:null,task:null},items=[],selection=[],mode='starting';
let draft=null, busy=false, matching=false, nextRun, lastTask, due=0;
let matchDeadline=0;
let invited=new URLSearchParams(location.hash.slice(1)).get('invite');
const soloKey='dt.local.v2';
if(invited&&!/^[0-9a-f-]{36}$/i.test(invited))invited=null;
const baseUrl=location.href.split(/[?#]/)[0];
function button(label,fn,classes=''){
  const b=el('button',classes,label); b.type='button'; b.onclick=fn;return b;
}
function panelLine(msg, ...buttons){
  const node=$('connection');node.replaceChildren(el('span','',msg),...buttons);
  node.hidden=!msg;
}
function cancel(){
  if(busy)return;
  if(dialog==='confirm'){draft=null;draw()}
  if(dialog==='task'){matching=false;draw()}
  closePanel();
}
function renderAnswer(t){
  const box=el('article','turn');box.append(el('div','bubble',t.q));
  const label=(t.deep?'已深度思考':'已思考')+'（用时 '+t.secs+' 秒）';
  const thought=button('',()=>{detail.hidden=!detail.hidden;thought.setAttribute('aria-expanded',String(!detail.hidden))},'thought');
  thought.setAttribute('aria-expanded','false');thought.append(icon('bulb'),document.createTextNode(label),icon('chevron'));
  const detail=el('div','explanation',t.self?'本次算力由你自己提供。':'一位匿名用户花了 '+t.secs+' 秒写下回答。'+(t.search?'你邀请了对方查阅资料，来源请自行核实。':''));
  detail.hidden=true;
  const actions=el('div','actions');
  actions.append(control('copy','复制回答',()=>copy(t.a)),control('again','重新提问',()=>{ $('question').value=t.q;fit();start(t.q) }),el('i',''));
  function vote(value){
    const rating=t.vote===value?0:value;
    if(mode==='solo'){t.vote=rating;saveLocal();draw()}
    else run('vote',{id:t.id,vote:rating});
  }
  const up=control('like','赞同',()=>vote(1)),down=control('dislike','不赞同',()=>vote(-1));
  up.setAttribute('aria-pressed',String(t.vote===1));down.setAttribute('aria-pressed',String(t.vote===-1));
  actions.append(up,down,el('span','',t.self?'本回答由你自己提供 · 0 元':'匿名用户回答 · 0 元'));
  if(!t.self)actions.append(button('举报',()=>run('report',{id:t.id}),'report'));
  box.append(thought,detail,el('div','answer',t.a),actions);return box;
}
function matchPhase(){
  const remaining=Math.max(0,Math.ceil((matchDeadline-performance.now())/1000));
  if(remaining>3)return '正在连接网络中，请等待 '+(remaining-3)+'s';
  return remaining?'正在调用工具中 '+remaining+'s':'正在调用工具中…';
}
function waiting(){
  const m=state.active,t=state.task,box=el('section','wait');
  if(m)box.append(el('div','bubble',m.q));
  const title=el('strong','');
  title.style.marginTop='1.45rem';
  const desc=el('p',''),links=el('div','links');
  const timed=matching && m && !t && !m.paid && !m.ready && !state.claimed && !state.linked;
  const msg=t?'你有一道待答题':m?.paid?'正在深度思考…':m?.ready?'已收到回答，完成任务后解锁':timed?matchPhase():'等待完成任务';
  const label=el('span','',msg);
  if(timed)label.id='matchPhase';
  title.append(el('i','pulse'),label);
  if(t){
    desc.textContent='继续上一次任务，完成后即可提交。';
    links.append(button('继续回答',()=>showTask(t)));
  }else if(m.paid){
    desc.textContent=state.claimed?'有人正在为你写回答。你可以稍后从历史对话查看。':'已完成互答任务。现在可以关闭页面，稍后从本浏览器的历史对话查看。';
  }else{
    desc.textContent=m.ready?'你的答案已保留，请等下一位提问者，或邀请好友来提问。':
      state.linked?'邀请已生成。撤销邀请后可恢复自动单人匹配。':
      state.claimed?'有人已领取你的问题，正在为你寻找可答的问题。':
      timed?'':'点击继续匹配，或邀请好友加入。';
    desc.hidden=!desc.textContent;
    if(!matching)links.append(button('继续匹配',()=>{matching=true;run('match')}));
  }
  if(mode==='online'&&m&&!m.self){
    if(!m.ready){
      links.append(button('邀请好友回答',()=>run('invite',{id:m.id})));
      if(state.linked)links.append(button('撤销邀请',()=>run('revoke',{id:m.id})));
    }
    links.append(button('邀请好友提问',()=>shareLink(baseUrl)));
  }
  if(m)links.append(button('稍后查看',()=>{selection=[];matching=false;draw()}));
  box.append(title,desc,links);return box;
}
function draw(){
  const chat=$('chat'),m=state.active;
  const selected=selection.map(id=>items.find(x=>x.id===id)).filter(Boolean);
  const showActive=(m&&selection.includes(m.id))||(!m&&state.task);
  const done=selected.filter(x=>x.a!==null);
  const scroll=$('main').scrollTop;
  chat.replaceChildren(...done.map(renderAnswer));
  if(showActive)chat.append(waiting());
  else if(draft)chat.append(el('div','bubble',draft.q));
  chat.hidden=!chat.childElementCount;$('welcome').hidden=!chat.hidden;
  $('title').textContent=done[0]?.q||(showActive?m?.q:'')||draft?.q||'新对话';
  $('main').scrollTop=scroll;
  if(invited && mode==='online' && !state.task){
    panelLine('有一份好友邀请',button('接受邀请',()=>run('join',{id:invited})),button('忽略',()=>{invited=null;window.history.replaceState(null,'',location.pathname);draw()}));
  }else if(chat.hidden&&(m||state.task)&&mode!=='retry'){
    panelLine('还有一项任务',button('返回查看',()=>{selection=m?[m.id]:[];draw()}));
  }else if(mode==='online'||mode==='solo')panelLine('');
  if(dialog==='drawer')historyList();
}
function historyList(){
  const h=$('history');h.replaceChildren();
  if(!items.length)h.append(el('p','','暂无历史对话'));
  for(const t of items){
    const row=el('div','history-row'+(selection.includes(t.id)?' current':''));
    row.append(button(t.q,()=>{selection=[t.id];closePanel();draw()}));
    if(t.a===null)row.append(el('small','',t.paid?'待回复':t.ready?'待解锁':'待完成'));
    const del=control('trash','删除对话',()=>{
      if(!confirm('删除本条记录并撤销未完成的任务？'))return;
      if(mode==='solo'){items=items.filter(v=>v.id!==t.id);saveLocal();draw()}
      else run('delete',{id:t.id});
    });
    del.className='icon';row.append(del);h.append(row);
  }
}
function showTask(t){
  $('prompt').textContent=t.q;
  if(lastTask!==t.ticket){$('reply').value='';$('hint').textContent='';lastTask=t.ticket}
  $('instructions').textContent=t.self?'这个问题只有你会答，所以请你先答一遍，答完我们就免费告诉你答案。':
    (t.guest?'好友邀请你回答这个问题。':'请替另一位匿名用户作答，提交后解锁你的提问。')+
    (t.search?'对方希望你查阅资料，方便时请附来源。':'请勿透露个人信息。');
  $('reply').placeholder=t.self?'在这里输入你的答案…（随便写也行）':'在这里写下你的回答…';
  $('taskTools').hidden=mode==='solo';
  $('extend').hidden=t.extended;$('skip').hidden=$('flag').hidden=t.self;
  $('skip').textContent=t.guest?'放弃':'换题';
  updateClock();
  if(dialog!=='task')openPanel('task','reply');
}
function success(gift){
  $('outcome').textContent=gift?'你的回答已送达，感谢你贡献算力！':state.active?.paid?
    '你已获得 1 次免费使用额度，收到回复后即可查看。':'你已获得 1 次免费使用额度，本次回答已免费解锁。';
  document.querySelector('.reward').hidden=gift;
  $('show').textContent=gift?'返回对话':state.active?.paid?'查看进度':'查看我的回答';
  openPanel('success','show');
}
function updateClock(){
  const phase=$('matchPhase');
  if(phase && phase.textContent!==matchPhase())phase.textContent=matchPhase();
  if(state.task&&mode!=='solo')$('clock').textContent='剩余 '+Math.max(0,Math.ceil((due-Date.now())/1000))+' 秒';
}
setInterval(updateClock,200);
function accept(data){
  if(data.active){
    const next=performance.now()+data.wait*1000;
    matchDeadline=data.active.id===state.active?.id?Math.min(matchDeadline,next):next;
  }
  state=data;
  if(data.items)items=data.items;
  if(data.task)due=Date.now()+data.task.remaining*1000;
  $('online').textContent='当前有 '+data.online+' 个碳基算力节点在线';
  if(data.active){
    items=[data.active,...items.filter(x=>x.id!==data.active.id)];
  }
}
function schedule(){
  clearTimeout(nextRun);
  if(mode!=='online'||document.hidden)return;
  const seeking=matching&&state.active&&!state.active.paid&&!state.task;
  const untilDeadline=matchDeadline-performance.now();
  const pollDelay=untilDeadline>0?Math.min(2000,untilDeadline+20):2000;
  const delay=seeking?pollDelay:state.task?5000:state.active?7500:25000;
  nextRun=setTimeout(()=>refresh(seeking?'match':'status'),delay);
}
async function refresh(action='status'){
  if(busy||mode!=='online')return;
  return run(action);
}
async function run(action,arg={}){
  if(mode!=='online')return;
  if(busy){
    if(!['history','status','match'].includes(action))notify('正在同步，请稍后再试');
    return;
  }
  busy=true;clearTimeout(nextRun);
  const old=state, wasTask=old.task;
  try{
    const data=await backend.call(action,arg);
    const finished=old.active&&!data.active;
    const sync=finished||['delete','vote','submit'].includes(action);
    accept(sync?await backend.call('history'):data);
    if(action==='ask'){
      draft=null;closePanel();$('question').value='';fit();matching=true;
      if(state.active)selection.push(state.active.id);
    }
    if(action==='invite')shareLink(baseUrl+'#invite='+data.invite);
    if(action==='join'){invited=null;window.history.replaceState(null,'',location.pathname)}
    if(action==='report')notify('举报已记录');
    if(action==='submit'){
      matching=false;success(wasTask?.guest||data.gift);
    }else{
      if(wasTask&&!state.task&&dialog==='task'){closePanel();if(action==='status')notify('任务已结束，请重新匹配')}
      if(state.task&&(matching||action==='join'||action==='extend'))showTask(state.task);
      if(finished&&action!=='delete'){matching=false;notify('任务状态已更新')}
    }
    if(state.active?.paid)matching=false;
    draw();
    if(action==='ask'||action==='submit'||finished)$('main').scrollTop=$('main').scrollHeight;
  }catch(e){
    if(e.business){
      notify(e.message);
      if(['STALE','BUSY','MISSING','INVITE'].includes(e.code)){
        if(action==='join'){invited=null;window.history.replaceState(null,'',location.pathname)}
        closePanel();draft=null;
        try{accept(await backend.call('history'));selection=state.active?[state.active.id]:[];draw()}catch{retry('暂时无法同步')}
      }
    }else retry(e.message);
  }finally{busy=false;schedule()}
}
function retry(message){
  mode='retry';matching=false;clearTimeout(nextRun);
  if(dialog)closePanel();
  $('online').textContent='多人服务尚未连接';
  panelLine(message||'未连接',button('重试',connect),button('单人体验',solo));
}
async function connect(){
  if(busy)return;
  busy=true;mode='starting';panelLine('正在连接…');
  const previous=state.active?.id;
  try{
    await Promise.race([backend.connect(()=>refresh('history')),new Promise((_,reject)=>setTimeout(()=>reject(Error('连接超时')),12000))]);
    accept(await backend.call('history'));mode='online';
    selection=state.active?[state.active.id]:previous?[previous]:[];
    $('details').textContent='真人匿名互答。未完成问题保留 72 小时，已完成回答可查看 30 天。清除浏览器数据将失去访问权限。';
    $('inviteGeneral').hidden=false;
    draft=null;draw();
    if(state.task)showTask(state.task);
    else if(state.active&&!state.active.paid&&!invited)matching=true;
  }catch(e){retry(e.message)}
  finally{busy=false;schedule()}
}
function saveLocal(){
  try{localStorage.setItem(soloKey,JSON.stringify(items.slice(0,100)))}catch{notify('无法保存本机记录')}
}
function solo(){
  mode='solo';backend.disconnect();matching=false;state={};draft=null;selection=[];items=[];
  try{
    const saved=JSON.parse(localStorage.getItem(soloKey)||'[]');
    if(Array.isArray(saved))items=saved.filter(t=>t&&typeof t.q==='string'&&typeof t.a==='string').slice(0,100);
  }catch{}
  $('online').textContent='单人体验 · 仅在本机自问自答';
  $('details').textContent='单人体验，回答仅在本机保存。刷新页面可重新连接多人服务。';
  $('inviteGeneral').hidden=true;draw();notify('已切换到单人体验');
}
function start(q){
  if(busy||dialog||!q.trim())return;
  if(!['online','solo'].includes(mode)){notify('请先连接服务或选择单人体验');return}
  if(state.active||state.task){
    selection=state.active?[state.active.id]:[];draw();
    if(state.task)showTask(state.task);else notify('请先完成上一次提问，或在历史中删除它。');
    return;
  }
  draft={q:q.trim(),id:crypto.randomUUID(),deep:on('deep'),search:on('search')};
  $('notice').replaceChildren(
    '为保障服务稳定与资源合理分配，首次回答前需要完成一次简单验证。',
    document.createElement('br'),
    '验证通过后即可查看本次回答，不影响后续使用。'
  );
  draw();openPanel('confirm','yes');
}
$('composer').onsubmit=e=>{e.preventDefault();start($('question').value)};
$('no').onclick=cancel;
$('yes').onclick=()=>{
  if(mode==='solo'){
    state.task={...draft,ticket:draft.id,self:true,started:Date.now()};
    showTask(state.task);
  }else run('ask',{id:draft.id,text:draft.q,deep:draft.deep,search:draft.search});
};
$('reply').oninput=()=>$('hint').textContent='';
$('task').onsubmit=e=>{
  e.preventDefault();
  if(busy||!state.task)return;
  const text=$('reply').value.trim(),t=state.task;
  if(!text){$('hint').textContent='请先写下你的答案';$('reply').focus();return}
  if(mode==='solo'){
    items.unshift({...t,a:text,secs:((Date.now()-t.started)/1000).toFixed(1)});
    selection.push(t.id);saveLocal();state={};draft=null;$('question').value='';fit();draw();success(false);
  }else run('submit',{ticket:t.ticket,text});
};
$('show').onclick=()=>{closePanel();draw();$('main').scrollTop=$('main').scrollHeight};
$('extend').onclick=()=>run('extend',{ticket:state.task.ticket});
$('skip').onclick=()=>{matching=!state.task.guest;run('skip',{ticket:state.task.ticket})};
$('flag').onclick=()=>{if(confirm('举报并跳过这个问题？'))run('report',{ticket:state.task.ticket})};
$('menu').onclick=()=>{historyList();openPanel('drawer','close');refresh('history')};
$('close').onclick=closePanel;
$('new').onclick=()=>{selection=[];matching=false;$('question').value='';fit();closePanel();draw()};
async function shareLink(url){
  if(navigator.share)try{await navigator.share({title:'一起玩 DeepThink',url});return}catch(e){if(e.name==='AbortError')return}
  try{await navigator.clipboard.writeText(url);notify('邀请链接已复制')}
  catch{window.prompt('复制邀请链接发给好友',url)}
}
$('inviteGeneral').onclick=()=>shareLink(baseUrl);
$('share').onclick=()=>{
  const text=selection.map(i=>items.find(t=>t.id===i)).filter(t=>t?.a).map(t=>'问：'+t.q+'\n答：'+t.a).join('\n\n');
  if(text)return copy(text);
  if(mode==='online')shareLink(baseUrl);else notify('暂时没有可以分享的对话');
};
$('deep').addEventListener('click',()=>notify(on('deep')?'为答题者预留 180 秒':'为答题者预留 120 秒'));
$('search').addEventListener('click',()=>notify(on('search')?'将提示真人查阅资料，不会自动联网':'已取消查阅资料提示'));
window.addEventListener('online',()=>mode==='retry'?connect():refresh('history'));
document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTimeout(nextRun);else refresh('history')});
fit();
if(location.protocol==='file:'||!window.DEEPTHINK)solo();else connect();
