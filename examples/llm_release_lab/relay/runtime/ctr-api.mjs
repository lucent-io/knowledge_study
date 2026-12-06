// This fixed teaching lab accepts one reproducible model. It is not a general
// model registry. No exposure or click history is sent to the serving API.
const ctrGolden = Object.freeze({
  version: 'ctr-v2', feature: 'clicked_category_7d', weight: 2.19722458, bias: -1.09861229
});
const ctrMaxBytes = 4096;
// ctr-v2 was trained with this exact point-in-time definition. Changing a window
// or a key requires a new feature contract (and a compatible model release).
const ctrV2FeatureSpec = 'ctr.same_category_click_7d.v1';
const ctrTeachingModes = new Set(['correct','future_click','ignore_lag']);

// In contrast with /score, this endpoint deliberately exposes hindsight for an
// explicitly labelled comparison. Only the replay adapter chooses the evidence.
function ctrSafeReplay(trace, exposure, mode) {
  if (!trace || trace.exposure_id!==exposure || trace.mode!==mode ||
      !Number.isFinite(Date.parse(trace.as_of)) || typeof trace.user!=='string' || !trace.user ||
      typeof trace.category!=='string' || !trace.category || ![0,1].includes(trace.label) ||
      !Array.isArray(trace.hit_ids) || !Array.isArray(trace.events) ||
      trace.value !== (trace.hit_ids.length ? 1 : 0)) return null;
  const events=[], ids=new Set(), included=new Set();
  for(const event of trace.events){
    if(!event || typeof event.id!=='string' || !event.id || ids.has(event.id) ||
       !Number.isFinite(Date.parse(event.time)) || !Number.isFinite(Date.parse(event.available_at)) ||
       Date.parse(event.available_at)<Date.parse(event.time) || typeof event.included!=='boolean' ||
       typeof event.reason!=='string' || !event.reason) return null;
    ids.add(event.id);if(event.included)included.add(event.id);
    const {id,time,available_at,reason}=event;
    events.push({id,time,available_at,reason,included:event.included});
  }
  if (new Set(trace.hit_ids).size!==trace.hit_ids.length || included.size!==trace.hit_ids.length ||
      !trace.hit_ids.every(id=>included.has(id))) return null;
  const {exposure_id,user,category,as_of,value,hit_ids,label}=trace;
  return {exposure_id,user,category,as_of,mode,value,hit_ids,events,label};
}

function ctrSafeFeature(trace) {
  if (!trace || trace.spec_id !== ctrV2FeatureSpec ||
      typeof trace.as_of !== 'string' || typeof trace.window_start !== 'string' ||
      Date.parse(trace.as_of)-Date.parse(trace.window_start) !== 7*86400000 ||
      typeof trace.user!=='string' || !trace.user || typeof trace.category!=='string' || !trace.category ||
      !Array.isArray(trace.hit_ids) || !trace.hit_ids.every(id=>typeof id==='string' && id) ||
      new Set(trace.hit_ids).size!==trace.hit_ids.length || trace.value!==(trace.hit_ids.length?1:0)) return null;
  // Expose only serving evidence. Even an instrumented data source must not return labels.
  const {spec_id,as_of,window_start,user,category,hit_ids,value}=trace;
  return {spec_id,as_of,window_start,user,category,hit_ids,value};
}

function ctrJSON(status, payload, extra = {}) {
  return new Response(JSON.stringify(payload), {status, headers: {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', ...extra
  }});
}
function ctrError(status, code, message) { return ctrJSON(status, {error:code, message}); }
function ctrKeys(obj, keys) {
  return obj !== null && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj,k));
}
async function ctrHash(s) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
}
async function ctrRead(req) {
  const reader=req.body?.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
  let total=0, out='';
  if (reader) try {
    for (;;) {
      const {done,value}=await reader.read(); if(done) break;
      total+=value.byteLength;
      if(total>ctrMaxBytes){await reader.cancel();throw new RangeError('body-size');}
      out+=decoder.decode(value,{stream:true});
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(out + decoder.decode());
}

export async function handleCTR(request, store, lookupFeature, lookupLeakage, lookupTimeline) {
  const url=new URL(request.url), route=url.pathname;
  const teaching=route==='/api/ctr/leakage';
  const timeline=route==='/api/ctr/timeline';
  if (!teaching && !timeline && route!=='/api/ctr/deploy' && route!=='/api/ctr/score')
    return ctrError(404,'not_found','没有这个实验接口。');
  if (request.method!=='POST') return ctrJSON(405,{error:'method_not_allowed',message:'请使用 POST。'},{allow:'POST'});
  if (timeline && url.search) return ctrError(422,'invalid_exposure','时间线不接受查询参数；时钟与事件由服务端回放。');
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')
    return ctrError(415,'content_type','请以 application/json 发送请求。');
  if (Number(request.headers.get('content-length') || 0)>ctrMaxBytes)
    return ctrError(413,'body_too_large','请求太大；这里只需要一份小模型或一笔曝光的编号。');
  let body;
  try { body=await ctrRead(request); }
  catch(e){return e instanceof RangeError ? ctrError(413,'body_too_large','请求超过大小限制。') : ctrError(400,'invalid_json','JSON 无法读取。');}
  try {
    if (route==='/api/ctr/deploy') {
      if(!ctrKeys(body,['model']))return ctrError(422,'invalid_model','请提交刚刚导出的 model 对象。');
      const m=body.model;
      if(!ctrKeys(m,Object.keys(ctrGolden))||!Object.keys(ctrGolden).every(k=>m[k]===ctrGolden[k]))
        return ctrError(422,'invalid_model','此固定样本实验只接收按步骤导出的完整模型。');
      // Serialize the *submitted* model in a stable order before hashing and storing.
      // Fingerprints cover compact UTF-8 JSON, not indentation or a trailing newline.
      const json=JSON.stringify({version:m.version,feature:m.feature,weight:m.weight,bias:m.bias});
      const id=await ctrHash(json);
      await store.put(id,json);
      return ctrJSON(200,{model_id:id,version:m.version,feature:m.feature});
    }
    if(!ctrKeys(body, teaching?['model_id','exposure_id','mode']:['model_id','exposure_id']) ||
       typeof body.model_id!=='string'||!/^[a-f0-9]{64}$/.test(body.model_id)||
       typeof body.exposure_id!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(body.exposure_id))
      return ctrError(422,'invalid_exposure',teaching?'教学对照只传 model_id、exposure_id 和 mode。':'只传 model_id 和 exposure_id；回放时点、用户、特征和历史记录都由服务端读取。');
    if (teaching && !ctrTeachingModes.has(body.mode))
      return ctrError(422,'invalid_mode','未知教学算法。');
    if (teaching && body.exposure_id!=='I01')
      return ctrError(404,'exposure_not_found','穿越对照只回放 I01。');
    if (timeline && body.exposure_id!=='I01')
      return ctrError(404,'exposure_not_found','时间线只回放教学曝光 I01。');
    const text=await store.get(body.model_id);
    if(text==null)return ctrError(404,'model_not_found','这个模型还没有部署，请先提交制品。');
    if(typeof text!=='string'||await ctrHash(text)!==body.model_id)
      return ctrError(503,'model_integrity','模型摘要不匹配，已拒绝打分。');
    const m=JSON.parse(text);
    if (m.version!==ctrGolden.version || m.feature!==ctrGolden.feature)
      return ctrError(503,'feature_contract','当前模型没有兼容的特征口径，已拒绝打分。');
    if (timeline) {
      if (!ctrKeys(m,Object.keys(ctrGolden)) || !Object.keys(ctrGolden).every(k=>m[k]===ctrGolden[k]))
        return ctrError(503,'model_integrity','部署的制品不符合本实验固定的模型。');
      let trace;
      try { trace=await lookupTimeline(m,body.model_id); }
      catch { return ctrError(503,'timeline_unavailable','暂时无法回放服务端时间线。'); }
      const ids=['occurred','decision','kafka','processed','visible','outcome','mature','evening'];
      const sameIdentity=v=>v && v.exposure_id===body.exposure_id && v.model_id===body.model_id && v.feature_version===ctrV2FeatureSpec;
      if (!sameIdentity(trace) || !Array.isArray(trace.frames) || trace.frames.length!==ids.length ||
          !ids.every((id,i)=>trace.frames[i]?.id===id && Number.isFinite(Date.parse(trace.frames[i].at)) &&
            (i===0 ? trace.frames[i].decision===null :
              (Date.parse(trace.frames[i-1].at)<Date.parse(trace.frames[i].at) && sameIdentity(trace.frames[i].decision)))) ||
          !['from_log','from_replay','latest_wrong'].every(k=>sameIdentity(trace.frames[7].evening?.[k])))
        return ctrError(503,'timeline_integrity','时间线、特征版本或制品身份不一致。');
      return ctrJSON(200,{...trace,model_id:body.model_id,version:m.version,exposure_id:body.exposure_id,teaching_only:true});
    }
    if (teaching) {
      let raw;
      try { raw=await lookupLeakage(body.exposure_id,body.mode); }
      catch { return ctrError(503,'replay_unavailable','教学回放暂不可用。'); }
      if(raw===null)return ctrError(404,'exposure_not_found','找不到教学曝光。');
      const replay=ctrSafeReplay(raw,body.exposure_id,body.mode);
      if(!replay)return ctrError(503,'replay_integrity','回放证据与所选曝光或算法不一致。');
      const score=1/(1+Math.exp(-(m.bias+m.weight*replay.value)));
      return ctrJSON(200,{...replay,model_id:body.model_id,version:m.version,teaching_only:true,score});
    }
    let trace;
    try {
      if (typeof lookupFeature!=='function') throw Error('no source');
      trace=await lookupFeature(body.exposure_id);
    } catch { return ctrError(503,'feature_unavailable','暂时无法从服务端日志抽取特征。'); }
    if(trace===null)return ctrError(404,'exposure_not_found','没有这笔可回放的曝光。');
    const feature=ctrSafeFeature(trace);
    if(!feature)return ctrError(503,'feature_contract','特征口径或证据与模型的要求不匹配，已拒绝打分。');
    const x=feature.value;
    const score=1/(1+Math.exp(-(m.bias+m.weight*x)));
    return ctrJSON(200,{model_id:body.model_id,version:m.version,exposure_id:body.exposure_id,clicked_category_7d:x,score,feature});
  } catch { return ctrError(503,'storage_unavailable','暂时无法读写模型，请稍后再试。'); }
}
