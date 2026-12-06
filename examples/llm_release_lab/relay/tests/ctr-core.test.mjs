import {existsSync,readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {test} from 'node:test';

const dir = ['../dist/ctr/','../ctr/'].map(s=>new URL(s,import.meta.url)).find(p=>existsSync(new URL('core.mjs',p)));
const {makeSamples,train,exportModel,predict} = await import(new URL('core.mjs',dir));
const fixture = JSON.parse(readFileSync(new URL('events.json',dir),'utf8'));
const byId = rows => Object.fromEntries(rows.map(r=>[r.id,r]));
const changeEvents = fn => makeSamples({...fixture,events:fn(structuredClone(fixture.events))});

test('八条曝光训练，四条按时间留出；历史种子、未成熟窗口、重试不变成样本',()=>{
  const rows=makeSamples(fixture), by=byId(rows), tr=rows.filter(r=>r.split==='train'), te=rows.filter(r=>r.split==='test');
  assert.equal(tr.length,8);assert.equal(te.length,4);
  for(const [x,positive] of [[0,1],[1,3]]) {
    const group=tr.filter(r=>r.x===x); assert.equal(group.length,4); assert.equal(group.reduce((s,r)=>s+r.y,0),positive);
  }
  assert.equal(by.I13,undefined);assert.equal(by.H00,undefined);assert.equal(rows.filter(r=>r.id==='I02').length,1);
  assert.deepEqual(makeSamples({...fixture,events:[...fixture.events].reverse()}),rows);
});
test('特征只用曝光以前的同人同类点击；标签按曝光 ID 且最多等待 30 分钟',()=>{
  const by=byId(makeSamples(fixture));
  assert.deepEqual([by.I01.x,by.I01.priorClickId,by.I01.y,by.I01.labelClickId],[0,null,1,'c01']);
  assert.deepEqual([by.I05.priorClickId,by.I05.labelClickId],['c01','c05']);
  assert.equal(by.I04.y,0);assert.equal(by.I06.y,1);assert.equal(by.I12.x,0);
  const removed=byId(changeEvents(ev=>ev.filter(e=>e.id!=='c01')));
  assert.equal(removed.I01.y,0);assert.equal(removed.I05.x,0);
  const simultaneous=byId(changeEvents(ev=>ev.map(e=>e.id==='c01'?{...e,time:by.I01.time}:e)));
  assert.equal(simultaneous.I01.x,0);assert.equal(simultaneous.I01.y,1);
  const mismatched=byId(changeEvents(ev=>ev.map(e=>e.id==='c01'?{...e,category:'书'}:e)));
  assert.equal(mismatched.I01.y,0);assert.equal(mismatched.I05.x,0);
});
test('七天取左闭右开，整窗成熟后才可给负例，训练标签不能跨入测试段',()=>{
  const X='2026-02-01T09:00:00Z';
  function withHistory(at) {
    const old={type:'impression',id:'p-old',exposureId:'OLD',user:'U01',category:'跑鞋',time:'2026-01-25T08:00:00Z'};
    return byId(changeEvents(ev=>[old,{...old,type:'click',id:'c-old',time:at},...ev])).I01;
  }
  assert.equal(withHistory('2026-01-25T09:00:00Z').x,1);
  assert.equal(withHistory('2026-01-25T08:59:59Z').x,0);
  const mature=byId(makeSamples({...fixture,asOf:'2026-02-05T12:20:00Z'}));assert.equal(mature.I13.y,0);
  const probe={type:'impression',id:'p-cross',exposureId:'CROSS',user:'U99',category:'跑鞋',time:'2026-02-03T23:30:00Z'};
  assert.equal(byId(changeEvents(ev=>[...ev,probe])).CROSS,undefined);
  assert.equal(byId(changeEvents(ev=>[...ev,{...probe,time:'2026-02-03T23:29:59Z'}])).CROSS.split,'train');
  assert.equal(withHistory(X).x,0);
});
test('梯度下降拟合训练分布，留出标签不会改变参数，导出模型往返仍可打分',()=>{
  const rows=makeSamples(fixture), trained=train(rows), exported=exportModel(trained);
  assert(trained.lossAfter<trained.lossBefore);
  assert.deepEqual(exported,{version:'ctr-v2',feature:'clicked_category_7d',weight:2.19722458,bias:-1.09861229});
  assert.deepEqual(train(rows.map(r=>r.split==='test'?{...r,y:1-r.y}:r)),trained);
  const reloaded=JSON.parse(JSON.stringify(exported));
  assert.ok(Math.abs(predict(reloaded,0)-0.25)<1e-8);assert.ok(Math.abs(predict(reloaded,1)-0.75)<1e-8);
  assert.throws(()=>predict(exported,"1"));assert.throws(()=>train(rows.filter(r=>r.split==='test')));
});
