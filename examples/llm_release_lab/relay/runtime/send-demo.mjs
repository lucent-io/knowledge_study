// Send real requests: never calculate the response score in the caller.
import {readFile} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import assert from 'node:assert/strict';
const [file,base='http://127.0.0.1:8000',chosen]=process.argv.slice(2);
if(!file){console.error('用法: node runtime/send-demo.mjs <model.json> [本地服务 URL] [曝光 ID]');process.exit(2);}
const target=new URL(base);
if(!['localhost','127.0.0.1','[::1]'].includes(target.hostname))throw Error('该命令面向本机服务。');
async function post(path,data){
  const res=await fetch(new URL('/api/ctr/'+path,target),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  const result=await res.json();if(!res.ok)throw Error(res.status+' '+JSON.stringify(result));return result;
}
const {model_id,version}=await post('deploy',{model:JSON.parse(await readFile(file,'utf8'))});
console.log('已部署',version,model_id);
const sampleBytes=await readFile(join(dirname(file),'samples.json'),'utf8').catch(e=>{if(e.code==='ENOENT')return null;throw e;});
const rows=sampleBytes?JSON.parse(sampleBytes):[];
for(const exposure_id of chosen?[chosen]:['I05','I01','I12']){
  const req={model_id,exposure_id};
  const scored=await post('score',req);
  console.log('POST /score',JSON.stringify(req));
  console.log('服务端重算',JSON.stringify(scored.feature),'点击率',scored.score.toFixed(4));
  const offline=rows.find(r=>r.id===exposure_id);
  if(offline){
    assert.deepEqual(scored.feature,offline.feature,'离线与线上特征证据不同：'+exposure_id);
    assert.equal(scored.clicked_category_7d,offline.x);assert.equal(scored.model_id,model_id);assert.equal(scored.exposure_id,exposure_id);
    console.log('对账通过。离线标签 y='+offline.y+'（未发送）');
  } else console.log('没有对应离线行，本次只展示服务响应，不宣称对账通过。');
}
