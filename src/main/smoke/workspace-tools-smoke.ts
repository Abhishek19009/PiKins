import {mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mainRuntimeUrl} from '../runtime-paths.js';
import type {Engine} from '../agents/engine.js';
import {workspaceTools} from '../workspace/workspace.js';

export async function workspaceToolsSmoke(engine:Engine,root:string) {
  const directory=path.join(root,'workspace-tools-smoke');mkdirSync(directory);
  const bot={...engine.snapshot().data.bots.find(bot=>bot.role==='chief')!,workspace:directory},tools=workspaceTools(bot,engine.approvals,undefined,engine.projectTasks);
  const call=async(name:string,args:unknown)=>{const result=await tools.find(tool=>tool.name===name)!.execute('file-smoke',args,new AbortController().signal,()=>{},undefined as never);if((result.details as {failed?:boolean})?.failed)throw new Error(result.content.filter(part=>part.type==='text').map(part=>part.text).join('\n'));return result;};
  const body=(result:Awaited<ReturnType<typeof call>>)=>result.content.filter(part=>part.type==='text').map(part=>part.text).join('\n');
  try{
    writeFileSync(path.join(directory,'large.txt'),'padding\n'.repeat(30000)+'END_MARKER');
    writeFileSync(path.join(directory,'.gitignore'),'ignored.txt\n');writeFileSync(path.join(directory,'ignored.txt'),'END_MARKER');
    writeFileSync(path.join(directory,'image.png'),readFileSync(fileURLToPath(new URL('../renderer/assets/icon.png',mainRuntimeUrl))));
    const read=body(await call('read_file',{path:'large.txt'})),search=body(await call('search_files',{pattern:'END_[A-Z]+',glob:'large.txt'})),files=body(await call('find_files',{pattern:'*.txt'})),image=await call('read_file',{path:'image.png'});
    if(!read.includes('of 30001')||!read.includes('offset=2001')||!search.includes('large.txt:30001: END_MARKER')||files.includes('ignored.txt')||!files.includes('large.txt')||!image.content.some(part=>part.type==='image'))throw new Error('Packaged workspace file-tool parity failed.');
    return {workspaceReadPaging:true,workspaceNativeSearch:true,workspaceImageRead:true};
  }finally{rmSync(directory,{recursive:true,force:true});}
}
