import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {handleCTR} from '../runtime/ctr-api.mjs';

const root=['../dist/ctr/','../ctr/'].map(x=>new URL(x,import.meta.url)).find(u=>existsSync(new URL('events.json',u)));
const read=f=>JSON.parse(readFileSync(new URL(f,root),'utf8'));
const log=read('events.json');
const {train,makeSamples,exportModel,extractOnline}=await import(new URL('core.mjs',root));
const golden=exportModel(train(makeSamples(log)));
const replayFile='leakage-case.json';
const fixture=read(replayFile);
const {replayLeakage}=await import(new URL('leakage-core.mjs',root));
const canonical=(id,mode)=>replayLeakage(fixture,id,mode);

async function harness(){
  let gets=0, puts=0;const m=new Map();
  const store={get(id){gets++;return m.get(id)??null;},put(id,text){puts++;m.set(id,text);}};
  const send=(path,body,leak=canonical)=>handleCTR(new Request('http://localhost/api/ctr/'+path,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)
  }),store,id=>extractOnline(log,id),leak);
  const d=await send('deploy',{model:golden});assert.equal(d.status,200);
  const {model_id}=await d.json();return {send,model_id,m,reads:()=>gets,writes:()=>puts};
}

test('三种回放对同一 I01 使用同一已部署模型；只读，不改变正式打分',async()=>{
  const {model_id,send,reads,writes}=await harness();
  const req={model_id,exposure_id:'I01'};
  const original=await (await send('score',req)).json();
  assert.equal(original.clicked_category_7d,0);
  for(const [mode,ids,prob] of [['correct',[],.25],['future_click',['c01'],.75],['ignore_lag',['c-lag'],.75]]){
    const before=reads(),r=await send('leakage',{...req,mode});
    assert.equal(r.status,200);const body=await r.json();
    assert.equal(reads(),before+1);assert.equal(writes(),1);
    assert.equal(body.model_id,model_id);assert.equal(body.version,golden.version);assert.equal(body.exposure_id,'I01');
    assert.equal(body.teaching_only,true);assert.equal(body.mode,mode);assert.equal(body.label,1);
    assert.deepEqual(body.hit_ids,ids);assert.deepEqual(body.events.filter(e=>e.included).map(e=>e.id),ids);
    assert.ok(Math.abs(body.score-prob)<1e-8);
    for(const id of ['c01','c-lag']){
      const row=body.events.find(e=>e.id===id);assert.ok(Date.parse(row.available_at)>=Date.parse(row.time));
      assert.ok(row.reason);
    }
  }
  assert.equal((await send('score',{...req,mode:'ignore_lag'})).status,422);
  assert.deepEqual(await (await send('score',req)).json(),original);
});

test('教学模式拒绝伪造特征/标签/事件/分数、未知曝光、口径与摘要错误',async()=>{
  const {model_id,send,m}=await harness(),req={model_id,exposure_id:'I01',mode:'correct'};
  for(const key of ['clicked_category_7d','hit_ids','events','label','value','score','as_of','available_at']){
    assert.equal((await send('leakage',{...req,[key]:1})).status,422,key);
  }
  for(const mode of ['broken',null,{}])assert.equal((await send('leakage',{...req,mode})).status,422);
  assert.equal((await send('leakage',{...req,exposure_id:'I05'})).status,404);
  assert.equal((await send('leakage',{...req,model_id:'0'.repeat(64)})).status,404);
  const trace=canonical('I01','correct');
  for(const change of [{mode:'future_click'},{exposure_id:'I05'},{value:1},{hit_ids:['c01'],value:1}]){
    const r=await send('leakage',req,()=>({...trace,...change}));assert.equal(r.status,503);
    assert.equal(Object.hasOwn(await r.json(),'score'),false);
  }
  m.set(model_id,'{}');
  const broken=await send('leakage',req,()=>{throw Error('must not be reached');});
  assert.equal(broken.status,503);assert.equal((await broken.json()).error,'model_integrity');
});
