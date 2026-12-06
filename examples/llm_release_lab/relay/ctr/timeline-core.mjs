// Deterministic teaching trace; no Kafka client, feature store, clock or other I/O.
const tlSpec = 'ctr.same_category_click_7d.v1';
const tlWeek = 7 * 86400 * 1000;

function tlTime(s) {
  const n = Date.parse(s);
  if (typeof s !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(s) || !Number.isFinite(n))
    throw Error('时间必须带时区');
  return n;
}
function tlHistory(f) {
  if (f.feature_version !== tlSpec) throw Error('未实现的历史特征版本');
  if (!f.target?.exposure_id || !f.target.user || !f.target.category || !Array.isArray(f.clicks))
    throw Error('缺少曝光或点击流水');
  tlTime(f.target.decision_at);
  const ids = new Map(), fields = ['id','exposure_id','user','category','event_at','kafka_at','processed_at','visible_at'];
  for (const c of f.clicks) {
    if (!fields.every(k => typeof c[k] === 'string' && c[k].length)) throw Error('无效点击流水');
    const times = fields.slice(4).map(k => tlTime(c[k]));
    if (times.some((n,i) => i && n < times[i-1])) throw Error('点击发生、Kafka、处理、可读的顺序不合法');
    if (ids.has(c.id) && fields.some(k => ids.get(c.id)[k] !== c[k])) throw Error('同一事件 ID 的流水冲突');
    ids.set(c.id,c);
  }
  return [...ids.values()].sort((a,b) => tlTime(a.event_at)-tlTime(b.event_at) || (a.id < b.id ? -1 : 1));
}
function tlWindowReason(c,t,T) {
  if (c.user !== t.user || c.category !== t.category) return '不是同一用户和品类';
  if (tlTime(c.event_at) < T-tlWeek) return '早于七天窗口';
  if (tlTime(c.event_at) >= T) return '点击并非发生在打分之前';
  return null;
}
function tlScore(model,x) {
  if (!Number.isFinite(model?.weight) || !Number.isFinite(model?.bias)) throw Error('模型参数必须是有限数');
  return 1/(1+Math.exp(-(model.bias + model.weight*x)));
}
function tlFrozen(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    for (const v of Object.values(obj)) tlFrozen(v);
    Object.freeze(obj);
  }
  return obj;
}

// Online and batch do not read each other's results. They share only the versioned
// feature definition. The live store is advanced by visibility transitions.
function tlReadServing(visibleRows,target,at) {
  const T = tlTime(at);
  const hit_ids = visibleRows.filter(c => !tlWindowReason(c,target,T)).map(c => c.id);
  return {x:Number(hit_ids.length>0),hit_ids};
}
function tlVisibleBeforeDecision(rows,target) {
  const T = tlTime(target.decision_at), hit_ids = [], excluded = [];
  for (const c of rows) {
    const reason = tlWindowReason(c,target,T) || (tlTime(c.visible_at)>T ? '决策时线上尚不可读' : null);
    if (reason) excluded.push({id:c.id,reason}); else hit_ids.push(c.id);
  }
  return {x:Number(hit_ids.length>0),hit_ids,excluded};
}
function tlLabel(f,rows,at) {
  const T = tlTime(f.target.decision_at), A = tlTime(at);
  if (f.label_window_minutes !== 30) throw Error('本例要求 30 分钟归因窗口');
  const end=T+f.label_window_minutes*60000;
  if (tlTime(f.label_complete_at)<end) throw Error('标签窗口尚未结束，不能声明完整');
  if (A < tlTime(f.label_complete_at)) return null;
  const hits = rows.filter(c => c.exposure_id===f.target.exposure_id && c.user===f.target.user && c.category===f.target.category
    && tlTime(c.event_at)>=T && tlTime(c.event_at)<=end && tlTime(c.kafka_at)<=A).map(c=>c.id);
  return {y:Number(hits.length>0),label_hit_ids:hits};
}
function tlCompareNight(f,rows,model,modelId,record,at,latest) {
  const label = tlLabel(f,rows,at);
  if (!label) return null;
  if (!record || record.exposure_id!==f.target.exposure_id || tlTime(record.decision_at)!==tlTime(f.target.decision_at))
    throw Error('打分日志没有匹配到目标曝光');
  const target = f.target, base = {exposure_id:target.exposure_id,model_id:modelId,feature_version:f.feature_version};
  const replay = tlVisibleBeforeDecision(rows,target);
  const from_log = {...base,...label,source:'scoring_log',as_of:record.decision_at,x:record.x,score:record.score,
    model_id:record.model_id,feature_version:record.feature_version,hit_ids:[...record.hit_ids],
    evidence:'按曝光 ID 取打分时实录的向量与分数，不回查当前特征。'};
  const from_replay = {...base,...label,...replay,source:'visibility_history',as_of:target.decision_at,
    score:tlScore(model,replay.x),evidence:'用版本化可见历史，在原决策时刻独立回放，再用当时的模型算分。'};
  const latest_wrong = {...base,...label,...latest,source:'latest_online',as_of:at,
    score:tlScore(model,latest.x),evidence:'反例：标签仍按原曝光归因，但用夜间当前特征冒充早晨输入。'};
  const matches = from_log.x===from_replay.x && from_log.y===from_replay.y &&
    from_log.model_id===from_replay.model_id && from_log.feature_version===from_replay.feature_version &&
    Math.abs(from_log.score-from_replay.score)<1e-12 &&
    from_log.hit_ids.length===replay.hit_ids.length && from_log.hit_ids.every((id,i)=>id===replay.hit_ids[i]);
  return {from_log,from_replay,latest_wrong,matches};
}
// Exposed for counterfactual checks: replace the recorded vector OR change history, independently.
export function buildTimelineSamples(f,model,modelId,record,at=f.build_at) {
  const rows = tlHistory(f), A=tlTime(at);
  const latest = tlReadServing(rows.filter(c=>tlTime(c.visible_at)<=A),f.target,at);
  return tlFrozen(tlCompareNight(f,rows,model,modelId,record,at,latest));
}
export function runTimeline(f,model,modelId) {
  if (typeof modelId!=='string' || !modelId.trim()) throw Error('需要固定的模型版本');
  const rows=tlHistory(f), target=f.target;
  const late=rows.find(c=>c.id===f.late_click_id), outcome=rows.find(c=>c.id===f.outcome_click_id);
  if (!late || !outcome || tlTime(f.build_at)<tlTime(f.label_complete_at)) throw Error('缺少演示节点或夜间时间有误');
  const steps = [
    ['occurred',late.event_at,'点击发生','用户点击了较早的一次曝光。发生时间是用户行为的时间，不等于服务可见时间。'],
    ['decision',target.decision_at,'曝光打分','打分服务读取当时可见的特征，用固定模型打分，并记录实际输入。'],
    ['kafka',late.kafka_at,'进入 Kafka','消息已追加到 Kafka。此时要看线上是否可读，还得看后面的处理与读取路径。'],
    ['processed',late.processed_at,'流任务处理并写入','流任务已处理这个事件，发出了特征更新；不以写入时间代替服务可读时间。'],
    ['visible',late.visible_at,'线上首次可读','从这个时刻起，该次更新对本例的打分读取路径可见，不回写早先的决策日志。'],
    ['outcome',outcome.event_at,'本次曝光被点击','这是归属于目标曝光的结果，和较早曝光上的迟到点击不是同一个事件。'],
    ['mature',f.label_complete_at,'标签窗口成熟','本例已结束 30 分钟归因窗口，并收到标签侧的完整性信号。'],
    ['evening',f.build_at,'晚上拼样本','分别用打分日志和历史可见记录还原同一笔曝光，并附上成熟标签。']
  ].sort((a,b)=>tlTime(a[1])-tlTime(b[1]));
  const order = [...rows].sort((a,b)=>tlTime(a.visible_at)-tlTime(b.visible_at));
  const visibleIDs = new Set(); let next=0, decision=null;
  const frames=steps.map(([id,at,title,note])=>{
    const now=tlTime(at);
    while (next<order.length && tlTime(order[next].visible_at)<=now) visibleIDs.add(order[next++].id);
    const live=tlReadServing(rows.filter(c=>visibleIDs.has(c.id)),target,at);
    if (id==='decision') decision=tlFrozen({exposure_id:target.exposure_id,decision_at:at,user:target.user,category:target.category,
      model_id:modelId,feature_version:f.feature_version,x:live.x,hit_ids:[...live.hit_ids],score:tlScore(model,live.x)});
    const state={kafka:tlTime(late.kafka_at)<=now,processed:tlTime(late.processed_at)<=now,visible:visibleIDs.has(late.id),
      live_x:live.x,live_hit_ids:live.hit_ids,outcome_seen:tlTime(outcome.kafka_at)<=now,label_y:tlLabel(f,rows,at)?.y??null};
    return {id,at,title,note,state,decision,evening:id==='evening'?tlCompareNight(f,rows,model,modelId,decision,at,live):null};
  });
  return tlFrozen({exposure_id:target.exposure_id,model_id:modelId,feature_version:f.feature_version,frames});
}
