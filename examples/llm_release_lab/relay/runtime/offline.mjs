// Node 20+. Strictly offline. Produce inspectable intermediate files in a new output directory.
import {readFile,writeFile,mkdir,stat} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const base=fileURLToPath(new URL('../',import.meta.url));
const source=existsSync(join(base,'ctr/events.json'))?join(base,'ctr'):join(base,'dist/ctr');
if(!process.argv[2]) {console.error('用法: node runtime/offline.mjs <新的输出目录>');process.exit(2);}
const out=resolve(process.argv[2]);
if(await stat(out).catch(()=>null)) throw new Error('请指定尚不存在的输出目录，已有产物不覆盖。');
const {makeSamples,train,exportModel,predict}=await import(pathToFileURL(join(source,'core.mjs')));
const log=JSON.parse(await readFile(join(source,'events.json'),'utf8')), rows=makeSamples(log);
const trained=train(rows), model=exportModel(trained);
const test=rows.filter(r=>r.split==='test');
const loss=(p,y)=>-Math.log(y?p:1-p);
const metrics={train_rows:rows.filter(r=>r.split==='train').length,test_rows:test.length,
  baseline_test_log_loss:loss(0.5,1),model_test_log_loss:test.reduce((a,r)=>a+loss(predict(model,r.x),r.y),0)/test.length,
  teaching_only:true};
await mkdir(out,{recursive:true});
for(const [f,v] of Object.entries({'samples.json':rows,'training.json':trained,'model.json':model,'evaluation.json':metrics})){
  await writeFile(join(out,f),JSON.stringify(v,null,2)+'\n',{flag:'wx'});
}
console.log(JSON.stringify({out,...metrics,model},null,2));
