import type { ChildProcess, SpawnOptions } from 'node:child_process';
import path from 'node:path';
import { spawnOwnedProcess, terminateOwnedProcess, waitOwnedGroup } from '../runtime/owned-process.js';
import { redactSecrets, redactStreamingText } from '../security/redact.js';

export interface Configuration { executable:string; library:string; managed?:boolean; env?:NodeJS.ProcessEnv; secrets?:string[]; }
export interface ProcessOptions { signal:AbortSignal; progress:(text:string)=>void; command:string; answer?:(text:string)=>void; timeoutMs?:number; terminationTimeoutMs?:number; }
export type DocfooExecutor=(config:Configuration,args:string[],options:ProcessOptions)=>Promise<Record<string,unknown>>;
type Spawner=(executable:string,args:string[],options:SpawnOptions)=>ChildProcess;
export class DocfooTerminationError extends Error {}
export const DOCFOO_DEADLINES={metadata:30_000,query:30*60_000,scan:12*60*60_000,index:6*60*60_000,setup:30*60_000,termination:10_000} as const;
export function docfooDeadline(command:string,args:readonly string[]=[]):number {
  if(command==='setup'&&args.includes('--check'))return DOCFOO_DEADLINES.metadata;
  return command==='kg.query'?DOCFOO_DEADLINES.query:command==='scan'?DOCFOO_DEADLINES.scan:command==='kg.index'?DOCFOO_DEADLINES.index:command==='setup'?DOCFOO_DEADLINES.setup:DOCFOO_DEADLINES.metadata;
}
interface Task { done:Promise<Record<string,unknown>>; readonly terminationError?:Error; stop():Promise<void>; }
interface ProcessIO {
  spawn?:Spawner;
  terminate?:(child:ChildProcess)=>Promise<void>;
  wait?:(child:ChildProcess,stopped:()=>boolean)=>Promise<void>;
}
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const message=(error:unknown)=>redactSecrets(error instanceof Error?error.message:String(error));
const stopped=()=>new Error('DocFoo request stopped. Do not automatically retry.');
const ownedSpawn:Spawner=(command,args,options)=>spawnOwnedProcess(command,args,options.env??process.env,String(options.cwd??process.cwd()));

export class DocfooProcessRunner {
  private tasks=new Set<Task>();
  private closed=false;
  constructor(private io:ProcessIO={}) {}
  get busy():boolean {return this.tasks.size>0;}
  readonly execute:DocfooExecutor=(config,args,options)=>{
    if(this.closed)return Promise.reject(new Error('DocFoo is closing.'));
    const blocked=[...this.tasks].find(task=>task.terminationError);
    if(blocked)return Promise.reject(blocked.terminationError);
    let task:Task;
    try{task=this.start(config,args,options);}catch(error){return Promise.reject(error);}
    this.tasks.add(task);
    void task.done.finally(()=>{if(!task.terminationError)this.tasks.delete(task);}).catch(()=>{});
    return task.done;
  };
  async shutdown():Promise<void> {
    this.closed=true;
    const tasks=[...this.tasks],results=await Promise.allSettled(tasks.map(async task=>{await task.stop();this.tasks.delete(task);}));
    const failures=results.filter((result):result is PromiseRejectedResult=>result.status==='rejected');
    if(failures.length)throw new DocfooTerminationError(`DocFoo cleanup could not be verified. Quit is blocked; retry shutdown. ${failures.map(result=>message(result.reason)).join(' · ')}`);
  }
  private start(config:Configuration,args:string[],options:ProcessOptions):Task {
    options.signal.throwIfAborted();
    const timeout=options.timeoutMs??docfooDeadline(options.command,args),cleanupMs=options.terminationTimeoutMs??DOCFOO_DEADLINES.termination;
    if(!Number.isSafeInteger(timeout)||timeout<=0||timeout>2147483647||!Number.isSafeInteger(cleanupMs)||cleanupMs<=0||cleanupMs>2147483647)throw new Error('DocFoo deadlines must be positive supported integer milliseconds.');
    const env={...process.env};
    delete env.PI_CODING_AGENT_DIR;delete env.DOCFOO_WORKSPACE;delete env.DOCFOO_SIDECAR_TS;delete env.COMPOSIO_API_KEY;
    env.DOCFOO_AGENT_DIR=path.join(config.library,'.agent');
    env.DOCFOO_SIDECAR_BIN=path.join(path.dirname(config.executable),process.platform==='win32'?'docfoo-agent.exe':'docfoo-agent');
    if(config.managed){for(const key of ['DOCFOO_LAYOUT_MODEL','DOCFOO_ORT_DLL','DOCFOO_PDFIUM_DLL'])delete env[key];env.DOCFOO_MODELS_DIR=path.join(config.library,'models');}
    Object.assign(env,config.env);
    const clean=(value:string)=>{for(const secret of config.secrets??[])if(secret.length>=8)value=value.split(secret).join('[redacted]');return redactSecrets(value);};
    const child=(this.io.spawn??ownedSpawn)(config.executable,['--workspace',config.library,'--json','--no-color',...args],{cwd:config.library,env,shell:false,windowsHide:true,detached:process.platform!=='win32',stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='',pendingProgress='',answer='',size=0,failure:Error|undefined,terminationError:Error|undefined,stopping:Promise<void>|undefined,stopRequested=false,finished=false;
    const closed=new Promise<number|null>(resolve=>{
      child.once('error',error=>{failure??=new Error(clean(message(error)));if(!child.pid)resolve(-1);});
      child.once('close',resolve);
    });
    let failTermination!:(error:Error)=>void;
    const terminationFailed=new Promise<never>((_resolve,reject)=>{failTermination=reject;});void terminationFailed.catch(()=>{});
    const wait=this.io.wait??waitOwnedGroup;
    const stop=():Promise<void>=>{
      if(finished)return Promise.resolve();
      stopRequested=true;failure??=stopped();
      if(stopping)return stopping;
      const pending=(async()=>{
        let timer:ReturnType<typeof setTimeout>|undefined,expired=false;
        try{
          await Promise.race([
            (async()=>{await (this.io.terminate??terminateOwnedProcess)(child);await closed;await wait(child,()=>expired);})(),
            new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>{expired=true;reject(new Error('Process tree did not close within the cleanup deadline.'));},cleanupMs);}),
          ]);
          terminationError=undefined;finished=true;
        }catch(error){
          terminationError=new DocfooTerminationError(`DocFoo process termination could not be verified. Quit is blocked; retry shutdown. ${clean(message(error))}`);
          failTermination(terminationError);throw terminationError;
        }finally{expired=true;clearTimeout(timer);}
      })();
      stopping=pending;void pending.catch(()=>{if(stopping===pending)stopping=undefined;});return pending;
    };
    const cancel=()=>{void stop().catch(()=>{});};
    const timer=setTimeout(()=>{failure??=new Error(`DocFoo ${options.command} timed out. Partial output has been kept; do not automatically retry.`);cancel();},timeout);
    const guard=(work:()=>void)=>{if(stopRequested||finished)return;try{work();}catch(error){failure??=new Error(clean(message(error)));cancel();}};
    const streaming=options.command==='kg.query'&&args.includes('--stream')&&!!options.answer;
    child.stdout?.setEncoding('utf8');child.stderr?.setEncoding('utf8');
    child.stdout?.on('data',(chunk:string)=>guard(()=>{
      size+=Buffer.byteLength(chunk);if(size>16*1024*1024)throw new Error('DocFoo output exceeded the 16 MB safety limit.');stdout+=chunk;
    }));
    child.stderr?.on('data',(chunk:string)=>guard(()=>{
      stderr=(stderr+chunk).slice(-16000);
      if(streaming){answer+=chunk;if(answer.length>1_000_000)throw new Error('DocFoo streamed answer exceeded the safety limit.');options.answer!(redactStreamingText(answer,config.secrets));return;}
      pendingProgress+=chunk;
      const lines=pendingProgress.split(/\r?\n/);pendingProgress=(lines.pop()??'').slice(-16000);
      for(const line of lines)options.progress(clean(line).slice(-4000));
    }));
    options.signal.addEventListener('abort',cancel,{once:true});if(options.signal.aborted)cancel();
    const done=(async():Promise<Record<string,unknown>>=>{
      try{
        const code=await Promise.race([closed,terminationFailed]);
        await Promise.race([wait(child,()=>stopRequested),terminationFailed]);
        if(stopping)await stopping;
        if(terminationError)throw terminationError;
        finished=true;
        if(failure)throw failure;
        if(pendingProgress)options.progress(clean(pendingProgress).slice(-4000));
        let envelope:Record<string,unknown>;
        try{envelope=object(JSON.parse(stdout,(_key,value:unknown)=>typeof value==='string'?clean(value):value));}
        catch{throw new Error(`DocFoo did not return JSON (exit ${code}):\n${clean(stderr||stdout)}`);}
        const validCommand=envelope.command===options.command||!envelope.ok&&envelope.command===options.command.split('.')[0];
        if(envelope.schema!=='docfoo.cli/1'||!validCommand||typeof envelope.ok!=='boolean')throw new Error('Unsupported DocFoo response. Choose a matching DocFoo CLI release pair (compatible docfoo.cli/1).');
        if(code!==0||!envelope.ok)throw new Error(String(object(envelope.error).message??`DocFoo exited with code ${code}.`));
        return object(envelope.data);
      }finally{clearTimeout(timer);options.signal.removeEventListener('abort',cancel);}
    })();
    return {done,stop,get terminationError(){return terminationError;}};
  }
}
export const runDocfooProcess:DocfooExecutor=(config,args,options)=>new DocfooProcessRunner().execute(config,args,options);
export function invokeDocfoo(config:Configuration,args:string[],options:ProcessOptions,start?:Spawner):Promise<Record<string,unknown>> {
  return new DocfooProcessRunner({spawn:start}).execute(config,args,options);
}
