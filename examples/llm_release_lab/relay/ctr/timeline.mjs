import {makeSamples,train,exportModel} from './core.mjs';

const steps = [
  ['occurred','点击发生'],['decision','曝光打分'],['kafka','到 Kafka'],['processed','消费计算'],
  ['visible','线上可读'],['outcome','曝光后点击'],['mature','标签成熟'],['evening','两路对账']
];
const $ = id => document.getElementById(id);
const put = (id, value) => { $(id).textContent = value; };
const clock = instant => instant.slice(11,19);
const ids = list => list.length ? list.join('、') : '无';
const score = value => (value * 100).toFixed(2) + '%';
const bit = v => v === 0 || v === 1;
const probability = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
let frames = [], current = 0, generation = 0, controller;

async function json(url, body, signal) {
  const options = {cache:'no-store',signal};
  if (body !== undefined) Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const response = await fetch(url,options);
  if (!response.ok) throw Error('请求失败（HTTP ' + response.status + '）');
  return response.json();
}

function checkTimeline(data, dep) {
  if (data.teaching_only !== true || data.model_id !== dep.model_id || data.version !== dep.version ||
      data.exposure_id !== 'I01' || !data.feature_version || !Array.isArray(data.frames) || data.frames.length !== steps.length) return false;
  return data.frames.every((f,i) => {
    const {state:s, decision:d, evening:e} = f;
    if (f.id !== steps[i][0] || typeof f.at !== 'string' || !Number.isFinite(Date.parse(f.at)) ||
        typeof f.title !== 'string' || typeof f.note !== 'string' || !s || !bit(s.live_x) ||
        !['kafka','processed','visible'].every(k=>typeof s[k]==='boolean') || !Array.isArray(s.live_hit_ids)) return false;
    if (i === 0 ? d != null : (!d || d.exposure_id !== 'I01' || d.model_id !== dep.model_id ||
        d.feature_version !== data.feature_version || !bit(d.x) || !probability(d.score))) return false;
    if (i !== steps.length - 1) return e == null;
    return e && typeof e.matches === 'boolean' && [e.from_log,e.from_replay,e.latest_wrong].every(row =>
      row && bit(row.x) && bit(row.y) && probability(row.score) && Array.isArray(row.hit_ids) && Array.isArray(row.label_hit_ids)) &&
      Array.isArray(e.from_replay.excluded);
  });
}

async function load() {
  const token = ++generation;
  controller?.abort();
  controller = new AbortController();
  const request = controller;
  // End the whole three-request sequence on slow/offline hosts, with a usable retry button.
  const timeout = setTimeout(() => request.abort(), 40000);
  frames = [];
  $('lesson').hidden = $('error').hidden = true; $('loading').hidden = false;
  try {
    const fixture = await json('./events.json',undefined,request.signal);
    const model = exportModel(train(makeSamples(fixture)));
    const dep = await json('/api/ctr/deploy',{model},request.signal);
    if (!/^[0-9a-f]{64}$/.test(dep.model_id) || dep.version !== model.version) throw Error('部署返回的模型版本不匹配');
    const data = await json('/api/ctr/timeline',{model_id:dep.model_id,exposure_id:'I01'},request.signal);
    if (token !== generation) return;
    if (!checkTimeline(data,dep)) throw Error('时间线与本次模型或曝光不匹配');
    frames = data.frames;
    buildRail(); setStep(0);
    $('lesson').hidden = false;
  } catch (err) {
    if (token !== generation) return;
    put('error-text','暂时无法读取时间线：' + (err.name==='AbortError' ? '请求超时' : err.message) + '。可重试，不会显示旧分数。');
    $('error').hidden = false;
  } finally {
    clearTimeout(timeout);
    if (token === generation) $('loading').hidden = true;
  }
}

function buildRail() {
  const buttons = steps.map(([id,name],i) => {
    const btn = document.createElement('button'), time = document.createElement('time'), caption = document.createElement('span');
    btn.type = 'button'; btn.dataset.step = id;
    time.dateTime = frames[i].at; time.textContent = clock(frames[i].at);
    caption.textContent = name; btn.append(time,caption);
    btn.addEventListener('click',()=>setStep(i));
    btn.addEventListener('keydown',e=>{
      const target = {ArrowLeft:Math.max(0,i-1),ArrowRight:Math.min(steps.length-1,i+1),Home:0,End:steps.length-1}[e.key];
      if (target === undefined) return;
      e.preventDefault(); setStep(target); $('steps').children[target].focus();
    });
    return btn;
  });
  $('steps').replaceChildren(...buttons);
}

function status(name,text) {
  const item=document.createElement('li'), title=document.createElement('b'), value=document.createElement('span');
  title.textContent=name; value.textContent=text; item.append(title,value); return item;
}

function fieldsInto(target,fields) {
  const nodes=fields.flatMap(([key,val])=>{
    const dt=document.createElement('dt'),dd=document.createElement('dd'); dt.textContent=key; dd.textContent=val; return [dt,dd];
  });
  $(target).replaceChildren(...nodes);
}

function rows(target,row) {
  fieldsInto(target,[['特征 x',row.x],['点击标签 y',row.y],['模型打分',score(row.score)],['特征命中事件',ids(row.hit_ids)],['标签命中事件',ids(row.label_hit_ids)]]);
}

function setStep(i) {
  if (!frames.length || i<0 || i>=frames.length) return;
  current=i;
  const f=frames[i],s=f.state,d=f.decision,e=f.evening;
  for (const [n,btn] of Array.from($('steps').children).entries()) {
    if (n===i) btn.setAttribute('aria-current','step'); else btn.removeAttribute('aria-current');
  }
  put('frame-number','第 ' + (i+1) + ' / ' + steps.length + ' 步 · ' + clock(f.at));
  put('announcement',clock(f.at)+'，'+f.title+'，第 '+(i+1)+' 步。');
  put('stage-title',f.title); put('stage-note',f.note);
  $('statuses').replaceChildren(status('Kafka',s.kafka?'已到队列':'尚未到达'),status('流计算',s.processed?'已计算':'尚未计算'),status('线上特征库',s.visible?'已可读':'尚不可读'));
  put('live-x','x = '+s.live_x);
  put('live-hint','如果此刻对 U01 的跑鞋打分，特征命中的点击：'+ids(s.live_hit_ids)+'。');
  put('frozen-x',d ? 'x = '+d.x : '尚未打分');
  put('frozen-hint',d ? '冻结的预估点击率：'+score(d.score)+'。这是 I01 当时的决策记录，之后不回改。' : 'I01 的曝光尚未发生，因此没有模型输入和打分记录。');
  put('label-state',s.label_y != null ? 'I01 的标签：观察窗口已结束，而且本例已确认归因数据到齐，y = '+s.label_y+'。标签描述后来发生的结果，不是打分输入。' :
    s.outcome_seen ? 'I01 的标签：已观察到该曝光自己的点击 c01，等待 30 分钟窗口结束后定稿。' :
    d ? 'I01 的标签：观察中，还不能因为暂时没看到点击就记为 0。' : 'I01 的标签：曝光尚未发生，观察未开始。');
  $('comparison').hidden = !e;
  if (e) {
    rows('log-data',e.from_log); rows('replay-data',e.from_replay);
    put('result',e.matches?'对账一致：两条独立路径得到了相同样本。':'两路结果不一致，请核对历史与版本。');
    const excluded=e.from_replay.excluded.map(item=>item.id+'：'+item.reason).join('；');
    put('evidence','B 的排除依据：'+excluded+'。');
    const w=e.latest_wrong;
    put('wrong','21:00 的线上特征命中了 '+ids(w.hit_ids)+'。拿它替换 09:00 的输入，会得到 x = '+w.x+'、y = '+w.y+'，重打分为 '+score(w.score)+'。晚上的值没有错，错在用它替换早上的输入。');
    fieldsInto('versions',[['曝光 ID',d.exposure_id],['特征版本',d.feature_version],['模型制品 ID',d.model_id]]);
  }
  $('prev').disabled = i===0; $('next').disabled = i===frames.length-1;
}

function turnPage(delta) {
  setStep(current+delta);
  // Keep focus at the new content, not on a disabled end button after the last step.
  const title=$('stage-title');
  title.focus({preventScroll:true});
  if (title.getBoundingClientRect().top<0) title.scrollIntoView({block:'start'});
}
$('prev').addEventListener('click',()=>turnPage(-1));
$('next').addEventListener('click',()=>turnPage(1));
$('reset').addEventListener('click',()=>{setStep(0); $('steps').firstElementChild?.focus();});
$('retry').addEventListener('click',load);
load();
