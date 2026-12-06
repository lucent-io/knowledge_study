import { makeSamples, train, exportModel, predict } from './core.mjs';

const $ = s => document.querySelector(s);
const names = ['看日志','做样本','学打分','导出','发请求'];
const titles = ['从两条日志认出一次点击','把日志做成一道训练题','让程序从过去的点击中学打分','导出可以交给另一个进程的文件','部署刚才的文件，发一笔新请求'];
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = n => Number(n).toFixed(4);
const utc = t => String(t).replace('T',' ').replace(/(?:\.000)?Z$/,' UTC');
const json = o => '<pre><code>'+esc(JSON.stringify(o,null,2))+'</code></pre>';
const button = (action,label,style='',disabled=false) => '<button type="button" data-do="'+action+'" class="'+style+'"'+(disabled?' disabled':'')+'>'+esc(label)+'</button>';
const card = (k,v) => '<div><span>'+esc(k)+'</span><b>'+esc(v)+'</b></div>';
const box = t => '<div class="soft">'+t+'</div>';
const details = (summary,body) => '<details><summary>'+esc(summary)+'</summary>'+body+'</details>';
const blank = () => ({step:0,fixture:null,rows:null,trained:null,model:null,artifact:null,deploy:null,x:1,reply:null,seen:{},busy:'',error:''});
let s=blank(),downloadUrl=null;
const status = msg=>{$('#live').textContent=msg;};
const eventById=id=>s.fixture.events.find(e=>e.id===id);
const trace = () => s.fixture.events.find(e=>e.type==='impression'&&e.exposureId==='I05');
function table(head,rows){return '<div class="scroll"><table><thead><tr>'+head.map(v=>'<th scope="col">'+esc(v)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';}
function source(){
  if(!s.fixture)return '<p class="lead">用户看到一双跑鞋，叫“一次曝光”。看到不代表点击。先读取日志，找出哪次展示真的带来了点击。</p>'+button('load',s.busy?'读取中…':'读取曝光日志','main',!!s.busy);
  const im=trace(),cl=s.fixture.events.find(e=>e.type==='click'&&e.exposureId===im.exposureId);
  return '<p class="lead">先看用户 '+esc(im.user)+' 的这双跑鞋。两条记录的时间不同，但都有同一个曝光编号，所以能配成一对。</p>'+
    table(['发生了什么','曝光编号','时间'],[['展示跑鞋',im.exposureId,utc(im.time)],['用户点击',cl.exposureId,utc(cl.time)]])+
    box('在展示的那一刻，我们还不知道用户稍后会点击。下一步把这条时间线拆成“当时能知道的线索”和“后来才知道的答案”。')+
    details('展开全部原始日志（含重试记录和待观察曝光）',table(['类型','事件编号','曝光编号','用户','品类','发生时间'],s.fixture.events.map(e=>[e.type==='click'?'点击':'曝光',e.id,e.exposureId,e.user,e.category,utc(e.time)])));
}
function samples(){
  let text='<p class="lead">一条成熟曝光就是一道题。以 I05 为例：向前找同一用户过去 7 天有没有点过跑鞋，向后看这次曝光在 30 分钟内有没有带来点击。</p>';
  if(!s.rows)return text+button('samples','生成训练样本','main');
  const r=s.rows.find(r=>r.id==='I05'),history=eventById(r.priorClickId),label=eventById(r.labelClickId);
  return text+table(['观察时点','来自哪条记录','得到什么'],[['曝光前 · '+utc(history.time),history.id,'以前点过，所以输入 x = '+r.x],['本次曝光 · '+utc(r.time),r.id,'在这一刻封存输入'],['曝光后 · '+utc(label.time),label.id,'这次点击，所以答案 y = '+r.y]])+
    box('一行样本：<strong>I05 ｜ x = '+r.x+' ｜ y = '+r.y+'</strong>。x 是打分时已知的“特征”；y 是训练时用来对答案的“标签”。不能把之后才发生的点击放进 x。')+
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
    box('下一步将这份 JSON 原样提交给服务。服务返回一个按文件内容确定的模型 ID；之后的打分请求只带这个 ID 和用户特征，不带权重。');
}
function serve(){
  let text='<p class="lead">先把刚刚导出的模型交给实验服务，再让它替一次新的跑鞋展示打分。这是实际 HTTP 调用，不是浏览器把训练结果抄回屏幕。</p>';
  if(!s.deploy)return text+button('deploy',s.busy?'部署中…':'部署此模型','main',!!s.busy)+details('查看将要提交的 POST /api/ctr/deploy',json({model:s.model}));
  const id=s.deploy.model_id, body={model_id:id,clicked_category_7d:s.x};
  const hist=[0,1].filter(x=>Object.hasOwn(s.seen,x)).map(x=>[x===1?'以前点过（1）':'以前没点过（0）',fmt(s.seen[x])]);
  return text+'<div class="box">服务已收下版本 <strong>'+esc(s.deploy.version)+'</strong>。模型 ID：<code>'+esc(id)+'</code></div>'+
    '<fieldset'+(s.busy?' disabled':'')+'><legend>新用户特征：过去 7 天点过同类商品吗？</legend>'+[1,0].map(x=>'<label><input type="radio" name="x" value="'+x+'"'+(s.x===x?' checked':'')+'>'+ (x?'点过 · 1':'没点过 · 0')+'</label>').join('')+'</fieldset>'+
    '<p><code>POST /api/ctr/score</code></p>'+json(body)+button('score',s.busy?'等待服务响应…':'发送打分请求','main',!!s.busy)+
    (s.reply?box('服务返回的点击概率：<strong>'+fmt(s.reply.score)+'</strong>（约 '+(s.reply.score*100).toFixed(1)+'%）。换个输入，再发一次作比较。')+details('查看真实 HTTP 响应',json(s.reply)):'')+
    (hist.length?'<h3>本轮已收到的分数</h3>'+table(['相同模型，不同输入','服务返回'],hist):'')+
    '<p class="muted">入参是曝光前已经算好的 0 或 1。这个实验没有线上特征库，也不会自动改变真实商品的排序。</p>';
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
  if(!resp.ok)throw new Error('HTTP '+resp.status+'：'+(typeof data.error==='string'?data.error:'服务未能处理该请求'));return data;
}
$('#work').addEventListener('change',event=>{if(event.target.name==='x'&&!s.busy){s.x=Number(event.target.value);s.reply=null;s.error='';render({focusId:'input[value="'+s.x+'"]'});status('已更换输入，请重新发送打分请求。');}});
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
    case 'score':{s.busy='score';s.reply=null;render();const result=await post('score',{model_id:s.deploy.model_id,clicked_category_7d:s.x});if(result.model_id!==s.deploy.model_id||result.version!==s.deploy.version||result.clicked_category_7d!==s.x||!Number.isFinite(result.score)||result.score<0||result.score>1)throw new Error('响应的模型、特征或分数与请求不匹配。');s.reply=result;s.seen[s.x]=result.score;focusId='[data-do="score"]';status('收到打分：'+fmt(result.score));break;}
    default:return;
    }
  }catch(err){s.error='没能完成这一步：'+(err?.message||String(err))+'。可以重试，已完成的上一步会保留。';focusId='[data-do="'+action+'"]';}
  finally{s.busy='';}
  render({focusId});
});
render();
