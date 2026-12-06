import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
const root=['../dist/ctr/','../ctr/'].map(p=>new URL(p,import.meta.url)).find(p=>existsSync(new URL('versions-core.mjs',p)));
const {createVersionLab}=await import(new URL('versions-core.mjs',root));
const {runTimeline}=await import(new URL('timeline-core.mjs',root));
const fixture=JSON.parse(readFileSync(new URL('timeline-case.json',root),'utf8'));
const timeline=()=>runTimeline(fixture,{weight:Math.log(9),bias:-Math.log(3)},'deployed-model-id');

test('覆盖的是同一个 Redis key，离线保留两版；as-of 对边界敏感',()=>{
  const lab=createVersionLab(timeline()), before=lab.snapshot();
  assert.deepEqual(before.history.map(r=>[r.version,r.x]),[['v17',0]]);
  assert.equal(before.latest.version,'v17');assert.equal(lab.query('08:39:59').row,null);
  assert.throws(()=>lab.query('09:03:02'),/查询时刻/);
  assert.equal(lab.readStale(),false);
  assert.equal(lab.publishNext(),true);assert.equal(lab.publishNext(),false);
  const after=lab.snapshot();
  assert.equal(after.key,before.key);
  assert.deepEqual(after.history.map(r=>[r.version,r.x]),[['v17',0],['v18',1]]);
  assert.deepEqual([after.latest.version,after.latest.x],['v18',1]);
  assert.deepEqual(after.logs,before.logs);
  assert.equal(lab.query('09:03:01').row.version,'v17');
  assert.equal(lab.query('09:03:02').row.version,'v18');
  assert.equal(lab.query('09:03:02').log,null);
  const old=lab.query('09:00:00');
  assert.equal(old.log.request_id,'I01');
  assert.equal(old.log.version,null,'do not invent a value version for an older log');
  assert.deepEqual([old.row.version,old.row.x,old.log.x,old.matches],['v17',0,0,true]);
});

test('I01 用原实验日志对账：改坏日志不改变历史值',()=>{
  const t=structuredClone(timeline());
  t.frames.find(f=>f.id==='decision').decision.x=1;
  const lab=createVersionLab(t);lab.publishNext();
  const result=lab.query('09:00:00');
  assert.deepEqual([result.row.version,result.row.x,result.log.x,result.matches],['v17',0,1,false]);
  t.frames.find(f=>f.id==='decision').decision.model_id='mixed';
  assert.throws(()=>createVersionLab(t),/不?匹配/);
});

test('同一进程先命中旧缓存，TTL 到期后回源；回源不能改写 R02 日志',()=>{
  const lab=createVersionLab(timeline());lab.publishNext();
  assert.equal(lab.refresh(),false);
  assert.equal(lab.readStale(),true);assert.equal(lab.readStale(),false);
  const stale=lab.compare('R02'), cache=lab.snapshot().cache;
  assert.equal(cache.loaded_at.slice(11,19),'08:58:00');assert.equal(cache.expires_at.slice(11,19),'09:04:00');
  assert.deepEqual([stale.expected.version,stale.log.version,stale.log.x,stale.log.source,stale.matches],['v18','v17',0,'进程内缓存',false]);
  assert.equal(lab.refresh(),true);assert.equal(lab.refresh(),false);
  const fresh=lab.compare('R03');
  assert.deepEqual([fresh.expected.version,fresh.log.version,fresh.log.x,fresh.log.source,fresh.matches],['v18','v18',1,'Redis 主节点',true]);
  assert.deepEqual(lab.compare('R02'),stale);
  assert.deepEqual(lab.snapshot().history.map(r=>r.version),['v17','v18']);
  assert.equal(createVersionLab(timeline()).snapshot().latest.version,'v17');
});
