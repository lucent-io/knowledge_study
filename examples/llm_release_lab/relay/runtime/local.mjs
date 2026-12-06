// No dependencies: Node >=20. Responds on loopback, never a public interface.
import http from 'node:http';
import {readFile, mkdir, writeFile, link, unlink, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {handleCTR} from './ctr-api.mjs';

const parent=fileURLToPath(new URL('../',import.meta.url));
const hasIndex=async p=>stat(path.join(p,'index.html')).then(x=>x.isFile(),()=>false);
const sourceRoot=await hasIndex(path.join(parent,'dist'))?path.join(parent,'dist'):parent;
const webRoot=process.env.CTR_WEB_ROOT || sourceRoot;
// A server-side copy of the teaching log, never a client-supplied history or x.
const log=JSON.parse(await readFile(path.join(sourceRoot,'ctr/events.json'),'utf8'));
const {extractOnline}=await import(pathToFileURL(path.join(sourceRoot,'ctr/core.mjs')));
const lookupFeature=exposureId=>extractOnline(log,exposureId);
const leakageCase=JSON.parse(await readFile(path.join(sourceRoot,'ctr/leakage-case.json'),'utf8'));
const {replayLeakage}=await import(pathToFileURL(path.join(sourceRoot,'ctr/leakage-core.mjs')));
const lookupLeakage=(exposureId,mode)=>replayLeakage(leakageCase,exposureId,mode);
const timelineCase=JSON.parse(await readFile(path.join(sourceRoot,'ctr/timeline-case.json'),'utf8'));
const {runTimeline}=await import(pathToFileURL(path.join(sourceRoot,'ctr/timeline-core.mjs')));
const lookupTimeline=(model,modelId)=>runTimeline(timelineCase,model,modelId);
const modelRoot=process.env.CTR_MODEL_DIR || path.join(tmpdir(),'relay-ctr-models-'+(process.getuid?.()??'local'));
const store={
  async put(id,text){
    await mkdir(modelRoot,{recursive:true,mode:0o700});
    const tmp=path.join(modelRoot,randomUUID()+'.tmp'), target=path.join(modelRoot,id+'.json');
    await writeFile(tmp,text,{mode:0o600,flag:'wx'});
    try { await link(tmp,target); }
    catch(e){if(e.code!=='EEXIST')throw e;if(await readFile(target,'utf8')!==text)throw Error('invalid stored artifact');}
    finally {await unlink(tmp);}
  },
  async get(id){try{return await readFile(path.join(modelRoot,id+'.json'),'utf8');}catch(e){if(e.code==='ENOENT')return null;throw e;}}
};
const pages=new Set(['index.html','console.html','app.js','chart.css','chart.js','data.js','guide.css','guide.js','icon.svg','style.css',
  'evidence/training.json','evidence/release.json','evidence/loading.json','evidence/evaluation.json','evidence/http-events.json',
  'ctr/index.html','ctr/events.json','ctr/core.mjs','ctr/lab.mjs','ctr/lesson.css',
  'ctr/leakage.html','ctr/leakage.mjs','ctr/leakage.css','ctr/leakage-case.json','ctr/leakage-core.mjs',
  'ctr/timeline.html','ctr/timeline.mjs','ctr/timeline.css','ctr/timeline-case.json','ctr/timeline-core.mjs',
  'ctr/versions.html','ctr/versions.css','ctr/versions.mjs','ctr/versions-core.mjs']);
const aliases=new Map([['/','index.html'],['/console','console.html'],['/ctr/','ctr/index.html'],['/ctr/leakage','ctr/leakage.html'],['/ctr/timeline','ctr/timeline.html'],['/ctr/versions','ctr/versions.html']]);
const mime={'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.svg':'image/svg+xml'};
const port=Number(process.env.PORT??8000);
if(!Number.isInteger(port)||port<0||port>65535)throw Error('PORT must be between 0 and 65535');
const server=http.createServer(async(req,res)=>{
  try{
    const base='http://127.0.0.1', url=new URL(req.url,base), method=req.method||'GET';
    if(url.pathname.startsWith('/api/')){
      const init={method,headers:req.headers};
      if(!['GET','HEAD'].includes(method)){init.body=Readable.toWeb(req);init.duplex='half';}
      const result=await handleCTR(new Request(url,init),store,lookupFeature,lookupLeakage,lookupTimeline);
      res.writeHead(result.status,Object.fromEntries(result.headers));
      res.end(Buffer.from(await result.arrayBuffer()));return;
    }
    if(!['GET','HEAD'].includes(method)){res.writeHead(405,{allow:'GET, HEAD'}).end();return;}
    if(url.pathname==='/ctr'){res.writeHead(308,{location:'/ctr/'+url.search}).end();return;}
    const relative=aliases.get(url.pathname)||url.pathname.slice(1);
    if(!pages.has(relative)){res.writeHead(404).end('Not found');return;}
    const content=await readFile(path.join(webRoot,relative));
    res.writeHead(200,{'content-type':mime[path.extname(relative)]+'; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});
    res.end(method==='HEAD'?undefined:content);
  }catch(e){res.writeHead(e.code==='ENOENT'?404:500).end('Unavailable');}
});
server.once('error',e=>{console.error('Unable to start the local server:',e.code||'error');process.exitCode=1;});
server.listen(port,'127.0.0.1',()=>console.log('Relay CTR: http://127.0.0.1:'+server.address().port+'/ctr/'));
