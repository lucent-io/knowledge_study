// Node 20+. No web server, Kafka, online store or network request is required.
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {handleCTR} from './ctr-api.mjs';

const assets=['../dist/ctr/','../ctr/'].map(p=>new URL(p,import.meta.url)).find(p=>existsSync(new URL('timeline-core.mjs',p)));
const {runTimeline,buildTimelineSamples}=await import(new URL('timeline-core.mjs',assets));
const json=async p=>JSON.parse(await readFile(p,'utf8'));
const save=(p,obj)=>writeFile(p,JSON.stringify(obj,null,2)+'\n',{flag:'wx'});

async function deployIdentity(model) {
  // Invoke the same deploy handler in-process: it checks the export, orders the
  // four keys, and hashes canonical JSON, not the whitespace of the input file.
  const req=new Request('http://localhost/api/ctr/deploy',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model})});
  const reply=await handleCTR(req,{put(){}});
  const result=await reply.json();
  if (!reply.ok) throw Error('模型不符合实验台部署约定：'+result.message);
  return result.model_id;
}

// A new invocation can reconstruct the report from only these persisted inputs.
// This function is read-only, so inspecting even a deliberately altered copy is safe.
export async function reconcileTimelineFiles(dir) {
  const [model,history,logged]=await Promise.all(['model.json','history.json','decision.json'].map(name=>json(join(dir,name))));
  const model_id=await deployIdentity(model);
  const {from_log,from_replay,latest_wrong,matches}=buildTimelineSamples(history,model,model_id,logged);
  return {teaching_only:true,exposure_id:history.target.exposure_id,decision_at:history.target.decision_at,
    built_at:history.build_at,model_id,feature_version:history.feature_version,
    inputs:{model:'model.json',scoring_log:'decision.json',feature_visibility_and_label_source:'history.json'},
    matches,from_log,from_replay,wrong_latest:latest_wrong};
}

async function main() {
  const {values}=parseArgs({options:{model:{type:'string'},out:{type:'string'},fixture:{type:'string'},help:{type:'boolean'}}});
  const usage='用法: node runtime/timeline-audit.mjs --model <训练导出的 model.json> --out <尚不存在的目录> [--fixture <timeline-case.json>]';
  if(values.help){console.log(usage);return;}
  if(!values.model || !values.out)throw Error(usage);
  const out=resolve(values.out), bytes=await readFile(values.model);
  const history=await json(values.fixture??fileURLToPath(new URL('timeline-case.json',assets)));
  const model=JSON.parse(bytes.toString('utf8')), modelId=await deployIdentity(model);
  const begin=runTimeline(history,model,modelId).frames.find(frame=>frame.id==='decision').decision;
  // Atomic directory creation, with no recursive flag: two simultaneous runs
  // cannot adopt each other's output directory (even if it is empty).
  try {await mkdir(out);} catch(e) {
    if(e.code==='EEXIST')throw Error('输出目录已存在，不覆盖任何文件；请另取新目录。');
    throw e;
  }
  await writeFile(join(out,'model.json'),bytes,{flag:'wx'});
  await save(join(out,'decision.json'),begin);
  await save(join(out,'history.json'),history);
  const report=await reconcileTimelineFiles(out); // Do not use the in-memory evening frame.
  await save(join(out,'comparison.json'),report);
  console.log(JSON.stringify({out,model_id:report.model_id,matches:report.matches,decision_x:report.from_log.x,
    replay_x:report.from_replay.x,label:report.from_log.y,wrong_latest_x:report.wrong_latest.x},null,2));
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  main().catch(e=>{console.error(e.message);process.exitCode=1;});
}
