// Teaching only. Never use leaky modes to train, publish, or serve a real model.
// All three modes read the same ledger, exposure and seven-day lookback.
export function replayLeakage(fixture, exposureId, mode) {
  if (!['correct','future_click','ignore_lag'].includes(mode)) throw Error('未知对照算法');
  if (!Array.isArray(fixture?.events) || !exposureId) throw Error('无效实验输入');
  const toMs = value => {
    if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) throw Error('需要含时区的时间');
    return Date.parse(value);
  };
  const endObservation = toMs(fixture.observed_through);
  const unique = new Map(), exposures = new Map();
  for (const e of fixture.events) {
    if (!['click','impression'].includes(e.type) || ![e.id,e.exposureId,e.user,e.category].every(s=>typeof s==='string' && s.length)) throw Error('无效日志');
    const t=toMs(e.time), a=toMs(e.available_at);
    if (a<t) throw Error('可见时间不能早于发生时间');
    if (a>endObservation) continue; // Even the retrospective view has a cutoff.
    const sig=JSON.stringify([e.type,e.exposureId,e.user,e.category,t,a]);
    if (unique.has(e.id)) {
      if (unique.get(e.id).sig!==sig) throw Error('同一事件编号的内容冲突');
      continue;
    }
    const row={...e,t,a,sig}; unique.set(e.id,row);
    if (e.type==='impression') {
      const old=exposures.get(e.exposureId);
      if (old && old.sig!==sig) throw Error('同一曝光编号的内容冲突');
      exposures.set(e.exposureId,row);
    }
  }
  const target=exposures.get(exposureId);
  if (!target) return null;
  const T=target.t, start=T-7*86400000, endLabel=T+30*60000;
  if (endObservation<endLabel) throw Error('该曝光尚未完整观察标签窗口');
  let label=0;
  const events=[...unique.values()].filter(e=>e.type==='click')
    .sort((a,b)=>a.t-b.t || (a.id<b.id?-1:a.id>b.id?1:0)).map(c=>{
    const source=exposures.get(c.exposureId);
    const valid=source && c.t>=source.t && source.user===c.user && source.category===c.category;
    const same=valid && c.user===target.user && c.category===target.category;
    const prior=same && c.t>=start && c.t<T;
    // A joined click is actually usable only when both it and its originating exposure are known.
    const visibleAtT=valid && Math.max(source.a,c.a)<=T;
    const regular=prior && visibleAtT;
    const outcome=same && c.exposureId===target.exposureId && c.t>=T && c.t<=endLabel;
    if(outcome)label=1;
    let included=false, reason;
    if(!valid)reason='点击没有匹配的有效曝光';
    else if(!same)reason='不是同一用户和品类';
    else if(regular){included=true;reason='发生在七天内，且当时已经可见';}
    else if(mode==='future_click' && outcome){included=true;reason='错误：把本次曝光后才知道的答案并入特征';}
    else if(mode==='ignore_lag' && prior){included=true;reason='错误：只看发生时间，忽略服务何时可读';}
    else if(prior)reason='虽然已经发生，但曝光时服务还读不到';
    else if(c.t>=T)reason='不是曝光之前的点击，不能当作历史';
    else reason='已经超出七天回看窗口';
    return {id:c.id,exposure_id:c.exposureId,time:c.time,available_at:c.available_at,included,reason};
  });
  const hit_ids=events.filter(e=>e.included).map(e=>e.id);
  return {exposure_id:target.exposureId,user:target.user,category:target.category,as_of:target.time,
    mode,value:hit_ids.length?1:0,hit_ids,events,label};
}
