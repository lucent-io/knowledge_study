// Small reference implementation: deliberately scan all clicks on these few rows.
// The fixture assumes event time is also availability time; it is not a stream processor.
export function makeSamples(fixture) {
  const when = s => { const t = Date.parse(s); if (!Number.isFinite(t)) throw Error("无效时间"); return t; };
  const asOf = when(fixture.asOf), start = when(fixture.trainFrom), cut = when(fixture.testFrom);
  const window = fixture.labelWindowMinutes * 60000, history = fixture.historyDays * 86400000;
  if (!(start < cut && cut <= asOf && window > 0 && history > 0)) throw Error("无效窗口");
  const impressions = new Map(), unique = new Map();
  for (const e of fixture.events) {
    if (!['impression','click'].includes(e.type) || !e.id || !e.exposureId || !e.user || !e.category) throw Error("无效事件");
    const t = when(e.time);
    if (t > asOf) continue;
    const sig = JSON.stringify([e.type,e.exposureId,t,e.user,e.category]);
    if (unique.has(e.id) && unique.get(e.id).sig !== sig) throw Error("事件 ID 冲突");
    if (unique.has(e.id)) continue;
    const record = {...e,t,sig}; unique.set(e.id, record);
    if (e.type === 'impression') {
      const old = impressions.get(e.exposureId);
      if (old && old.sig !== sig) throw Error("曝光 ID 冲突");
      if (!old) impressions.set(e.exposureId, record);
    }
  }
  const sort = (a,b) => a.t-b.t || (a.id<b.id?-1:a.id>b.id?1:0);
  const clicks = [...unique.values()].filter(e => {
    const imp = impressions.get(e.exposureId);
    return e.type === 'click' && imp && imp.user === e.user && imp.category === e.category && e.t >= imp.t;
  }).sort(sort);
  const rows = [];
  for (const e of [...impressions.values()].sort(sort)) {
    const end = e.t+window;
    // Train labels must be knowable before testFrom, not just by the fixture's asOf.
    if (e.t < start || end > asOf || (e.t < cut && end >= cut)) continue;
    const past = clicks.filter(c => c.user === e.user && c.category === e.category && c.t >= e.t-history && c.t < e.t).at(-1);
    const label = clicks.find(c => c.exposureId === e.exposureId && c.t <= end);
    rows.push({id:e.exposureId,time:e.time,user:e.user,category:e.category,x:past?1:0,y:label?1:0,
      split:e.t < cut?'train':'test', priorClickId:past?.id??null, labelClickId:label?.id??null});
  }
  return rows;
}

export function predict(model, x) {
  if ((x!==0 && x!==1) || !Number.isFinite(model.weight) || !Number.isFinite(model.bias)) throw Error("特征必须是 0 或 1，模型参数必须是有限数");
  return 1 / (1+Math.exp(-(model.bias+model.weight*x)));
}

export function train(rows) {
  const data = rows.filter(r => r.split === 'train');
  if (!data.length || data.some(r => ![0,1].includes(r.x) || ![0,1].includes(r.y))) throw Error("缺少有效训练样本");
  const n = data.length, steps = 5000, rate = 0.3;
  const m = {weight:0, bias:0};
  const loss = () => data.reduce((s,r) => {
    const z = m.bias+m.weight*r.x;
    return s+Math.max(z,0)-z*r.y+Math.log1p(Math.exp(-Math.abs(z)));
  },0)/n;
  const lossBefore = loss();
  for (let i=0;i<steps;i++) {
    let db=0, dw=0;
    for (const {x,y} of data) { const delta=predict(m,x)-y; db+=delta; dw+=delta*x; }
    m.bias -= rate*db/n; m.weight -= rate*dw/n;
  }
  return {...m, steps, lossBefore, lossAfter:loss()};
}

export function exportModel(trained) {
  if (!Number.isFinite(trained.weight) || !Number.isFinite(trained.bias)) throw Error("无效训练参数");
  return {version:'ctr-v2', feature:'clicked_category_7d', weight:+trained.weight.toFixed(8), bias:+trained.bias.toFixed(8)};
}
