import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
const dir=['../dist/ctr/','../ctr/'].map(s=>new URL(s,import.meta.url)).find(p=>existsSync(new URL('core.mjs',p)));
const {FEATURE_SPEC_ID,makeSamples,extractOnline}=await import(new URL('core.mjs',dir));
const fixture=JSON.parse(readFileSync(new URL('events.json',dir)));
const by=(f,id)=>makeSamples(f).find(r=>r.id===id);
// A separately hand-calculated oracle, not "online == offline" alone.
const hits={I01:[],I02:[],I03:[],I04:[],I05:['c01'],I06:['c00'],I07:['c01','c05'],
  I08:['c00','c06'],I09:['c01','c05','c07'],I10:['c00','c06'],I11:[],I12:[]};
test('所有成熟曝光：按独立金标核对批处理及请求侧的命中证据、时刻、实体和版本',()=>{
  const rows=makeSamples(fixture);
  assert.deepEqual(rows.map(r=>r.id),Object.keys(hits));
  assert.equal(FEATURE_SPEC_ID,'ctr.same_category_click_7d.v1');
  for (const row of rows) {
    const expected=hits[row.id], f=row.feature;
    assert.deepEqual(f,{spec_id:FEATURE_SPEC_ID,as_of:row.time,window_start:new Date(Date.parse(row.time)-604800000).toISOString(),
      user:row.user,category:row.category,value:expected.length?1:0,hit_ids:expected});
    assert.equal(row.x,f.value);assert.deepEqual(extractOnline(fixture,row.id),f);
  }
  assert.equal(extractOnline(fixture,'missing'),null);
  assert.equal(by(fixture,'I13'),undefined);assert.equal(extractOnline(fixture,'I13').value,0); // no mature label required
  assert.throws(()=>makeSamples({...fixture,historyDays:30}),/版本/);
  assert.throws(()=>extractOnline({...fixture,historyDays:30},'I05'),/版本/);
});
test('左边界含、右边界不含、不同人或不同品类均不命中；同秒稳定排序，重试不重复计数',()=>{
  const events=[];
  function add(id,at,user='U01',category='跑鞋'){
    const imp={type:'impression',id:'p-'+id,exposureId:'E-'+id,user,category,time:'2026-01-20T00:00:00Z'};
    const click={...imp,type:'click',id,time:at};events.push(imp,click,{...click});
  }
  add('too-early','2026-01-25T08:59:59Z');add('z-boundary','2026-01-25T09:00:00Z');add('a-boundary','2026-01-25T09:00:00Z');
  add('latest','2026-02-01T08:59:59Z');add('too-late','2026-02-01T09:00:00Z');
  add('wrong-user','2026-01-31T08:00:00Z','U02');add('wrong-category','2026-01-31T08:00:00Z','U01','书');
  events.push({type:'click',id:'orphan',exposureId:'NO-MATCH',user:'U01',category:'跑鞋',time:'2026-01-31T09:00:00Z'});
  const f={...fixture,events:[...fixture.events,...events].reverse()},expected=['a-boundary','z-boundary','latest'];
  assert.deepEqual(by(f,'I01').feature.hit_ids,expected);assert.deepEqual(extractOnline(f,'I01').hit_ids,expected);
});
test('去掉目标曝光的事后点击只改变它的标签，不改变这笔曝光的输入；只影响之后的请求',()=>{
  const f={...fixture,events:fixture.events.filter(e=>e.id!=='c05')};
  assert.equal(by(fixture,'I05').y,1);assert.equal(by(f,'I05').y,0);
  assert.deepEqual(by(f,'I05').feature,by(fixture,'I05').feature);
  assert.deepEqual(extractOnline(f,'I05'),extractOnline(fixture,'I05'));
  assert.deepEqual(extractOnline(f,'I07').hit_ids,['c01']);
  // Neither a batch table nor label configuration exists on the scoring input.
  const onlineOnly={asOf:f.asOf,historyDays:7,events:f.events};
  assert.deepEqual(extractOnline(onlineOnly,'I05'),by(f,'I05').feature);
});
