import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readdir,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join,relative} from 'node:path';
import {requireFact} from './metrics.js';
/** Every run compiles its own production assets; no shared dist or runtime configuration is replaced. */
export async function buildPerformanceWeb(){
 const parent=fileURLToPath(new URL('../../.runtime/m10-performance/builds/',import.meta.url));await mkdir(parent,{recursive:true});
 const outDir=await mkdtemp(join(parent,'production-')),cwd=fileURLToPath(new URL('../../apps/web/',import.meta.url)),viteEntry=fileURLToPath(new URL('../../apps/web/node_modules/vite/bin/vite.js',import.meta.url));
 const build=spawn(process.execPath,[viteEntry,'build','--outDir',outDir],{cwd,stdio:['ignore','pipe','pipe']});build.stdout?.on('data',()=>{});build.stderr?.on('data',()=>{});
 const [code]=await once(build,'exit');requireFact(code===0,'PERFORMANCE_PRODUCTION_BUILD_FAILED');
 const hashes:Record<string,string>={};
 async function visit(directory:string){for(const item of await readdir(directory,{withFileTypes:true})){const path=join(directory,item.name);if(item.isDirectory())await visit(path);else{requireFact(item.isFile(),'PERFORMANCE_ASSET_TYPE_REJECTED');hashes[relative(outDir,path)]=createHash('sha256').update(await readFile(path)).digest('hex');}}}
 await visit(outDir);requireFact(typeof hashes['index.html']==='string','PERFORMANCE_PRODUCTION_BUILD_MISSING');
 return {outDir,cwd,viteEntry,hashes};
}
