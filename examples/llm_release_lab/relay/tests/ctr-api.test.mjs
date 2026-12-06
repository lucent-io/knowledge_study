import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {handleCTR} from '../runtime/ctr-api.mjs';
const model={version:'ctr-v2',feature:'clicked_category_7d',weight:2.19722458,bias:-1.09861229};
const id=createHash('sha256').update(JSON.stringify(model)).digest('hex');
const opts=body=>({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
const memStore=()=>{const map=new Map();return {put:(k,v)=>map.set(k,v),get:k=>map.get(k)??null};};
const exposureTrace={spec_id:'ctr.same_category_click_7d.v1',as_of:'2026-02-02T09:00:00Z',window_start:'2026-01-26T09:00:00Z',user:'U01',category:'跑鞋',value:1,hit_ids:['c01']};
const lookup=async exposure=>exposure==='I05'?exposureTrace:exposure==='I01'?{
  ...exposureTrace,as_of:'2026-02-01T09:00:00Z',window_start:'2026-01-25T09:00:00Z',hit_ids:[],value:0
}:null;
const send=(path,body,store,getFeature=lookup)=>handleCTR(new Request('http://localhost/api/ctr/'+path,opts(body)),store,getFeature);
test('deploy hashes received JSON in stable key order; scores re-read by ID',async()=>{
  const store=memStore();
  const miss=await send('score',{model_id:id,exposure_id:'I05'},store);
  assert.equal(miss.status,404);
  const deployed=await send('deploy',{model:Object.fromEntries(Object.entries(model).reverse())},store);
  assert.equal(deployed.status,200);assert.equal((await deployed.json()).model_id,id);
  assert.equal(store.get(id),JSON.stringify(model));
  for(const [exposure,x,p] of [['I01',0,0.25],['I05',1,0.75]]){
    const r=await send('score',{model_id:id,exposure_id:exposure},store);
    assert.equal(r.status,200);const got=await r.json();
    assert.equal(got.version,'ctr-v2');assert.equal(got.model_id,id);assert.equal(got.exposure_id,exposure);
    assert.equal(got.clicked_category_7d,x);assert.deepEqual(got.feature,await lookup(exposure));assert.ok(Math.abs(got.score-p)<1e-8);
  }
  store.put(id,'{}');
  assert.equal((await send('score',{model_id:id,exposure_id:'I05'},store)).status,503);
});
test('reject mismatched exports, after-the-fact labels, bad inputs and large bodies',async()=>{
  const store=memStore();
  assert.equal((await send('deploy',{model:{...model,bias:1}},store)).status,422);
  assert.equal((await send('deploy',{model:{...model,weight:null}},store)).status,422);
  const valid={model_id:id,exposure_id:'I05'};
  for(const bad of [{model_id:id,clicked_category_7d:1},{...valid,clicked_category_7d:1},{...valid,x:1},{...valid,label:1},{...valid,y:0},{...valid,user:'OTHER'},{...valid,as_of:'2026-12-07T12:00:00Z'},{...valid,hit_ids:['c05']},{...valid,exposure_id:123},{...valid,exposure_id:''},{...valid,model_id:'unknown'}])
    assert.equal((await send('score',bad,store)).status,422);
  assert.equal((await handleCTR(new Request('http://local/api/ctr/score'),store)).status,405);
  assert.equal((await handleCTR(new Request('http://local/api/ctr/deploy',{method:'POST',body:'{"bad"'}),store)).status,415);
  assert.equal((await handleCTR(new Request('http://local/api/ctr/deploy',{method:'POST',headers:{'content-type':'application/json'},body:'{' }),store)).status,400);
  assert.equal((await send('deploy',{junk:'x'.repeat(4097)},store)).status,413);
});
test('拒绝不存在的曝光、不匹配的版本、坏窗口或矛盾证据；不泄漏事后标签',async()=>{
  const store=memStore(), payload={model_id:id,exposure_id:'I05'};await send('deploy',{model},store);
  assert.equal((await send('score',{...payload,exposure_id:'missing'},store)).status,404);
  for(const trace of [{...exposureTrace,spec_id:'some-other-version'},{...exposureTrace,hit_ids:[]},
                      {...exposureTrace,window_start:'2026-01-01T09:00:00Z'},{...exposureTrace,hit_ids:['c01','c01']}]) {
    const failed=await send('score',payload,store,()=>trace);assert.equal(failed.status,503);assert.equal((await failed.json()).error,'feature_contract');
  }
  const offlineLabel={...exposureTrace,y:1,labelClickId:'c05'};
  const res=await send('score',payload,store,()=>offlineLabel);
  assert.deepEqual((await res.json()).feature,exposureTrace);
  const down=await send('score',payload,store,()=>{throw Error('feature unavailable');});
  assert.equal(down.status,503);assert.equal((await down.json()).error,'feature_unavailable');
});
test('real HTTP: deploy, stop server, reload from disk in a new process and score',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'relay-ctr-http-'));
  let child;
  async function stop(){if(child?.exitCode===null && child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}child=null;}
  t.after(async()=>{await stop();await unlink(join(dir,id+'.json')).catch(e=>{if(e.code!=='ENOENT')throw e;});await rmdir(dir);});
  async function start(){
    child=spawn(process.execPath,[fileURLToPath(new URL('../runtime/local.mjs',import.meta.url))],
      {env:{...process.env,PORT:'0',CTR_MODEL_DIR:dir},stdio:['ignore','pipe','pipe']});
    const [chunk]=await once(child.stdout,'data');const match=/http:\/\/127\.0\.0\.1:\d+/.exec(chunk.toString());
    assert.ok(match,'server announces loopback port');return match[0];
  }
  let base=await start();let resp=await fetch(base+'/api/ctr/deploy',opts({model}));
  assert.equal(resp.status,200);assert.equal((await resp.json()).model_id,id);
  assert.deepEqual(JSON.parse(await readFile(join(dir,id+'.json'),'utf8')),model);
  await stop();base=await start();
  for (const [exposure,hits,p] of [['I05',['c01'],.75],['I01',[],.25],['I12',[],.25]]) {
    resp=await fetch(base+'/api/ctr/score',opts({model_id:id,exposure_id:exposure}));
    assert.equal(resp.status,200);const got=await resp.json();
    assert.equal(got.exposure_id,exposure);assert.equal(got.model_id,id);assert.deepEqual(got.feature.hit_ids,hits);
    assert.ok(Math.abs(got.score-p)<1e-8);assert.equal('y' in got.feature,false);
  }
  assert.equal((await fetch(base+'/.git/config')).status,404);
  assert.equal((await fetch(base+'/runtime/local.mjs')).status,404);
});
