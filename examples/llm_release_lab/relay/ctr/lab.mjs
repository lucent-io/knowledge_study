import { makeSamples, train, exportModel, predict } from './core.mjs';

const $ = s => document.querySelector(s);
const names = ['看日志','做样本','学打分','导出','发请求'];
const titles = ['找到这笔曝光','把曝光时已经知道的事提取出来','让程序从过去的点击中学打分','导出可以交给另一个进程的文件','让服务独立重算，再核对两边'];
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = n => Number(n).toFixed(4);
const utc = t => String(t).replace('T',' ').replace(/(?:\.000)?Z$/,' UTC');
const json = o => '<pre><code>'+esc(JSON.stringify(o,null,2))+'</code></pre>';
const button = (action,label,style='',disabled=false) => '<button type="button" data-do="'+action+'" class="'+style+'"'+(disabled?' disabled':'')+'>'+esc(label)+'</button>';
const card = (k,v) => '<div><span>'+esc(k)+'</span><b>'+esc(v)+'</b></div>';
const box = t => '<div class="soft">'+t+'</div>';
const details = (summary,body) => '<details><summary>'+esc(summary)+'</summary>'+body+'</details>';
const blank = () => ({step:0,fixture:null,rows:null,trained:null,model:null,artifact:null,deploy:null,exposure:'I05',reply:null,busy:'',error:''});
let s=blank(),downloadUrl=null;
const status = msg=>{$('#live').textContent=msg;};
const eventById=id=>s.fixture.events.find(e=>e.id===id);
const trace = () => s.fixture.events.find(e=>e.type==='impression'&&e.exposureId===s.exposure);
const selectedRow = () => s.rows.find(r=>r.id===s.exposure);
const examples = {I05:'跑鞋 · 已有历史点击',I01:'跑鞋 · 第一次展示',I12:'书 · 换了品类'};
const choose = () => '<fieldset class="exposure"><legend>跟踪哪一笔曝光？</legend><div class="exposures">'+Object.entries(examples).map(([id,desc])=>'<label><input type="radio" name="exposure" value="'+id+'"'+(s.exposure===id?' checked':'')+(s.busy?' disabled':'')+'><span><b>'+id+'</b> '+esc(desc)+'</span></label>').join('')+'</div></fieldset>';
const hitText = f => f.hit_ids.length?f.hit_ids.map(id=>{const e=eventById(id);return id+(e?' · '+utc(e.time):'');}).join('；'):'没有命中点击';
const labelText = r => r.labelClickId?'曝光后点击 '+r.labelClickId+'（'+utc(eventById(r.labelClickId).time)+'），所以 y = '+r.y:'等满 30 分钟也没有关联点击，所以 y = '+r.y;
const lessonNote = r => ({I05:'昨天的 c01 重报过一次，按事件编号去重后只算一次。今天的 c05 发生在展示之后，只能用来做标签。',I01:'09:00 展示时还没有同类点击；09:05 才发生 c01。后来点了（y = 1），不代表当时就点过（x = 0）。',I12:'这个用户之前点过跑鞋，但此刻展示的是书。不能把跑鞋的点击算进书的历史。'})[r.id];
function table(head,rows){return '<div class="scroll"><table><thead><tr>'+head.map(v=>'<th scope="col">'+esc(v)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';}
function source(){
  if(!s.fixture)return '<p class="lead">用户看到一双跑鞋，叫“一次曝光”。看到不代表点击。先读取日志，找出哪次展示真的带来了点击。</p>'+button('load',s.busy?'读取中…':'读取曝光日志','main',!!s.busy);
  const im=trace(),cl=s.fixture.events.find(e=>e.type==='click'&&e.exposureId===im.exposureId);
  return choose()+'<p class="lead">盯住用户 '+esc(im.user)+' 的这次「'+esc(im.category)+'」展示。'+(cl?'展示和点击时间不同，但都带同一个曝光编号。':'日志里只有这次展示，没有与它关联的点击。')+'</p>'+
    table(['发生了什么','曝光编号','时间'],[['展示'+im.category,im.exposureId,utc(im.time)],...(cl?[['用户点击',cl.exposureId,utc(cl.time)]]:[])])+
    box('在展示的那一刻，我们还不知道用户稍后会点击。下一步把这条时间线拆成“当时能知道的线索”和“后来才知道的答案”。')+
    details('展开全部原始日志（含重试记录和待观察曝光）',table(['类型','事件编号','曝光编号','用户','品类','发生时间'],s.fixture.events.map(e=>[e.type==='click'?'点击':'曝光',e.id,e.exposureId,e.user,e.category,utc(e.time)])));
}
function samples(){
  let text=choose()+'<p class="lead">针对 '+esc(s.exposure)+'，先站在展示发生的那一刻：往前翻 7 天，找同一个人对同一品类的点击。只要找到一条，输入就是 1；找不到就是 0。曝光后的行为一律不参加这个计算。</p>';
  if(!s.rows)return text+button('samples','生成训练样本','main');
  const r=selectedRow();
  return text+featureCard('离线：从历史日志还原展示当时',r.feature)+
    box('一行样本：<strong>'+esc(r.id)+' ｜ 特征 x = '+r.x+' ｜ 标签 y = '+r.y+'</strong>。'+esc(labelText(r))+'。<br>'+esc(lessonNote(r)))+
    '<p>同一点击重试不会算两次；窗口观察完仍没点击才记 0。I13 还没等满 30 分钟，先不进样本。按曝光时间分组：较早的 '+s.rows.filter(r=>r.split==='train').length+' 条用于训练，较晚的 '+s.rows.filter(r=>r.split==='test').length+' 条留到下一步考试。</p>'+
    details('核对每一行样本',table(['曝光','以前点过 x','本次点击 y','用途'],s.rows.map(r=>[r.id,r.x,r.y,r.split==='train'?'训练':'留出考试'])));
}
function fit(){
  const tr=s.rows.filter(r=>r.split==='train'),test=s.rows.filter(r=>r.split==='test');
  const groups=[0,1].map(x=>tr.filter(r=>r.x===x));
  let out='<p class="lead">先看训练组：以前没点过同类的 '+groups[0].length+' 次展示里有 '+groups[0].filter(r=>r.y).length+' 次点击；以前点过的 '+groups[1].length+' 次里有 '+groups[1].filter(r=>r.y).length+' 次点击。你猜哪一组该打更高的分？</p>';
  if(!s.trained)return out+button('train','训练点击率模型','main');
  const p=x=>predict(s.model??exportModel(s.trained),x), ll=(rows,f)=>-rows.reduce((a,r)=>{const v=f(r.x);return a+Math.log(r.y?v:1-v);},0)/rows.length;
  return out+'<div class="stats">'+card('没点过同类 · x = 0',fmt(p(0)))+card('点过同类 · x = 1',fmt(p(1)))+'</div>'+
    '<p>这个逻辑回归模型从两组都给 0.5 开始。每轮把预测和历史答案比较，更新权重和偏置。训练后，0.75 表示模型估计“更可能点”，不是说这个用户一定会点。</p>'+
    box('拿未参与训练的 '+test.length+' 条曝光考试，用同一把尺子比较：<strong>固定猜 0.5：'+fmt(ll(test,()=>0.5))+'；新模型：'+fmt(ll(test,p))+'</strong>。这是平均对数损失，越低越好；对错答案越自信，扣分越重。仅用于说明如何验收，小样本不能证明线上点击率会提升。')+
    details('看这次实际学到的数和考试明细', '<p>权重 '+fmt(s.trained.weight)+'，偏置 '+fmt(s.trained.bias)+'。把输入从 0 改为 1，正权重使打分升高。</p>'+table(['留出曝光','输入 x','实际 y','新模型打分'],test.map(r=>[r.id,r.x,r.y,fmt(p(r.x))])));
}
function artifact(){
  let text='<p class="lead">训练时的程序即使退出，接请求的服务也要能继续算。把“用哪种特征、用哪两个参数”写进文件；历史日志不随模型上线。</p>';
  if(!s.artifact)return text+button('export','导出模型文件','main');
  return text+json(s.model)+'<a class="download" href="'+esc(downloadUrl)+'" download="ctr-v2.json">下载 ctr-v2.json</a>'+
    box('下一步将这份 JSON 提交给服务，拿到模型 ID。打分时只发模型 ID 和曝光编号，不发特征值、标签或权重。');
}
function featureCard(title,f){
  const field=(k,v)=>'<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>';
  if(!f)return '<section class="trace-card"><h3>'+esc(title)+'</h3><p class="muted">等待服务响应；还不能判定两边是否一致。</p></section>';
  return '<section class="trace-card"><h3>'+esc(title)+'</h3><p class="x">特征 x = <strong>'+esc(f.value)+'</strong></p><dl>'+
    field('只看谁、什么品类',f.user+' · '+f.category)+field('从这里开始（含）',utc(f.window_start))+field('到这次展示为止（不含）',utc(f.as_of))+
    field('命中的历史点击',hitText(f))+field('规则版本',f.spec_id)+'</dl></section>';
}
function differences(row, reply){
  const a=row.feature,b=reply.feature;
  const fields=[['曝光编号',row.id,reply.exposure_id],['规则版本',a.spec_id,b.spec_id],['用户',a.user,b.user],['品类',a.category,b.category],['窗口起点',a.window_start,b.window_start],['展示截止时刻',a.as_of,b.as_of],['命中事件序列',a.hit_ids,b.hit_ids],['特征值',a.value,b.value],['模型实际收到的输入',row.x,reply.clicked_category_7d]];
  return fields.filter(([,x,y])=>JSON.stringify(x)!==JSON.stringify(y)).map(([name])=>name);
}
function serve(){
  let text='<p class="lead">离线样本已经算过一次。现在让打分服务只凭曝光编号，按展示当时可见的日志再算一次，再把结果送进模型。</p>';
  if(!s.deploy)return text+button('deploy',s.busy?'部署中…':'部署此模型','main',!!s.busy)+details('查看将要提交的 POST /api/ctr/deploy',json({model:s.model}));
  const r=selectedRow(),reply=s.reply,body={model_id:s.deploy.model_id,exposure_id:r.id},diff=reply?differences(r,reply):null;
  return text+choose()+'<p><b>'+esc(r.id)+'</b> · '+esc(r.user)+' · '+esc(r.category)+' · '+esc(utc(r.time))+'</p>'+
    button('score',s.busy?'等待服务响应…':'发送打分请求','main',!!s.busy)+
    details('实际请求：只有模型 ID 和曝光编号', '<p><code>POST /api/ctr/score</code></p>'+json(body))+
    '<p class="muted">想看看取错时间会怎样？<a href="./leakage.html">打开 I01 的特征穿越对照</a>，分别试试偷看未来和忽略迟到日志。</p>'+
    (reply?'<div class="soft'+(diff.length?' warn':'')+'" role="status"><strong>'+(diff.length?'特征不一致':'这笔曝光的特征一致')+'</strong>。'+
      (diff.length?'未通过：'+esc(diff.join('、'))+'。不能只看最终分数。':'两边使用了相同的规则、用户品类、时间窗口和历史点击；模型实际收到的也是 '+esc(r.x)+'。')+
      ' 服务返回的点击概率：<b>'+fmt(reply.score)+'</b>。</div>':'')+
    '<div class="trace-grid">'+featureCard('离线做样本 · 浏览器批量计算',r.feature)+featureCard('线上打分 · 服务端按曝光重算',reply?.feature)+'</div>'+
    '<p><b>只在离线对答案：</b>'+esc(labelText(r))+'。不把 y 发给服务。</p>'+
    (reply?details('查看服务端原始响应',json(reply)):'')+
    (reply&&r.id==='I01'&&!diff.length?box('假如错误地把 09:05 的 c01 填到 09:00 的输入，x 就会从 0 变成 1。虽然它确实是本次点击，但当时还不知道。上面的真实响应没有使用它。'):'')+
    details('这个实验验证了什么？','<p>离线可以读整段日志，但算特征只取曝光以前；曝光后的 30 分钟另用来算标签。打分服务从曝光编号找到展示时刻，先把历史裁到当时可见的范围，再调用同一版本的抽取规则，不读离线样本表。</p><p>核对时比较服务实际返回的命中事件编号；卡片上每个编号旁的时间由页面从合成源日志补注，并不是服务又返回了一份时间。</p><p>这里用合成历史回放，假设事件发生即被观测，不是生产流量。若日志存在迟到，还要按实际可见时间截断。一次核对通过不代表所有样本都一致。</p>');
}
const panels=[source,samples,fit,artifact,serve],canAdvance=()=>[s.fixture,s.rows,s.trained,s.artifact,false][s.step];
function render({heading=false,focusId=''}={}){
  $('#progress').innerHTML=names.map((n,i)=>'<li class="'+(s.step===i?'active':s.step>i?'done':'')+'"'+(s.step===i?' aria-current="step"':'')+'>'+String(i+1).padStart(2,'0')+' '+n+'</li>').join('');
  $('#work').innerHTML='<p class="marker">第 '+(s.step+1)+' / 5 步</p><h2 tabindex="-1">'+titles[s.step]+'</h2>'+panels[s.step]()+
    (s.error?'<p class="soft warn" role="alert">'+esc(s.error)+'</p>':'')+
    '<nav class="footer-controls" aria-label="实验步骤">'+button('back','上一步','',s.step===0||!!s.busy)+'<div class="tools">'+
    (s.step>0?button('reset','重新开始','',!!s.busy):'')+(s.step<4?button('next','下一步：'+names[s.step+1],'',!canAdvance()||!!s.busy):'')+'</div></nav>';
  if(heading){const node=$('#work h2');node.focus({preventScroll:true});$('#progress').scrollIntoView({block:'nearest'});}
  else if(focusId)$('#work '+focusId)?.focus({preventScroll:true});
}
async function post(path,payload){
  const resp=await fetch('/api/ctr/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),cache:'no-store',signal:AbortSignal.timeout(20000)});
  let data;try{data=await resp.json();}catch{throw new Error('服务没有返回 JSON（HTTP '+resp.status+'）。请通过实验台站点或仓库提供的本机服务访问。');}
  if(!resp.ok)throw new Error('HTTP '+resp.status+'：'+(typeof data.message==='string'?data.message:typeof data.error==='string'?data.error:'服务未能处理该请求'));return data;
}
$('#work').addEventListener('change',event=>{if(event.target.name==='exposure'&&!s.busy&&Object.hasOwn(examples,event.target.value)){s.exposure=event.target.value;s.reply=null;s.error='';render({focusId:'input[value="'+s.exposure+'"]'});status('已改为曝光 '+s.exposure+'；之前的核对结果已清除。');}});
$('#work').addEventListener('click',async event=>{
  const b=event.target.closest('[data-do]');if(!b||b.disabled||s.busy)return;
  const action=b.dataset.do;s.error='';let focusId='[data-do="next"]';
  try{
    switch(action){
    case 'next':if(canAdvance()){s.step++;render({heading:true});}return;
    case 'back':if(s.step){s.step--;render({heading:true});}return;
    case 'reset':if(downloadUrl)URL.revokeObjectURL(downloadUrl);downloadUrl=null;s=blank();render({heading:true});status('已重新开始。');return;
    case 'load':{s.busy='load';render();const r=await fetch('./events.json',{cache:'no-cache',signal:AbortSignal.timeout(15000)});if(!r.ok)throw new Error('读取日志失败：HTTP '+r.status);s.fixture=await r.json();status('已读取原始日志。');break;}
    case 'samples':s.rows=makeSamples(s.fixture);status('已生成样本。');break;
    case 'train':s.trained=train(s.rows);status('已完成训练及留出考试。');break;
    case 'export':s.model=exportModel(s.trained);s.artifact=JSON.stringify(s.model,null,2);downloadUrl=URL.createObjectURL(new Blob([s.artifact],{type:'application/json'}));status('模型文件已生成。');break;
    case 'deploy':{s.busy='deploy';render();const result=await post('deploy',{model:JSON.parse(s.artifact)});if(!result.model_id||result.version!==s.model.version)throw new Error('返回的模型标识或版本不正确。');s.deploy=result;focusId='[data-do="score"]';status('模型已部署，可发送请求。');break;}
    case 'score':{s.busy='score';s.reply=null;render();const result=await post('score',{model_id:s.deploy.model_id,exposure_id:s.exposure}),f=result.feature;if(result.model_id!==s.deploy.model_id||result.version!==s.deploy.version||result.exposure_id!==s.exposure||!f||!Array.isArray(f.hit_ids)||!f.hit_ids.every(i=>typeof i==='string')||!['user','category','as_of','window_start','spec_id'].every(k=>typeof f[k]==='string')||![0,1].includes(f.value)||![0,1].includes(result.clicked_category_7d)||!Number.isFinite(result.score)||result.score<0||result.score>1)throw new Error('响应的模型、曝光或抽取证据与当前请求不匹配；不能判为一致。');s.reply=result;focusId='[data-do="score"]';status('收到打分：'+fmt(result.score)+'；'+(differences(selectedRow(),result).length?'特征不一致。':'特征核对通过。'));break;}
    default:return;
    }
  }catch(err){s.error='没能完成这一步：'+(err?.message||String(err))+'。可以重试，已完成的上一步会保留。';focusId='[data-do="'+action+'"]';}
  finally{s.busy='';}
  render({focusId});
});
render();
