import { mkdirSync, readFileSync, renameSync, existsSync, lstatSync } from "node:fs";
import { ProfileDatabase, PROFILE_DATABASE, profileRows, rowKey, type ProfileRow, type ProfileChanges } from './profile-database.js';
import { ProfileWriter } from './profile-writer.js';
import type { MemorySummary, SummaryQuery } from '../../shared/chat/memory/summary-memory.js';
import { DEFAULT_DOCFOO_DECISION_MODEL, validDecisionModelId } from '../../shared/docfoo/docfoo-decision.js';
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { AppData, Bot, BotSelection, Routine } from "../../shared/contracts/ipc.js";
import { THINKING_LEVELS } from "../../shared/agents/bot-selection.js";
import { MODEL_KEY, DEFAULT_THINKING } from '../../../pikins-model/identity.mjs';
import { applyUnsetDefaults } from '../../../pikins-model/defaults.mjs';
import { parseSubagentSettings } from '../../shared/agents/subagent-setup.js';
import { DEFAULT_BOT_APPEND_PROMPT, LEGACY_BOT_APPEND_PROMPT } from "../../shared/agents/prompt-default.js";
import { configureMemoryLearning, newMemoryLearning, validMemoryLearning } from '../../shared/chat/memory/memory.js';
import { assignBotHandles } from "../../shared/agents/bot-mentions.js";
import { resourceSettings } from "../../shared/app/resources.js";
import { compactionSettings } from '../../shared/app/compaction.js';
import { researchSettings } from '../../shared/app/research.js';
import { speechSettings } from '../../shared/speech/speech.js';
import { normalizeAppearance, parseAppearance, type Appearance } from "../../shared/app/appearance.js";
import { DOCFOO_ID, docfooBot, isDocfoo, docfooThinking } from '../../shared/docfoo/docfoo.js';
import { normalizeDocfooStudyDocuments } from '../../shared/docfoo/docfoo-comments.js';
import { normalizeSidebar, BOT_COLLECTION_LIMIT } from '../../shared/agents/bot-collections.js';
import { isAvatarVariant, nextAvatarVariant } from '../../shared/avatars/avatar.js';
import { normalizeAccessories, parseAccessories, type AvatarAccessories } from '../../shared/avatars/avatar-accessories.js';

export class Store {
  readonly file: string;
  revision = 0;
  private retired = false;
  private transacting = false;
  private deleting = new Set<string>();
  private writerInstance?: ProfileWriter;
  private readonly offline: boolean;
  private get writer(): ProfileWriter {
    if(this.offline)throw new Error('This offline profile is read-only after import.');
    return this.writerInstance ??= new ProfileWriter(this.file);
  }
  private queue: Promise<void> = Promise.resolve();
  private closing?: Promise<void>;
  private committedData!: AppData;
  private committedGraph!: ProfileGraph;
  private committedRows!: ProfileRow[];
  onError: (error: unknown) => void = error => console.error('Profile persistence:', error);
  data: AppData;
  constructor(root: string, options: { offline?: boolean; archiveLegacy?: boolean } = {}) {
    this.offline=options.offline===true;
    mkdirSync(root, { recursive: true });
    this.file = path.join(root, PROFILE_DATABASE);
    const db = new ProfileDatabase(this.file), legacy = path.join(root, 'pikins.json');
    let saved: AppData | undefined;
    let imported = false, startingRevision=0;
    try {
      saved = db.load(); startingRevision=db.snapshotRevision;
      if (!saved && existsSync(legacy)) {
        try {
          if (lstatSync(legacy).isSymbolicLink() || !lstatSync(legacy).isFile()) throw new Error('Unsafe legacy profile.');
          const parsed: unknown = JSON.parse(readFileSync(legacy, 'utf8'));
          if (parsed && typeof parsed === 'object' && (parsed as AppData).version === 1 && Array.isArray((parsed as AppData).bots)) saved = parsed as AppData;
        } catch {  }
        if (!saved) throw new Error(`Could not read app data at ${legacy}. Back it up or repair it before starting.`);
        imported = true;
      }
    this.data = saved ?? { version: 1, bots: [createBot("Chief", "#54bfae", "chief")], routines: [], approvals: [], handoffs: [], activeBotId: "", lastBotSelection: null, futureBotAppendPrompt: DEFAULT_BOT_APPEND_PROMPT, appearance: normalizeAppearance(undefined) };
    if (typeof this.data.futureBotAppendPrompt !== "string" || this.data.futureBotAppendPrompt === LEGACY_BOT_APPEND_PROMPT) this.data.futureBotAppendPrompt = DEFAULT_BOT_APPEND_PROMPT;
    if (saved && this.data.lastBotSelection === undefined) {
      this.data.lastBotSelection = null;
      const last = this.data.bots.filter(bot => !isDocfoo(bot.id)).at(-1);
      const modelKey = last?.defaultModelKey ?? last?.modelKey, thinking = last?.defaultThinking ?? last?.thinking;
      if (modelKey && thinking && (THINKING_LEVELS as readonly string[]).includes(thinking)) this.data.lastBotSelection = { modelKey, thinking };
    }
    this.data.resources = resourceSettings(this.data.resources);
    this.data.compaction = compactionSettings(this.data.compaction);
    this.data.research = researchSettings(this.data.research);
    this.data.speech = speechSettings(this.data.speech);
    this.data.appearance = normalizeAppearance(this.data.appearance);
    this.data.composio ??= { userId: `pikins-${randomUUID()}`, grants: [], audit: [] };
    this.data.composio.grants ??= [];
    this.data.composio.audit ??= [];
    this.data.skills = Array.isArray(this.data.skills) ? this.data.skills.filter(s=>s&&/^[a-f0-9-]{36}$/.test(s.id)&&typeof s.name==='string'&&typeof s.description==='string'&&/^#[a-f0-9]{6}$/i.test(s.color)&&typeof s.installed==='boolean'&&Number.isSafeInteger(s.revision)) : [];
    this.data.docfoo ??= { executable: null, library: null, scope: null, queries: [] };
    this.data.docfoo.queries ??= [];
    this.data.docfoo.decisionModel ??= DEFAULT_DOCFOO_DECISION_MODEL;
    if(!validDecisionModelId(this.data.docfoo.decisionModel))throw new Error('Saved DocFoo decision model is invalid.');
    this.data.docfoo.studyDocuments = normalizeDocfooStudyDocuments(this.data.docfoo.studyDocuments);
    for (const document of this.data.docfoo.studyDocuments) for (const comment of document.comments) if (comment.status === 'queued' || comment.status === 'running') {
      comment.status = 'interrupted'; comment.error = 'Interrupted when the app closed. Send comments to retry.';
    }
    this.data.docfoo.collections ??= {};
    this.data.docfoo.scanParallel = this.data.docfoo.scanParallel === true;
    this.data.docfoo.answerThinking = docfooThinking(this.data.docfoo.answerThinking);
    this.data.docfoo.readerThinking = docfooThinking(this.data.docfoo.readerThinking);
    if(this.data.docfoo.install?.status==='installing')this.data.docfoo.install={...this.data.docfoo.install,status:'interrupted',phase:'interrupted',message:'Installation was interrupted. Click Retry in DocFoo’s space to finish.',error:undefined,percent:undefined};
    for (const query of this.data.docfoo.queries) if (query.status === 'queued' || query.status === 'running') {
      query.status = 'interrupted'; query.completedAt = Date.now(); query.error = 'Interrupted when the app closed. Submit a new query to retry.';
    }
    this.ensureDocfoo();
    applyUnsetDefaults(this.data.bots);
    this.data.routines ??= [];
    this.data.approvals ??= [];
    this.data.handoffs ??= [];
    for (const handoff of this.data.handoffs) {
      if (handoff.status === "pending" || handoff.status === "running") {
        handoff.status = "interrupted"; handoff.completedAt = Date.now();
        handoff.answer = "This exchange was interrupted when the app closed. Ask again to retry; completed external actions may already have happened.";
      }
      if (handoff.reportStatus === 'pending' || handoff.reportStatus === 'delivering') handoff.reportStatus = 'interrupted';
    }
    for (const approval of this.data.approvals) {
      if (approval.status === "pending") approval.status = "interrupted";
      if ((approval.status === "interrupted") && approval.expiresAt <= Date.now()) approval.status = "expired";
    }
    for (const routine of this.data.routines) {
      routine.running = false;
    }
    for(const [index,bot] of this.data.bots.entries()){
      if(!isAvatarVariant(bot.avatarVariant))bot.avatarVariant=index;
      bot.accessories=normalizeAccessories(bot.accessories);
      if(bot.subagentSettings!==undefined){const settings=parseSubagentSettings(bot.subagentSettings);if(!settings)throw new Error('Saved subagent settings are invalid; restore a valid profile.');bot.subagentSettings=settings;}
    }
    if (!this.data.bots.some(b => b.role === "chief")) this.data.bots.find(b => !isDocfoo(b.id))!.role = "chief";
    if (!this.data.bots.some(b => b.id === this.data.activeBotId)) this.data.activeBotId = this.data.bots[0]!.id;
      this.normalizeForSave();
      const rows = profileRows(this.data);
      const previous = db.load();
      if(db.snapshotRevision!==startingRevision)throw new Error('The profile changed during startup. Restart PiKins before making changes.');
      const before = previous ? profileRows(previous) : [];
      const wanted = new Set(rows.map(rowKey));
      const oldRows=new Map(before.map(row=>[rowKey(row),row])), priorGraph=previous?captureGraph(previous):new Map();
      const changes:ProfileChanges={
        put:rows.filter(row=>{const prior=oldRows.get(rowKey(row));return !prior||prior.ordinal!==row.ordinal||!sameGraphValue(prior.value,row.value,priorGraph);}),
        remove:before.filter(row=>!wanted.has(rowKey(row))).map(({table,id})=>({table,id})),
      };
      this.revision=changes.put.length||changes.remove.length?db.commit(changes,startingRevision,imported):startingRevision;
      if(!db.load()||db.snapshotRevision!==this.revision)throw new Error('Could not verify the committed profile.');
      if (db.legacyPending && options.archiveLegacy !== false) {
        if (existsSync(legacy)) {
          const archive = path.join(root, 'pikins.pre-sqlite.json');
          renameSync(legacy, existsSync(archive) ? path.join(root, `pikins.pre-sqlite.${randomUUID()}.json`) : archive);
        }
        db.finishLegacyImport();
      }
    } finally { db.close(); }
    this.rememberCommitted();
  }
  setAppearance(input: unknown): Promise<Appearance> {
    const appearance = parseAppearance(input);
    if (!appearance) throw new Error("Invalid appearance settings.");
    return this.transaction(() => { this.data.appearance = appearance; return appearance; });
  }
  private ensureDocfoo(): void {
    this.data.docfoo ??= { executable: null, library: null, scope: null, queries: [] };
    const prior = this.data.bots.find(bot => isDocfoo(bot.id));
    if (this.data.bots.filter(bot => isDocfoo(bot.id)).length > 1) this.data.bots = this.data.bots.filter(bot => !isDocfoo(bot.id) || bot === prior);
    const fixed = docfooBot();
    if (prior) Object.assign(prior, fixed, { summary: prior.summary, updatedAt: prior.updatedAt });
    else this.data.bots.push(fixed);
    const registry = this.data.botHandles ??= {};
    const used = new Set([...Object.values(registry), ...this.data.bots.map(bot => bot.handle).filter(Boolean)]);
    for (const id of new Set([...Object.keys(registry), ...this.data.bots.map(bot => bot.id)])) {
      if (id === DOCFOO_ID) continue;
      const bot = this.data.bots.find(bot => bot.id === id);
      if (registry[id] !== 'docfoo' && bot?.handle !== 'docfoo') continue;
      let suffix = 2; while (used.has(`docfoo-${suffix}`)) suffix++;
      registry[id] = `docfoo-${suffix}`; used.add(registry[id]);
      const historical = this.data.botIdentities?.[id]; if(historical)historical.handle=registry[id];
      if (bot) { bot.handle = registry[id]; this.data.docfoo!.migrationNotice = `${bot.name} now uses @${bot.handle}; @docfoo is reserved for the built-in KG agent.`; }
    }
    registry[DOCFOO_ID] = 'docfoo';
    for(const bot of this.data.bots){
      if(!isDocfoo(bot.id)&&bot.memoryLearning===undefined)bot.memoryLearning=newMemoryLearning();
      if(bot.memoryLearning!==undefined&&!validMemoryLearning(bot.memoryLearning))throw new Error('Saved memory learning metadata is invalid; restore a valid profile.');
    }
    if (!this.data.bots.some(bot => !isDocfoo(bot.id))) this.data.bots.unshift(createBot('Chief', '#54bfae', 'chief'));
    this.data.routines = (this.data.routines ?? []).filter(item => !isDocfoo(item.botId));
    if (this.data.composio) this.data.composio.grants = this.data.composio.grants.filter(item => !isDocfoo(item.botId));
  }
  retire(): void { this.retired = true; }
  private normalizeForSave(): void {
    this.ensureDocfoo();
    this.data.sidebar=normalizeSidebar(this.data.sidebar,this.data.bots);
    this.data.botHandles = assignBotHandles(this.data.bots, this.data.botHandles);
    this.data.botIdentities ??= {};
    for (const { id, name, handle, color, avatarVariant, accessories } of this.data.bots) this.data.botIdentities[id] = { id, name, handle, color, avatarVariant, accessories: normalizeAccessories(accessories) };
  }
  private rememberCommitted(): void {
    this.committedData = this.data; this.committedGraph = captureGraph(this.data); this.committedRows = profileRows(this.data);
  }
  save(): Promise<void> {
    if (this.retired) return Promise.resolve();
    const next = this.data, apply = graphChanges(this.committedGraph), original = this.committedData;
    this.data = original; restoreGraph(this.committedGraph);
    return this.enqueue(() => this.commitChange(() => { apply(); if (next !== original) this.data = next; }));
  }
  transaction<T>(change: () => T): Promise<T> {
    if (this.retired) return Promise.reject(new Error('This profile has been retired.'));
    if (this.transacting) throw new Error('Nested profile transactions are not supported.');
    if(change.constructor.name==='AsyncFunction')return Promise.reject(new Error('Profile transaction callbacks must be synchronous.'));
    return this.enqueue(() => this.commitChange(change));
  }
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error('Profile database is closed.'));
    const pending = this.queue.then(work);
    this.queue = pending.then(() => undefined, () => undefined);
    return pending;
  }
  private async commitChange<T>(change: () => T): Promise<T> {
    const original = this.committedData, graph = this.committedGraph, before = this.committedRows;
    let result: T, next: AppData, apply: () => void, changes: ProfileChanges;
    this.transacting = true;
    try {
      result = change();
      if (result && typeof (result as { then?: unknown }).then === 'function') throw new Error('Profile transaction callbacks must be synchronous.');
      this.normalizeForSave(); next = this.data;
      const after = profileRows(next), old = new Map(before.map(row => [rowKey(row), row])), wanted = new Set(after.map(rowKey));
      changes = {
        put: after.filter(row => { const prior = old.get(rowKey(row)); return !prior || prior.ordinal !== row.ordinal || !sameGraphValue(prior.value, row.value, graph); }).map(row => ({ ...row, value: structuredClone(row.value) })),
        remove: before.filter(row => !wanted.has(rowKey(row))).map(({ table, id }) => ({ table, id })),
      };
      apply = graphChanges(graph);
    } finally { this.data = original; restoreGraph(graph); this.transacting = false; }
    const revision = await this.writer.commit(changes!, this.revision);
    apply!(); this.data = next!; this.revision = revision; this.rememberCommitted();
    return result!;
  }
  updateBot<T>(id: string, change: (bot: Bot) => T): Promise<T> {
    if (this.retired) return Promise.reject(new Error('This profile has been retired.'));
    if (this.transacting) throw new Error('Nested profile transactions are not supported.');
    if(change.constructor.name==='AsyncFunction')return Promise.reject(new Error('Profile transaction callbacks must be synchronous.'));
    return this.enqueue(async () => {
      const bot=this.bot(id), graph=captureGraph(bot), identity=['id','name','handle','color','avatarVariant','accessories'] as const;
      const prior=new Map(graph.get(bot)!.entries);
      let result:T, apply:()=>void, value:Bot;
      this.transacting=true;
      try {
        result=change(bot);
        if(result&&typeof (result as {then?:unknown}).then==='function')throw new Error('Profile transaction callbacks must be synchronous.');
        if(identity.some(key=>!sameGraphValue(prior.get(key),bot[key],graph)))throw new Error('Bot identity changes require a full profile transaction.');
        value=structuredClone(bot);apply=graphChanges(graph);
      } finally {restoreGraph(graph);this.transacting=false;}
      const ordinal=this.data.bots.indexOf(bot),revision=await this.writer.commit({put:[{table:'bots',id,ordinal,value:value!}],remove:[]},this.revision);
      apply!();this.revision=revision;
      const next=captureGraph(bot);
      for(const node of graph.keys())if(!next.has(node))this.committedGraph.delete(node);
      for(const [node,snapshot] of next)this.committedGraph.set(node,snapshot);
      return result!;
    });
  }
  saveMemorySummaries(botId: string, summaries: MemorySummary[]): Promise<void> {
    if (this.retired) return Promise.reject(new Error('This profile has been retired.'));
    return this.enqueue(async () => {
      this.availableBot(botId);
      if (summaries.some(summary => summary.botId !== botId)) throw new Error('Summary owner mismatch.');
      if (summaries.length) this.revision = await this.writer.commit({ put: [], remove: [], summaries }, this.revision);
    });
  }
  queryMemorySummaries(botId: string, query: SummaryQuery): Promise<unknown> {
    if (this.retired) return Promise.reject(new Error('This profile has been retired.'));
    return this.enqueue(async () => { this.availableBot(botId); return this.writer.summaries(botId, query); });
  }
  background(change: () => void, done?: () => void): void {
    if (this.retired || this.closing) return;
    void this.transaction(change).then(() => done?.()).catch(error => { try { this.onError(error); } catch {  } });
  }
  backgroundBot(id: string, change: (bot: Bot) => void, done?: () => void): void {
    if(this.retired||this.closing)return;
    void this.updateBot(id,change).then(()=>done?.()).catch(error=>{try{this.onError(error);}catch{}});
  }
  get isRetired(): boolean { return this.retired; }
  async flush(): Promise<void> { await this.queue; }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.retire();
    return this.closing = this.queue.then(() => this.writerInstance?.close());
  }
  availableBot(id: string): Bot {
    const bot = this.bot(id);
    if (this.deleting.has(id)) throw new Error('This bot is being deleted. Wait for deletion to finish.');
    return bot;
  }
  isDeleting(id: string): boolean { return this.deleting.has(id); }
  beginBotDeletion(id: string): () => void {
    this.availableBot(id); this.deleting.add(id);
    return () => { this.deleting.delete(id); };
  }
  addBot(name: string, color: string, instructions: string, selection: BotSelection, avatarVariant?: number, accessories?: AvatarAccessories, memoryLearningEnabled = true): Promise<Bot> {
    if (avatarVariant !== undefined && !isAvatarVariant(avatarVariant)) throw new Error('Invalid avatar variant.');
    const gear=accessories===undefined?normalizeAccessories(undefined):parseAccessories(accessories);
    if(!gear)throw new Error('Invalid avatar accessories.');
    selection={...selection};
    const bot = createBot(name, color);
    configureMemoryLearning(bot,memoryLearningEnabled);
    bot.avatarVariant = avatarVariant;
    bot.accessories=gear;
    bot.instructions = instructions;
    bot.modelKey = bot.defaultModelKey = selection.modelKey;
    bot.thinking = bot.defaultThinking = selection.thinking;
    return this.transaction(() => {
      bot.avatarVariant=avatarVariant??nextAvatarVariant(this.data.bots.map(item=>item.avatarVariant));
      bot.appendPrompt=this.data.futureBotAppendPrompt;
      this.data.bots.push(bot);
      this.data.activeBotId = bot.id;
      this.data.lastBotSelection = { ...selection };
      return bot;
    });
  }
  async pinBot(id:string,pinned:boolean):Promise<void> {
    this.availableBot(id);
    await this.transaction(() => {
      this.availableBot(id);
      const sidebar=this.data.sidebar!;
      sidebar.pinned=sidebar.pinned.filter(item=>item!==id);
      if(pinned)sidebar.pinned.push(id);
      else for(const collection of sidebar.collections)if(collection.botIds.includes(id))collection.collapsed=false;
    });
  }
  private placeBot(id:string,collectionId:string|null):void {
    this.availableBot(id);const sidebar=this.data.sidebar!,target=collectionId===null?undefined:this.botCollection(collectionId);
    sidebar.pinned=sidebar.pinned.filter(item=>item!==id);
    for(const collection of sidebar.collections)collection.botIds=collection.botIds.filter(item=>item!==id);
    if(target){target.botIds.push(id);target.collapsed=false;}
  }
  private sidebarBotIds(ids: readonly string[]): string[] {
    if (!Array.isArray(ids) || !ids.length || ids.length > this.data.bots.length || ids.some(id => typeof id !== 'string' || id.length > 100)) throw new Error('Select available bots to move.');
    const unique = [...new Set(ids)];
    for (const id of unique) this.availableBot(id);
    return unique;
  }
  moveBot(id:string,collectionId:string|null):Promise<void> {return this.moveBots([id],collectionId);}
  moveBots(botIds: readonly string[], collectionId: string | null): Promise<void> {
    const ids = this.sidebarBotIds(botIds);
    return this.transaction(() => {
      this.sidebarBotIds(ids);
      if (collectionId !== null) this.botCollection(collectionId);
      for (const id of ids) this.placeBot(id, collectionId);
    });
  }
  placeSidebarBot(id:string,sectionId:string,beforeBotId:string|null=null):Promise<void> {return this.placeSidebarBots([id],sectionId,beforeBotId);}
  async placeSidebarBots(botIds: readonly string[], sectionId: string, beforeBotId: string | null = null): Promise<void> {
    const ids = this.sidebarBotIds(botIds);
    if (sectionId !== 'pinned' && sectionId !== 'unassigned') this.botCollection(sectionId);
    if (beforeBotId !== null && ids.includes(beforeBotId)) return;
    await this.transaction(() => {
      this.sidebarBotIds(ids);
      const sidebar = this.data.sidebar!, target = sectionId === 'pinned' ? sidebar.pinned : sectionId === 'unassigned' ? undefined : this.botCollection(sectionId).botIds;
      if (beforeBotId !== null && (!target || !target.includes(beforeBotId))) throw new Error('The drop position is no longer available.');
      if (sectionId === 'pinned') sidebar.pinned = sidebar.pinned.filter(id => !ids.includes(id));
      else for (const id of ids) this.placeBot(id, sectionId === 'unassigned' ? null : sectionId);
      const destination = sectionId === 'pinned' ? sidebar.pinned : sectionId === 'unassigned' ? undefined : this.botCollection(sectionId).botIds;
      if (destination) {
        const remaining = destination.filter(id => !ids.includes(id)), index = beforeBotId === null ? remaining.length : remaining.indexOf(beforeBotId);
        remaining.splice(index, 0, ...ids);
        destination.splice(0, destination.length, ...remaining);
      }
    });
  }
  async createBotCollection(botId?:string | readonly string[]):Promise<string> {
    const ids = botId === undefined ? [] : this.sidebarBotIds(typeof botId === 'string' ? [botId] : botId);
    if(this.data.sidebar!.collections.length>=BOT_COLLECTION_LIMIT)throw new Error(`Keep at most ${BOT_COLLECTION_LIMIT} bot collections.`);
    const id=randomUUID();
    await this.transaction(() => {
      if (ids.length) this.sidebarBotIds(ids);
      const sidebar=this.data.sidebar!;
      if(sidebar.collections.length>=BOT_COLLECTION_LIMIT)throw new Error(`Keep at most ${BOT_COLLECTION_LIMIT} bot collections.`);
      sidebar.collections.push({id,name:'New collection',botIds:[],collapsed:false});
      for (const botId of ids) this.placeBot(botId,id);
    });return id;
  }
  async renameBotCollection(id:string,name:string):Promise<void> {
    const label=name.trim();if(!label||label.length>70||/[\x00-\x1f]/.test(label))throw new Error('Give the collection a name, up to 70 characters.');
    await this.transaction(() => { this.botCollection(id).name=label; });
  }
  async reorderBotCollection(id:string,direction:'up'|'down'):Promise<void> {
    this.botCollection(id);const collections=this.data.sidebar!.collections,index=collections.findIndex(item=>item.id===id),next=index+(direction==='up'?-1:1);
    if(next<0||next>=collections.length)return;
    await this.transaction(() => {
      this.botCollection(id);const collections=this.data.sidebar!.collections,index=collections.findIndex(item=>item.id===id),next=index+(direction==='up'?-1:1);
      if(next>=0&&next<collections.length)[collections[index],collections[next]]=[collections[next]!,collections[index]!];
    });
  }
  deleteBotCollection(id:string):Promise<void> {
    return this.transaction(() => {
      this.botCollection(id);
      this.data.sidebar!.collections=this.data.sidebar!.collections.filter(collection=>collection.id!==id);
    });
  }
  collapseBotCollection(id:string,collapsed:boolean):Promise<void> {return this.transaction(() => { this.botCollection(id).collapsed=collapsed; });}
  private botCollection(id:string){const collection=this.data.sidebar!.collections.find(item=>item.id===id);if(!collection)throw new Error('Bot collection no longer exists.');return collection;}
  bot(id: string): Bot { const bot = this.data.bots.find(b => b.id === id); if (!bot) throw new Error("Unknown bot"); return bot; }
  routine(id: string): Routine { const routine = this.data.routines.find(r => r.id === id); if (!routine) throw new Error("Unknown routine"); return routine; }
}
type ProfileGraph = Map<object, { entries: [string, unknown][]; length?: number }>;
function captureGraph(data: object): ProfileGraph {
  const snapshots: ProfileGraph = new Map();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object' || snapshots.has(value)) return;
    const entries = Object.entries(value);
    snapshots.set(value, { entries, length: Array.isArray(value) ? value.length : undefined });
    for (const [, child] of entries) visit(child);
  };
  visit(data); return snapshots;
}
function setEntries(value: object, entries: [string, unknown][], length?: number): void {
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) delete record[key];
  for (const [key, prior] of entries) Object.defineProperty(record, key, { value: prior, enumerable: true, configurable: true, writable: true });
  if (Array.isArray(value)) value.length = length!;
}
function restoreGraph(graph: ProfileGraph): void {
  for (const [value, snapshot] of graph) {
    const entries = Object.entries(value);
    if ((Array.isArray(value) ? value.length : undefined) !== snapshot.length || entries.length !== snapshot.entries.length || entries.some(([key, next], i) => key !== snapshot.entries[i]?.[0] || !Object.is(next, snapshot.entries[i]?.[1]))) setEntries(value, snapshot.entries, snapshot.length);
  }
}
function graphChanges(graph: ProfileGraph): () => void {
  const changed: Array<{ value: object; put: [string, unknown][]; remove: string[]; length?: number }> = [];
  for (const [value, prior] of graph) {
    const entries = Object.entries(value), old = new Map(prior.entries), keys = new Set(entries.map(([key]) => key));
    const put = entries.filter(([key, next]) => !old.has(key) || !Object.is(next, old.get(key))), remove = prior.entries.filter(([key]) => !keys.has(key)).map(([key]) => key);
    const length = Array.isArray(value) && value.length !== prior.length ? value.length : undefined;
    if (put.length || remove.length || length !== undefined) changed.push({ value, put, remove, length });
  }
  return () => { for (const { value, put, remove, length } of changed) {
    for (const key of remove) delete (value as Record<string, unknown>)[key];
    for (const [key, next] of put) Object.defineProperty(value, key, { value: next, enumerable: true, configurable: true, writable: true });
    if (Array.isArray(value) && length !== undefined) value.length = length;
  } };
}
function sameGraphValue(before: unknown, after: unknown, graph: ProfileGraph): boolean {
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return Object.is(before, after);
  if (Array.isArray(before) !== Array.isArray(after)) return false;
  const snapshot = graph.get(before), old = snapshot?.entries ?? Object.entries(before), entries = Object.entries(after);
  if (Array.isArray(before) && (snapshot?.length ?? before.length) !== (after as unknown[]).length) return false;
  if (old.length !== entries.length) return false;
  const values = new Map(old);
  return entries.every(([key, value]) => values.has(key) && sameGraphValue(values.get(key), value, graph));
}
export function createBot(name: string, color = "#6787ff", role: Bot["role"] = "bot"): Bot {
  return { id: randomUUID(), name: name.slice(0, 70), color, role, instructions: "", memory: [], memoryLearning: newMemoryLearning(), workspace: null, appendPrompt: DEFAULT_BOT_APPEND_PROMPT, modelKey: MODEL_KEY, thinking: DEFAULT_THINKING, defaultModelKey: MODEL_KEY, defaultThinking: DEFAULT_THINKING, sessionFile: null, summary: "", updatedAt: Date.now(), browserUrl: "about:blank" };
}
