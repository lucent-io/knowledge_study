import {makeSamples,train,exportModel} from './core.mjs';

const id='I01', modes={
  correct:['正确口径','要同时过两道门：点击发生在 09:00 之前，而且 09:00 打分时服务已经能读到它。'],
  future_click:['把事后答案混进输入','保留正确历史，却额外把「本次曝光之后 30 分钟内的点击」也算了进去。这本来只能用作标签。'],
  ignore_lag:['只看发生时间，忘了何时可用','只问点击是不是发生在 09:00 前，不问日志当时到了没有。曝光之后才发生的点击仍然排除。']
};
const takeaways={
  correct:'过去已经发生，不等于服务当时已经知道。两条记录都不能作为这次预测的输入。',
  future_click:'分数变高，是因为把这张卷子的答案当成了线索；不是模型突然更准了。',
  ignore_lag:'分数变高，是因为离线回看时知道了线上当时读不到的过去；不是用户的兴趣变了。'
};
const $=s=>document.querySelector(s), esc=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pp=x=>{const n=Number((x*100).toFixed(2));return (n>0?'+':'')+n+' 个百分点';};
const percent=x=>Number((x*100).toFixed(4))+'%';
const hr=t=>new Date(t).toISOString().slice(11,16);
const json=o=>'<pre>'+esc(JSON.stringify(o,null,2))+'</pre>';
let mode='correct',generation=0, deployment;
const cache=new Map();
async function read(url,payload){
  const opt=payload?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)}:{};
  const r=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(20000),...opt});
  const data=await r.json().catch(()=>null);
  if(!r.ok||!data)throw Error(data?.message||('未取得有效响应（HTTP '+r.status+'）'));
  return data;
}
function getDeployment(){
  if(!deployment)deployment=(async()=>{
    const fixture=await read('./events.json');
    const model=exportModel(train(makeSamples(fixture)));
    const r=await read('/api/ctr/deploy',{model});
    if(!/^[0-9a-f]{64}$/.test(r.model_id)||r.version!==model.version)throw Error('部署响应与训练模型不匹配');
    return r;
  })().catch(e=>{deployment=null;throw e;});
  return deployment;
}
function getRun(key){
  if(!cache.has(key)){
    const p=(async()=>{
      const dep=await getDeployment(), body={model_id:dep.model_id,exposure_id:id,mode:key};
      const r=await read('/api/ctr/leakage',body);
      if(r.model_id!==dep.model_id||r.version!==dep.version||r.exposure_id!==id||r.mode!==key||r.teaching_only!==true||
        ![0,1].includes(r.value)||![0,1].includes(r.label)||!Array.isArray(r.events)||!Array.isArray(r.hit_ids)||
        !r.events.every(e=>e&&typeof e.id==='string'&&Number.isFinite(Date.parse(e.time))&&Number.isFinite(Date.parse(e.available_at))&&typeof e.included==='boolean'&&typeof e.reason==='string')||
        !Number.isFinite(r.score)||r.score<0||r.score>1)throw Error('服务响应与当前对照实验不匹配');
      return {r,body};
    })().catch(e=>{cache.delete(key);throw e;});
    cache.set(key,p);
  }
  return cache.get(key);
}
function display(run,reference){
  const {r,body}=run;
  const metric=(label,value)=>'<div class="metric"><span>'+esc(label)+'</span><b>'+esc(value)+'</b></div>';
  const events=r.events.map(e=>'<li class="event"><div class="eventheader"><strong>'+esc(e.id)+'</strong>'+
    '<span class="badge'+(e.included?' hit':'')+'">'+(e.included?'算入特征':'排除')+'</span>'+
    '<span class="times">发生 '+esc(hr(e.time))+' · 服务可见 '+esc(hr(e.available_at))+'</span></div><p>'+esc(e.reason)+'</p></li>').join('');
  const label=r.label===1?'后来点了':'后来没点';
  $('#out').innerHTML='<h2>'+esc(modes[r.mode][0])+'</h2><div class="metrics">'+metric('送进模型的特征','x = '+r.value)+metric('模型给出的分数',percent(r.score))+metric('相对正确口径',pp(r.score-reference.r.score))+'</div>'+
    '<p class="takeaway">'+esc(takeaways[r.mode])+'</p><h3>逐条看：哪些点击被算进去了？</h3><ul class="evidence">'+events+'</ul>'+
    '<p class="hint">事后标签始终是 y = '+r.label+'（'+label+'）。按钮只改取数方式，不改这笔曝光的真实结果。</p>'+
    '<details><summary>核对请求、分数与模型 ID</summary><p>下列结果来自教学接口；同一个算法在本页会复用已返回的结果。日常打分接口不接受错误算法。</p>'+
    '<p><code>POST /api/ctr/leakage</code></p>'+json(body)+json({version:r.version,hit_ids:r.hit_ids,score:r.score,correct_score:reference.r.score})+'</details>';
}
async function select(key){
  if(!Object.hasOwn(modes,key))return;
  const ticket=++generation;mode=key;
  document.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===key)));
  $('#rule').textContent=modes[key][1];
  const out=$('#out');out.setAttribute('aria-busy','true');out.innerHTML='<p class="status">正在取得同一模型的打分结果…</p>';
  try{
    // A separate correct result anchors all comparisons, even when a user switches immediately.
    const [r,correct]=await Promise.all([getRun(key),getRun('correct')]);
    if(ticket!==generation)return;
    display(r,correct);
  }catch(err){
    if(ticket!==generation)return;
    out.innerHTML='<p role="alert">没能完成这次计算：'+esc(err?.message||err)+'。未显示旧结果。</p><button type="button" id="retry">重新请求</button>';
  }finally{if(ticket===generation)out.setAttribute('aria-busy','false');}
}
$('#modes').addEventListener('click',e=>{const b=e.target.closest('button[data-mode]');if(b&&b.dataset.mode!==mode)select(b.dataset.mode);});
$('#out').addEventListener('click',e=>{if(e.target.closest('#retry'))select(mode);});
select('correct');
