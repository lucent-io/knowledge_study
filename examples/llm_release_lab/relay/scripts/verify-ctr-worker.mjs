// Smoke the *bundled* Worker with an in-process test double for the bucket adapter.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const src=await readFile(new URL('../dist/server/index.js',import.meta.url),'utf8');
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'));
const stored=new Map();
const env={BUCKET:{async put(k,v){stored.set(k,v);},async get(k){return stored.has(k)?{text:async()=>stored.get(k)}:null;}}};
const call=(path,body)=>worker.fetch(new Request('https://relay.example'+path,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),env);
for(const p of ['/','/console','/console.html','/evidence/http-events.json','/ctr/','/ctr/events.json','/ctr/lab.mjs','/ctr/lesson.css'])assert.equal((await call(p)).status,200,p);
assert.equal((await call('/ctr')).status,308);
assert.equal((await call('/runtime/ctr-api.mjs')).status,404);
const coreText=await(await call('/ctr/core.mjs')).text();
const {makeSamples,train,exportModel}=await import('data:text/javascript;base64,'+Buffer.from(coreText).toString('base64'));
const fixture=await(await call('/ctr/events.json')).json(),model=exportModel(train(makeSamples(fixture)));
const deploy=await call('/api/ctr/deploy',{model});assert.equal(deploy.status,200);
const {model_id}=await deploy.json();assert.equal(stored.size,1);
for(const [x,p] of [[0,0.25],[1,0.75]]){
  const r=await call('/api/ctr/score',{model_id,clicked_category_7d:x});assert.equal(r.status,200);
  const out=await r.json();assert.equal(out.model_id,model_id);assert(Math.abs(out.score-p)<1e-8);
}
console.log('Bundled old + new routes, R2 adapter test double and two scores verified.');
