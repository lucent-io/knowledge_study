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
const rows=makeSamples(fixture);
for(const row of rows){
  const r=await call('/api/ctr/score',{model_id,exposure_id:row.id});assert.equal(r.status,200);
  const out=await r.json();assert.equal(out.model_id,model_id);assert.equal(out.exposure_id,row.id);
  assert.deepEqual(out.feature,row.feature);assert.equal(out.clicked_category_7d,row.x);
  assert(Math.abs(out.score-(row.x?0.75:0.25))<1e-8);
  assert(!Object.hasOwn(out,'y')&&!Object.hasOwn(out,'labelClickId'));
}
assert.equal(rows.length,12);
assert.equal((await call('/api/ctr/score',{model_id,exposure_id:'I05',clicked_category_7d:0})).status,422);
console.log('Bundled routes, server extraction and offline parity for all 12 mature exposures verified.');
for (const page of ['/ctr/leakage.html','/ctr/leakage','/ctr/leakage.mjs','/ctr/leakage.css','/ctr/leakage-case.json','/ctr/leakage-core.mjs']) {
  const r=await call(page);assert.equal(r.status,200,page);assert((await r.text()).length>0);
}
for(const [mode,hits,score] of [['correct',[],0.25],['future_click',['c01'],0.75],['ignore_lag',['c-lag'],0.75]]){
  const r=await call('/api/ctr/leakage',{model_id,exposure_id:'I01',mode});assert.equal(r.status,200,mode);
  const replay=await r.json();assert.equal(replay.teaching_only,true);assert.equal(replay.model_id,model_id);
  assert.equal(replay.exposure_id,'I01');assert.equal(replay.mode,mode);assert.deepEqual(replay.hit_ids,hits);
  assert(Math.abs(replay.score-score)<1e-8);assert.equal(replay.events.find(e=>e.id==='c-lag').available_at.slice(11,16),'09:03');
}
assert.equal((await call('/api/ctr/score',{model_id,exposure_id:'I01',mode:'future_click'})).status,422);
const normal=await(await call('/api/ctr/score',{model_id,exposure_id:'I01'})).json();
assert(Math.abs(normal.score-.25)<1e-8);assert.deepEqual(normal.feature.hit_ids,[]);assert.equal(stored.size,1);
console.log('Bundled leakage lab: three modes, same model and exposure, strict serving endpoint intact.');
for (const p of ['/ctr/timeline.html','/ctr/timeline','/ctr/timeline.css','/ctr/timeline.mjs','/ctr/timeline-core.mjs','/ctr/timeline-case.json']) assert.equal((await call(p)).status,200,p);
for (const p of ['/ctr/','/ctr/leakage.html']) assert.match(await (await call(p)).text(),/href="\.\/timeline\.html"/);
const timelineBody={model_id,exposure_id:'I01'};
const traceReply=await call('/api/ctr/timeline',timelineBody);assert.equal(traceReply.status,200);
const timeline=await traceReply.json();assert.equal(timeline.teaching_only,true);assert.equal(timeline.model_id,model_id);
const [click,exposed,kafka,calculated,visible,,,night]=timeline.frames;
assert.equal(click.decision,null);assert.deepEqual([kafka.state.kafka,kafka.state.live_x,calculated.state.processed,calculated.state.visible,visible.state.live_x],[true,0,true,false,1]);
for (const frame of timeline.frames.slice(1)) assert.deepEqual(frame.decision,exposed.decision);
assert.equal(exposed.decision.x,0);assert(Math.abs(exposed.decision.score-.25)<1e-8);
assert(timeline.frames.slice(0,-1).every(f=>f.evening===null));
assert.equal(night.evening.matches,true);
for(const r of [night.evening.from_log,night.evening.from_replay]) {
  assert.deepEqual([r.x,r.y,r.hit_ids,r.label_hit_ids],[0,1,[],['c01']]);assert(Math.abs(r.score-.25)<1e-8);
}
assert.equal(night.evening.latest_wrong.x,1);assert(Math.abs(night.evening.latest_wrong.score-.75)<1e-8);
assert.equal((await call('/api/ctr/timeline',{...timelineBody,x:1})).status,422);assert.equal(stored.size,1);
console.log('Bundled timeline: Kafka vs serving visibility, frozen scoring log, independent night replay and wrong latest-value baseline verified.');
for(const p of ['/ctr/versions.html','/ctr/versions','/ctr/versions.mjs','/ctr/versions-core.mjs','/ctr/versions.css'])
  assert.equal((await call(p)).status,200,p);
for(const p of ['/ctr/','/ctr/timeline.html']) assert.match(await (await call(p)).text(),/href="\.\/versions\.html"/);
const versionText=await(await call('/ctr/versions-core.mjs')).text();
const {createVersionLab}=await import('data:text/javascript;base64,'+Buffer.from(versionText).toString('base64'));
const versionLab=createVersionLab(timeline);
assert.equal(versionLab.snapshot().latest.version,'v17');
versionLab.publishNext();
assert.deepEqual(versionLab.snapshot().history.map(r=>r.version),['v17','v18']);
assert.equal(versionLab.snapshot().latest.version,'v18');
assert.equal(versionLab.query('09:00:00').matches,true);
versionLab.readStale();versionLab.refresh();
assert.deepEqual(['R02','R03'].map(id=>{const c=versionLab.compare(id);return [c.expected.version,c.log.version,c.matches];}),
  [['v18','v17',false],['v18','v18',true]]);
console.log('Bundled feature versions: Redis overwrite, historical lookup against I01 and stale-cache discrepancy verified.');
