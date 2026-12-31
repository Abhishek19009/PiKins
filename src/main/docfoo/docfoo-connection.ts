import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DocfooModelOption } from '../../shared/docfoo/docfoo.js';
import { modelThinkingLevels } from '../../shared/agents/bot-selection.js';

const supported=new Set(['openai-completions','openai-responses','anthropic-messages','google-generative-ai','openai-codex-responses']);
const nativeOAuth=(model:{provider:string;api:string})=>model.provider==='openai-codex'&&model.api==='openai-codex-responses';
export function docfooOffWarning(model:{provider:string;api:string;reasoning:boolean;thinkingLevelMap?:Parameters<typeof modelThinkingLevels>[0]['thinkingLevelMap'];compat?:object}):string|undefined {
  if(!model.reasoning)return;
  const levels=modelThinkingLevels(model);
  if(!levels.includes('off'))return `Off is not supported by this model; Pi uses ${levels[0]??'the model default'} thinking instead. Choose another model to disable thinking.`;
  const format=model.compat&&'thinkingFormat' in model.compat?model.compat.thinkingFormat:undefined;
  if(model.api==='openai-completions'&&['opencode','opencode-go'].includes(model.provider)&&!format&&typeof model.thinkingLevelMap?.off!=='string')return 'Off is requested, but this model’s Pi metadata has no explicit thinking-disable parameter. Provider-side thinking is not guaranteed to be off.';
}
export interface DocfooConnection { model: string; env: NodeJS.ProcessEnv; secrets: string[]; close():Promise<void>; }
export interface DocfooConnections {
  options():DocfooModelOption[];
  preferred():string|null;
  prepare(key:string,signal:AbortSignal):Promise<DocfooConnection>;
}
export function docfooConnections(runtime:()=>ModelRuntime|null,directory:string,preferred:()=>string|null,overridden:(key:string)=>boolean=()=>false):DocfooConnections {
  const models=()=>{const api=runtime();return (api?.getAvailableSnapshot()??[]).filter(model=>supported.has(model.api)&&(nativeOAuth(model)||!api!.isUsingOAuth(model.provider)&&!api!.isUsingSubscription(model.provider))).sort((a,b)=>(a.cost.input+a.cost.output)-(b.cost.input+b.cost.output));};
  return {
    options:()=>models().map(model=>({key:`${model.provider}/${model.id}`,name:model.name,provider:model.provider,vision:model.input.includes('image'),levels:modelThinkingLevels(model),...(docfooOffWarning(model)?{offWarning:docfooOffWarning(model)}:{}),...(overridden(`${model.provider}/${model.id}`)?{overridden:true}:{})})),
    preferred,
    async prepare(key,signal){
      signal.throwIfAborted();const api=runtime(),model=models().find(item=>`${item.provider}/${item.id}`===key);
      if(!api||!model)throw new Error('Choose a supported connected model in DocFoo’s space (API key or ChatGPT/Codex sign-in). Connections are managed in Settings & providers.');
      const result=await api.getAuth(model,{signal});signal.throwIfAborted();
      if(!result?.auth.apiKey)throw new Error('Your model connection is not ready. Reconnect it in Settings & providers.');
      const endpoint=new URL(result.auth.baseUrl||model.baseUrl);
      if(!(endpoint.protocol==='https:'||endpoint.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname))||endpoint.username||endpoint.password||endpoint.search)throw new Error('This model connection needs an unsupported endpoint configuration. Choose another connected model.');
      const env:NodeJS.ProcessEnv={PIKINS_DOCFOO_API_KEY:result.auth.apiKey,PI_OFFLINE:'1'},headers:Record<string,string>={};
      const secrets=[result.auth.apiKey];let index=0;
      for(const [name,value] of Object.entries({...model.headers,...result.auth.headers})){
        if(typeof value!=='string'||!value)continue;
        if(!/^[a-zA-Z0-9!#$%&'*+.^_`|~-]+$/.test(name))throw new Error('Unsupported model connection header.');
        const variable=`PIKINS_DOCFOO_HEADER_${index++}`;env[variable]=value;headers[name]=`$${variable}`;
        if(!/^(accept|content-type|user-agent|anthropic-version|anthropic-beta)$/i.test(name))secrets.push(value);
      }
      await mkdir(directory,{recursive:true});const agent=await mkdtemp(path.join(directory,'request-'));
      try {
        const {id,name,api:transport,reasoning,thinkingLevelMap,input,cost,contextWindow,maxTokens,compat}=model;
        const provider=model.provider==='inferx'?'pikins-inferx':model.provider;
        if(model.provider==='inferx')env.INFERX_API_KEY='';
        await writeFile(path.join(agent,'models.json'),JSON.stringify({providers:{[provider]:{
          baseUrl:endpoint.href,api:transport,apiKey:'$PIKINS_DOCFOO_API_KEY',headers,
          models:[{id,name,reasoning,thinkingLevelMap,input,cost,contextWindow,maxTokens,compat}],
        }}}),{mode:0o600});
        env.DOCFOO_AGENT_DIR=agent;
        return {model:`${provider}/${id}`,env,secrets,close:()=>rm(agent,{recursive:true,force:true})};
      } catch(error){await rm(agent,{recursive:true,force:true});throw error;}
    },
  };
}
