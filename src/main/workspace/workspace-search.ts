import path from 'node:path';
import { lstat, opendir } from 'node:fs/promises';
import { DEFAULT_MAX_BYTES } from '@earendil-works/pi-coding-agent';
import { WorkspaceAccess, pathInside } from './workspace-access.js';
import { ProjectTasks } from './project-tasks.js';
import { scanTextFile } from './workspace-read.js';

const text=(value:string,details:Record<string,unknown>={})=>({content:[{type:'text' as const,text:value}],details});
const count=(value:number|undefined,fallback:number,max=10000)=>{const result=value??fallback;if(!Number.isSafeInteger(result)||result<1||result>max)throw new Error(`limit must be an integer from 1 to ${max}.`);return result;};
const posix=(value:string)=>value.replace(/\\/g,'/');
const common=['--no-config','--hidden','--no-ignore-global','--no-ignore-parent','--no-require-git','--glob','!.git/**'];
const changed=()=>new Error('Search destination changed; search it again.');

export async function listFiles(access:WorkspaceAccess,input:{path?:string;limit?:number},signal?:AbortSignal) {
  const requested=input.path||'.',directory=await access.authorize('list',requested,signal),limit=count(input.limit,500);
  const names:string[]=[];let total=0;
  for await(const entry of await opendir(directory)){
    signal?.throwIfAborted();if(++total%256===0)access.revalidate(requested,directory);
    const name=entry.name+(entry.isDirectory()?'/':'');
    let low=0,high=names.length;while(low<high){const mid=(low+high)>>>1;if(names[mid]!.localeCompare(name)<0)low=mid+1;else high=mid;}
    if(low<limit){names.splice(low,0,name);if(names.length>limit)names.pop();}
  }
  access.revalidate(requested,directory);signal?.throwIfAborted();
  let output='',bytes=0,shown=0;
  for(const name of names){const row=(shown?'\n':'')+name,size=Buffer.byteLength(row);if(bytes+size>DEFAULT_MAX_BYTES)break;output+=row;bytes+=size;shown++;}
  const notices=[];if(total>limit)notices.push(`${limit} entries limit reached. Increase limit or narrow the path`);if(shown<names.length)notices.push('50KB limit reached');
  return text((output||'(empty directory)')+(notices.length?`\n\n[${notices.join('. ')}]`:''),{totalEntries:total});
}

class Records {
  private pending='';
  constructor(private accept:(record:string)=>boolean,private separator:'\0'|'line') {}
  stopped=false;
  write(chunk:string):void {
    if(this.stopped)return;
    this.pending+=chunk;
    while(!this.stopped){
      if(this.separator==='line'&&/^--\r?\n/.test(this.pending)){this.pending=this.pending.replace(/^--\r?\n/,'');continue;}
      const nul=this.pending.indexOf('\0');
      const end=this.separator==='\0'?nul:nul<0?-1:this.pending.indexOf('\n',nul+1);
      if(end<0){if(this.pending.length>65536)throw new Error('Search protocol record exceeded its safety limit.');break;}
      if(end>65536)throw new Error('Search protocol record exceeded its safety limit.');
      const record=this.pending.slice(0,end);this.pending=this.pending.slice(end+1);
      if(!this.accept(record)){this.stopped=true;this.pending='';}
    }
  }
  finish():void {if(!this.stopped&&this.pending.trim())throw new Error('Search returned an incomplete protocol record.');}
}

async function native(access:WorkspaceAccess,tasks:ProjectTasks,env:NodeJS.ProcessEnv,requested:string,root:string,args:string[],records:Records,signal?:AbortSignal) {
  const stop=new AbortController();let limited=false;
  const combined=signal?AbortSignal.any([signal,stop.signal]):stop.signal;
  try{
    const result=await tasks.runSearch(args,{cwd:access.root,env,signal:combined,onStdout:chunk=>{
      access.revalidate(requested,root);records.write(chunk);if(records.stopped){limited=true;stop.abort();}
    }});
    const code=/^Exit (\d+):/.exec(result)?.[1];if(code!=='0'&&code!=='1')throw new Error(result.replace(/^Exit [^:]*:\n/,''));
    records.finish();
  }catch(error){
    if(!limited||signal?.aborted||!(error instanceof Error)||!error.message.startsWith('Project task stopped.'))throw error;
  }
  signal?.throwIfAborted();access.revalidate(requested,root);
  return limited;
}

interface SearchInput {query?:string;pattern?:string;path?:string;glob?:string;ignoreCase?:boolean;literal?:boolean;context?:number;limit?:number;}
interface Match {file:string;number:number;match:boolean;preview:string;}
export async function searchFiles(access:WorkspaceAccess,tasks:ProjectTasks,env:NodeJS.ProcessEnv,input:SearchInput,signal?:AbortSignal) {
  if(input.pattern!==undefined&&input.query!==undefined)throw new Error('Choose pattern or the legacy literal query, not both.');
  const pattern=input.pattern??input.query;if(!pattern||pattern.includes('\0'))throw new Error('Choose a nonempty search pattern.');
  const limit=count(input.limit,100),context=input.context??0;
  if(!Number.isSafeInteger(context)||context<0||context>100)throw new Error('context must be an integer from 0 to 100.');
  const requested=input.path||'.',root=await access.authorize('read',requested,signal),stat=await lstat(root),directory=stat.isDirectory();
  if(!directory&&!stat.isFile())throw new Error('Choose a regular file or directory to search.');
  const args=[...common,'--line-number','--with-filename','--null','--color=never','--max-columns=500','--max-columns-preview'];
  if(input.ignoreCase)args.push('--ignore-case');if(input.literal??input.pattern===undefined)args.push('--fixed-strings');
  if(input.glob)args.push('--glob',input.glob);if(context)args.push('--context',String(context));args.push('--',pattern,root);
  const found:Match[]=[];let matches=0,estimated=0,limitReached=false;
  const records=new Records(record=>{
    const nul=record.indexOf('\0'),file=record.slice(0,nul),body=record.slice(nul+1).replace(/\r$/,'');
    const row=/^(\d+)([:-])([\s\S]*)$/.exec(body);if(nul<0||!row)throw new Error('Unsupported search protocol response.');
    const candidate=path.resolve(directory?root:path.dirname(root),file);
    if(!pathInside(root,candidate)&&!(candidate===root&&!directory))throw changed();
    if(row[2]===':'){if(matches>=limit){limitReached=true;return false;}matches++;}
    const preview=row[3]!.replace(/\r/g,'').slice(0,500),relative=directory?posix(path.relative(root,candidate)):path.basename(candidate);
    estimated+=Buffer.byteLength(relative+row[1]+preview)+4;
    if(estimated>DEFAULT_MAX_BYTES||found.length>=10000){limitReached=true;return false;}
    found.push({file:candidate,number:Number(row[1]),match:row[2]===':',preview});
    if(matches>=limit&&!context){limitReached=true;return false;}return true;
  },'line');
  await native(access,tasks,env,requested,root,args,records,signal);
  const groups=new Map<string,Match[]>();for(const match of found){const group=groups.get(match.file)??[];group.push(match);groups.set(match.file,group);}
  const lines=new Map<Match,string>();let linesTruncated=false;
  for(const [file,group] of groups){
    access.revalidate(requested,root);const resolved=access.resolve(file);
    if(resolved!==file||!pathInside(root,resolved)&&!(file===root&&!directory))throw changed();
    if((await lstat(file)).isSymbolicLink())continue;
    const wanted=new Map<number,Match[]>();for(const match of group){const entries=wanted.get(match.number)??[];entries.push(match);wanted.set(match.number,entries);}
    const last=[...wanted.keys()].reduce((last,number)=>Math.max(last,number),0);
    await scanTextFile(file,line=>{
      const entries=wanted.get(line.number);if(entries){
        const sanitized=line.prefix.replace(/\r/g,''),short=sanitized.slice(0,500),truncated=sanitized.length>500||line.bytes>Buffer.byteLength(line.prefix);if(truncated)linesTruncated=true;
        for(const entry of entries){
          const marker=entry.preview.indexOf('[...'),known=marker<0?Math.min(500,entry.preview.length):Math.max(0,marker-1);
          if(entry.match&&entry.preview.slice(0,known)!==short.slice(0,known))throw changed();
          lines.set(entry,short+(truncated?'... [truncated]':''));
        }
      }
      if(line.number>=last)return false;
    },{signal,prefixBytes:2004,validate:()=>{access.revalidate(requested,root);if(access.resolve(file)!==file)throw changed();}});
  }
  let output='',bytes=0,shown=0;
  for(const entry of found){const body=lines.get(entry);if(body===undefined)continue;
    const file=directory?posix(path.relative(root,entry.file)):path.basename(entry.file),separator=entry.match?':':'-';
    const row=`${shown?'\n':''}${file}${separator}${entry.number}${separator} ${body}`,size=Buffer.byteLength(row);
    if(bytes+size>DEFAULT_MAX_BYTES){limitReached=true;break;}output+=row;bytes+=size;shown++;
  }
  const notices=[];if(limitReached)notices.push(matches>=limit?`${limit} matches limit reached. Increase limit or refine pattern`:'50KB output limit reached. Narrow the path/pattern');
  if(linesTruncated)notices.push('Some lines truncated to 500 chars. Use read_file for a bounded page');
  return text((output||'No matches.')+(notices.length?`\n\n[${notices.join('. ')}]`:''),{matches,...(limitReached?{limited:true}:{})});
}

export async function findFiles(access:WorkspaceAccess,tasks:ProjectTasks,env:NodeJS.ProcessEnv,input:{pattern:string;path?:string;limit?:number},signal?:AbortSignal) {
  if(!input.pattern||input.pattern.includes('\0'))throw new Error('Choose a filename glob pattern.');
  const requested=input.path||'.',root=await access.authorize('read',requested,signal),limit=count(input.limit,1000);
  if(!(await lstat(root)).isDirectory())throw new Error('Choose a directory to search.');
  const files:string[]=[];let bytes=0,limited=false;
  const records=new Records(record=>{
    const file=path.resolve(root,record);if(!pathInside(root,access.resolve(file)))return true;
    const relative=posix(path.relative(root,file)),size=Buffer.byteLength(relative)+1;
    if(!path.posix.matchesGlob(input.pattern.includes('/')?relative:path.posix.basename(relative),input.pattern))return true;
    if(files.length>=limit||bytes+size>DEFAULT_MAX_BYTES){limited=true;return false;}
    files.push(relative);bytes+=size;if(files.length>=limit){limited=true;return false;}return true;
  },'\0');
  await native(access,tasks,env,requested,root,[...common,'--files','--null','--glob','!node_modules/**','--',root],records,signal);
  return text((files.join('\n')||'No files found matching pattern')+(limited?`\n\n[${files.length>=limit?`${limit} results`:'50KB'} limit reached. Increase limit or refine pattern.]`:''),limited?{limited:true}:{});
}
