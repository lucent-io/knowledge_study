// Point-in-time replay of a small synthetic ledger. Here event time equals
// availability time; production logs with delayed arrival need both timestamps.
export const FEATURE_SPEC_ID = 'ctr.same_category_click_7d.v1';
const ctrLookbackMs = 7 * 86400000;
const ctrWhen = s => { const t = Date.parse(s); if (!Number.isFinite(t)) throw Error("无效时间"); return t; };
const ctrOrder = (a,b) => a.t-b.t || (a.id<b.id?-1:a.id>b.id?1:0);
function checkFeatureSpec(fixture) {
  if (fixture.historyDays !== 7) throw Error("特征规则 v1 固定为七天，变更窗口必须升级版本");
}
// Identity, deduplication, and click/exposure validity are identical for both readers.
function indexVisibleEvents(events) {
  const impressions = new Map(), unique = new Map();
  for (const e of events) {
    if (!['impression','click'].includes(e.type) || !e.id || !e.exposureId || !e.user || !e.category) throw Error("无效事件");
    const t = ctrWhen(e.time);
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
  const clicks = [...unique.values()].filter(e => {
    const imp = impressions.get(e.exposureId);
    return e.type === 'click' && imp && imp.user === e.user && imp.category === e.category && e.t >= imp.t;
  }).sort(ctrOrder);
  return {impressions, clicks};
}

function featureEvidence(exposure, clicks) {
  const t=ctrWhen(exposure.time), start=t-ctrLookbackMs;
  const hit_ids=clicks.filter(c=>c.user===exposure.user && c.category===exposure.category &&
    start<=c.t && c.t<t).map(c=>c.id);
  return {spec_id:FEATURE_SPEC_ID, as_of:exposure.time, window_start:new Date(start).toISOString(),
    hit_ids, value:hit_ids.length?1:0, user:exposure.user, category:exposure.category};
}

// Serving reads the exposure context, then reconstructs only the history visible
// BEFORE that instant. It does not request batch rows, labels, test splits, or
// materialized answers. A real online feature store could implement this reader.
export function extractOnline(fixture, exposureId) {
  checkFeatureSpec(fixture);
  const asOf=ctrWhen(fixture.asOf);
  const target=fixture.events.find(e=>e.type==='impression' && e.exposureId===exposureId && ctrWhen(e.time)<=asOf);
  if (!target) return null;
  const t=ctrWhen(target.time);
  const {clicks}=indexVisibleEvents(fixture.events.filter(e=>ctrWhen(e.time)<t));
  return featureEvidence(target,clicks);
}

// Batch has a longer view to recover mature post-impression labels; that extra
// visibility must NOT extend the feature cutoff.
export function makeSamples(fixture) {
  checkFeatureSpec(fixture);
  const asOf = ctrWhen(fixture.asOf), start = ctrWhen(fixture.trainFrom), cut = ctrWhen(fixture.testFrom);
  const window = fixture.labelWindowMinutes * 60000;
  if (!(start < cut && cut <= asOf && window > 0)) throw Error("无效窗口");
  const {impressions,clicks}=indexVisibleEvents(fixture.events.filter(e=>ctrWhen(e.time)<=asOf));
  const rows = [];
  for (const e of [...impressions.values()].sort(ctrOrder)) {
    const end = e.t+window;
    // Train labels must be knowable before testFrom, not just by the fixture's asOf.
    if (e.t < start || end > asOf || (e.t < cut && end >= cut)) continue;
    const feature = featureEvidence(e,clicks);
    const label = clicks.find(c => c.exposureId === e.exposureId && c.t <= end);
    rows.push({id:e.exposureId,time:e.time,user:e.user,category:e.category,x:feature.value,y:label?1:0,feature,
      split:e.t < cut?'train':'test', priorClickId:feature.hit_ids.at(-1)??null, labelClickId:label?.id??null});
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
