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
const send=(path,body,store)=>handleCTR(new Request('http://localhost/api/ctr/'+path,opts(body)),store);
test('deploy hashes received JSON in stable key order; scores re-read by ID',async()=>{
  const store=memStore();
  const miss=await send('score',{model_id:id,clicked_category_7d:1},store);
  assert.equal(miss.status,404);
  const deployed=await send('deploy',{model:Object.fromEntries(Object.entries(model).reverse())},store);
  assert.equal(deployed.status,200);assert.equal((await deployed.json()).model_id,id);
  assert.equal(store.get(id),JSON.stringify(model));
  for(const [x,p] of [[0,0.25],[1,0.75]]){
    const r=await send('score',{model_id:id,clicked_category_7d:x},store);
    assert.equal(r.status,200);const got=await r.json();
    assert.equal(got.version,'ctr-v2');assert.equal(got.model_id,id);assert.ok(Math.abs(got.score-p)<1e-8);
  }
  store.put(id,'{}');
  assert.equal((await send('score',{model_id:id,clicked_category_7d:1},store)).status,503);
});
test('reject mismatched exports, after-the-fact labels, bad inputs and large bodies',async()=>{
  const store=memStore();
  assert.equal((await send('deploy',{model:{...model,bias:1}},store)).status,422);
  assert.equal((await send('deploy',{model:{...model,weight:null}},store)).status,422);
  for(const bad of [{model_id:id,clicked_category_7d:'1'},{model_id:id,clicked_category_7d:2},{model_id:id,clicked_category_7d:true},{model_id:id,clicked_category_7d:0,label:1},{model_id:'unknown',clicked_category_7d:1}])
    assert.equal((await send('score',bad,store)).status,422);
  assert.equal((await handleCTR(new Request('http://local/api/ctr/score'),store)).status,405);
  assert.equal((await handleCTR(new Request('http://local/api/ctr/deploy',{method:'POST',body:'{"bad"'}),store)).status,415);
  assert.equal((await handleCTR(new Request('http://local/api/ctr/deploy',{method:'POST',headers:{'content-type':'application/json'},body:'{' }),store)).status,400);
  assert.equal((await send('deploy',{junk:'x'.repeat(4097)},store)).status,413);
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
  resp=await fetch(base+'/api/ctr/score',opts({model_id:id,clicked_category_7d:1}));
  assert.equal(resp.status,200);assert.ok(Math.abs((await resp.json()).score-.75)<1e-8);
  assert.equal((await fetch(base+'/.git/config')).status,404);
  assert.equal((await fetch(base+'/runtime/local.mjs')).status,404);
});
