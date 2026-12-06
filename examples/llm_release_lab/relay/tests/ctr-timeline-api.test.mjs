import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync,readFileSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {handleCTR} from '../runtime/ctr-api.mjs';

const root=['../dist/ctr/','../ctr/'].map(s=>new URL(s,import.meta.url)).find(u=>existsSync(new URL('events.json',u)));
const read=s=>JSON.parse(readFileSync(new URL(s,root),'utf8'));
const {train,makeSamples,exportModel}=await import(new URL('core.mjs',root));
const {runTimeline}=await import(new URL('timeline-core.mjs',root));
const model=exportModel(train(makeSamples(read('events.json'))));
const data=read('timeline-case.json');
const ids=['occurred','decision','kafka','processed','visible','outcome','mature','evening'];
const init=body=>({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
const near=(p,want)=>assert.ok(Math.abs(p-want)<1e-8,`${p} ≠ ${want}`);

async function serve(t) {
  const dir=await mkdtemp(path.join(tmpdir(),'ctr-timeline-api-test-'));
  const child=spawn(process.execPath,[fileURLToPath(new URL('../runtime/local.mjs',import.meta.url))],{
    stdio:['ignore','pipe','pipe'],env:{...process.env,CTR_MODEL_DIR:dir,PORT:'0'}
  });
  let err=''; child.stderr.setEncoding('utf8').on('data',s=>{err+=s;});
  const exited=once(child,'exit');
  t.after(async()=>{
    if(child.exitCode===null && child.signalCode===null)child.kill();
    await exited;await rm(dir,{recursive:true,force:true});
  });
  const [s]=await Promise.race([
    once(child.stdout,'data',{signal:AbortSignal.timeout(6000)}),
    exited.then(()=>{throw Error('local server exited before listen: '+err);})
  ]);
  return new URL(String(s).match(/http:\/\/127\.0\.0\.1:\d+/)[0]);
}

test('真实本地 HTTP：08:59 发生、进 Kafka、特征可见和夜间对账均有各自证据',async t=>{
  const base=await serve(t);
  const post=(name,obj)=>fetch(new URL('/api/ctr/'+name,base),init(obj));
  const deployed=await post('deploy',{model});assert.equal(deployed.status,200);
  const {model_id}=await deployed.json(), req={model_id,exposure_id:'I01'};
  const original=await (await post('score',req)).json();
  const leak=await (await post('leakage',{...req,mode:'ignore_lag'})).json();

  const res=await post('timeline',req);assert.equal(res.status,200);
  assert.equal(res.headers.get('cache-control'),'no-store');
  const trace=await res.json(), f=Object.fromEntries(trace.frames.map(row=>[row.id,row]));
  assert.deepEqual(trace.frames.map(row=>row.id),ids);
  assert.equal(trace.model_id,model_id);assert.equal(trace.version,model.version);
  assert.equal(trace.teaching_only,true);assert.equal(trace.exposure_id,'I01');
  assert.equal(f.occurred.decision,null);
  for (const [id,time,expected] of [
    ['occurred','08:59:00',[false,false,false,0]],['decision','09:00:00',[false,false,false,0]],
    ['kafka','09:03:00',[true,false,false,0]],['processed','09:03:01',[true,true,false,0]],
    ['visible','09:03:02',[true,true,true,1]],['evening','21:00:00',[true,true,true,1]]
  ]) {
    const {kafka,processed,visible,live_x}=f[id].state;
    assert.match(f[id].at,new RegExp('T'+time+'Z$'));assert.deepEqual([kafka,processed,visible,live_x],expected,id);
  }
  assert.deepEqual(f.visible.state.live_hit_ids,['c-lag']);
  for(const frame of trace.frames.slice(1)) assert.deepEqual(frame.decision,f.decision.decision);
  assert.equal(f.decision.decision.model_id,model_id);assert.equal(f.decision.decision.x,0);near(f.decision.decision.score,.25);
  for(const frame of trace.frames.slice(0,-1))assert.equal(frame.evening,null);
  assert.equal(f.outcome.state.label_y,null);assert.equal(f.mature.state.label_y,1);
  const {from_log:a,from_replay:b,latest_wrong:c,matches}=f.evening.evening;
  assert.equal(a.source,'scoring_log');assert.equal(b.source,'visibility_history');assert.equal(c.source,'latest_online');
  for(const sample of [a,b]){
    assert.equal(sample.as_of,f.decision.at);assert.equal(sample.model_id,model_id);
    assert.deepEqual([sample.x,sample.y,sample.hit_ids,sample.label_hit_ids],[0,1,[],['c01']]);near(sample.score,.25);
  }
  assert.equal(matches,true);assert.deepEqual(b.excluded.map(row=>row.id).sort(),['c-lag','c01']);
  assert.equal(c.as_of,f.evening.at);assert.equal(c.x,1);assert.equal(c.y,1);near(c.score,.75);
  assert.deepEqual(await (await post('score',req)).json(),original);
  assert.deepEqual(await (await post('leakage',{...req,mode:'ignore_lag'})).json(),leak);
  // Even when /timeline is used, the serving endpoint never starts exposing labels or the teaching ledger.
  for(const key of ['frames','label','y','evening','teaching_only'])assert.equal(Object.hasOwn(original,key),false);

  for(const route of ['/ctr/timeline','/ctr/timeline.html','/ctr/timeline.mjs','/ctr/timeline.css','/ctr/timeline-case.json','/ctr/timeline-core.mjs']){
    const asset=await fetch(new URL(route,base));assert.equal(asset.status,200,route);
    if(route==='/ctr/timeline'||route.endsWith('.html')){
      const html=await asset.text();for(const id of ['steps','prev','next','reset','log-data','replay-data'])assert.ok(html.includes('id="'+id+'"'),id);
    }
  }
});

test('接口不接受前端时钟、步骤、特征、标签、制品或历史；拒绝未知/损坏的制品和串线的回放',async()=>{
  const m=new Map(),store={get:key=>m.get(key),put:(key,value)=>m.set(key,value)};
  const request=(p,body,adapter)=>handleCTR(new Request('http://test/api/ctr/'+p,init(body)),store,undefined,undefined,adapter);
  const {model_id}=await (await request('deploy',{model})).json();
  const req={model_id,exposure_id:'I01'};
  let calls=0;
  const runner=(deployed,id)=>{calls++;assert.deepEqual(deployed,model);assert.equal(id,model_id);return runTimeline(data,deployed,id);};
  for(const key of ['events','clicks','at','time','step','as_of','x','y','score','model','mode','visible_at']){
    assert.equal((await request('timeline',{...req,[key]:0},runner)).status,422,key);
  }
  assert.equal((await request('timeline?step=7',req,runner)).status,422);
  assert.equal((await request('timeline',{...req,exposure_id:'I02'},runner)).status,404);
  assert.equal((await request('timeline',{...req,model_id:'0'.repeat(64)},runner)).status,404);
  assert.equal((await request('timeline',{model_id},runner)).status,422);
  const method=await handleCTR(new Request('http://test/api/ctr/timeline'),store);
  assert.equal(method.status,405);assert.equal(method.headers.get('allow'),'POST');
  assert.equal(calls,0);
  assert.equal((await request('timeline',req,runner)).status,200);assert.equal(calls,1);
  const unavailable=await request('timeline',req);assert.equal(unavailable.status,503);assert.equal((await unavailable.json()).error,'timeline_unavailable');
  for(const mutate of [x=>{x.exposure_id='I02';},x=>{x.model_id='wrong';},x=>{x.feature_version='v0';},
    x=>{x.frames.pop();},x=>{x.frames.reverse();},x=>{x.frames[2].at='yesterday';},
    x=>{x.frames[6].decision.model_id='other';},x=>{x.frames[7].evening.from_replay.exposure_id='I02';}]){
    const trace=structuredClone(runTimeline(data,model,model_id));mutate(trace);
    const r=await request('timeline',req,()=>trace);assert.equal(r.status,503);
    assert.deepEqual((await r.json()).error,'timeline_integrity');
  }
  m.set(model_id,'{}');const bad=await request('timeline',req,runner);
  assert.equal(bad.status,503);assert.equal((await bad.json()).error,'model_integrity');assert.equal(calls,1);
});
