import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Composio } from '@composio/core';
import { getComposioEnvironmentKey } from '../dist/main/integrations/composio/composio-key.js';
import { ComposioService } from '../dist/main/integrations/composio/composio.js';
import { Store } from '../dist/main/storage/store.js';
import { Approvals } from '../dist/main/security/approvals.js';
const key=getComposioEnvironmentKey();
if(!key){console.log('COMPOSIO_METADATA_SKIPPED: COMPOSIO_API_KEY unavailable');process.exit(2);}
const api=new Composio({apiKey:key,allowTracking:false,disableVersionCheck:true,logLevel:'silent'});
const root=mkdtempSync(path.join(os.tmpdir(),'pikins-composio-metadata-'));
const store=new Store(root),service=new ComposioService(store,new Approvals(store),{api,openExternal:async()=>{throw new Error('No OAuth in metadata test');}});
let resumedService=null,sessionId=null;
try{
  const catalog=await service.searchCatalog('hackernews');
  const accounts=await service.accounts();
  const tools=await service.tools('hackernews');
  const read=tools.find(t=>t.access==='read');
  if(!read)throw new Error('No read-only fixture tool');
  const grant=await service.grant(store.data.activeBotId,'hackernews','noauth',[read.slug]);
  const found=await service.find(store.data.activeBotId,read.slug);
  sessionId=grant.sessionId;service.dispose();
  resumedService=new ComposioService(store,new Approvals(store),{api,openExternal:async()=>{throw new Error('No OAuth in metadata test');}});
  const resumed=await resumedService.find(store.data.activeBotId,read.slug);
  const reused=grant.sessionId===sessionId;
  const success=catalog.items.some(t=>t.slug==='hackernews')&&Array.isArray(accounts)&&!!sessionId&&found.includes(read.slug)&&resumed.includes(read.slug)&&reused;
  console.log('COMPOSIO_METADATA_RESULT',JSON.stringify({catalog:catalog.items.length,accountStatusLoaded:true,toolkitTools:tools.length,scopedMcpListed:found.includes(read.slug),sessionReused:reused,success}));
  if(!success)process.exitCode=1;
}catch(e){console.log('COMPOSIO_METADATA_FAILED',e instanceof Error?e.name:'Unknown');process.exitCode=1;}
finally{service.dispose();resumedService?.dispose();if(store.data.composio.grants[0]?.sessionId)await api.sessions.delete(store.data.composio.grants[0].sessionId).catch(()=>{});if(sessionId&&sessionId!==store.data.composio.grants[0]?.sessionId)await api.sessions.delete(sessionId).catch(()=>{});await store.close();rmSync(root,{recursive:true,force:true});}
