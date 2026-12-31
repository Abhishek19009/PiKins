import { randomUUID } from "node:crypto";
import { Composio, SessionPreset } from "@composio/core";
import { Type } from "typebox";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { Bot, ComposioAccount, ComposioAudit, ComposioGrant, ComposioStatus, ComposioToolkit, ComposioToolInfo } from "../../../shared/contracts/ipc.js";
import type { PluginProvider, PluginTool } from "../../skills/plugins.js";
import type { Approvals } from "../../security/approvals.js";
import { Store } from "../../storage/store.js";
import { classifyTool, granted, safePreview, validateGrantTools, approvedMcpDestination } from "./composio-policy.js";
import { ComposioMcpBridge } from "./composio-mcp.js";
import { getComposioEnvironmentKey, getComposioEnvironmentKeyAsync } from "./composio-key.js";
import { redactSecrets } from "../../security/redact.js";
import type { ComposioKeyStore } from './composio-secret.js';

const text = (value: string) => ({ content: [{ type: "text" as const, text: value.slice(0, 12000) }], details: {} });
const SLUG = /^[a-z][a-z0-9_-]{1,90}$/;
const TOOL = /^[A-Z][A-Z0-9_]{2,160}$/;
const REQUEST_TIMEOUT = 120_000;
const MAX_AUDIT = 500;
type Api = Composio;
type Mcp = Pick<ComposioMcpBridge, "tools" | "call" | "close" | "usedAt">;
type BridgeFactory = (url: string, headers: Record<string, string>) => Promise<Mcp>;

export class ComposioService implements PluginProvider {
  readonly id = "composio";
  onChange: () => void = () => {};
  onAvailabilityChanged: () => void = () => {};
  onAlert: (message: string) => void = () => {};
  private api: Api | null;
  private key?:string;
  private source?:'saved'|'environment';
  private readonly keyStore?:ComposioKeyStore;
  private readonly clientFactory:(key:string)=>Api;
  private configuring=false;
  private keyRecoveryPending=false;
  private disposed=false;
  private environmentInitialization?: Promise<void>;
  private readonly bridges = new Map<string, {bridge: Mcp; sessionId: string}>();
  private readonly opening = new Map<string, Promise<Mcp>>();
  private readonly inFlight = new Map<string, Set<AbortController>>();
  private readonly cache = new Map<string, {time:number; tools:ComposioToolInfo[]}>();
  private readonly bridgeFactory: BridgeFactory;
  private readonly openExternal: (url:string) => Promise<void>;
  private error: string | undefined;
  private accountsRevision = 0;

  constructor(private store: Store, private approvals: Approvals, options: {
    openExternal:(url:string)=>Promise<void>;
    api?: Api;
    bridgeFactory?: BridgeFactory;
    keyStore?:ComposioKeyStore;
    environmentKey?:()=>string|undefined;
    deferEnvironment?:boolean;
    clientFactory?:(key:string)=>Api;
  }) {
    this.openExternal=options.openExternal;
    this.bridgeFactory=options.bridgeFactory??((url,headers)=>ComposioMcpBridge.connect(url,headers));
    this.keyStore=options.keyStore;
    this.clientFactory=options.clientFactory??(key=>new Composio({apiKey:key,allowTracking:false,disableVersionCheck:true,logLevel:'silent',dangerouslyAllowAutoUploadDownloadFiles:false}));
    if(!options.api){
      try{this.keyStore?.recover(this.data().keyRevision);this.key=this.keyStore?.read();if(this.key)this.source='saved';}
      catch{this.keyRecoveryPending=true;this.error='The saved Composio key could not be unlocked. Reconnect Composio in Settings & providers on this computer.';}
      if(!this.key&&!this.error){this.key=options.deferEnvironment?process.env.COMPOSIO_API_KEY:(options.environmentKey??getComposioEnvironmentKey)();if(this.key)this.source='environment';}
    }
    this.api=options.api??(this.key?this.clientFactory(this.key):null);
  }
  initializeEnvironment(): Promise<void> {
    if (this.key || this.api || this.error || this.keyRecoveryPending || this.disposed) return Promise.resolve();
    return this.environmentInitialization ??= getComposioEnvironmentKeyAsync().then(key => {
      if (!key || this.key || this.api || this.error || this.keyRecoveryPending || this.configuring || this.disposed) return;
      this.key=key;this.source='environment';this.api=this.clientFactory(key);this.onAvailabilityChanged();this.changed();
    }).catch(() => {  });
  }
  status(): ComposioStatus {return {configured:!!this.api,source:this.source,error:this.error,grantCount:this.data().grants.length,accountsRevision:this.accountsRevision};}
  async configureKey(value:unknown):Promise<void> {
    if(typeof value!=='string'||!value.trim()||value.trim().length>10000||/\s/.test(value.trim()))throw new Error('Enter a valid Composio project API key.');
    if(!this.keyStore)throw new Error('Secure Composio setup is unavailable. Use COMPOSIO_API_KEY instead.');
    if(this.disposed)throw new Error('Composio is closing.');
    if(this.configuring||this.inFlight.size||this.opening.size)throw new Error('Wait for Composio requests to finish before changing its key.');
    this.configuring=true;
    try{
      const key=value.trim();let client:Api;
      try{client=this.clientFactory(key);await client.getClient().toolkits.list({limit:1});}
      catch{throw new Error('Could not verify the Composio key. Check the key, network and project permissions, then retry.');}
      if(this.disposed)throw new Error('Composio is closing.');
      const staged=this.keyStore.stage(key),changedProject=this.key!==key,oldGrants=[...this.data().grants];
      try{
        await this.store.transaction(() => {
          this.data().keyRevision=staged.revision;
          if(changedProject){this.data().grants=[];this.data().userId=randomUUID();}
        });
      }catch{
        this.keyRecoveryPending=true;
        this.error='Composio settings were not acknowledged. The previous connection is unchanged in this session. Restart PiKins to recover the saved project state before changing its key again.';
        this.changed();throw new Error(this.error);
      }
      if(changedProject)for(const grant of oldGrants)this.revokeActive(grant);
      try{staged.commit();}catch{
        this.api=null;this.key=undefined;this.source=undefined;this.cache.clear();this.keyRecoveryPending=true;
        this.error='Composio key activation did not finish. Restart PiKins to recover the encrypted key before using Composio.';
        this.onAvailabilityChanged();this.changed();throw new Error(this.error);
      }
      this.api=this.disposed?null:client;this.key=key;this.source='saved';this.cache.clear();this.keyRecoveryPending=false;this.clearError();this.onAvailabilityChanged();this.accountsRevision++;this.changed();
    }finally{this.configuring=false;}
  }
  private data() {return this.store.data.composio!;}
  private requireApi():Api {
    if(this.disposed)throw new Error('Composio is closing.');
    if(this.configuring)throw new Error('Wait for the Composio key change to finish.');
    if(!this.api)throw new Error(this.error??"Connect Composio in Settings & providers → Composio, or set COMPOSIO_API_KEY and restart PiKins.");return this.api;
  }
  private changed():void {this.onChange();}
  private fail(error:unknown): Error {
    if(this.keyRecoveryPending)return new Error(this.error??'Composio key recovery requires restarting PiKins.');
    const status=error&&typeof error==='object'&&'status' in error?Number(error.status):0;
    const name=error instanceof Error?error.name.replace(/[^a-zA-Z0-9_]/g,'').slice(0,50):'Error';
    const message=status===401||status===403?'Composio rejected this key or project access. Reconnect Composio in Settings & providers.':`Composio request failed (${name}). Check connection, project permissions and retry.`;
    if(this.error!==message)this.onAlert(message);
    this.error=message;this.changed();
    return new Error(this.error);
  }
  private clearError():void {if(this.error&&!this.keyRecoveryPending){this.error=undefined;this.changed();}}
  private audit(botId:string, toolkit:string, accountLabel:string, tool:string, status:ComposioAudit['status'], summary:string,persist=true):void|Promise<void> {
    const item={id:randomUUID(),botId,toolkit:redactSecrets(toolkit).slice(0,90),accountLabel:redactSecrets(accountLabel).slice(0,70),tool:redactSecrets(tool).slice(0,160),at:Date.now(),status,summary:redactSecrets(summary).slice(0,140)};
    const append=()=>{this.data().audit.push(item);this.data().audit=this.data().audit.slice(-MAX_AUDIT);};
    if(persist)return this.store.transaction(append).then(()=>this.changed());
    append();
  }
  async searchCatalog(query:string, cursor?:string, category?:string):Promise<{items:ComposioToolkit[];nextCursor:string|null}> {
    const api=this.requireApi(),search=query.trim().slice(0,100);
    if(search && search.length<3) return {items:[],nextCursor:null};
    try {
      const response=await api.getClient().toolkits.list({limit:48,search:search||undefined,category:category?.slice(0,80)||undefined,cursor,sort_by:"usage"});
      this.clearError();
      return {items:response.items.map(t=>({slug:t.slug,name:t.name,description:(t.meta?.description??"").slice(0,220),logo:t.meta?.logo,categories:(t.meta?.categories??[]).map(c=>c.name),noAuth:t.no_auth??false})),nextCursor:response.next_cursor??null};
    }catch(e){throw this.fail(e);}
  }
  async accounts():Promise<ComposioAccount[]> {
    const api=this.requireApi();const result:ComposioAccount[]=[];let cursor:string|undefined;
    try {
      for(let page=0;page<20;page++){
        const response=await api.connectedAccounts.list({userIds:[this.data().userId],limit:100,cursor});
        for(const item of response.items) result.push({id:item.id,toolkit:item.toolkit.slug,alias:item.alias??"",displayName:String((item.state as {val?:{displayName?:unknown}}|undefined)?.val?.displayName??"").slice(0,120),status:item.isDisabled?"INACTIVE":item.status});
        if(!response.nextCursor)break;cursor=response.nextCursor;
      }
      this.clearError();return result;
    }catch(e){throw this.fail(e);}
  }
  async tools(toolkit:string):Promise<ComposioToolInfo[]> {
    if(!SLUG.test(toolkit))throw new Error("Invalid toolkit.");
    const cached=this.cache.get(toolkit);if(cached&&Date.now()-cached.time<10*60_000)return cached.tools;
    const api=this.requireApi(),items:ComposioToolInfo[]=[];let cursor:string|undefined;
    try {
      for(let page=0;page<12;page++){
        const response=await api.getClient().tools.list({toolkit_slug:toolkit,limit:100,cursor,toolkit_versions:"latest"});
        for(const tool of response.items){
          if(tool.is_deprecated||tool.toolkit.slug!==toolkit)continue;
          const tags=tool.tags??[];
          items.push({slug:tool.slug,name:tool.name,description:(tool.description??"").slice(0,500),tags,access:classifyTool(tags)});
        }
        if(!response.next_cursor)break;cursor=response.next_cursor;
      }
      this.cache.set(toolkit,{time:Date.now(),tools:items});this.clearError();return items;
    }catch(e){throw this.fail(e);}
  }
  async connect(toolkit:string, botId?:string, alias?:string, signal?:AbortSignal):Promise<string> {
    if(!SLUG.test(toolkit))throw new Error("Invalid toolkit.");
    const api=this.requireApi();
    try{
      const info=await api.getClient().toolkits.list({search:toolkit,limit:100});
      const entry=info.items.find(t=>t.slug===toolkit);
      if(!entry)throw new Error("Unknown toolkit.");
      if(entry.no_auth)return "This toolkit needs no sign-in. Ask the user to grant its public tools to this bot in Plugins.";
    }catch(e){throw this.fail(e);}
    if(botId){
      const bot=this.store.bot(botId);
      const accepted=await this.approvals.request(botId,"composio:connect",`Open Composio sign-in for ${toolkit} requested by ${bot.name}; no bot account access is granted automatically.`,signal);
      if(!accepted){await this.audit(botId,toolkit,"(not connected)","connect","denied","Connection proposal declined or expired");return "Connection proposal declined or expired. Do not retry without user request.";}
    }
    if(signal?.aborted)throw new Error("Connection request cancelled.");
    try {
      await api.toolkits.get(toolkit);
      const authSession=await api.sessions.create(this.data().userId,{toolkits:{enable:[toolkit]},manageConnections:{enable:false},sandbox:{enable:false}});
      const request=await authSession.authorize(toolkit,alias?{alias:alias.slice(0,70)}:undefined);
      if(!request.redirectUrl)throw new Error("Composio did not provide a sign-in link.");
      const destination=approvedMcpDestination(request.redirectUrl);
      if(!["connect.composio.dev","backend.composio.dev"].includes(destination.hostname))throw new Error("Unexpected Composio sign-in host.");
      if(signal?.aborted)throw new Error("Connection request cancelled.");
      await this.openExternal(destination.href);
      if(botId)await this.audit(botId,toolkit,"(not connected)","connect","approved","Connection link opened; awaiting user sign-in");
      void request.waitForConnection(REQUEST_TIMEOUT).then(()=>{this.clearError();this.onAlert(`Connected ${toolkit}. Choose account and bot permissions in Plugins.`);this.accountsRevision++;this.changed();},()=>{this.onAlert(`${toolkit} sign-in was not completed. Retry from Plugins when ready.`);this.changed();}).finally(()=>{void authSession.delete().catch(()=>{});});
      this.clearError();this.accountsRevision++;this.changed();return "Opened secure sign-in in the system browser. Once connected, choose the account and tools for each bot in Plugins. No grant was made automatically.";
    }catch(e){throw this.fail(e);}
  }
  async grant(botId:string,toolkit:string,accountId:string,requested:string[]):Promise<ComposioGrant> {
    if(botId==='builtin-docfoo')throw new Error('DocFoo cannot be granted external tools.');
    this.store.availableBot(botId);
    const toolCatalog=await this.tools(toolkit), selected=validateGrantTools(toolkit,requested,toolCatalog);
    const accounts=await this.accounts();
    let account=accounts.find(a=>a.id===accountId&&a.toolkit===toolkit&&a.status==="ACTIVE");
    if(accountId==="noauth"){
      const results=await this.requireApi().getClient().toolkits.list({search:toolkit,limit:100});
      const tk=results.items.find(t=>t.slug===toolkit);
      if(!tk?.no_auth)throw new Error("This toolkit requires a connected account.");
      account={id:"noauth",toolkit,alias:"Public",displayName:"",status:"ACTIVE"};
    }
    if(!account)throw new Error("Choose an active account belonging to this local user.");
    this.store.availableBot(botId);
    const label=(account.alias||`${toolkit} · ${account.id.slice(-7)}`).slice(0,70);
    const old=this.data().grants.find(g=>g.botId===botId&&g.toolkit===toolkit&&g.accountId===accountId);
    if(old){
      const previous={...old};
      await this.store.transaction(() => {this.store.availableBot(botId);if(!this.data().grants.includes(old))throw new Error('This grant was removed. Reopen its permissions.');old.tools=selected;old.accountLabel=label;old.sessionId=null;old.updatedAt=Math.max(Date.now(),old.updatedAt+1);});
      this.revokeActive(previous);this.changed();return old;
    }
    const item:ComposioGrant={id:randomUUID(),botId,toolkit,accountId,accountLabel:label,tools:selected,sessionId:null,updatedAt:Date.now()};
    await this.store.transaction(() => {this.store.availableBot(botId);if(this.data().grants.some(grant=>grant.botId===botId&&grant.toolkit===toolkit&&grant.accountId===accountId))throw new Error('This grant was created concurrently. Reopen its permissions.');this.data().grants.push(item);});this.changed();return item;
  }
  async revokeGrant(id:string):Promise<void> {
    const grant=this.data().grants.find(g=>g.id===id);if(!grant)throw new Error("Unknown grant.");
    this.store.availableBot(grant.botId);
    await this.store.transaction(() => {
      this.store.availableBot(grant.botId);
      this.data().grants=this.data().grants.filter(g=>g.id!==id);
      this.audit(grant.botId,grant.toolkit,grant.accountLabel,'grant','blocked','Bot access revoked',false);
    });
    this.revokeActive(grant);this.changed();
  }
  async disconnect(accountId:string):Promise<void> {
    for(const grant of [...this.data().grants])if(grant.accountId===accountId)await this.revokeGrant(grant.id);
    const account=(await this.accounts()).find(a=>a.id===accountId);
    if(!account)throw new Error("Account is not linked to this app user.");
    try {await this.requireApi().connectedAccounts.delete(accountId);this.clearError();this.accountsRevision++;this.changed();}
    catch(e){throw this.fail(e);}
  }
  async forgetBot(botId:string,removed?:ComposioGrant[]):Promise<void> {
    if(removed){for(const grant of removed)this.revokeActive(grant);this.changed();return;}
    for(const grant of [...this.data().grants])if(grant.botId===botId)await this.revokeGrant(grant.id);
  }
  private revokeActive(grant:ComposioGrant):void {
    this.approvals.cancelWhere(a=>a.botId===grant.botId&&a.tool.startsWith(`composio:${grant.id}:`));
    for(const controller of this.inFlight.get(grant.id)??[])controller.abort();this.inFlight.delete(grant.id);
    const handle=this.bridges.get(grant.id);this.bridges.delete(grant.id);if(handle)void handle.bridge.close();
    this.opening.delete(grant.id);
    if(grant.sessionId&&this.api)void this.api.sessions.delete(grant.sessionId).catch(()=>{});
  }
  async find(botId:string,query:string,toolkit?:string):Promise<string> {
    const grants=this.data().grants.filter(g=>g.botId===botId&&(!toolkit||g.toolkit===toolkit));
    if(!grants.length)return "No Composio accounts/tools granted to this bot. Ask the user to connect an app and grant access in Plugins.";
    const needle=query.toLowerCase().slice(0,120).trim();
    const found:Array<{grantId:string;account:string;tool:string;description:string;inputSchema:unknown;access:string}>=[];
    for(const grant of grants){
      const catalog=await this.tools(grant.toolkit);
      const candidates=catalog.filter(item=>grant.tools.includes(item.slug)&&(!needle||needle.split(/\s+/).some(word=>`${item.slug} ${item.description}`.toLowerCase().includes(word))));
      if(!candidates.length)continue;
      const remote=await this.bridgeFor(grant),listed=await remote.tools();
      for(const item of candidates){
        const mcp=listed.find(t=>t.name===item.slug);if(!mcp)continue;
        found.push({grantId:grant.id,account:grant.accountLabel,tool:item.slug,description:item.description.slice(0,180),inputSchema:mcp.inputSchema,access:item.access});
        if(found.length>=5)break;
      }
      if(found.length>=5)break;
    }
    if(!found.length)return "No granted tool matched. Try another query or ask user for additional tool permission.";
    const visible:typeof found=[];
    for(const item of found){
      if(JSON.stringify({tools:[...visible,item]}).length>11000)break;
      visible.push(item);
    }
    return visible.length?JSON.stringify({tools:visible,truncated:visible.length<found.length}):JSON.stringify({tools:[],error:"Tool schema too large to display; narrow the search or ask the user to choose another tool."});
  }
  async execute(botId:string,grantId:string,toolSlug:string,args:Record<string,unknown>,signal?:AbortSignal):Promise<string> {
    this.requireApi();
    const grant=this.data().grants.find(g=>g.id===grantId);
    if(!granted(grant,botId,grant?.accountId??"",toolSlug)||!TOOL.test(toolSlug)){
      await this.audit(botId,grant?.toolkit??"unknown",grant?.accountLabel??"(none)",String(toolSlug).slice(0,160),"blocked","Tool/account was not granted to this bot");
      throw new Error("Tool/account is not granted to this bot.");
    }
    const item=(await this.tools(grant!.toolkit)).find(t=>t.slug===toolSlug);
    if(!item)throw new Error("Tool has been removed from this toolkit.");
    if(JSON.stringify(args).length>100_000)throw new Error("Tool arguments are too large.");
    const revision=grant!.updatedAt,accountId=grant!.accountId;
    const current=()=>this.data().grants.find(g=>g.id===grantId&&g.botId===botId&&g.accountId===accountId&&g.updatedAt===revision&&g.tools.includes(toolSlug));
    if(!current())throw new Error("Grant was changed before tool execution.");
    const label=grant!.accountLabel;
    if(item.access==="write"){
      const okay=await this.approvals.request(botId,`composio:${grantId}:${toolSlug}`,`${grant!.toolkit} / ${label} · ${toolSlug}\nArguments: ${safePreview(args)}`,signal);
      await this.audit(botId,grant!.toolkit,label,toolSlug,okay?"approved":"denied",okay?"Human approval granted":"Human approval declined or expired");
      if(!okay)return "Action declined or approval expired. Do not retry without the user.";
    }
    if(signal?.aborted||!current())throw new Error("Grant was revoked or request cancelled before execution.");
    const controller=new AbortController();let running=this.inFlight.get(grantId);if(!running){running=new Set();this.inFlight.set(grantId,running);}running.add(controller);
    const abort=()=>controller.abort();signal?.addEventListener("abort",abort,{once:true});if(signal?.aborted)controller.abort();
    try {
      const remote=await this.bridgeFor(grant!),tools=await remote.tools();
      if(!tools.some(t=>t.name===toolSlug)||!current()||controller.signal.aborted)throw new Error("Tool is no longer available to this bot.");
      const output=await remote.call(toolSlug,args,controller.signal);
      if(!current()||controller.signal.aborted)throw new Error("Grant revoked while Composio was processing this call; check account before retrying.");
      await this.audit(botId,grant!.toolkit,label,toolSlug,"success","MCP tool completed");return output;
    }catch(e){await this.audit(botId,grant!.toolkit,label,toolSlug,"failed","MCP tool failed; verify external state before retrying");throw new Error(`${this.fail(e).message} Do not automatically retry; the external action may already have occurred.`);}
    finally{signal?.removeEventListener("abort",abort);running.delete(controller);if(!running.size)this.inFlight.delete(grantId);}
  }
  private async bridgeFor(grant:ComposioGrant):Promise<Mcp> {
    const active=this.bridges.get(grant.id);if(active&&active.sessionId===grant.sessionId)return active.bridge;
    const inflight=this.opening.get(grant.id);if(inflight)return inflight;
    const promise=this.openBridge(grant);this.opening.set(grant.id,promise);
    try{return await promise;}finally{if(this.opening.get(grant.id)===promise)this.opening.delete(grant.id);}
  }
  private async openBridge(grant:ComposioGrant):Promise<Mcp> {
    const api=this.requireApi(),revision=grant.updatedAt;
    try {
      let session;
      if(grant.sessionId){
        session=await api.sessions.use(grant.sessionId,{mcp:true});
        const config=session.config as unknown as {toolkits?:{enabled?:string[]};tools?:Record<string,{enabled?:string[]}>;connectedAccounts?:Record<string,string[]>;sandbox?:{enable?:boolean}};
        const pinned=grant.accountId==="noauth"||config.connectedAccounts?.[grant.toolkit]?.length===1&&config.connectedAccounts[grant.toolkit]![0]===grant.accountId;
        const scoped=config.toolkits?.enabled?.length===1&&config.toolkits.enabled[0]===grant.toolkit&&grant.tools.every(t=>config.tools?.[grant.toolkit]?.enabled?.includes(t))&&config.tools?.[grant.toolkit]?.enabled?.length===grant.tools.length;
        if(!scoped||!pinned){void api.sessions.delete(grant.sessionId).catch(()=>{});session=undefined;await this.store.transaction(() => {grant.sessionId=null;});}
      }
      if(!session){
        const connectedAccounts=grant.accountId==="noauth"?undefined:{[grant.toolkit]:[grant.accountId]};
        session=await api.sessions.create(this.data().userId,{toolkits:{enable:[grant.toolkit]},tools:{[grant.toolkit]:{enable:grant.tools}},connectedAccounts,sessionPreset:SessionPreset.DIRECT_TOOLS,manageConnections:{enable:false},sandbox:{enable:false},mcp:true});
        if(!this.data().grants.includes(grant)||revision!==grant.updatedAt){void session.delete().catch(()=>{});throw new Error("Grant changed while opening MCP.");}
        const sessionId=session.sessionId;await this.store.transaction(() => {if(!this.data().grants.includes(grant)||revision!==grant.updatedAt)throw new Error('Grant changed while opening MCP.');grant.sessionId=sessionId;});
      }
      approvedMcpDestination(session.mcp.url);
      if(session.sandbox?.enable!==false){void session.delete().catch(()=>{});throw new Error("Composio session did not disable remote sandbox tools.");}
      if(!session.mcp.headers)throw new Error("Composio did not provide MCP authorization headers.");
      const bridge=await this.bridgeFactory(session.mcp.url,session.mcp.headers);
      if(!this.data().grants.includes(grant)||revision!==grant.updatedAt){await bridge.close();throw new Error("Grant revoked while opening MCP.");}
      this.bridges.set(grant.id,{bridge,sessionId:session.sessionId});this.clearError();return bridge;
    }catch(e){throw this.fail(e);}
  }
  sweep():void {const now=Date.now();for(const [id,handle] of this.bridges)if(now-handle.bridge.usedAt>5*60_000&&!this.inFlight.has(id)){this.bridges.delete(id);void handle.bridge.close();}}
  toolsForBot(bot:Bot):PluginTool[]{
    const output:PluginTool[]=[];
    if(!this.api)return output;
    output.push({access:"read",description:"Search the public Composio app catalog",definition:defineTool({name:"composio_catalog_search",label:"Search apps",description:"Search Composio app/toolkit names. A connection and a user-granted account/tool permission are required before using an app.",parameters:Type.Object({query:Type.String()}),execute:async(_id,p)=>{
      try {if(p.query.trim().length<3)return text("Search requires at least three characters.");return text(JSON.stringify((await this.searchCatalog(p.query)).items.slice(0,12)));}catch(e){return text(e instanceof Error?e.message:"Composio unavailable.");}
    }})});
    output.push({access:"read",description:"Suggest a connection",definition:defineTool({name:"composio_request_connection",label:"Request app connection",description:"Suggest opening a Composio sign-in link in the user's system browser. Human confirmation required. Never grants bot access automatically.",parameters:Type.Object({toolkit:Type.String()}),execute:async(_id,p,signal)=>{
      try{return text(await this.connect(p.toolkit,bot.id,undefined,signal));}catch(e){return text(e instanceof Error?e.message:"Connection unavailable.");}
    }})});
    output.push({access:"read",description:"Discover granted tools",definition:defineTool({name:"composio_find_tools",label:"Find enabled app tools",description:"Search only app/account tools explicitly granted to this bot. Returns grant IDs and argument schemas.",parameters:Type.Object({query:Type.String(),toolkit:Type.Optional(Type.String())}),execute:async(_id,p)=>{
      try{return text(await this.find(bot.id,p.query,p.toolkit));}catch(e){return text(e instanceof Error?e.message:"Composio unavailable.");}
    }})});
    output.push({access:"read",description:"Execute granted tool (internally gates writes)",definition:defineTool({name:"composio_execute_tool",label:"Use app tool",description:"Execute exactly one Composio tool on one granted account. Mutating or unknown-effect tools require human approval. Use composio_find_tools first.",parameters:Type.Object({grantId:Type.String(),toolSlug:Type.String(),arguments:Type.Record(Type.String(),Type.Unknown())}),execute:async(_id,p,signal)=>{
      try {return text(await this.execute(bot.id,p.grantId,p.toolSlug,p.arguments as Record<string,unknown>,signal));}
      catch(e){return text(e instanceof Error?e.message:"Composio tool failed.");}
    }})});
    return output;
  }
  dispose():void {this.disposed=true;for(const controllers of this.inFlight.values())for(const controller of controllers)controller.abort();this.inFlight.clear();for(const handle of this.bridges.values())void handle.bridge.close();this.bridges.clear();}
}
