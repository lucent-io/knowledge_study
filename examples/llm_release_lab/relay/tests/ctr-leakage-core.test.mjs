import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
const dir=['../dist/ctr/','../ctr/'].map(p=>new URL(p,import.meta.url)).find(p=>existsSync(new URL('leakage-core.mjs',p)));
const {replayLeakage}=await import(new URL('leakage-core.mjs',dir));
const fixture=JSON.parse(readFileSync(new URL('leakage-case.json',dir),'utf8'));
const variants=['correct','future_click','ignore_lag'];
const run=(mode,f=fixture)=>replayLeakage(f,'I01',mode);
const results=f=>variants.map(m=>run(m,f));
const replace=(id,props)=>({...fixture,events:fixture.events.map(e=>e.id===id?{...e,...props}:e)});
const omit=id=>({...fixture,events:fixture.events.filter(e=>e.id!==id)});
test('同一笔曝光，两种错误分别命中不同的点击；均不改变事后标签',()=>{
  const all=results(fixture);
  assert.deepEqual(all.map(x=>x.hit_ids),[[],['c01'],['c-lag']]);
  assert.deepEqual(all.map(x=>x.value),[0,1,1]);
  for(const x of all){
    assert.equal(x.label,1);assert.equal(x.as_of,'2026-02-01T09:00:00Z');
    assert.equal(x.exposure_id,'I01');assert.equal(x.category,'跑鞋');assert.equal(x.user,'U01');
    assert.equal(x.events.length,2);assert.equal(x.events[0].time,'2026-02-01T08:59:00Z');
    assert.equal(x.events[0].available_at,'2026-02-01T09:03:00Z');
    assert.deepEqual(x.events.filter(e=>e.included).map(e=>e.id),x.hit_ids);
  }
  assert.deepEqual(results(omit('c01')).map(x=>[x.value,x.label]),[[0,0],[0,0],[1,0]]);
  assert.deepEqual(results(omit('c-lag')).map(x=>[x.value,x.label]),[[0,1],[1,1],[0,1]]);
});
test('边界：七天起点包含、曝光时刻不属历史、可见时刻等于决策时刻可以使用',()=>{
  const T='2026-02-01T09:00:00Z';
  assert.deepEqual(run('correct',replace('c-lag',{available_at:T})).hit_ids,['c-lag']);
  assert.deepEqual(run('correct',replace('c-lag',{available_at:'2026-02-01T09:00:00.001Z'})).hit_ids,[]);
  assert.deepEqual(run('ignore_lag',replace('c-lag',{time:T})).hit_ids,[]);
  const earlierSource=replace('p-lag',{time:'2026-01-25T08:00:00Z',available_at:'2026-01-25T08:00:00Z'});
  const moveClick=ts=>({...earlierSource,events:earlierSource.events.map(e=>e.id==='c-lag'?{...e,time:ts,available_at:ts}:e)});
  assert.deepEqual(run('correct',moveClick('2026-01-25T09:00:00Z')).hit_ids,['c-lag']);
  assert.deepEqual(run('correct',moveClick('2026-01-25T08:59:59Z')).hit_ids,[]);
  for(const [time,value] of [['2026-02-01T09:30:00Z',1],['2026-02-01T09:30:01Z',0]]){
    const f=replace('c01',{time,available_at:time});
    assert.equal(run('future_click',f).value,value);assert.equal(run('future_click',f).label,value);
  }
});
test('错误分支不是无条件取 1：不会收录无关曝光、其他用户/品类、重报或尚未观测的数据',()=>{
  const f={...fixture,events:[...fixture.events].reverse().concat(fixture.events)};
  assert.deepEqual(results(f).map(x=>x.hit_ids),[[],['c01'],['c-lag']]);
  for(const field of ['user','category']){
    const switching={...fixture,events:fixture.events.map(e=>e.exposureId==='H-lag'?{...e,[field]:'other'}:e)};
    assert.deepEqual(run('ignore_lag',switching).hit_ids,[]);
  }
  assert.deepEqual(run('future_click',replace('c01',{exposureId:'H-lag'})).hit_ids,[]);
  assert.deepEqual(run('ignore_lag',omit('p-lag')).hit_ids,[]);
  assert.deepEqual(run('future_click',replace('c01',{available_at:'2026-02-01T10:01:00Z'})).hit_ids,[]);
  assert.throws(()=>run('correct',replace('c01',{available_at:'2026-02-01T08:30:00Z'})));
  assert.throws(()=>run('no-mode'));assert.equal(replayLeakage(f,'no-exposure','correct'),null);
});
