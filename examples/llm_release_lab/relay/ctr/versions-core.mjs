// Browser-local teaching model. A single simulated Redis key is overwritten;
// version history and inference receipts are separate collections.
export const versionTimes=Object.freeze({
  initial:'08:40:00', warm:'08:58:00', decision:'09:00:00', update:'09:03:02',
  stale:'09:03:10', refresh:'09:04:01'
});
const bit=x=>x===0||x===1;

export function createVersionLab(timeline) {
  const first=timeline?.frames?.find(f=>f.id==='decision');
  const change=timeline?.frames?.find(f=>f.id==='visible');
  const receipt=first?.decision;
  if (!first?.at?.endsWith('T'+versionTimes.decision+'Z') ||
      !change?.at?.endsWith('T'+versionTimes.update+'Z') ||
      change.at.slice(0,10)!==first.at.slice(0,10) ||
      !receipt || receipt.exposure_id!=='I01' || receipt.decision_at!==first.at ||
      !Number.isFinite(Date.parse(first.at)) || !bit(receipt.x) || !bit(change.state?.live_x) ||
      !timeline.model_id || !timeline.feature_version ||
      receipt.model_id!==timeline.model_id || receipt.feature_version!==timeline.feature_version)
    throw new Error('找不到与本实验匹配的打分日志和特征更新记录。');
  const day=first.at.slice(0,10), stamp=time=>day+'T'+time+'Z';
  const key='ctr:U01:跑鞋';
  const history=[], redis=new Map(), logs=new Map(), definition=timeline.feature_version;
  let cache=null, now=stamp(versionTimes.decision);
  function publish(version,x,at) {
    const row=Object.freeze({version,x,effective_at:at,write_ack_at:at});
    redis.set(key,row); // Same key. No historical lookup on the Redis side.
    history.push(row); // Independent append-only copy; never replace v17.
  }
  publish('v17',0,stamp(versionTimes.initial));
  const fill=at=>{
    const expires_at=new Date(Date.parse(at)+6*60_000).toISOString();
    cache=Object.freeze({row:redis.get(key),loaded_at:at,expires_at});
  };
  fill(stamp(versionTimes.warm));
  logs.set('I01',Object.freeze({request_id:'I01',at:receipt.decision_at,x:receipt.x,
    version:null,model_id:receipt.model_id,feature_version:receipt.feature_version,source:'原时间线打分日志'}));
  function publishNext() {
    if (redis.get(key).version!=='v17') return false;
    now=change.at;
    publish('v18',change.state.live_x,now);
    return true;
  }
  function asOf(time) {
    if (!/^\d{2}:\d{2}:\d{2}$/.test(time)) throw Error('请使用 HH:mm:ss。');
    const at=stamp(time), cutoff=Date.parse(at);
    if (!Number.isFinite(cutoff) || time.startsWith('24:') || cutoff>Date.parse(now))
      throw Error('请先推进到查询时刻。');
    for (let i=history.length-1;i>=0;i--) {
      if (Date.parse(history[i].effective_at)<=cutoff) return history[i];
    }
    return null;
  }
  function rank(id,at) {
    const time=Date.parse(at);
    if (logs.has(id) || time<Date.parse(now)) return false;
    now=at;
    const hit=cache && time<Date.parse(cache.expires_at);
    if (!hit) fill(at);
    const {row}=cache;
    logs.set(id,Object.freeze({request_id:id,at,x:row.x,version:row.version,
      source:hit?'进程内缓存':'Redis 主节点',feature_version:definition,model_id:receipt.model_id}));
    return true;
  }
  return Object.freeze({
    publishNext,
    readStale:()=>redis.get(key).version==='v18' && rank('R02',stamp(versionTimes.stale)),
    refresh:()=>logs.has('R02') && rank('R03',stamp(versionTimes.refresh)),
    snapshot:()=>({key,now,history:[...history],latest:redis.get(key),cache,logs:[...logs.values()]}),
    query:time=>{
      const row=asOf(time), original=logs.get('I01'), sameTime=stamp(time)===original.at;
      return {at:stamp(time),row,log:sameTime?original:null,matches:sameTime&&row?original.x===row.x:null};
    },
    compare:id=>{
      const log=logs.get(id);
      if (!log) return null;
      const expected=asOf(log.at.slice(11,19));
      return {log,expected,matches:!!expected && expected.x===log.x && (!log.version||expected.version===log.version)};
    }
  });
}
