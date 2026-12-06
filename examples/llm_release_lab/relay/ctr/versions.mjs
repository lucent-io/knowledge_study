import {makeSamples,train,exportModel} from './core.mjs';
import {createVersionLab,versionTimes} from './versions-core.mjs';

const $=id=>document.getElementById(id);
const put=(id,value)=>{$(id).textContent=value;};
const clock=at=>at.slice(11,19);
const value=row=>row ? row.version+' · x = '+row.x : '没有历史记录';
let lab, selected=null;

async function json(url,signal,body) {
  const init={signal,cache:'no-store'};
  if (body!==undefined) Object.assign(init,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const response=await fetch(url,init);
  if (!response.ok) throw Error('HTTP '+response.status);
  return response.json();
}

async function load() {
  $('error').hidden=true;
  $('loading').hidden=false;
  try {
    const signal=AbortSignal.timeout(30000);
    const fixture=await json('./events.json',signal);
    const model=exportModel(train(makeSamples(fixture)));
    const dep=await json('/api/ctr/deploy',signal,{model});
    if (!/^[a-f0-9]{64}$/.test(dep.model_id) || dep.version!==model.version) throw Error('模型版本不匹配');
    const timeline=await json('/api/ctr/timeline',signal,{model_id:dep.model_id,exposure_id:'I01'});
    if (timeline.teaching_only!==true || timeline.exposure_id!=='I01' || timeline.model_id!==dep.model_id) throw Error('打分日志不匹配');
    const reset=()=>{lab=createVersionLab(timeline);selected=null;render();};
    $('reset').onclick=()=>{reset();$('publish').focus();};
    reset();
    $('lab').hidden=false;
  } catch (error) {
    put('error-text','没能加载 I01 的原打分日志（'+error.message+'）。请重试。');
    $('error').hidden=false;
    $('retry').focus();
  } finally { $('loading').hidden=true; }
}

function makeRow(values,current=false) {
  const tr=document.createElement('tr');
  if (current) tr.className='updated';
  for (const label of values) {
    const td=document.createElement('td');td.textContent=label;tr.append(td);
  }
  return tr;
}
function render() {
  const s=lab.snapshot(), updated=s.latest.version==='v18', stale=lab.compare('R02'), fresh=lab.compare('R03');
  put('clock',clock(s.now));$('clock').dateTime=s.now;
  put('redis-key',s.key);put('redis-value',value(s.latest));
  put('write-ack','主节点写入确认：'+clock(s.latest.write_ack_at));
  $('redis-value').classList.toggle('updated',updated);
  $('history').replaceChildren(...s.history.map(row=>makeRow([clock(row.effective_at),row.version,row.x],row.version==='v18')));
  $('publish').disabled=updated;
  $('query-old').disabled=$('query-new').disabled=$('read-cache').disabled=!updated;
  if (stale) $('read-cache').disabled=true;
  $('refresh').disabled=!stale||!!fresh;
  put('cache-entry','这个进程当前缓存：'+value(s.cache.row)+'，'+clock(s.cache.expires_at)+' 到期。');
  put('write-note',updated?'同一个 key 只剩 v18；右边仍保留 v17、v18，可分别按时点查。':'Redis 和历史表都从 v17 开始。');
  $('query-hint').hidden=!!selected;
  if (!selected) put('query-hint',updated?'现在模拟 21:00 的离线查询：选一个早晨的时点。':'先写入 v18，再看历史表能不能找回 v17。');
  $('query-result').hidden=!selected;
  if (selected) {
    const {row,log,matches}=lab.query(selected);
    put('query-value',value(row));
    put('query-at','以 '+selected+' 为准；返回 '+clock(row.effective_at)+' 生效的版本。');
    const original=s.logs[0];
    put('i01-value','x = '+original.x);
    put('i01-note','按 I01 取原实验记录。原日志记录了 x，未记录本页的 v17/v18 值版本。');
    put('query-check',!log?'查询时点不是 I01 的打分时刻，不拿这行和 I01 比。':
      matches?'对上了：09:00 的历史值与原打分日志里的 x 相同。':'没对上：历史值和实际模型输入不同，应检查读路径或日志。');
  }
  $('cache-result').hidden=!stale;
  if (stale) {
    $('cache-rows').replaceChildren(...[stale,fresh].filter(Boolean).map(({log,expected,matches})=>makeRow([
      log.request_id+' '+clock(log.at),value(expected),value(log)+' · '+log.source
    ],!matches)));
    put('cache-status',fresh?'R03 缓存已过期，回源 Redis 取到 v18；R02 的旧日志仍是 v17。':
      'R02 时点历史已是 v18，但实际模型输入是缓存中的 v17。训练对账时，这两份证据不能互相替代。');
  }
}

$('publish').onclick=()=>{if(lab.publishNext()){render();$('redis-value').focus({preventScroll:true});}};
$('query-old').onclick=()=>{selected=versionTimes.decision;render();};
$('query-new').onclick=()=>{selected=versionTimes.update;render();};
$('read-cache').onclick=()=>{if(lab.readStale()){render();$('refresh').focus();}};
$('refresh').onclick=()=>{if(lab.refresh()){render();$('cache-status').focus();}};
$('retry').onclick=load;
load();
