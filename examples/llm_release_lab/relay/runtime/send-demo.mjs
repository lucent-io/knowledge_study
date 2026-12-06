// Send real requests: never calculate the response score in the caller.
import {readFile} from 'node:fs/promises';
const [file,base='http://127.0.0.1:8000']=process.argv.slice(2);
if(!file){console.error('用法: node runtime/send-demo.mjs <model.json> [本地服务 URL]');process.exit(2);}
const target=new URL(base);
if(!['localhost','127.0.0.1','[::1]'].includes(target.hostname))throw Error('该命令面向本机服务。');
async function post(path,data){
  const res=await fetch(new URL('/api/ctr/'+path,target),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  const result=await res.json();if(!res.ok)throw Error(res.status+' '+JSON.stringify(result));return result;
}
const {model_id,version}=await post('deploy',{model:JSON.parse(await readFile(file,'utf8'))});
console.log('已部署',version,model_id);
for(const x of [0,1])console.log('HTTP /score',JSON.stringify(await post('score',{model_id,clicked_category_7d:x})));
