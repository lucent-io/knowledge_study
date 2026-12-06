// The build embeds the public text assets and the shared API into this module.
// The only persistent state is the exported teaching model, stored by SHA-256.
const ctrHistoryFixture = JSON.parse(PUBLIC_ASSETS['/ctr/events.json'][1]);
const ctrLeakageFixture = JSON.parse(PUBLIC_ASSETS['/ctr/leakage-case.json'][1]);
const ctrTimelineFixture = JSON.parse(PUBLIC_ASSETS['/ctr/timeline-case.json'][1]);
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/ctr/')) {
      if (!env.BUCKET) return Response.json({error:'模型仓库未连接'}, {status:503});
      const key = id => 'ctr/models/' + id + '.json';
      return handleCTR(request, {
        async put(id, raw) { await env.BUCKET.put(key(id), raw); },
        async get(id) { const item = await env.BUCKET.get(key(id)); return item ? item.text() : null; }
      }, exposureId => extractOnline(ctrHistoryFixture, exposureId),
         (exposureId, mode) => replayLeakage(ctrLeakageFixture, exposureId, mode),
         (model, modelId) => runTimeline(ctrTimelineFixture, model, modelId));
    }
    if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
    if (url.pathname==='/ctr') {url.pathname='/ctr/';return Response.redirect(url.toString(),308);}
    const path = ({'/':'/index.html','/console':'/console.html','/ctr/':'/ctr/index.html','/ctr/leakage':'/ctr/leakage.html','/ctr/timeline':'/ctr/timeline.html','/ctr/versions':'/ctr/versions.html'})[url.pathname] || url.pathname;
    if (!Object.hasOwn(PUBLIC_ASSETS,path)) return new Response('Not found',{status:404});
    const [type,body]=PUBLIC_ASSETS[path];
    return new Response(request.method==='HEAD'?null:body,{headers:{'content-type':type+'; charset=utf-8','x-content-type-options':'nosniff','cache-control':'no-cache'}});
  }
};
