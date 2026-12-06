import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
const root=['../dist/ctr/','../ctr/'].map(p=>new URL(p,import.meta.url)).find(p=>existsSync(new URL('timeline-core.mjs',p)));
const {runTimeline,buildTimelineSamples}=await import(new URL('timeline-core.mjs',root));
const f=JSON.parse(readFileSync(new URL('timeline-case.json',root),'utf8'));
const model={weight:Math.log(9),bias:-Math.log(3)}, modelId='ctr-test-sha256';
const time=s=>'2026-02-01T'+s+'Z';
const alter=(id,what,fixture=f)=>({...fixture,clicks:fixture.clicks.map(c=>c.id===id?{...c,...what}:c)});
const byId=(fixture=f)=>Object.fromEntries(runTimeline(fixture,model,modelId).frames.map(s=>[s.id,s]));
const night=(fixture,record,at)=>buildTimelineSamples(fixture,model,modelId,record,at);
const close=(v,expected)=>assert.ok(Math.abs(v-expected)<1e-12,`${v} != ${expected}`);

test('八次推进：发生、追加、处理和可见是四种不同事实；历史分数和输入冻结',()=>{
  const run=runTimeline(f,model,modelId);
  assert.deepEqual(run.frames.map(i=>i.id),['occurred','decision','kafka','processed','visible','outcome','mature','evening']);
  assert.deepEqual(run.frames.map(i=>i.at.slice(11,19)),['08:59:00','09:00:00','09:03:00','09:03:01','09:03:02','09:05:00','09:30:00','21:00:00']);
  const r=byId();
  for(const [id,flags] of Object.entries({occurred:[false,false,false,0],decision:[false,false,false,0],kafka:[true,false,false,0],
    processed:[true,true,false,0],visible:[true,true,true,1]})) {
    const s=r[id].state;
    assert.deepEqual([s.kafka,s.processed,s.visible,s.live_x],flags);
  }
  assert.equal(r.occurred.decision,null);
  assert.ok(run.frames.slice(0,-1).every(i=>i.evening===null));
  for(const frame of run.frames.slice(1)){
    assert.equal(frame.decision.x,0); close(frame.decision.score,.25);
    assert.deepEqual(frame.decision.hit_ids,[]);assert.equal('y' in frame.decision,false);
    assert.equal(frame.decision.model_id,modelId);assert.equal(frame.decision.feature_version,f.feature_version);
  }
  assert.throws(()=>{r.decision.decision.x=1;},TypeError);
  assert.deepEqual(r.visible.state.live_hit_ids,['c-lag']);
  assert.deepEqual(run.frames.map(i=>i.state.label_y),[null,null,null,null,null,null,1,1]);
  assert.deepEqual(run.frames.map(i=>i.state.outcome_seen),[false,false,false,false,false,true,true,true]);
});
test('夜间真实两路一致；21:00 当前值反例有明确证据；分数来自注入的同一个模型',()=>{
  const data=byId().evening.evening;
  for(const sample of [data.from_log,data.from_replay]){
    assert.deepEqual([sample.x,sample.y],[0,1]);close(sample.score,.25);
    assert.deepEqual(sample.hit_ids,[]);assert.deepEqual(sample.label_hit_ids,['c01']);
    assert.equal(sample.as_of,f.target.decision_at);
  }
  assert.equal(data.matches,true);assert.deepEqual(data.from_replay.excluded.map(c=>[c.id,c.reason]),
    [['c-lag','决策时线上尚不可读'],['c01','点击并非发生在打分之前']]);
  const bad=data.latest_wrong;
  assert.equal(bad.as_of,f.build_at);assert.deepEqual([bad.x,bad.y],[1,1]);close(bad.score,.75);
  assert.deepEqual(bad.hit_ids,['c-lag','c01']);assert.deepEqual(bad.label_hit_ids,['c01']);
  const custom=runTimeline(f,{weight:0,bias:0},'flat-v0').frames.at(-1).evening;
  for(const s of [custom.from_log,custom.from_replay,custom.latest_wrong]){assert.equal(s.score,.5);assert.equal(s.model_id,'flat-v0');}
});
test('独立证据：损坏日志只改日志法；错误回填历史可见时间只改重算法',()=>{
  const record=byId().decision.decision;
  const corruptLog={...record,x:1,score:.97,hit_ids:['bad-record']};
  const a=night(f,corruptLog);
  assert.equal(a.from_log.x,1);assert.equal(a.from_log.score,.97);
  assert.equal(a.from_replay.x,0);close(a.from_replay.score,.25);assert.equal(a.matches,false);
  const revised=alter('c-lag',{kafka_at:time('08:59:55'),processed_at:time('08:59:56'),visible_at:time('08:59:57')});
  const b=night(revised,record);
  assert.equal(b.from_log.x,0);assert.equal(b.from_replay.x,1);assert.deepEqual(b.from_replay.hit_ids,['c-lag']);
  assert.equal(b.matches,false);
  assert.equal(night(f,{...record,model_id:'wrong-model'}).matches,false);
  assert.throws(()=>night(f,{...record,exposure_id:'I99'}),/没有匹配/);
});
test('只提前 Kafka 不会改变线上打分；可读性恰在 09:00 生效才会改变',()=>{
  const early=alter('c-lag',{kafka_at:time('08:59:45'),processed_at:time('08:59:50')});
  const original=byId(early).decision;
  assert.equal(original.state.kafka,true);assert.equal(original.state.processed,true);
  assert.equal(original.state.visible,false);assert.equal(original.decision.x,0);
  for(const [when,x] of [['09:00:00',1],['09:00:00.001',0]]) {
    const r=byId(alter('c-lag',{visible_at:time(when)},early));
    assert.equal(r.decision.decision.x,x);assert.equal(r.evening.evening.from_replay.x,x);
    assert.equal(r.evening.evening.matches,true);
  }
});
test('事件时间边界 [T-7d,T)、相同实体、可见历史的幂等',()=>{
  const record=byId().decision.decision;
  const sample=(timestamp,overrides={})=>{
    const extra={...f.clicks[0],id:'previous',event_at:timestamp,kafka_at:timestamp,processed_at:timestamp,visible_at:timestamp,...overrides};
    return night({...f,clicks:[...f.clicks,extra,{...extra}]},record).from_replay;
  };
  assert.deepEqual(sample('2026-01-25T09:00:00Z').hit_ids,['previous']);
  assert.equal(sample('2026-01-25T08:59:59.999Z').x,0);
  assert.equal(sample(time('09:00:00')).x,0);
  assert.equal(sample(time('08:59:59'),{user:'U02'}).x,0);
  assert.equal(sample(time('08:59:59'),{category:'图书'}).x,0);
});
test('归因必须匹配曝光；标签由窗口与完整性信号决定，未成熟不是负例',()=>{
  const record=byId().decision.decision;
  assert.equal(night(f,record,time('09:29:59')),null);
  assert.equal(night({...f,label_complete_at:time('10:00:00')},record,time('09:30:00')),null);
  const noTarget=alter('c01',{exposure_id:'another'});
  assert.equal(night(noTarget,record).from_log.y,0);
  for(const [when,y] of [['09:30:00',1],['09:30:00.001',0]]) {
    const t=time(when);
    assert.equal(night(alter('c01',{event_at:t,kafka_at:t,processed_at:t,visible_at:t}),record).from_replay.y,y);
  }
  assert.throws(()=>byId(alter('c-lag',{visible_at:time('09:02:00')})),/顺序/);
  assert.throws(()=>byId({...f,feature_version:'future-definition'}),/版本/);
});
