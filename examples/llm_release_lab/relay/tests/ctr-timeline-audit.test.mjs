import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,readdir,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {reconcileTimelineFiles} from '../runtime/timeline-audit.mjs';
const run=promisify(execFile);
const executable=fileURLToPath(new URL('../runtime/timeline-audit.mjs',import.meta.url));
const training=fileURLToPath(new URL('../runtime/offline.mjs',import.meta.url));
const obj=async p=>JSON.parse(await readFile(p,'utf8'));
const mk=async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ctr-timeline-audit-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
};
const cli=(model,out)=>run(process.execPath,[executable,'--model',model,'--out',out]);

test('训练文件 → 打分实录/历史 → 从磁盘重算：哈希不随 JSON 排版或键顺序变化',async t=>{
  const dir=await mk(t), train=join(dir,'train'), out=join(dir,'audit');
  await run(process.execPath,[training,train]);
  const trained=await obj(join(train,'model.json'));
  const input=join(dir,'reformatted-model.json');
  const reversed=JSON.stringify(Object.fromEntries(Object.entries(trained).reverse()),null,3)+'\n';
  await writeFile(input,reversed,{flag:'wx'});
  const {stdout}=await cli(input,out);
  assert.deepEqual((await readdir(out)).sort(),['comparison.json','decision.json','history.json','model.json']);
  assert.equal(await readFile(join(out,'model.json'),'utf8'),reversed);
  const report=await obj(join(out,'comparison.json')), record=await obj(join(out,'decision.json'));
  const canonical=JSON.stringify({version:trained.version,feature:trained.feature,weight:trained.weight,bias:trained.bias});
  const digest=createHash('sha256').update(canonical).digest('hex');
  assert.equal(JSON.parse(stdout).model_id,digest);assert.equal(report.model_id,digest);assert.equal(record.model_id,digest);
  assert.equal(record.decision_at,'2026-02-01T09:00:00Z');assert.equal(record.x,0);assert.equal('y' in record,false);
  assert.equal(report.matches,true);assert.deepEqual([report.from_log.x,report.from_replay.x,report.wrong_latest.x],[0,0,1]);
  assert.deepEqual(report.from_log.label_hit_ids,['c01']);assert.deepEqual(report.from_replay.label_hit_ids,['c01']);
  assert.deepEqual(await reconcileTimelineFiles(out),report);
  // Change only a copy of the simulated recorded vector in this isolated test.
  await writeFile(join(out,'decision.json'),JSON.stringify({...record,x:1,score:.8,hit_ids:['bad-copy']}));
  const mismatch=await reconcileTimelineFiles(out);
  assert.equal(mismatch.matches,false);assert.equal(mismatch.from_replay.x,0);assert.equal(mismatch.from_log.score,.8);
  assert.deepEqual(await obj(join(out,'comparison.json')),report,'read-only reconciliation must not overwrite artifacts');
});

test('输出目录已存在（即使空）也拒绝；非法模型不产生空目录',async t=>{
  const dir=await mk(t), train=join(dir,'train');
  await run(process.execPath,[training,train]);
  const out=join(dir,'already-exists'), model=join(train,'model.json');
  await mkdir(out);
  const refuses=()=>assert.rejects(cli(model,out),e=>e.code!==0 && e.stderr.includes('不覆盖'));
  await refuses();assert.deepEqual(await readdir(out),[]);
  await writeFile(join(out,'decision.json'),'original',{flag:'wx'});await refuses();
  assert.equal(await readFile(join(out,'decision.json'),'utf8'),'original');
  const bad=join(dir,'bad.json'), unused=join(dir,'bad-output');
  await writeFile(bad,'{"version":"not-deployable"}',{flag:'wx'});
  await assert.rejects(cli(bad,unused),e=>e.code!==0 && e.stderr.includes('模型不符合'));
  await assert.rejects(readdir(unused),{code:'ENOENT'});
});
