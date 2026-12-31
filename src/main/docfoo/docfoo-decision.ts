import { existsSync, lstatSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { responseText } from '../runtime/http-content.js';
import { openRouterEnvironmentKey } from '../providers/openrouter-key.js';
import { validDecisionModelId, type DocfooDecisionModel, type DocfooDecisionState } from '../../shared/docfoo/docfoo-decision.js';

const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
export function decisionModels(raw: unknown): DocfooDecisionModel[] {
  const data=object(raw).data;
  if(!Array.isArray(data)||data.length>10000)throw new Error('OpenRouter returned an invalid decision-model catalogue.');
  const models=new Map<string,DocfooDecisionModel>();
  for(const item of data){const row=object(item),architecture=object(row.architecture);
    if(validDecisionModelId(row.id)&&Array.isArray(architecture.output_modalities)&&architecture.output_modalities.includes('decisions'))models.set(row.id,{id:row.id,name:typeof row.name==='string'?row.name.slice(0,200):row.id});
  }
  return [...models.values()].sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
}
export interface DocfooDecisionConnection { env: NodeJS.ProcessEnv; secrets: string[]; disabled: boolean; }
export interface DocfooDecisions { prepare(signal: AbortSignal): Promise<DocfooDecisionConnection>; shutdown?():Promise<void>; }
export class DocfooDecisionModels implements DocfooDecisions {
  private models: DocfooDecisionModel[]=[];
  private updatedAt?: number;
  private refreshing?: Promise<DocfooDecisionState>;
  private lifetime=new AbortController();
  constructor(private runtime:()=>Pick<ModelRuntime,'getAuth'>|null,private selected:()=>string,private cacheFile:string,private request:typeof fetch=(...args)=>fetch(...args)){
    try{if(existsSync(cacheFile)&&lstatSync(cacheFile).isFile()&&!lstatSync(cacheFile).isSymbolicLink()&&lstatSync(cacheFile).size<=2_000_000){
      const saved=object(JSON.parse(readFileSync(cacheFile,'utf8')));
      if(Array.isArray(saved.models)&&saved.models.length<=10000&&saved.models.every(row=>validDecisionModelId(object(row).id)&&typeof object(row).name==='string')){
        this.models=saved.models.map(row=>({id:String(object(row).id),name:String(object(row).name).slice(0,200)}));
        if(typeof saved.updatedAt==='number'&&Number.isSafeInteger(saved.updatedAt)&&saved.updatedAt>0)this.updatedAt=saved.updatedAt;
      }
    }}catch{}
  }
  private async key(signal:AbortSignal):Promise<string|undefined>{
    signal.throwIfAborted();
    const auth=await this.runtime()?.getAuth('openrouter',{signal});
    if(auth?.auth.baseUrl&&new URL(auth.auth.baseUrl).origin!=='https://openrouter.ai')throw new Error('DocFoo decision routing requires a direct OpenRouter connection.');
    const key=auth?.auth.apiKey??await openRouterEnvironmentKey();signal.throwIfAborted();return key;
  }
  async status():Promise<DocfooDecisionState>{
    let configured=false,error:string|undefined;
    try{configured=!!await this.key(AbortSignal.any([this.lifetime.signal,AbortSignal.timeout(5000)]));}
    catch{error='OpenRouter connection is unavailable. Reconnect a direct OpenRouter account in Providers; decision routing falls back until then.';}
    return {model:this.selected(),models:this.models.map(row=>({...row})),configured,updatedAt:this.updatedAt,...(error?{error}:{})};
  }
  validate(model: unknown): asserts model is string {
    if(!validDecisionModelId(model)||!this.models.some(row=>row.id===model)&&model!==this.selected())throw new Error('Choose a decision model from the OpenRouter list. Refresh it if needed.');
  }
  refresh():Promise<DocfooDecisionState>{
    if(this.refreshing)return this.refreshing;
    const pending=(async()=>{
      const response=await this.request('https://openrouter.ai/api/v1/models?output_modalities=decisions',{redirect:'error',signal:AbortSignal.any([this.lifetime.signal,AbortSignal.timeout(15000)]),headers:{Accept:'application/json'}});
      const body=await responseText(response,2_000_000);
      if(!response.ok)throw new Error(`OpenRouter decision-model catalogue returned HTTP ${response.status}.`);
      const raw=JSON.parse(body),models=decisionModels(raw);
      if(typeof object(raw).total_count==='number'&&Number(object(raw).total_count)>(object(raw).data as unknown[]).length)throw new Error('OpenRouter returned an incomplete decision-model catalogue. The previous list was retained.');
      const updatedAt=Date.now(),temp=`${this.cacheFile}.${randomUUID()}.tmp`;
      try{writeFileSync(temp,JSON.stringify({models,updatedAt}),{mode:0o600,flag:'wx',flush:true});renameSync(temp,this.cacheFile);}finally{rmSync(temp,{force:true});}
      this.models=models;this.updatedAt=updatedAt;return this.status();
    })();
    this.refreshing=pending;void pending.finally(()=>{if(this.refreshing===pending)this.refreshing=undefined;}).catch(()=>{});return pending;
  }
  async prepare(signal:AbortSignal):Promise<DocfooDecisionConnection>{
    const combined=AbortSignal.any([signal,this.lifetime.signal,AbortSignal.timeout(5000)]);
    let key:string|undefined;
    try{key=await this.key(combined);}catch{signal.throwIfAborted();this.lifetime.signal.throwIfAborted();}
    return {env:{OPENROUTER_API_KEY:key??''},secrets:key?[key]:[],disabled:!key};
  }
  async shutdown():Promise<void>{this.lifetime.abort();await this.refreshing?.catch(()=>{});}
}
