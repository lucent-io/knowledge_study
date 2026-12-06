// This fixed teaching lab accepts one reproducible model. It is not a general
// model registry. No exposure or click history is sent to the serving API.
const ctrGolden = Object.freeze({
  version: 'ctr-v2', feature: 'clicked_category_7d', weight: 2.19722458, bias: -1.09861229
});
const ctrMaxBytes = 4096;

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

export async function handleCTR(request, store) {
  const route=new URL(request.url).pathname;
  if (route!=='/api/ctr/deploy' && route!=='/api/ctr/score')
    return ctrError(404,'not_found','没有这个实验接口。');
  if (request.method!=='POST') return ctrJSON(405,{error:'method_not_allowed',message:'请使用 POST。'},{allow:'POST'});
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')
    return ctrError(415,'content_type','请以 application/json 发送请求。');
  if (Number(request.headers.get('content-length') || 0)>ctrMaxBytes)
    return ctrError(413,'body_too_large','请求太大；这里只需要一份小模型或一条特征。');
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
    if(!ctrKeys(body,['model_id','clicked_category_7d']) ||
       typeof body.model_id!=='string'||!/^[a-f0-9]{64}$/.test(body.model_id)||
       (body.clicked_category_7d!==0 && body.clicked_category_7d!==1))
      return ctrError(422,'invalid_features','只传 model_id 和数字 0 或 1 的 clicked_category_7d；不要把事后点击结果当作输入。');
    const text=await store.get(body.model_id);
    if(text==null)return ctrError(404,'model_not_found','这个模型还没有部署，请先提交制品。');
    if(typeof text!=='string'||await ctrHash(text)!==body.model_id)
      return ctrError(503,'model_integrity','模型摘要不匹配，已拒绝打分。');
    const m=JSON.parse(text), x=body.clicked_category_7d;
    const score=1/(1+Math.exp(-(m.bias+m.weight*x)));
    return ctrJSON(200,{model_id:body.model_id,version:m.version,clicked_category_7d:x,score});
  } catch { return ctrError(503,'storage_unavailable','暂时无法读写模型，请稍后再试。'); }
}
