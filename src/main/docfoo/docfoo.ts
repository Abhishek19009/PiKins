import { DocfooProcessRunner, DocfooTerminationError, type Configuration, type DocfooExecutor } from './docfoo-process.js';
export { invokeDocfoo, runDocfooProcess } from './docfoo-process.js';
export type { DocfooExecutor } from './docfoo-process.js';
import type { ResponseText } from '../../shared/chat/responses.js';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { docfooProgress, docfooProgressText } from './docfoo-progress.js';
import { readdir, rm, mkdtemp, rename, link, unlink } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import { stageDocfooArchive, type DocfooImportKind } from './docfoo-import.js';
import { Store } from '../storage/store.js';
import { DocfooComments, sameDocfooLibrary } from './docfoo-comments.js';
import { DocfooNotes } from './docfoo-notes.js';
import { readDocfooLibrary } from './docfoo-library.js';
import { docfooResource, readDocfooDocument, readDocfooImage, docfooMarkdownReferences, resolveDocfooReference } from './docfoo-resources.js';
export { docfooResource } from './docfoo-resources.js';
import { nearestDocfooGraph, docfooCommentPrompt, type DocfooComment, type DocfooStudyDocument } from '../../shared/docfoo/docfoo-comments.js';
import { DocfooReplays } from './docfoo-replays.js';
import { REPLAY_CAPABILITY, type DocfooReplay } from '../../shared/docfoo/docfoo-replay.js';
import { redactSecrets, redactStreamingText } from '../security/redact.js';
import { imageFormat } from '../media/media-format.js';
import { DOCFOO_ID, docfooScope, type DocfooCitation, type DocfooFigure, type DocfooJob, type DocfooQuery, type DocfooResult, type DocfooSource, type DocfooView, type DocfooCollectionView, type DocfooWork, type DocfooEvidence, type DocfooDocument, type DocfooDocumentNavigation, type DocfooLibrary, docfooCollectionName } from '../../shared/docfoo/docfoo.js';
import { installDocfoo, latestDocfooRelease, docfooReleaseUpdate, newerDocfooVersion, type InstallerIO } from './docfoo-installer.js';
import type { DocfooConnections } from './docfoo-connection.js';
import type { DocfooDecisions } from './docfoo-decision.js';
import { DOCFOO_DECISION_CAPABILITY, DEFAULT_DOCFOO_DECISION_MODEL } from '../../shared/docfoo/docfoo-decision.js';
import { applyDocfooDefaults } from '../../../pikins-model/defaults.mjs';
import type { Message } from '../../shared/contracts/ipc.js';
import { docfooTimings } from '../../shared/docfoo/docfoo-timing.js';
import { DOCFOO_QUERY_PROGRESS_CAPABILITY, parseDocfooQueryProgress, docfooQueryProgressText, type DocfooQueryProgress } from '../../shared/docfoo/docfoo-query-progress.js';
import { DOCFOO_SCAN_REASONING_CAPABILITY, docfooThinking, docfooThinkingLevels, type DocfooThinking } from '../../shared/docfoo/docfoo.js';

export interface DocfooEnvironment { library: string; directory: string; connections: DocfooConnections; decisions?: DocfooDecisions; installerIO?: InstallerIO; chatFigure?:(id:string)=>{bytes:Buffer;file:string}; }
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const message = (error: unknown) => redactSecrets(error instanceof Error ? error.message : String(error));
const stopped = () => new Error('DocFoo request stopped. Do not automatically retry.');

class DocfooScanFailure extends Error {
  constructor(detail:string,readonly cancelled:boolean){super(detail);}
}

export function docfooScanError(data:Record<string,unknown>):Error|undefined {
  if(data.partial!==true&&data.cancelled!==true)return;
  const detail=typeof data.message==='string'?data.message.trim():'';
  const page=Number.isSafeInteger(data.failedPage)&&Number(data.failedPage)>0?` on page ${data.failedPage}`:'';
  const context=`${data.cancelled===true?'Scan stopped':'Scan incomplete'}${page}. Partial output has been kept.`;
  return new DocfooScanFailure(detail?`${detail}\n\n${context}`:`${context} DocFoo did not return further error details.`,data.cancelled===true);
}

export function docfooScanBatch(data:Record<string,unknown>,inputs:readonly string[]):{completed:number;partial:boolean;failures:string[]} {
  if(!Array.isArray(data.results)||data.results.length!==inputs.length)throw new Error('DocFoo returned incomplete multi-document scan results. Update the document reader and retry.');
  const key=(file:string)=>process.platform==='win32'?path.normalize(file).toLowerCase():path.normalize(file),known=new Set(inputs.map(key)),seen=new Set<string>(),failures:string[]=[];let completed=0,partial=false;
  for(const raw of data.results){const item=object(raw);if(typeof item.file!=='string'||!known.has(key(item.file))||seen.has(key(item.file))||typeof item.ok!=='boolean')throw new Error('DocFoo returned an invalid document scan result.');seen.add(key(item.file));
    const incomplete=docfooScanError(item);partial ||= !!incomplete;
    if(item.ok&&!incomplete)completed++;else failures.push(`${path.basename(item.file)}: ${incomplete?.message??(typeof item.message==='string'&&item.message.trim()?item.message:'DocFoo did not return further error details.')}`);
  }
  return {completed,partial,failures};
}

function citations(value: unknown): DocfooCitation[] {
  return (Array.isArray(value) ? value : []).flatMap(raw => {
    const item = object(raw);
    try {
      const file = docfooScope(typeof item.file === 'string' ? item.file.replace(/\\/g, '/') : item.file), start = Number(item.line_start), end = Number(item.line_end);
      if (!/\.md$/i.test(file) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) return [];
      return [{ file, line_start: start, line_end: end }];
    } catch { return []; }
  });
}
function figures(value: unknown): DocfooFigure[] {
  return (Array.isArray(value) ? value : []).flatMap(raw => {
    const item = object(raw);
    try { const rel = docfooScope(item.path); return rel && /\.(png|jpe?g|webp|svg)$/i.test(rel) ? [{ path: rel, markdown: typeof item.markdown === 'string' ? item.markdown : undefined }] : []; } catch { return []; }
  });
}
export function docfooResult(data: Record<string, unknown>, scope: string): DocfooResult {
  if (data.scope !== scope || typeof data.answer_markdown !== 'string' || data.answer_markdown.length > 1000000) throw new Error('DocFoo returned an invalid graph or answer payload.');
  const seconds=typeof data.totalSecs==='number'&&Number.isFinite(data.totalSecs)&&data.totalSecs>=0?data.totalSecs:undefined,timings=docfooTimings(data.timings,seconds);
  return { answer: redactSecrets(data.answer_markdown), citations: citations(data.citations).filter(citation => !scope || citation.file.startsWith(`${scope}/`)), figures: figures(data.figures).filter(figure=>!scope||figure.path.startsWith(`${scope}/`)), model: String(data.model ?? ''), seconds,...(timings?{timings}:{}) };
}

export class Docfoo {
  private tail: Promise<unknown> = Promise.resolve();
  private studyBatchSignal?: AbortSignal;
  private controls = new Map<string, AbortController>();
  private jobs: DocfooJob[] = [];
  private graphs: string[] = [];
  private models: Record<string, string | null> = {};
  private ready = false;
  private missing: string[] = [];
  private error?: string;
  private collections: DocfooCollectionView[] = [];
  private resourceTree: unknown = [];
  private studyGraphs = new Map<string, string[]>();
  private work?: DocfooWork;
  private scanProgress=new Map<string,import('../../shared/docfoo/docfoo.js').DocfooProgress>();
  private latestVersion?:string;
  private updateAvailable?:boolean;
  private checkingUpdate=false;
  private updateError?:string;
  private closed = false;
  private replaySupported?: boolean;
  private decisionRoutingSupported?: boolean;
  private decisionExecutable?: string;
  private readerThinkingSupported = false;
  private queryProgressSupported?: boolean;
  private queryProgress=new Map<string,DocfooQueryProgress>();
  private queryProgressRevision=0;
  private answerRevision=0;
  private answers=new Map<string,string>();
  private admitting=new Set<string>();
  private pendingQueries=new Set<Promise<DocfooQuery>>();
  private cancelEpoch=0;
  private replayExecutable?: string;
  private replays: DocfooReplays;
  private projectionKey = '';
  private projection: Message[] = [];
  readonly comments: DocfooComments;
  readonly notes: DocfooNotes;
  private execute: DocfooExecutor;
  constructor(private store: Store, private changed: () => void, execute: DocfooExecutor | undefined = undefined, private environment?: DocfooEnvironment, private processes = new DocfooProcessRunner()) {
    this.execute=execute??this.processes.execute;
    this.replays = new DocfooReplays(path.dirname(store.file));
    try { this.replays.sweep(this.data.queries); } catch {  }
    this.comments = new DocfooComments(store, changed, {
      read: document => readDocfooDocument(document.library, document.file),
      validate: () => this.validateQuestion('Study comment'),
      concurrency: () => this.studyConcurrency,
      collections: document => this.studyCollectionOptions(document),
      run: (document, comments, signal) => this.answerComments(document, comments, signal),
    });
    this.notes = new DocfooNotes({ document: id => this.comments.state(id).document, read: document => readDocfooDocument(document.library, document.file) });
  }
  async init(): Promise<void> {
    await this.store.transaction(() => {
      this.data.collections = Object.assign(Object.create(null) as Record<string, import('../../shared/docfoo/docfoo.js').DocfooCollection>,this.data.collections??{});
      if(this.environment&&this.data.library!==this.environment.library){this.data.library=this.environment.library;this.data.scope=null;this.data.collections=Object.create(null) as Record<string, import('../../shared/docfoo/docfoo.js').DocfooCollection>;}
    });
  }
  private get data() { return this.store.data.docfoo!; }
  get installed(): boolean { return this.environment?this.data.install?.status==='installed':!!this.data.executable; }
  get installing(): boolean { return this.data.install?.status==='installing'; }
  snapshot(): DocfooView {
    const options=this.environment?.connections.options()??[];
    return {decisionRoutingSupported:this.decisionRoutingSupported,graphs:[...this.graphs],models:{...this.models},ready:this.ready,missing:[...this.missing],error:this.error,jobs:this.jobs.map(job=>({...job})),installed:this.installed,install:this.data.install?{...this.data.install}:undefined,collections:this.collections.map(item=>({...item})),modelOptions:options,answerReady:!this.environment||options.some(item=>item.key===this.data.answerModelKey),readerReady:!this.environment||options.some(item=>item.key===this.data.readerModelKey&&item.vision),work:this.work?{...this.work}:undefined,scanParallel:this.data.scanParallel===true,latestVersion:this.latestVersion,updateAvailable:this.updateAvailable,checkingUpdate:this.checkingUpdate,updateError:this.updateError,parallelSupported:this.parallelSupported,replaySupported:this.replaySupported,readerThinkingSupported:this.readerThinkingSupported,queryProgressSupported:this.queryProgressSupported,studyConcurrency:this.studyConcurrency};
  }
  private get studyConcurrency():1|3 {
    const version=this.data.install?.version;
    return this.environment&&(this.decisionRoutingSupported===true&&this.queryProgressSupported===true||version&&/^\d+\.\d+\.\d+$/.test(version)&&!newerDocfooVersion('0.1.4',version))?3:1;
  }
  private get parallelSupported():boolean {return this.decisionRoutingSupported===true||!!this.data.install?.version&&!newerDocfooVersion('0.1.1',this.data.install.version)&&/^\d+\.\d+\.\d+$/.test(this.data.install.version);}
  async setScanParallel(value:unknown):Promise<void> {
    if(typeof value!=='boolean')throw new Error('Choose Parallel or Sequential scanning.');
    if(this.busy)throw new Error('Wait for DocFoo to finish before changing scan mode.');
    if(value&&!this.parallelSupported)throw new Error('Update DocFoo to a release supporting Parallel scanning.');
    await this.store.transaction(() => { this.data.scanParallel=value; });this.changed();
  }
  async checkUpdate():Promise<void> {
    if(!this.environment)throw new Error('Managed installation is unavailable.');if(this.checkingUpdate)return;
    this.checkingUpdate=true;this.updateError=undefined;this.changed();
    try{const release=await latestDocfooRelease(AbortSignal.timeout(30000),this.environment.installerIO);this.latestVersion=release.version;this.updateAvailable=docfooReleaseUpdate(release,this.data.install??{});}
    catch(error){this.updateError=message(error);throw error;}finally{this.checkingUpdate=false;this.changed();}
  }
  async defaults():Promise<void> {
    if(!this.environment)return;
    const dirty=applyDocfooDefaults(this.data,this.environment.connections.options(),this.environment.connections.preferred());
    if(dirty)await this.store.save();this.changed();
  }
  async chooseModels(answer:unknown,reader:unknown,answerThinking:unknown='off',readerThinking:unknown='off'):Promise<void> {
    const options=this.environment?.connections.options()??[];
    if(typeof answer!=='string'||!options.some(item=>item.key===answer)||typeof reader!=='string'||reader&&!options.some(item=>item.key===reader&&item.vision))throw new Error('Choose connected models; the document reader must support images.');
    const validate=(key:string,value:unknown):DocfooThinking=>{
      if(typeof value!=='string'||docfooThinking(value)!==value||!docfooThinkingLevels(options.find(item=>item.key===key)).includes(value))throw new Error('Choose a thinking level supported by the selected model.');
      return value as DocfooThinking;
    };
    const answerLevel=validate(answer,answerThinking),readerLevel=validate(reader,readerThinking);
    if(readerLevel!=='off'&&!this.readerThinkingSupported)throw new Error('Update DocFoo to a release supporting reader thinking (scan.reasoning/1).');
    await this.store.transaction(() => { this.data.answerModelKey=answer;this.data.readerModelKey=reader||null;this.data.answerThinking=answerLevel;this.data.readerThinking=readerLevel; });this.changed();
  }
  private async withModel<T>(key:string|null|undefined,config:Configuration,signal:AbortSignal,operation:(config:Configuration,model?:string)=>Promise<T>):Promise<T>{
    if(!this.environment)return operation(config);
    if(!key)throw new Error('Connect a model in Settings & providers, then choose it in DocFoo’s space.');
    const connection=await this.environment.connections.prepare(key,signal);
    try{return await operation({...config,env:connection.env,secrets:connection.secrets},connection.model);}finally{await connection.close();}
  }
  private async ensureDecisionRouting(config:Configuration,signal:AbortSignal):Promise<void>{
    if(!this.environment?.decisions)return;
    if(this.decisionExecutable!==config.executable){
      const status=await this.execute(config,['kg','--status'],{signal,command:'kg.status',progress:()=>{}});
      this.decisionRoutingSupported=Array.isArray(status.capabilities)&&status.capabilities.includes(DOCFOO_DECISION_CAPABILITY);
      this.decisionExecutable=config.executable;this.changed();
    }
    if(!this.decisionRoutingSupported)throw new Error('Update DocFoo to a release supporting decision-model settings (kg.decision-model/1) before asking questions. The selected model was not ignored.');
  }
  private async withDecision<T>(model:string,config:Configuration,signal:AbortSignal,work:(config:Configuration,args:string[])=>Promise<T>):Promise<T>{
    if(!this.environment?.decisions)return work(config,[]);
    const decision=await this.environment.decisions.prepare(signal);
    return work({...config,env:{...config.env,...decision.env},secrets:[...config.secrets??[],...decision.secrets]},['--decision-provider=openrouter',`--decision-model=${model}`,...(decision.disabled?['--no-decision-routing']:[])]);
  }
  private thinkingFor(key:string|null|undefined,value:unknown):DocfooThinking {
    const level=docfooThinking(value);
    if(!this.environment)return level;
    return docfooThinkingLevels(this.environment.connections.options().find(item=>item.key===key)).includes(level)?level:'off';
  }
  get busy(): boolean { return this.processes.busy || this.admitting.size > 0 || this.controls.size > 0 || this.comments?.busy === true; }
  get maintenance(): DocfooJob | undefined { return this.jobs.find(job => job.status === 'running' && ['scan', 'index', 'setup', 'install', 'import'].includes(job.kind)); }
  get activity(): string { const active = this.jobs.find(job => job.status === 'running'); return active ? `DocFoo · ${['scan','index'].includes(active.kind)&&this.work?.status==='running'?this.work.detail??this.work.message:active.kind==='query'&&active.progress?active.progress:active.label}` : 'DocFoo · waiting in queue'; }
  private configuration(): Configuration {
    if (!this.installed || !this.data.executable || !this.data.library) throw new Error('Install DocFoo in its space to start using your documents.');
    return { executable: this.data.executable, library: this.data.library, managed:!!this.environment };
  }
  async configure(kind: 'executable' | 'library', value: string): Promise<void> {
    if (this.busy) throw new Error('Wait for DocFoo’s queued work to finish before changing paths.');
    const target = realpathSync(value);
    if (kind === 'executable') {
      if (!statSync(target).isFile() || process.platform === 'win32' && !/\.exe$/i.test(target)) throw new Error('Choose the DocFoo release executable, not a shell command.');
      const sidecar = path.join(path.dirname(target), process.platform === 'win32' ? 'docfoo-agent.exe' : 'docfoo-agent');
      if (!existsSync(sidecar) || !statSync(sidecar).isFile()) throw new Error('The matching docfoo-agent executable must be beside docfoo.');
    } else {
      if (!statSync(target).isDirectory() || !existsSync(path.join(target, 'resources')) || !statSync(path.join(target, 'resources')).isDirectory()) throw new Error('Choose the DocFoo workspace/db folder containing resources/.');
    }
    const changedLibrary=kind==='library'&&target!==this.data.library;
    await this.store.transaction(() => { if(changedLibrary)this.data.scope=null;this.data[kind]=target; });
    if(changedLibrary){this.graphs=[];this.models={};this.ready=false;this.missing=[];}
    if (kind === 'executable') { this.replaySupported = undefined; this.replayExecutable = undefined; this.readerThinkingSupported = false; this.queryProgressSupported = undefined; this.decisionRoutingSupported = undefined; this.decisionExecutable = undefined; }
    this.error = undefined; this.changed();
  }
  async selectGraph(value: unknown): Promise<void> {
    const scope = docfooScope(value);
    if (!this.collections.some(item=>item.scope===scope)) throw new Error('Choose a graph or collection from the dropdown.');
    await this.store.transaction(() => { this.data.scope = scope; });this.changed();
  }
  private enqueue<T>(kind: DocfooJob['kind'], label: string, config: Configuration, work: (invoke: (args: string[], command: string) => Promise<Record<string, unknown>>, signal: AbortSignal) => Promise<T>, signal?: AbortSignal, onStart?: (job:DocfooJob) => void | Promise<void>, insideStudyBatch=false): Promise<T> {
    if (this.closed || signal?.aborted) return Promise.reject(stopped());
    if(insideStudyBatch&&(kind!=='query'||!signal||signal!==this.studyBatchSignal))return Promise.reject(new Error('Study queries require an occupied FIFO batch.'));
    const controller = new AbortController(), abort = () => controller.abort(), id = randomUUID();
    signal?.addEventListener('abort', abort, { once: true });
    const job: DocfooJob = { id, kind, label, status: 'queued', createdAt: Date.now(), progress: '' };
    controller.signal.addEventListener('abort', () => { if(job.status==='queued'){job.status='cancelled';this.changed();} }, { once: true });
    this.controls.set(id, controller); this.jobs.push(job); this.changed();
    const run = async () => {
      try {
        if (this.closed || controller.signal.aborted) throw stopped();
        job.status = 'running'; await onStart?.(job); this.changed();
        const invoke = (args: string[], command: string) => this.execute(config, args, { signal: controller.signal, command, progress: text => { if(kind!=='query'){job.progress = text; this.changed();} } });
        const result = await work(invoke,controller.signal);
        if (controller.signal.aborted) throw stopped();
        job.status = 'done'; return result;
      } catch (error) {
        if (error instanceof DocfooTerminationError) { this.closed = true; this.error = message(error); for (const [other, control] of this.controls) if (other !== id) control.abort(); }
        job.status = controller.signal.aborted ? 'cancelled' : 'failed'; job.progress = message(error); throw error;
      } finally {
        signal?.removeEventListener('abort', abort); this.controls.delete(id);
        this.jobs = this.jobs.filter(item => item.status === 'queued' || item.status === 'running').concat(this.jobs.filter(item => item.status !== 'queued' && item.status !== 'running').slice(-15));
        this.changed();
      }
    };
    const pending=insideStudyBatch?run():this.tail.catch(()=>{}).then(run);
    if(!insideStudyBatch)this.tail=pending;return pending;
  }
  private async updateCollections(tree:unknown,reconcile=false):Promise<void> {
    this.resourceTree=tree;const counts=new Map<string,number>();
    const walk=(raw:unknown):number=>{const item=object(raw);if(item.kind==='md')return 1;const total=(Array.isArray(item.children)?item.children:[]).reduce((sum:number,child:unknown)=>sum+walk(child),0);try{if(item.kind==='dir')counts.set(docfooScope(item.rel),total);}catch{}return total;};
    const roots=Array.isArray(tree)?tree:[],total=roots.reduce((sum:number,item:unknown)=>sum+walk(item),0);counts.set('',total);
    let dirty=false;
    if(reconcile){
      for(const scope of Object.keys(this.data.collections??{})){
        let exists=scope===''&&total>0;
        if(scope)try{exists=statSync(docfooResourceDirectory(this.data.library!,scope)).isDirectory();}catch{}
        if(!exists&&!this.graphs.includes(scope)){delete this.data.collections![scope];dirty=true;}
      }
    }
    const scopes=new Set([...this.graphs,...Object.keys(this.data.collections??{}),...roots.flatMap(raw=>{const item=object(raw);try{return item.kind==='dir'&&(counts.get(String(item.rel))??0)>0?[docfooScope(item.rel)]:[];}catch{return [];}})]);
    if(total>0)scopes.add('');
    if(reconcile&&this.data.scope!==null&&!scopes.has(this.data.scope)){this.data.scope=null;dirty=true;}
    if(dirty)await this.store.save();
    this.collections=[...scopes].map(scope=>({scope,name:docfooCollectionName(scope,this.data.collections),documents:counts.get(scope)??0,searchable:this.graphs.includes(scope),needsPreparation:!!this.data.collections?.[scope]?.needsPreparation})).sort((a,b)=>a.name.localeCompare(b.name));
    this.changed();
  }
  async createCollection(name:unknown):Promise<string> {
    this.configuration();if(typeof name!=='string'||!name.trim()||name.trim().length>80||/[\x00-\x1f]/.test(name))throw new Error('Give your collection a name, up to 80 characters.');
    const label=name.trim();if(label.toLowerCase()==='all documents'||this.collections.some(item=>item.name.toLowerCase()===label.toLowerCase()))throw new Error('A collection already uses that name. Choose another name.');
    const base=collectionFolder(label),resources=path.join(this.data.library!,'resources');let scope=base,suffix=2;
    const existing=new Set(readdirSync(resources).map(item=>item.toLowerCase()));
    while(existing.has(scope.toLowerCase())||Object.keys(this.data.collections??{}).some(item=>item.toLowerCase()===scope.toLowerCase()))scope=`${base} (${suffix++})`;
    const directory=path.join(resources,scope);mkdirSync(directory);
    try { await this.store.transaction(() => { this.data.collections??={};this.data.collections[scope]={name:label,needsPreparation:true}; }); }
    catch(error){try{rmdirSync(directory);}catch{}throw error;}
    await this.updateCollections(this.resourceTree);return scope;
  }
  async importArchive(file:string,kind:unknown):Promise<string> {
    const config=this.configuration();
    if(kind!=='resource'&&kind!=='kg')throw new Error('Choose a collection or graph ZIP.');
    if(this.busy)throw new Error('Wait for DocFoo to finish before importing.');
    const importKind:DocfooImportKind=kind;
    let committed:{scope:string;name:string}|undefined;
    this.work={status:'queued',phase:'importing',importKind,message:'Validating your DocFoo ZIP…'};this.changed();
    try {
      const scope=await this.enqueue('import',`Importing ${kind==='kg'?'graph':'collection'}`,config,async(invoke,signal)=>{
        this.work={status:'running',phase:'importing',importKind,message:'Checking and unpacking your ZIP. Existing files will not be overwritten.'};this.changed();
        const stage=await mkdtemp(path.join(config.library,'.docfoo-import-'));
        try {
          const archive=await stageDocfooArchive(file,stage,importKind,signal);signal.throwIfAborted();
          let scope=collectionFolder(archive.name),name=archive.name,target:string;
          const content=path.join(stage,archive.content);
          if(importKind==='resource'){
            const resources=importDirectory(config.library,'resources'),base=scope,folders=readdirSync(resources);
            const graphOnly=this.graphs.includes(base)&&!folders.some(item=>item.toLowerCase()===base.toLowerCase());
            const used=new Set([...folders,...Object.keys(this.data.collections??{}),...this.graphs].map(item=>item.toLowerCase()));
            let suffix=2;
            while((used.has(scope.toLowerCase())&&!(graphOnly&&scope===base))||this.collections.some(item=>item.name.toLowerCase()===name.toLowerCase()&&!(graphOnly&&item.scope===base&&scope===base))){scope=`${base} (${suffix})`;name=`${archive.name} (${suffix++})`;}
            target=path.join(resources,scope);
            if(pathExists(target))throw new Error('The destination was created by another operation. Import again to use a fresh name.');
            await rename(content,target);
          }else{
            if(this.graphs.some(item=>item.toLowerCase()===scope.toLowerCase()))throw new Error('A graph already exists for this collection. Nothing was overwritten.');
            const graphs=importDirectory(config.library,'graphs'),parent=scope?importDirectory(config.library,`graphs/${scope}`):graphs;
            target=path.join(parent,scope?'graph.sqlite':'top-level.sqlite');
            if(['','-wal','-shm','-journal'].some(suffix=>pathExists(target+suffix)))throw new Error('A graph or unfinished graph data already exists for this collection. Nothing was overwritten.');
            await link(path.join(stage,'graph.sqlite'),target);
            name=this.data.collections&&Object.hasOwn(this.data.collections,scope)?this.data.collections[scope]!.name:archive.name;
          }
          try {
            await this.store.transaction(()=>{
              this.data.collections=Object.assign(Object.create(null) as NonNullable<typeof this.data.collections>,this.data.collections??{});
              const ready=importKind==='kg'||this.graphs.includes(scope)&&!this.data.collections[scope]?.needsPreparation;
              this.data.collections[scope]={name,needsPreparation:!ready,...(ready?{preparedAt:this.data.collections[scope]?.preparedAt??Date.now()}:{})};
              if(importKind==='kg')this.data.scope=scope;
              else for(const ancestor of this.graphs.filter(graph=>graph===''||scope.startsWith(`${graph}/`))){
                this.data.collections[ancestor]??={name:docfooCollectionName(ancestor,this.data.collections)};
                this.data.collections[ancestor]!.needsPreparation=true;
              }
            });
          }catch(error){if(importKind==='resource')await rename(target,content);else await unlink(target);throw error;}
          committed={scope,name};
          if(importKind==='kg'&&!this.graphs.includes(scope))this.graphs.push(scope);
          try{await this.refreshCollections(invoke);this.error=undefined;}catch(error){this.error=`Imported successfully, but the library could not refresh: ${message(error)}`;await this.updateCollections(this.resourceTree);}
          this.work={status:'done',phase:'imported',importKind,message:importKind==='kg'?`${name} is now in use. This single graph covers the whole collection. Graph ZIPs do not include source documents or figures; import the matching collection with the same book-folder names for source previews.`:this.graphs.includes(scope)&&!this.data.collections?.[scope]?.needsPreparation?`${name} was imported with all book folders preserved. Its graph is already available; importing made no model calls.`:`${name} was imported with all book folders preserved. Select “Index these documents” below to prepare one graph for the whole collection. Indexing uses your answering model; importing made no model calls.`};this.changed();
          return scope;
        }finally{await rm(stage,{recursive:true,force:true});}
      });
      return scope;
    }catch(error){
      if(committed){this.work={status:'done',phase:'imported',importKind,message:`${committed.name} was imported and kept. Follow-up work stopped; refresh the library if needed.`};this.changed();return committed.scope;}
      this.work={status:/stopped|cancelled|aborted/i.test(message(error))?'cancelled':'failed',phase:'importing',importKind,message:message(error)};this.changed();throw error;
    }
  }
  async install():Promise<void> {
    if(!this.environment)throw new Error('Managed installation is unavailable.');
    if(this.busy)throw new Error('Wait for DocFoo to finish its current work.');
    const previousInstall=this.data.install?.status==='installed'?{...this.data.install}:undefined,previousExecutable=this.data.executable;
    const home=this.environment.library;for(const folder of ['resources','graphs','models','tmp'])mkdirSync(path.join(home,folder),{recursive:true});
    const config:Configuration={executable:'',library:home,managed:true};
    const admission=randomUUID();this.admitting.add(admission);
    try {
    await this.store.transaction(() => { this.data.install={status:'installing',phase:'finding',message:'Finding DocFoo…'}; });this.changed();
    try {
      const result=await this.enqueue('install','Installing DocFoo',config,async(_invoke,signal)=>installDocfoo({directory:this.environment!.directory,signal,io:this.environment!.installerIO,progress:value=>{
        this.store.background(() => { this.data.install={status:'installing',...value}; }, () => this.changed());
      },setup:async(executable,setupSignal,progress)=>{
        const status=await this.execute({...config,executable},['setup'],{signal:setupSignal,command:'setup',progress});
        if(status.ready!==true)throw new Error(typeof status.message==='string'&&status.message.trim()?status.message:`The document reader is not ready. Missing: ${Array.isArray(status.missing)?status.missing.join(', '):'DocFoo returned no dependency details.'}`);
      }}));
      this.data.executable=result.executable;this.data.library=home;this.ready=true;this.readerThinkingSupported=false;this.queryProgressSupported=undefined;
      this.latestVersion=result.version;this.updateAvailable=false;this.updateError=undefined;
      this.data.install={status:'installed',phase:'ready',message:'DocFoo is installed and ready.',version:result.version,archiveSha256:result.archiveSha256};await this.store.save();await this.defaults();
      for(const entry of await readdir(this.environment.directory,{withFileTypes:true}).catch(()=>[]))if(entry.isDirectory()&&!entry.isSymbolicLink()&&/^version-[a-zA-Z0-9.-]+$/.test(entry.name)&&path.join(this.environment.directory,entry.name)!==path.dirname(result.executable))await rm(path.join(this.environment.directory,entry.name),{recursive:true,force:true}).catch(()=>{});
      try{await this.refresh();if(!this.collections.length)await this.createCollection('Library');}catch(error){this.error=message(error);}
    }catch(error){const cancelled=/cancelled|stopped|aborted/i.test(message(error));
      if(previousInstall&&previousExecutable){this.data.executable=previousExecutable;this.data.install={...previousInstall,message:cancelled?'Update cancelled. Your previous installation is still available.':'Update failed. Your previous installation is still available.',error:cancelled?undefined:message(error)};}
      else this.data.install={...this.data.install!,status:cancelled?'cancelled':'failed',phase:cancelled?'cancelled':'failed',message:cancelled?'Installation cancelled. Retry whenever you are ready.':'Installation did not finish. You can retry safely.',error:cancelled?undefined:message(error),percent:undefined};await this.store.save();throw error;}
    finally{this.changed();}
    } finally {this.admitting.delete(admission);this.changed();}
  }
  private async dirtyCollection(scope:string):Promise<void> {
    this.data.collections??={};
    for(const affected of new Set([scope,...this.graphs.filter(graph=>graph===''||scope.startsWith(`${graph}/`))])){
      this.data.collections[affected]??={name:docfooCollectionName(affected,this.data.collections)};this.data.collections[affected]!.needsPreparation=true;
    }
    await this.store.save();await this.updateCollections(this.resourceTree);
  }
  async readDocuments(files:string[],value:unknown):Promise<void> {
    const scope=docfooScope(value),config=this.configuration();
    if(!this.collections.some(item=>item.scope===scope))throw new Error('Choose a collection for your documents.');
    if(!files.length||files.length>16)throw new Error('Choose between 1 and 16 documents.');
    if(!this.ready||!this.snapshot().readerReady||!this.snapshot().answerReady)throw new Error('Choose connected answering and image-reading models in DocFoo’s space first.');
    const inputs=files.map(file=>{const input=realpathSync(file);if(!statSync(input).isFile()||!/\.(pdf|png|jpe?g|webp|bmp|tiff?)$/i.test(input))throw new Error('Choose a PDF or image.');return input;});
    if(scope.split('/').some(part=>/[^a-zA-Z0-9 ._()\-]/.test(part)))throw new Error('Add these documents to a new named collection. This older collection cannot accept new scans directly.');
    const parallel=this.data.scanParallel===true;if(parallel&&!this.parallelSupported)throw new Error('Update DocFoo to a release supporting Parallel scanning.');
    const reader=this.data.readerModelKey,answer=this.data.answerModelKey,name=docfooCollectionName(scope,this.data.collections);
    const readerThinking=this.thinkingFor(reader,this.data.readerThinking),answerThinking=this.thinkingFor(answer,this.data.answerThinking);
    if(readerThinking!=='off'&&!this.readerThinkingSupported)throw new Error('Update DocFoo to a release supporting reader thinking (scan.reasoning/1).');
    const readerArgs=this.readerThinkingSupported?[`--reasoning=${readerThinking}`]:[];
    const admission=randomUUID();this.admitting.add(admission);
    try {
    await this.dirtyCollection(scope);this.work={status:'queued',phase:'reading',message:`Your documents will be added to ${name}.`};this.changed();
    try {
      await this.enqueue('scan',`Reading documents for ${name}`,config,async(_invoke,signal)=>{
        this.scanProgress.clear();const failures:string[]=[];let completed=0,partial=false,scanCancelled=false;
        if(parallel&&inputs.length>1){
          for(const input of inputs)validateScanCard(config.library,scope,input);
          this.work={status:'running',phase:'reading',message:`Reading ${inputs.length} documents · up to 2 at once`};this.changed();
          const output=await this.withModel(reader,config,signal,async(connected,model)=>this.execute(connected,['scan',...inputs,'--jobs=2',...readerArgs,...(scope?[`--output=${scope}`]:[]),...(model?[`--text_model=${model}`]:[])],{signal,command:'scan',progress:text=>this.updateProgress(text)}));
          const result=docfooScanBatch(output,inputs);completed=result.completed;partial=result.partial;failures.push(...result.failures);scanCancelled=Array.isArray(output.results)&&output.results.some(item=>object(item).cancelled===true);
        }else for(const [index,input] of inputs.entries()){
          this.work={status:'running',phase:'reading',message:`Reading ${path.basename(input)} · ${index+1} of ${inputs.length}`};this.changed();validateScanCard(config.library,scope,input);
          try{
            const output=await this.withModel(reader,config,signal,async(connected,model)=>this.execute(connected,['scan',input,...readerArgs,...(scope?[`--output=${scope}`]:[]),...(model?[`--text_model=${model}`]:[])],{signal,command:'scan',progress:text=>this.updateProgress(text)}));
            const failure=docfooScanError(output);if(failure){partial=true;scanCancelled=output.cancelled===true;throw failure;}completed++;
          }catch(error){signal.throwIfAborted();if(inputs.length===1)throw error;failures.push(`${path.basename(input)}: ${message(error)}`);if(partial)break;}
        }
        if(!completed||partial)throw new DocfooScanFailure(`${failures.join('\n\n')}\n\n${partial?'Incomplete scans were kept. Remaining queued documents were not started. Automatic indexing is paused to avoid indexing incomplete sources. Reselect the same documents and destination to resume from saved progress, or explicitly index this collection.':'No documents were scanned successfully. Indexing was not started.'}`,scanCancelled);
        this.work={status:'running',phase:'preparing',message:`Making ${name} searchable. This happens once so later answers are fast…`};this.changed();
        await this.prepareWithin(scope,answer,answerThinking,config,signal);
        if(failures.length)throw new Error(`${completed} of ${inputs.length} documents scanned and indexed. Failed documents:\n\n${failures.join('\n\n')}`);
      });
      this.work={status:'done',phase:'ready',message:`${name} is ready for questions. Select its graph below to use it.`};await this.refresh();
    }catch(error){this.work={status:(error instanceof DocfooScanFailure?error.cancelled:/stopped|cancelled|aborted/i.test(message(error)))?'cancelled':'failed',phase:this.work?.phase??'reading',message:message(error)};if(!this.closed)await this.refresh().catch(()=>{});throw error;}
    finally{this.changed();}
    } finally {this.admitting.delete(admission);this.changed();}
  }
  private async prepareWithin(scope:string,key:string|null|undefined,thinking:DocfooThinking,config:Configuration,signal:AbortSignal):Promise<void>{
    await this.withModel(key,config,signal,(connected,model)=>this.execute(connected,['kg','--index',`--reasoning=${thinking}`,...(scope?[`--scope=${scope}`]:[]),...(model?[`--model=${model}`]:[])],{signal,command:'kg.index',progress:text=>this.updateProgress(text)}));
    this.data.collections??={};this.data.collections[scope]={name:docfooCollectionName(scope,this.data.collections),needsPreparation:false,preparedAt:Date.now()};
    if(!this.graphs.includes(scope))this.graphs.push(scope);await this.store.save();await this.updateCollections(this.resourceTree);
  }
  async prepareCollection(value:unknown):Promise<void>{
    const scope=docfooScope(value),config=this.configuration(),collection=this.collections.find(item=>item.scope===scope),key=this.data.answerModelKey,thinking=this.thinkingFor(key,this.data.answerThinking);
    if(!collection?.documents)throw new Error('Add a document to this collection first.');
    this.work={status:'queued',phase:'preparing',message:`Preparing ${collection.name} for questions…`};this.changed();
    try{await this.enqueue('index',`Preparing ${collection.name}`,config,async(_invoke,signal)=>{this.work={status:'running',phase:'preparing',message:`Making ${collection.name} searchable…`};this.changed();await this.prepareWithin(scope,key,thinking,config,signal);});this.work={status:'done',phase:'ready',message:`${collection.name} is ready for questions. Selecting its graph makes it active.`};await this.refresh();}
    catch(error){this.work={status:/stopped|cancelled|aborted/i.test(message(error))?'cancelled':'failed',phase:'preparing',message:message(error)};throw error;}finally{this.changed();}
  }
  private async refreshCollections(invoke:(args:string[],command:string)=>Promise<Record<string,unknown>>):Promise<void> {
    const status=await invoke(['kg','--status'],'kg.status'),resources=await invoke(['resources','--list','--tree'],'resources.list');
    this.replaySupported = Array.isArray(status.capabilities) && status.capabilities.includes(REPLAY_CAPABILITY);
    this.queryProgressSupported = Array.isArray(status.capabilities) && status.capabilities.includes(DOCFOO_QUERY_PROGRESS_CAPABILITY);
    this.replayExecutable = this.data.executable ?? undefined;
    this.decisionExecutable = this.data.executable ?? undefined;
    this.decisionRoutingSupported = Array.isArray(status.capabilities) && status.capabilities.includes(DOCFOO_DECISION_CAPABILITY);
    this.graphs=[...new Set((Array.isArray(status.built)?status.built:[]).flatMap(value=>{try{return [docfooScope(value)];}catch{return [];}}))];
    await this.updateCollections(resources.tree,true);
  }
  async refresh(): Promise<void> {
    const config = this.configuration();
    await this.enqueue('check', 'checking library', config, async invoke => {
      try {
        await this.refreshCollections(invoke);
        if(!this.environment)for (const slot of ['chat', 'kg', 'scan']) {
          const model = await invoke(['model', '--get', slot], 'model'); this.models[slot] = typeof model.key === 'string' ? model.key : null;
        }
        const setup = await invoke(['setup', '--check'], 'setup'); this.readerThinkingSupported=Array.isArray(setup.capabilities)&&setup.capabilities.includes(DOCFOO_SCAN_REASONING_CAPABILITY); this.ready = setup.ready === true; this.missing = (Array.isArray(setup.missing) ? setup.missing : []).map(String);
        this.error = undefined;
      } catch (error) { this.error = message(error); throw error; }
      finally { this.changed(); }
    });
  }
  private validateQuestion(text: string): void {
    if (this.closed) throw new Error('DocFoo has stopped. Restart PiKins before submitting more work.');
    if(this.environment?.decisions&&this.decisionRoutingSupported===false)throw new Error('Update DocFoo to a release supporting decision-model settings (kg.decision-model/1) before asking questions. The selected model was not ignored.');
    if (typeof text !== 'string' || !text.trim() || text.length > 12000) throw new Error('Ask one question of at most 12,000 characters.');
    this.configuration();
    if(this.environment&&!this.snapshot().answerReady)throw new Error('Choose a connected answering model in DocFoo’s space.');
  }
  validateQuery(text: string): void {
    this.validateQuestion(text);
    if(this.data.scope!==null&&this.data.collections?.[this.data.scope]?.needsPreparation)throw new Error('This collection has new documents to prepare. Update it in DocFoo’s space before asking questions.');
    if (this.data.scope === null || !this.graphs.includes(this.data.scope)) throw new Error('Select an available knowledge graph in DocFoo’s space. No fallback graph will be used.');
  }
  async query(text: string, signal?: AbortSignal, fromId?: string, exchangeId?: string, completed?: (queryId:string)=>void, response?: (response:ResponseText)=>void, input?: (message:Message)=>void): Promise<string> {
    this.validateQuery(text); if(signal?.aborted)throw stopped();
    const pending=this.submitQuery(text,this.configuration(),this.data.scope!,signal,fromId,exchangeId,undefined,response,input);
    this.pendingQueries.add(pending);
    try {const record=await pending;completed?.(record.id);return record.result!.answer;}
    finally {this.pendingQueries.delete(pending);}
  }
  private legacyStudySettings(library:string):boolean {
    const file=path.join(library,'kg-settings.json');
    try {
      if(statSync(file).size>128000)return true;
      const value:unknown=JSON.parse(readFileSync(file,'utf8'));
      return !!value&&typeof value==='object'&&!Array.isArray(value)&&!Object.hasOwn(value,'index')&&!Object.hasOwn(value,'query');
    }catch{return false;}
  }
  private studyCollectionOptions(document:DocfooStudyDocument):DocfooCollectionView[] {
    const current=!!this.data.library&&sameDocfooLibrary(document.library,this.data.library),graphs=current?this.graphs:this.studyGraphs.get(document.library)??[];
    return graphs.map(scope=>({scope,name:docfooCollectionName(scope,current?this.data.collections:undefined),documents:current?this.collections.find(item=>item.scope===scope)?.documents??0:0,searchable:true,needsPreparation:current&&!!this.data.collections?.[scope]?.needsPreparation})).sort((a,b)=>a.name.localeCompare(b.name));
  }
  async studyCollections(id:unknown):Promise<import('../../shared/docfoo/docfoo-comments.js').DocfooCommentsState> {
    const document=this.comments.state(id).document;
    if(!this.data.library||!sameDocfooLibrary(document.library,this.data.library)||!this.graphs.length){
      const config={...this.configuration(),library:document.library};
      await this.enqueue('check','Reading document viewer collections',config,async invoke=>{
        const status=await invoke(['kg','--status'],'kg.status');
        const graphs=[...new Set((Array.isArray(status.built)?status.built:[]).flatMap(value=>{try{return [docfooScope(value)];}catch{return [];}}))];
        this.studyGraphs.set(document.library,graphs);
        if(this.data.library&&sameDocfooLibrary(document.library,this.data.library)){this.graphs=graphs;await this.updateCollections(this.resourceTree);}
      });
    }
    return this.comments.state(id);
  }
  private async answerComments(document:DocfooStudyDocument, comments:DocfooComment[], signal:AbortSignal):Promise<void> {
    const config = { ...this.configuration(), library: document.library }, key = this.data.answerModelKey, thinking = this.thinkingFor(key, this.data.answerThinking),concurrency=this.studyConcurrency,selectedScope=document.selectedScope,decisionModel=this.data.decisionModel??DEFAULT_DOCFOO_DECISION_MODEL;
    await this.enqueue('query',`Answering ${comments.length} study comment${comments.length===1?'':'s'} · ${concurrency===3?'up to 3 at once':'one at a time'}`,config,async(invoke,batchSignal)=>{
      const status=await invoke(['kg','--status'],'kg.status');
      const graphs = (Array.isArray(status.built) ? status.built : []).flatMap(value => { try { return [docfooScope(value)]; } catch { return []; } });
      this.studyGraphs.set(config.library,graphs);
      const metadata=this.data.library&&sameDocfooLibrary(config.library,this.data.library)?this.data.collections:undefined;
      document.scope = selectedScope === undefined ? nearestDocfooGraph(document.file,graphs,metadata) : graphs.includes(selectedScope)&&!metadata?.[selectedScope]?.needsPreparation ? selectedScope : null;
      document.concurrency=concurrency;await this.store.save();this.changed();
      if (document.scope === null) throw new Error(selectedScope === undefined ? 'No prepared parent graph contains this document. Choose a prepared collection in the viewer, or prepare its collection in DocFoo’s space. An unrelated chat graph will not be used automatically.' : 'The selected viewer collection is unavailable or needs preparation. Choose another prepared collection or prepare it in DocFoo’s space. No fallback collection will be used.');
      const progress=Array.isArray(status.capabilities)&&status.capabilities.includes(DOCFOO_QUERY_PROGRESS_CAPABILITY),scope=document.scope;
      this.studyBatchSignal=batchSignal;let next=0;
      try {
        const answer=async(comment:DocfooComment)=>{
          batchSignal.throwIfAborted();if(this.closed)throw stopped();
          try{await this.submitQuery(docfooCommentPrompt(document.file,comment),config,scope,batchSignal,undefined,undefined,{comment,key,thinking,progress,decisionModel,insideBatch:true});}
          catch(error){
            if(batchSignal.aborted||this.closed)throw error;
            comment.status='failed';comment.error=message(error);await this.store.save();this.changed();
          }
        };
        if(concurrency===3&&this.legacyStudySettings(config.library)){
          document.concurrency=1;await this.store.save();this.changed();
          await answer(comments[next++]!);
          if(!this.legacyStudySettings(config.library)){document.concurrency=3;await this.store.save();this.changed();}
        }
        const worker=async()=>{while(next<comments.length)await answer(comments[next++]!);};
        const outcomes=await Promise.allSettled(Array.from({length:Math.min(document.concurrency!,comments.length-next)},()=>worker()));
        const failed=outcomes.find(outcome=>outcome.status==='rejected');if(failed?.status==='rejected')throw failed.reason;
      }finally{this.studyBatchSignal=undefined;}
    },signal);
  }
  private async submitQuery(text:string, config:Configuration, scope:string, signal?:AbortSignal, fromId?:string, exchangeId?:string,
    study?:{comment:DocfooComment;key:string|null|undefined;thinking:DocfooThinking;progress:boolean;decisionModel:string;insideBatch?:boolean}, response?:(response:ResponseText)=>void,input?:(message:Message)=>void):Promise<DocfooQuery> {
    const streaming=!study,snapshot = !study && this.replaySupported === true && this.replayExecutable === config.executable,liveProgress=!!study&&study.progress;
    let job:DocfooJob|undefined;
    const record: DocfooQuery = { id: randomUUID(), query: redactSecrets(text.trim()), library: config.library, scope, createdAt: Date.now(), status: 'queued', fromId, exchangeId };
    const exchange = this.store.data.handoffs.find(item => item.id === exchangeId),epoch=this.cancelEpoch;
    const key=study?study.key:this.data.answerModelKey,thinking=study?study.thinking:this.thinkingFor(key,this.data.answerThinking);
    const decisionModel=study?.decisionModel??this.data.decisionModel??DEFAULT_DOCFOO_DECISION_MODEL;
    if(this.environment?.decisions)record.decisionModel=decisionModel;
    this.admitting.add(record.id);
    try {
    await this.store.transaction(() => {
      if (study) { record.hidden = true; record.studyCommentId = study.comment.id; study.comment.queryId = record.id; }
      this.data.queries.push(record); if (exchange) exchange.docfooQueryId = record.id;
    });
    input?.({id:`${record.id}:question`,role:'user',text:record.query,time:record.createdAt});
    this.changed();
    try {
      if(this.closed||epoch!==this.cancelEpoch||signal?.aborted)throw stopped();
      const output = await this.enqueue('query', `querying ${docfooCollectionName(scope,this.data.collections)}`, config, async(_invoke,requestSignal)=>{
        await this.ensureDecisionRouting(config,requestSignal);
        return this.withModel(key,config,requestSignal,async(connected,model)=>{
        const data = await this.withDecision(decisionModel,connected,requestSignal,(routed,decisionArgs)=>this.execute(routed,['kg',`--query=${text.trim()}`,`--reasoning=${thinking}`,...(streaming?['--stream']:liveProgress?['--progress']:[]),...(snapshot?['--snapshot']:[]),...(scope?['--scope',scope]:[]),...(model?[`--model=${model}`]:[]),...decisionArgs],{signal:requestSignal,command:'kg.query',...(streaming?{answer:(text:string)=>{
          if(requestSignal.aborted||record.status!=='running')return;
          const value=redactStreamingText(text).slice(0,1000000);if(this.answers.get(record.id)===value)return;
          this.answers.set(record.id,value);this.answerRevision++;
          if(job)job.progress='Writing the answer…';
          response?.({id:record.id,text:value,state:'streaming',time:record.createdAt});this.changed();
        }}:{}),progress:line=>{
          if(!liveProgress||requestSignal.aborted||record.status!=='running')return;
          const progress=parseDocfooQueryProgress(line),previous=this.queryProgress.get(record.id);
          if(!progress||progress.seq<=(previous?.seq??0))return;
          this.queryProgress.set(record.id,progress);
          if(progress.phase===previous?.phase)return;
          if(job)job.progress=docfooQueryProgressText(progress.phase);
          this.queryProgressRevision++;this.changed();
        }}));
        return { result: docfooResult(data,scope), replay: snapshot ? data.replay : undefined, replayError: snapshot ? data.replayError : undefined };
      });}, signal, async started => {
        job=started;
        if(liveProgress){this.queryProgress.set(record.id,{phase:'starting',seq:0});this.queryProgressRevision++;job.progress=docfooQueryProgressText('starting');}
        await this.store.transaction(() => { record.status = 'running'; if (study) study.comment.status = 'running'; if (exchange) exchange.status = 'running'; });
      },study?.insideBatch);
      const result = output.result;
      record.result = result; record.status = 'done';
      if (output.replay !== undefined) {
        try { record.replay = this.replays.write(record.id,scope,output.replay); }
        catch (error) { record.replayError = message(error).slice(0,500); }
      } else if (snapshot) record.replayError = typeof output.replayError === 'string' ? redactSecrets(output.replayError).slice(0,500) : 'This query did not return a recorded graph replay.';
      const evidence=this.evidence(record.id);result.citations=evidence.citations.map(({absolutePath:_,...cite})=>cite);result.figures=evidence.figures.map(({absolutePath:_,...figure})=>figure);
      if (!study) { const bot = this.store.bot(DOCFOO_ID); bot.summary = result.answer.slice(0, 240); bot.updatedAt = Date.now(); }
      return record;
    } catch (error) { record.status = signal?.aborted || /stopped/i.test(message(error)) ? 'cancelled' : 'failed'; record.error = message(error);record.partialAnswer=this.answers.get(record.id)?.trimEnd();if(exchange)exchange.partialAnswer=record.partialAnswer;throw error; }
    finally {
      record.completedAt = Date.now();
      if (study) { study.comment.status = record.status; study.comment.error = record.error; study.comment.updatedAt = record.completedAt; }
      const terminal={...record},comment=study?{...study.comment}:undefined;
      try {await this.store.save();}
      catch(error){Object.assign(record,terminal);if(study&&comment)Object.assign(study.comment,comment);throw error;}
      finally {
        if(streaming)response?.({id:record.id,text:record.result?.answer??record.partialAnswer??'',state:record.status==='done'?'done':record.status==='cancelled'?'stopped':'failed',time:record.createdAt});
        if(this.answers.delete(record.id))this.answerRevision++;
        if(this.queryProgress.delete(record.id))this.queryProgressRevision++;
        this.changed();
      }
    }
    } finally {this.admitting.delete(record.id);this.changed();}
  }
  index(value: unknown): Promise<unknown> {
    const scope = docfooScope(value), config = this.configuration();
    if (scope && !statSync(docfooResourceDirectory(config.library, scope)).isDirectory()) throw new Error('Index scope must be a resource folder.');
    const key=this.data.answerModelKey,thinking=this.thinkingFor(key,this.data.answerThinking);
    return this.enqueue('index', `indexing ${scope || 'whole library'}`, config, (_invoke,signal) => this.withModel(key,config,signal,(connected,model)=>this.execute(connected,['kg', '--index', `--reasoning=${thinking}`, ...(scope ? ['--scope', scope] : []), ...(model?[`--model=${model}`]:[])], {signal,command:'kg.index',progress:()=>{}})));
  }
  scan(file: string, destination: unknown): Promise<unknown> {
    const config = this.configuration(), output = docfooScope(destination), input = realpathSync(file);
    if (output.split('/').some(part => /[^a-zA-Z0-9 ._()\-]/.test(part) || part !== part.trim())) throw new Error('DocFoo CLI scan destinations support ASCII letters/numbers, spaces, . _ - and parentheses. Choose a compatible resource folder to avoid silent path renaming.');
    if (!statSync(input).isFile() || !/\.(pdf|png|jpe?g|webp|bmp|tiff?)$/i.test(input)) throw new Error('Choose a PDF or supported image.');
    if (output) docfooOutputDirectory(config.library, output);
    const key=this.data.readerModelKey,thinking=this.thinkingFor(key,this.data.readerThinking);
    if(thinking!=='off'&&!this.readerThinkingSupported)throw new Error('Update DocFoo to a release supporting reader thinking (scan.reasoning/1).');
    const reasoning=this.readerThinkingSupported?[`--reasoning=${thinking}`]:[];
    return this.enqueue('scan', `scanning ${path.basename(input)}`, config, (_invoke,signal) => {
      validateScanCard(config.library, output, input);
      return this.withModel(key,config,signal,(connected,model)=>this.execute(connected,['scan', input, ...reasoning, ...(output ? ['--output', output] : []), ...(model?[`--text_model=${model}`]:[])],{signal,command:'scan',progress:()=>{}}));
    });
  }
  setup(folder: string): Promise<unknown> {
    const config = this.configuration(), source = realpathSync(folder);
    if (!statSync(source).isDirectory()) throw new Error('Choose a local models folder.');
    return this.enqueue('setup', 'importing scan dependencies', config, invoke => invoke(['setup', '--from', source], 'setup'));
  }
  cancel(id?: string): void { if(!id){this.cancelEpoch++;this.comments.stopAll();}for (const [key, controller] of this.controls) if (!id || id === key) controller.abort(); }
  async shutdown(): Promise<void> {
    this.closed=true;this.cancel();
    const required=Promise.allSettled([this.processes.shutdown(),this.comments.shutdown(),this.environment?.decisions?.shutdown?.()]);
    await Promise.all([Promise.allSettled([...this.pendingQueries]),this.tail.catch(()=>{}),required]);
    const failures=(await required).filter((result):result is PromiseRejectedResult=>result.status==='rejected');
    if(failures.length)throw new AggregateError(failures.map(result=>result.reason),`DocFoo shutdown failed; retry Quit. ${failures.map(result=>message(result.reason)).join(' · ')}`);
  }
  async clear(): Promise<void> {
    if (this.busy) throw new Error('Wait for DocFoo to finish before clearing history.');
    const linked = new Set([...this.store.data.handoffs.map(exchange => exchange.docfooQueryId), ...this.data.studyDocuments!.flatMap(document => document.comments.map(comment => comment.queryId))]);
    await this.store.transaction(() => {
      this.data.queries = this.data.queries.filter(record => linked.has(record.id));
      for (const record of this.data.queries) record.hidden = true;
      this.store.bot(DOCFOO_ID).summary = '';
    });
    try { this.replays.sweep(this.data.queries); } catch {  }
    this.changed();
  }
  messages(): Message[] {
    const key = `${this.store.revision}:${this.queryProgressRevision}:${this.answerRevision}`; if (this.projectionKey === key) return this.projection;
    this.projectionKey = key;
    this.projection = this.data.queries.filter(record => !record.hidden).flatMap(record => {
      const prefix = record.fromId ? `Request from @${this.store.data.botIdentities?.[record.fromId]?.handle ?? 'teammate'}\n` : '';
      const rows: Message[] = [{ id: `${record.id}:question`, role: 'user', text: `${prefix}${record.query}`, time: record.createdAt }];
      if (record.result) rows.push({ id: `${record.id}:answer`, role: 'assistant', text: record.result.answer, time: record.completedAt, docfooQueryId: record.id });
      else {
        const answer=this.answers.get(record.id)??record.partialAnswer;
        if(answer?.trim())rows.push({id:`${record.id}:answer`,role:'assistant',text:answer,time:record.createdAt,responseState:record.status==='running'?'streaming':record.status==='cancelled'?'stopped':'failed'});
      }
      if(!record.result&&(record.error||record.status!=='queued'&&record.status!=='running'))rows.push({ id: `${record.id}:status`, role: 'assistant', text: record.error ?? `${record.status[0]!.toUpperCase()+record.status.slice(1)} · ${docfooCollectionName(record.scope,record.library===this.data.library?this.data.collections:undefined)}`, time: record.createdAt });
      return rows;
    }); return this.projection;
  }
  private updateProgress(text:string):void {
    if(!this.work||this.work.status!=='running')return;
    for(const line of text.split(/\r?\n/)){
      const document=/^\[(?!\d+\/\d+\])[\s\S]+?\]\s/.exec(line.trim())?.[0].trim().slice(1,-1),previous=document?this.scanProgress.get(document):this.work.progress;
      const progress=docfooProgress(line,previous);if(!progress)continue;if(progress.document)this.scanProgress.set(progress.document,progress);
      this.work.progress=progress;this.work.detail=docfooProgressText(progress);this.changed();
    }
  }
  folder(value:unknown):string {const config=this.configuration();return docfooResourceDirectory(config.library,docfooScope(value));}
  evidence(id:string):DocfooEvidence {
    const record=this.record(id),result=record.result!;
    const resolve=(rel:string)=>{try{const absolutePath=docfooResource(record.library,rel);return {absolutePath,url:pathToFileURL(absolutePath).href};}catch{return {};}};
    return {queryId:id,answer:result.answer,citations:result.citations.map(cite=>{const resolved=resolve(cite.file);return {...cite,...resolved,url:resolved.url?`${resolved.url}#L${cite.line_start}-L${cite.line_end}`:undefined};}),figures:result.figures.map(figure=>{const resolved=figure.imageId&&this.environment?.chatFigure?(()=>{try{const stored=this.environment!.chatFigure!(figure.imageId!);return {absolutePath:stored.file,url:pathToFileURL(stored.file).href};}catch{return {};}})():resolve(figure.path);return {...figure,...resolved,url:resolved.url};})};
  }
  figureForBot(botId:string,url:string):{bytes:Buffer;name:string}|undefined {
    if(!/^file:/i.test(url))return;
    for(const exchange of this.store.data.handoffs){
      if((exchange.fromId!==botId&&exchange.reportedToId!==botId)||exchange.toId!==DOCFOO_ID||exchange.status!=='done'||!exchange.docfooQueryId)continue;
      const record=this.data.queries.find(item=>item.id===exchange.docfooQueryId);if(!record?.result)continue;
      for(const figure of record.result.figures){
        let file:string,stored:{bytes:Buffer;file:string}|undefined;
        try{stored=figure.imageId?this.environment?.chatFigure?.(figure.imageId):undefined;file=stored?.file??docfooResource(record.library,figure.path);}catch{continue;}
        if(pathToFileURL(file).href!==url&&!(stored&&figure.imageId&&figure.url===url))continue;
        if(statSync(file).size>10*1024*1024)throw new Error('DocFoo figure exceeds 10 MB.');
        const bytes=stored?.bytes??readFileSync(file);imageFormat(bytes);return {bytes,name:path.basename(figure.path)};
      }
    }
    throw new Error('This local URL is not a DocFoo figure returned to this bot.');
  }
  async library():Promise<DocfooLibrary> {
    const config=this.configuration(),tree=await readDocfooLibrary(config.library,this.data.collections);
    return {tree,updating:this.jobs.some(job=>job.status==='running'&&(job.kind==='scan'||job.kind==='import'))};
  }
  document(value:unknown):Promise<DocfooDocument> {
    const config=this.configuration(),source=readDocfooDocument(config.library,docfooScope(value));
    return this.comments.register(config.library,source,nearestDocfooGraph(source.file,this.graphs,this.data.collections));
  }
  documentImage(document:unknown,value:unknown,documentId?:unknown):{data:string;mimeType:string} {
    const registered=documentId===undefined?undefined:this.comments.state(documentId).document;
    const library=registered?.library??this.configuration().library,rel=docfooScope(value),file=docfooScope(document);
    if(registered&&registered.file!==file)throw new Error('Image document does not match this viewer.');
    const source=readDocfooDocument(library,file);
    if(!source.figures.some(figure=>figure.path===rel))throw new Error('Image is not referenced by this DocFoo document.');
    return readDocfooImage(library,rel);
  }
  async documentLink(documentId:unknown,href:unknown):Promise<Exclude<DocfooDocumentNavigation,{kind:'opened'}>> {
    const original=this.comments.state(documentId).document,source=readDocfooDocument(original.library,original.file);
    if(typeof href!=='string'||!docfooMarkdownReferences(source.markdown).some(ref=>ref.kind==='link'&&ref.href===href))throw new Error('Link is not referenced by this DocFoo document.');
    const target=resolveDocfooReference(original.library,source.file,href);
    if(/\.(md|markdown)$/i.test(target.path)){
      const linked=readDocfooDocument(original.library,target.path),scope=this.data.library&&sameDocfooLibrary(original.library,this.data.library)?nearestDocfooGraph(linked.file,this.graphs,this.data.collections):undefined;
      return {kind:'document',document:await this.comments.register(original.library,linked,scope),fragment:target.fragment};
    }
    if(/\.(png|jpe?g|webp|svg)$/i.test(target.path))return {kind:'image',file:target.path,...readDocfooImage(original.library,target.path)};
    if(!/\.(pdf|txt|csv|json|html?)$/i.test(target.path))throw new Error('This linked file type cannot be opened from the Markdown viewer.');
    return {kind:'file',file:docfooResource(original.library,target.path)};
  }
  private record(id: string): DocfooQuery { const record = this.data.queries.find(item => item.id === id); if (!record?.result) throw new Error('DocFoo result is unavailable.'); return record; }
  replay(id: string): DocfooReplay {
    const record = this.record(id);
    if (!record.replay || record.status !== 'done') throw new Error('No recorded graph replay is available for this query. Submit a new query using a snapshot-capable DocFoo CLI.');
    return this.replays.read(record);
  }
  async source(id: string, index: number): Promise<DocfooSource> {
    const record = this.record(id), citation = record.result!.citations[index];
    if (!record.library) throw new Error('Source documents were not included in the snapshot. Ask DocFoo again after reconnecting its library to access sources.');
    if (!Number.isSafeInteger(index) || !citation) throw new Error('Unknown DocFoo citation.');
    const source=readDocfooDocument(record.library,citation.file),scope=this.data.library&&sameDocfooLibrary(record.library,this.data.library)?nearestDocfooGraph(source.file,this.graphs,this.data.collections):undefined;
    return {queryId:id,citation,...await this.comments.register(record.library,source,scope)};
  }
  image(id: string, rel: string, citationIndex?: number): { data: string; mimeType: string } {
    const record = this.record(id), allowed = citationIndex === undefined ? record.result!.figures : (() => {
      const citation=record.result!.citations[citationIndex];
      if(!Number.isSafeInteger(citationIndex)||!citation)throw new Error('Unknown DocFoo citation.');
      if(!record.library)throw new Error('Source documents were not included in the snapshot.');
      return readDocfooDocument(record.library,citation.file).figures;
    })();
    const figure=allowed.find(figure => figure.path === rel);
    if (!figure) throw new Error('Image is not referenced by this DocFoo answer/source.');
    if(figure.imageId){const stored=this.environment?.chatFigure?.(figure.imageId);if(!stored)throw new Error('Restored figure is unavailable.');return {data:stored.bytes.toString('base64'),mimeType:imageFormat(stored.bytes).mimeType};}
    return readDocfooImage(record.library,rel);
  }
}

function importDirectory(library:string,relative:string):string {
  let current=library;
  for(const part of ['',...relative.split('/')]){
    if(part){const existing=readdirSync(current).find(name=>name.toLowerCase()===part.toLowerCase());if(existing&&existing!==part)throw new Error('The import path conflicts with an existing folder’s letter case. Nothing was overwritten.');current=path.join(current,part);}
    if(!pathExists(current))mkdirSync(current);
    const info=lstatSync(current);if(info.isSymbolicLink()||!info.isDirectory())throw new Error('Import destination contains a link or is not a directory.');
  }
  return current;
}
function pathExists(file:string):boolean {try{lstatSync(file);return true;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}}

export function collectionFolder(name:string):string {
  let folder=name.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9 ._()\-]/g,'_').replace(/_+/g,'_').replace(/\s+/g,' ').replace(/^[ ._]+|[ ._]+$/g,'').slice(0,80).replace(/[ .]+$/g,'')||'Collection';
  if(/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(folder))folder=`Collection ${folder}`;
  return folder;
}

function docfooResourceDirectory(library: string, rel: string): string {
  const root = realpathSync(path.join(library, 'resources')), target = realpathSync(path.join(root, ...docfooScope(rel).split('/'))), inside = path.relative(root, target);
  if (inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) throw new Error('Resource folder escapes the library.');
  return target;
}
function validateScanCard(library: string, output: string, input: string): void {
  const base = path.parse(input).name.replace(/[^\p{L}\p{N}_ -]/gu, '_').trim() || 'document';
  docfooOutputDirectory(library, output);
  const parent=path.join(library,'resources',...docfooScope(output).split('/'));
  if(!existsSync(parent))return;
  const check=(dir:string)=>{for(const item of readdirSync(dir,{withFileTypes:true})){
    if(item.isSymbolicLink())throw new Error('Scan output contains symbolic links. Choose a fresh destination to keep writes in the library.');
    if(item.isDirectory())check(path.join(dir,item.name));
  }};
  for(const item of readdirSync(parent,{withFileTypes:true})){
    const suffix=item.name.startsWith(`${base}-`)?item.name.slice(base.length+1):'';
    if(item.name!==base&&!( /^\d+$/.test(suffix)&&Number(suffix)>=2))continue;
    if(item.isSymbolicLink())throw new Error('Scan output contains symbolic links. Choose a fresh destination to keep writes in the library.');
    if(item.isDirectory())check(path.join(parent,item.name));
  }
}
function docfooOutputDirectory(library: string, rel: string): void {
  const parts = docfooScope(rel).split('/');
  while (parts.length) {
    const candidate = path.join(library, 'resources', ...parts);
    if (existsSync(candidate)) { docfooResourceDirectory(library, parts.join('/')); return; }
    parts.pop();
  }
}
