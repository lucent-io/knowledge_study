// Buildless ESM worker with a strict list of public assets; never embed runtime files or user data.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,extname} from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
const dist=join(root,'dist');
const publicRoot=existsSync(join(root,'ctr/index.html'))?root:dist;
const paths=['index.html','console.html','app.js','chart.css','chart.js','data.js','guide.css','guide.js','icon.svg','style.css',
  ...['training','release','loading','evaluation','http-events'].map(s=>'evidence/'+s+'.json'),
  ...['index.html','lesson.css','lab.mjs','events.json','core.mjs','leakage.html','leakage.css','leakage.mjs','leakage-case.json','leakage-core.mjs',
      'timeline.html','timeline.css','timeline.mjs','timeline-case.json','timeline-core.mjs',
      'versions.html','versions.css','versions.mjs','versions-core.mjs'].map(s=>'ctr/'+s)];
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.svg':'image/svg+xml','.json':'application/json'};
const assets={};
for (const path of paths) assets['/'+path]=[types[extname(path)],await readFile(join(publicRoot,path),'utf8')];
const source=await readFile(join(root,'runtime/ctr-api.mjs'),'utf8');
const entry=await readFile(join(root,'runtime/worker-entry.mjs'),'utf8');
// Include the actual feature code in the server bundle, not a copy of any offline feature rows.
const code=['const PUBLIC_ASSETS = '+JSON.stringify(assets)+';',assets['/ctr/core.mjs'][1],assets['/ctr/leakage-core.mjs'][1],assets['/ctr/timeline-core.mjs'][1],source,entry].join('\n');
const worker=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
if (typeof worker.default.fetch!=='function') throw new Error('Invalid worker');
await mkdir(join(dist,'server'),{recursive:true});await mkdir(join(dist,'.openai'),{recursive:true});
await writeFile(join(dist,'server/index.js'),code);
const config=join(root,'.openai/hosting.json');
await writeFile(join(dist,'.openai/hosting.json'),existsSync(config)?await readFile(config):JSON.stringify({r2:'BUCKET'}));
console.log('Worker ready:',paths.length,'public files and CTR deployment/scoring routes');
