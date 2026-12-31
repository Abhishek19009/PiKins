import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync, openSync, closeSync, readSync, writeSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { SessionManager, type SessionEntry } from '@earendil-works/pi-coding-agent';
import { Marked } from 'marked';
import { skillDocument, Skills, validSkillReference } from '../skills/skills.js';
import type { AppData, Message } from '../../shared/contracts/ipc.js';
import { validMemoryLearning } from '../../shared/chat/memory/memory.js';
import { researchSettings, parseResearchSettings } from '../../shared/app/research.js';
import { speechSettings, parseSpeechSettings } from '../../shared/speech/speech.js';
import { compactionSettings, parseCompactionSettings } from '../../shared/app/compaction.js';
import { isDocfoo, docfooScope, type DocfooFigure, type DocfooQuery } from '../../shared/docfoo/docfoo.js';
import { validImageRef, IMAGE_MAX_BYTES, type ChatImage } from '../../shared/media/media.js';
import { validChatFile, type ChatFile } from '../../shared/media/chat-files.js';
import { attachmentMaxBytes } from '../../shared/media/attachments.js';
import { validateFileBytes } from '../media/chat-files.js';
import { BACKUP_MAX_BYTES, BACKUP_MAX_FILES, type BackupSummary } from '../../shared/backup/backup.js';
import { transcriptMessages } from '../chat/messages.js';
import { archivedRecords } from '../chat/compaction/compaction-archive.js';
import type { TranscriptArchive } from '../../shared/chat/transcript.js';
import { imageFormat } from '../media/media-format.js';
import { PEER_REQUEST } from '../agents/collaboration.js';
import { PARTIAL_RESPONSE } from '../../shared/chat/responses.js';
import { Store } from '../storage/store.js';
import { PROFILE_DATABASE, ProfileDatabase, readProfileWithSummaries } from '../storage/profile-database.js';
import { validMemorySummary, type MemorySummary } from '../../shared/chat/memory/summary-memory.js';
import { memorySummaryId } from '../chat/memory/summary-memory.js';
import { validDecisionModelId } from '../../shared/docfoo/docfoo-decision.js';
import { readReplayBytes, replayRelative, verifyReplayBytes } from '../docfoo/docfoo-replays.js';
import { REPLAY_LIMITS, replayQueryId, validReplayRef } from '../../shared/docfoo/docfoo-replay.js';

export interface BackupFile { path: string; bytes: number; sha256: string; }
export interface BackupManifest extends BackupSummary { format: 'pikins-backup'; version: 1; files: BackupFile[]; }
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const hash = (v: Buffer) => createHash('sha256').update(v).digest('hex');
const json = (v: unknown) => Buffer.from(JSON.stringify(v, null, 2) + '\n');
import { parseSubagentSettings } from '../../shared/agents/subagent-setup.js';
export function validBotId(v: unknown): v is string { return typeof v === 'string' && (UUID.test(v) || isDocfoo(v)); }

export function backupRelative(v: string): string {
  if (typeof v !== 'string' || v.includes('\\') || v.includes(':') || v.startsWith('/') || v.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('Unsafe snapshot path.');
  if (['manifest.json', 'pikins.json', 'pi/models.json', 'summary-memory.json'].includes(v)) return v;
  const parts = v.split('/');
  if (parts.length === 3 && parts[0] === 'sessions' && UUID.test(parts[1]!) && ['current.jsonl','transcript.jsonl'].includes(parts[2]!)) return v;
  if (parts.length === 3 && parts[0] === 'skills' && UUID.test(parts[1]!) && parts[2] === 'SKILL.md') return v;
  if (parts.length === 4 && parts[0] === 'skills' && UUID.test(parts[1]!) && validSkillReference(parts.slice(2).join('/'))) return v;
  if (/^chat-images\/[a-f0-9]{64}\.(original|preview|json)$/.test(v)) return v;
  if (parts.length===3 && parts[0]==='chat-files' && UUID.test(parts[1]!) && /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.(original|json)$/.test(parts[2]!)) return v;
  if (parts.length === 2 && parts[0] === 'docfoo-replays' && replayQueryId(parts[1]!.replace(/\.json$/, '')) && parts[1]!.endsWith('.json')) return v;
  throw new Error('Snapshot contains an unsupported file.');
}
export function checkedFile(root: string, relative: string): string {
  if (path.isAbsolute(relative) || relative.split(/[\\/]/).some(p => p === '..' || p === '.' || !p)) throw new Error('File leaves app data.');
  let current = root;
  for (const part of relative.split(/[\\/]/)) {
    current = path.join(current, part);
    if (lstatSync(current).isSymbolicLink()) throw new Error('Snapshot files cannot be symbolic links.');
  }
  if (!lstatSync(current).isFile()) throw new Error('Snapshot file is not a regular file.');
  return current;
}
function boundedRead(root: string, rel: string, max = BACKUP_MAX_BYTES): Buffer {
  const file = checkedFile(root, rel);
  if (lstatSync(file).size > max) throw new Error('A snapshot file exceeds the size limit.');
  return readFileSync(file);
}
function transform(value: unknown, fn: (v: Record<string, unknown>) => unknown | undefined, depth = 0): unknown {
  if (depth > 80) throw new Error('Snapshot JSON is nested too deeply.');
  if (Array.isArray(value)) return value.map(v => transform(v, fn, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const v = value as Record<string, unknown>, replacement = fn(v);
  if (replacement !== undefined) return replacement;
  return Object.fromEntries(Object.entries(v).map(([k, v]) => [k, transform(v, fn, depth + 1)]));
}

export function retainedBranch(branch: SessionEntry[], hiddenTimes: readonly number[] = []): SessionEntry[] {
  const hidden = new Set(hiddenTimes), kept: SessionEntry[] = [];
  let turn: SessionEntry[] = [];
  const flush = () => {
    const first = turn[0], last = [...turn].reverse().find(e => e.type === 'message' && e.message.role === 'assistant');
    const time = first?.type === 'message' && first.message.role === 'user' ? first.message.timestamp : first?.type === 'custom_message' && first.customType === PEER_REQUEST ? Date.parse(first.timestamp) : undefined;
    const failed = last?.type === 'message' && last.message.role === 'assistant' && ['error', 'aborted'].includes(last.message.stopReason);
    const partial=turn.some(entry=>entry.type==='custom'&&entry.customType===PARTIAL_RESPONSE);
    if (partial || time === undefined || !hidden.has(time) && !failed) kept.push(...turn.filter(e => !(e.type === 'message' && e.message.role === 'assistant' && ['pending', 'error', 'aborted'].includes(e.message.stopReason))));
    turn = [];
  };
  for (const entry of branch) {
    if (entry.type === 'message' && entry.message.role === 'user' || entry.type === 'custom_message' && entry.customType === PEER_REQUEST) flush();
    turn.push(entry);
  }
  flush();
  const ids = new Set(kept.map(e => e.id));
  return kept.filter(e => (e.type !== 'branch_summary' || ids.has(e.fromId)) && (e.type !== 'context_edit' || ids.has(e.targetId))).map((e, index, entries) => {
    const next = structuredClone(e); next.parentId = index ? entries[index - 1]!.id : null;
    if (next.type === 'compaction' && !ids.has(next.firstKeptEntryId)) {
      const old = branch.findIndex(e => e.id === next.firstKeptEntryId);
      next.firstKeptEntryId = entries.find(e => branch.indexOf(e) >= old)?.id ?? next.id;
    }
    if (next.type === 'label' && !ids.has(next.targetId)) next.targetId = next.id;
    return next;
  });
}

export function displayedFigures(text: string, figures: readonly DocfooFigure[], caller = false): DocfooFigure[] {
  const hrefs = new Set<string>(), parser = new Marked({ gfm: true });
  parser.walkTokens(parser.lexer(text), token => {
    if (token.type === 'image') hrefs.add(token.href);
    if (caller && token.type === 'codespan') hrefs.add(token.text);
  });
  return figures.filter(f => hrefs.has(f.path) || !!f.url && hrefs.has(f.url) || !!f.markdown && [...f.markdown.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))/g)].some(m => hrefs.has(m[1] ?? m[2]!)));
}

export function portableModels(raw: unknown): { providers: Record<string, unknown> } {
  const providers: Record<string, unknown> = {};
  for (const [name, rawProvider] of Object.entries(object(object(raw).providers))) {
    const overrides: Record<string, unknown> = {};
    for (const [id, rawOverride] of Object.entries(object(object(rawProvider).modelOverrides))) {
      const limits: Record<string, number> = {};
      for (const key of ['contextWindow', 'maxTokens']) {
        const value = object(rawOverride)[key]; if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) limits[key] = value;
      }
      if (Object.keys(limits).length) Object.defineProperty(overrides, id, { value: limits, enumerable: true });
    }
    if (Object.keys(overrides).length) Object.defineProperty(providers, name, { value: { modelOverrides: overrides }, enumerable: true });
  }
  return { providers };
}

export function mergeRestoredModels(local: unknown, restored: unknown): Record<string, unknown> {
  const current = object(local), providers = Object.fromEntries(Object.entries(object(current.providers)).map(([id, raw]) => {
    const provider = { ...object(raw) }, overrides = Object.fromEntries(Object.entries(object(provider.modelOverrides)).flatMap(([model, value]) => {
      const extra = { ...object(value) }; delete extra.contextWindow; delete extra.maxTokens;
      return Object.keys(extra).length ? [[model, extra]] : [];
    }));
    if (Object.keys(overrides).length) provider.modelOverrides = overrides; else delete provider.modelOverrides;
    return [id, provider];
  }));
  for (const [id, raw] of Object.entries(object(object(restored).providers))) {
    const provider = { ...object(Object.hasOwn(providers, id) ? providers[id] : undefined) }, overrides = { ...object(provider.modelOverrides) };
    for (const [model, limits] of Object.entries(object(object(raw).modelOverrides))) Object.defineProperty(overrides, model, { value: { ...object(Object.hasOwn(overrides, model) ? overrides[model] : undefined), ...object(limits) }, enumerable: true, configurable: true });
    provider.modelOverrides = overrides; Object.defineProperty(providers, id, { value: provider, enumerable: true, configurable: true });
  }
  return { ...current, providers };
}

export function collectBackup(root: string, destination: string, limit = BACKUP_MAX_BYTES): BackupManifest {
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  const snapshot = existsSync(path.join(root, PROFILE_DATABASE)) ? readProfileWithSummaries(checkedFile(root, PROFILE_DATABASE),limit) : {data:JSON.parse(boundedRead(root, 'pikins.json', limit).toString('utf8')) as AppData,summaries:[]};
  const { data, summaries } = snapshot;
  validateData(data); validateSummaries(summaries,data);
  const files: BackupFile[] = [], assets = new Map<string, ChatImage>(), inline = new Map<string, () => Buffer>();
  let physical = 0, hydrationExtra = 0;
  const budget = () => { if (physical + hydrationExtra > limit) throw new Error('Snapshot exceeds the 500 MB limit. Use a backup method with a larger size limit, then try again. Nothing was uploaded.'); };
  const add = (rel: string, bytes: Buffer) => {
    backupRelative(rel); if (files.length >= BACKUP_MAX_FILES || files.some(f => f.path === rel)) throw new Error('Snapshot has too many or duplicate files.');
    physical += bytes.length; budget();
    const file = path.join(destination, ...rel.split('/')); mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
    files.push({ path: rel, bytes: bytes.length, sha256: hash(bytes) });
  };
  const addArchive = (rel: string, archive: TranscriptArchive) => {
    backupRelative(rel); physical += archive.bytes; budget();
    if(files.length >= BACKUP_MAX_FILES || files.some(file=>file.path===rel))throw new Error('Snapshot has too many or duplicate files.');
    const input=openSync(archive.file,'r'),outputFile=path.join(destination,...rel.split('/'));mkdirSync(path.dirname(outputFile),{recursive:true,mode:0o700});
    const output=openSync(outputFile,'wx',0o600),digest=createHash('sha256'),buffer=Buffer.allocUnsafe(64*1024);
    try{let offset=0;while(offset<archive.bytes){const count=readSync(input,buffer,0,Math.min(buffer.length,archive.bytes-offset),offset);if(!count)throw new Error('Truncated transcript archive.');let written=0;while(written<count)written+=writeSync(output,buffer,written,count-written);digest.update(buffer.subarray(0,count));offset+=count;}}
    finally{closeSync(input);closeSync(output);}
    files.push({path:rel,bytes:archive.bytes,sha256:digest.digest('hex')});
  };
  const metadata = (bytes: Buffer, name = 'Chat image'): ChatImage => {
    if (bytes.length > IMAGE_MAX_BYTES) throw new Error('A chat image exceeds the 10 MB image limit.');
    const ref = { id: hash(bytes), name: name.slice(0, 150), ...imageFormat(bytes), bytes: bytes.length };
    if (!validImageRef(ref)) throw new Error('A chat image has invalid metadata.'); return ref;
  };
  const resolveInline = (part: { data: string; mimeType: string }): ChatImage => {
    if (part.data.length > Math.ceil(IMAGE_MAX_BYTES * 4 / 3) + 4) throw new Error('A chat image exceeds the image limit.');
    const bytes = Buffer.from(part.data, 'base64'), ref = metadata(bytes); inline.set(ref.id, () => Buffer.from(part.data, 'base64'));
    const rel = `chat-images/${ref.id}.json`;
    if (existsSync(path.join(root, rel))) { const saved: unknown = JSON.parse(boundedRead(root, rel, 16000).toString()); if (validImageRef(saved) && saved.id === ref.id) return saved; }
    return ref;
  };
  const addImage = (ref: ChatImage, bytes?: Buffer) => {
    if (assets.has(ref.id)) return;
    const original = `chat-images/${ref.id}.original`;
    const image = bytes ?? (existsSync(path.join(root, original)) ? boundedRead(root, original, IMAGE_MAX_BYTES) : inline.get(ref.id)?.());
    if (!image) throw new Error('A referenced chat image is missing. Reconnect its source or clear that chat before backing up.');
    const verified = metadata(image, ref.name);
    if (verified.id !== ref.id || verified.bytes !== ref.bytes || verified.mimeType !== ref.mimeType || verified.width !== ref.width || verified.height !== ref.height) throw new Error('A referenced chat image is missing or corrupt.');
    assets.set(ref.id, ref); add(`chat-images/${ref.id}.original`, image);
    add(`chat-images/${ref.id}.json`, json({ ...ref, persisted: true })); inline.delete(ref.id);
    const preview = `chat-images/${ref.id}.preview`;
    if (existsSync(path.join(root, preview))) {
      const bytes = boundedRead(root, preview, IMAGE_MAX_BYTES); if (imageFormat(bytes).mimeType !== 'image/png') throw new Error('A chat image preview is invalid.'); add(preview, bytes);
    }
  };
  const chatAssets = new Set<string>();
  const addChatFile = (botId:string,ref:ChatFile) => {
    const key=`${botId}/${ref.id}`;if(chatAssets.has(key))return;
    const saved:unknown=JSON.parse(boundedRead(root,`chat-files/${key}.json`,16000).toString('utf8'));
    const bytes=boundedRead(root,`chat-files/${key}.original`,attachmentMaxBytes(ref.name));
    if(!validChatFile(saved)||saved.id!==ref.id||saved.name!==ref.name||saved.kind!==ref.kind||saved.bytes!==ref.bytes||saved.sha256!==ref.sha256||bytes.length!==ref.bytes||hash(bytes)!==ref.sha256||validateFileBytes(ref.name,bytes)!==ref.kind)throw new Error('A referenced chat file is missing or corrupt.');
    add(`chat-files/${key}.original`,bytes);add(`chat-files/${key}.json`,json({...ref,persisted:true}));chatAssets.add(key);
  };
  const transcripts = new Map<string, Message[]>(), sessions: Array<{ botId: string; header: unknown; entries: SessionEntry[] }> = [];
  for (const bot of data.bots) {
    if (isDocfoo(bot.id) || !bot.sessionFile) { if(bot.transcript)throw new Error('An archived conversation is missing its active checkpoint.');bot.sessionFile = null; bot.summary = ''; continue; }
    const relative = path.relative(root, bot.sessionFile), expected = path.join('sessions', bot.id) + path.sep;
    if (!relative.startsWith(expected) || !relative.endsWith('.jsonl')) throw new Error('A bot session is outside its app-owned session folder.');
    if (!existsSync(path.join(root, relative))) { if(bot.transcript)throw new Error('An archived conversation is missing its active checkpoint.');bot.sessionFile = null; bot.summary = ''; continue; }
    const file = checkedFile(root, relative); if (lstatSync(file).size > BACKUP_MAX_BYTES * 3) throw new Error('A session archive is too large to inspect safely.');
    const manager = SessionManager.open(file), branch = bot.transcript?manager.getBranch():retainedBranch(manager.getBranch(), bot.hiddenTurnTimes), header = manager.getHeader();
    if (!header) throw new Error('A current chat session has no header.');
    const archived:Message[]=[];
    if(bot.transcript){
      const archiveRelative=path.relative(root,bot.transcript.file);
      if(archiveRelative!==path.join('sessions',bot.id,'transcript.jsonl'))throw new Error('Transcript archive is outside its bot folder.');
      checkedFile(root,archiveRelative);
      for(const record of archivedRecords(bot.transcript,bot.id))archived.push(...record.messages);
      addArchive(`sessions/${bot.id}/transcript.jsonl`,bot.transcript);bot.transcript.file=`sessions/${bot.id}/transcript.jsonl`;
    }
    const messages = [...archived,...transcriptMessages({ sessionManager: { getBranch: () => branch } as SessionManager }, bot.hiddenTurnTimes, data.handoffs.filter(h => h.toId === bot.id), resolveInline)];
    if(bot.transcript)transform(branch,part=>{if(part.type==='image'&&typeof part.data==='string'&&typeof part.mimeType==='string')addImage(resolveInline(part as {data:string;mimeType:string}));return undefined;});
    transcripts.set(bot.id, messages);
    for (const message of messages) { for (const ref of message.images ?? []) addImage(ref); for(const ref of message.files??[])addChatFile(bot.id,ref); }
    bot.summary = [...messages].reverse().find(m => m.role === 'assistant')?.text.slice(0, 240) ?? '';
    bot.sessionFile = `sessions/${bot.id}/current.jsonl`; delete bot.hiddenTurnTimes;
    sessions.push({ botId: bot.id, header: { type: 'session', version: 3, id: header.id, timestamp: header.timestamp, cwd: `agents/${bot.id}` }, entries: branch });
  }
  const exchanges = new Set([...transcripts.values()].flat().map(m => m.collaborationId).filter(Boolean));
  data.handoffs = data.handoffs.filter(h => exchanges.has(h.id)); data.approvals = [];
  const linkedQueries = new Set(data.handoffs.map(h => h.docfooQueryId).filter(Boolean));
  const queries: DocfooQuery[] = [];
  for (const query of data.docfoo?.queries ?? []) {
    if (query.studyCommentId || query.hidden && !linkedQueries.has(query.id)) continue;
    const result = query.result, visible = new Set<DocfooFigure>();
    if (result) {
      if (!query.hidden || linkedQueries.has(query.id)) for (const figure of displayedFigures(result.answer, result.figures)) visible.add(figure);
      for (const [botId, messages] of transcripts) {
        if (!data.handoffs.some(h => (h.fromId === botId || h.reportedToId === botId) && h.docfooQueryId === query.id)) continue;
        for (const message of messages.filter(m => m.role === 'assistant')) for (const figure of displayedFigures(message.text, result.figures, true)) visible.add(figure);
      }
      for (const figure of visible) {
        let bytes: Buffer;
        if (figure.imageId) bytes = boundedRead(root, `chat-images/${figure.imageId}.original`, IMAGE_MAX_BYTES);
        else {
          const rel = docfooScope(figure.path), libraryRoot = realpathSync(path.join(query.library, 'resources'));
          const file = checkedFile(libraryRoot, rel); if (lstatSync(file).size > IMAGE_MAX_BYTES) throw new Error('A displayed DocFoo figure exceeds 10 MB.'); bytes = readFileSync(file);
        }
        const ref = metadata(bytes, path.posix.basename(figure.path)); addImage(ref, bytes); figure.imageId = ref.id;
      }
      result.figures = result.figures.filter(f => visible.has(f));
      for (const cite of result.citations) delete cite.url;
    }
    if (query.replay) {
      let bytes: Buffer | undefined;
      try { bytes = readReplayBytes(root,query); }
      catch { delete query.replay; query.replayError = 'The recorded graph replay was missing or corrupt when this backup was created.'; }
      if (bytes) add(replayRelative(query.id),bytes);
    }
    if (query.hidden) { query.query = ''; delete query.error; }
    query.library = ''; queries.push(query);
  }
  if (data.docfoo) {
    delete data.docfoo.studyDocuments;
    data.docfoo = { ...data.docfoo, executable: null, library: null, scope: null, queries, install: { status: 'not-installed', phase: '', message: 'Reconnect DocFoo after restoring.' }, migrationNotice: undefined };
  }
  for (const bot of data.bots) bot.workspace = null;
  for (const routine of data.routines) { routine.running = false; routine.enabled = false; routine.lastResult = ''; routine.lastRunAt = null; }
  if (data.composio) {
    const currentSince = new Map([...transcripts].map(([id, messages]) => [id, messages.reduce((earliest, m) => Math.min(earliest, m.time ?? Infinity), Infinity)]));
    data.composio = { userId: '', grants: [], audit: data.composio.audit.filter(a => a.at >= (currentSince.get(a.botId) ?? Infinity)) };
  }
  const identityIds = new Set([...data.bots.map(b => b.id), ...data.handoffs.flatMap(h => [h.fromId, h.toId])]);
  data.botIdentities = Object.fromEntries(Object.entries(data.botIdentities ?? {}).filter(([id]) => identityIds.has(id)));
  data.botHandles = Object.fromEntries(Object.entries(data.botHandles ?? {}).filter(([id]) => identityIds.has(id)));
  const portable: AppData = { compaction: compactionSettings(data.compaction), research: researchSettings(data.research), speech: speechSettings(data.speech), version: 1, bots: data.bots, routines: data.routines, approvals: [], handoffs: data.handoffs, activeBotId: data.activeBotId, appearance: data.appearance, resources: data.resources, sidebar: data.sidebar, skills: data.skills?.filter(skill=>!skill.plugin), docfoo: data.docfoo, composio: data.composio, lastBotSelection: data.lastBotSelection, futureBotAppendPrompt: data.futureBotAppendPrompt, botHandles: data.botHandles, botIdentities: data.botIdentities };
  add('pikins.json', json(portable));
  if(summaries.length)add('summary-memory.json',json({version:1,summaries}));
  for (const session of sessions) {
    const visibleImages = new Set((transcripts.get(session.botId) ?? []).flatMap(m => m.images ?? []).map(i => i.id));
    if(data.bots.find(bot=>bot.id===session.botId)?.transcript)transform(session.entries,part=>{if(part.type==='image'&&typeof part.data==='string')visibleImages.add(createHash('sha256').update(part.data,'base64').digest('hex'));return undefined;});
    const entries = transform(session.entries, part => {
      if (part.type === 'image' && ('data' in part || 'mimeType' in part)) {
        if (typeof part.data !== 'string' || typeof part.mimeType !== 'string') return { type: 'text', text: '[Image not displayed in this chat; omitted from backup]' };
        const id = createHash('sha256').update(part.data, 'base64').digest('hex');
        if (!visibleImages.has(id)) return { type: 'text', text: '[Image not displayed in this chat; omitted from backup]' };
        const marker = { type: 'pikins-backup-image', id, mimeType: part.mimeType };
        hydrationExtra += Buffer.byteLength(JSON.stringify(part)) - Buffer.byteLength(JSON.stringify(marker)); budget(); return marker;
      }
      if (Array.isArray(part.chatFiles)) return { ...part, chatFiles: part.chatFiles.filter(v => validChatFile(v) && chatAssets.has(`${session.botId}/${v.id}`)), ...(Array.isArray(part.chatImages)?{chatImages:part.chatImages.filter(v=>validImageRef(v)&&visibleImages.has(v.id))}:{}) };
      if (Array.isArray(part.chatImages)) return { ...part, chatImages: part.chatImages.filter(v => validImageRef(v) && visibleImages.has(v.id)) };
      return undefined;
    }) as unknown[];
    add(`sessions/${session.botId}/current.jsonl`, Buffer.from([session.header, ...entries].map(e => JSON.stringify(e)).join('\n') + '\n'));
  }
  for (const skill of portable.skills ?? []) {
    add(`skills/${skill.id}/SKILL.md`, boundedRead(root, `skills/${skill.id}/SKILL.md`, 200_000));
    for(const reference of skill.files??[])add(`skills/${skill.id}/${reference}`,boundedRead(root,`skills/${skill.id}/${reference}`,200_000));
  }
  const models = path.join(root, 'pi', 'models.json');
  add('pi/models.json', json(portableModels(existsSync(models) ? JSON.parse(boundedRead(root, 'pi/models.json', 16 * 1024 * 1024).toString()) : {})));
  const manifest: BackupManifest = { format: 'pikins-backup', version: 1, createdAt: Date.now(), bots: data.bots.length, images: assets.size, bytes: physical + hydrationExtra, files };
  let manifestBytes = json(manifest); manifest.bytes += manifestBytes.length; manifestBytes = json(manifest);
  if (manifest.bytes > limit) throw new Error('Snapshot exceeds the 500 MB limit. Nothing was uploaded.');
  writeFileSync(path.join(destination, 'manifest.json'), manifestBytes, { mode: 0o600, flag: 'wx' });
  return manifest;
}

function validateSummaries(raw: unknown, data: AppData): asserts raw is MemorySummary[] {
  if(!Array.isArray(raw))throw new Error('Snapshot summary memory is invalid.');
  const owners=new Set(data.bots.filter(bot=>!isDocfoo(bot.id)).map(bot=>bot.id)),ids=new Set<string>();
  for(const summary of raw){
    if(!validMemorySummary(summary)||!owners.has(summary.botId)||ids.has(summary.id)||memorySummaryId(summary.botId,summary.sessionId,summary.compactionId)!==summary.id)throw new Error('Snapshot contains invalid, duplicate or orphaned summary memory.');
    ids.add(summary.id);
  }
}
function validateData(raw: unknown): asserts raw is AppData {
  const data = raw as AppData;
  if (!data || data.version !== 1 || !Array.isArray(data.bots) || !data.bots.length || data.bots.length > 2000 || !Array.isArray(data.routines) || !Array.isArray(data.handoffs) || !Array.isArray(data.approvals)) throw new Error('Snapshot configuration has an invalid schema.');
  if (data.research && !parseResearchSettings(data.research) || data.speech && !parseSpeechSettings(data.speech)) throw new Error('Snapshot contains invalid research or speech preferences.');
  if (data.compaction !== undefined && !parseCompactionSettings(data.compaction)) throw new Error('Snapshot contains invalid compaction preferences.');
  const ids = new Set<string>();
  for (const bot of data.bots) {
    if (!bot || !validBotId(bot.id) || ids.has(bot.id) || typeof bot.name !== 'string' || typeof bot.instructions !== 'string' || !/^#[a-f0-9]{6}$/i.test(bot.color) || !Array.isArray(bot.memory) || bot.memory.some(m => typeof m !== 'string') || !['chief', 'bot'].includes(bot.role) || bot.sessionFile !== null && typeof bot.sessionFile !== 'string') throw new Error('Snapshot contains an invalid bot.');
    for (const field of ['modelKey', 'thinking', 'defaultModelKey', 'defaultThinking', 'appendPrompt', 'sessionModelKey', 'sessionThinking'] as const) if (bot[field] != null && typeof bot[field] !== 'string') throw new Error('Snapshot bot settings are invalid.');
    if(bot.subagentSettings!==undefined&&!parseSubagentSettings(bot.subagentSettings))throw new Error('Snapshot subagent settings are invalid.');
    if(bot.memoryLearning !== undefined && !validMemoryLearning(bot.memoryLearning)) throw new Error('Snapshot memory learning metadata is invalid.');
    if(bot.transcript&&(!bot.transcript.file||typeof bot.transcript.file!=='string'||!Number.isSafeInteger(bot.transcript.bytes)||bot.transcript.bytes<=0||typeof bot.transcript.compactionId!=='string'||!bot.transcript.compactionId||bot.transcript.summary!==undefined&&(typeof bot.transcript.summary!=='string'||bot.transcript.summary.length>240)))throw new Error('Snapshot transcript metadata is invalid.');
    if(bot.archivedUsage&&['input','output','cost'].some(key=>!Number.isFinite(bot.archivedUsage![key as keyof typeof bot.archivedUsage])||bot.archivedUsage![key as keyof typeof bot.archivedUsage]!<0))throw new Error('Snapshot archived usage is invalid.');
    ids.add(bot.id);
  }
  for (const routine of data.routines) {
    if (!routine || !ids.has(routine.botId) || typeof routine.id !== 'string' || typeof routine.name !== 'string' || typeof routine.prompt !== 'string' || !routine.schedule || !['interval', 'daily'].includes(routine.schedule.kind)) throw new Error('Snapshot contains an invalid routine.');
    const schedule = routine.schedule;
    if (schedule.kind === 'interval' && (!Number.isSafeInteger(schedule.minutes) || schedule.minutes < 1 || schedule.minutes > 10080)) throw new Error('Snapshot routine interval is invalid.');
    if (schedule.kind === 'daily') { if (typeof schedule.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time) || typeof schedule.timezone !== 'string') throw new Error('Snapshot routine schedule is invalid.'); try { new Intl.DateTimeFormat('en', { timeZone: schedule.timezone }); } catch { throw new Error('Snapshot routine timezone is invalid.'); } }
  }
  for (const h of data.handoffs) if (!h || typeof h.id !== 'string' || typeof h.question !== 'string' || typeof h.answer !== 'string' || !validBotId(h.fromId) || !validBotId(h.toId) || !['pending', 'running', 'done', 'failed', 'cancelled', 'interrupted'].includes(h.status)) throw new Error('Snapshot contains an invalid collaboration.');
  if (data.skills && (!Array.isArray(data.skills) || data.skills.some(s => !s || !UUID.test(s.id) || typeof s.name !== 'string' || typeof s.description !== 'string' || !/^#[a-f0-9]{6}$/i.test(s.color) || typeof s.installed !== 'boolean' || !Number.isSafeInteger(s.revision) || s.plugin!==undefined&&!['marimo','documents'].includes(s.plugin)))) throw new Error('Snapshot contains an invalid skill catalogue.');
  for(const skill of data.skills??[])if(skill.files&&(!Array.isArray(skill.files)||skill.files.length>40||new Set(skill.files).size!==skill.files.length||skill.files.some(file=>typeof file!=='string'||!validSkillReference(file))))throw new Error('Snapshot contains invalid skill references.');
  if (data.composio && (!Array.isArray(data.composio.audit) || data.composio.audit.some(a => !a || !validBotId(a.botId) || typeof a.summary !== 'string' || typeof a.tool !== 'string' || typeof a.toolkit !== 'string' || typeof a.accountLabel !== 'string' || !Number.isFinite(a.at)))) throw new Error('Snapshot contains an invalid integration audit.');
  if (data.docfoo) {
    if(data.docfoo.decisionModel!==undefined&&!validDecisionModelId(data.docfoo.decisionModel))throw new Error('Snapshot DocFoo decision model is invalid.');
    if (!Array.isArray(data.docfoo.queries)) throw new Error('Snapshot contains invalid DocFoo history.');
    for (const q of data.docfoo.queries) {
      if (!q || typeof q.id !== 'string' || typeof q.query !== 'string' || typeof q.library !== 'string' || typeof q.scope !== 'string' || !Number.isFinite(q.createdAt) || !['queued', 'running', 'done', 'failed', 'cancelled', 'interrupted'].includes(q.status)) throw new Error('Snapshot contains invalid DocFoo history.');
      if (q.replay && (!replayQueryId(q.id) || !q.result || q.status !== 'done' || !validReplayRef(q.replay))) throw new Error('Snapshot contains invalid DocFoo replay metadata.');
      if (q.result) {
        if (typeof q.result.answer !== 'string' || typeof q.result.model !== 'string' || !Array.isArray(q.result.figures) || !Array.isArray(q.result.citations)) throw new Error('Snapshot contains an invalid DocFoo answer.');
        for (const f of q.result.figures) { if (!f || typeof f.path !== 'string' || f.url !== undefined && typeof f.url !== 'string' || f.markdown !== undefined && typeof f.markdown !== 'string') throw new Error('Snapshot figure metadata is invalid.'); docfooScope(f.path); }
        for (const c of q.result.citations) { if (!c || typeof c.file !== 'string' || !Number.isSafeInteger(c.line_start) || !Number.isSafeInteger(c.line_end) || c.line_start < 1 || c.line_end < c.line_start) throw new Error('Snapshot citation is invalid.'); docfooScope(c.file); }
      }
    }
  }
}
function validateSessionEntry(entry: Record<string, unknown>): void {
  const string = (v: unknown) => typeof v === 'string', time = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  const content = (value: unknown, rich = false): boolean => Array.isArray(value) && value.every(raw => {
    const part = object(raw);
    return part.type === 'text' && string(part.text) || part.type === 'pikins-backup-image' && string(part.id) && string(part.mimeType) || rich && (part.type === 'thinking' && string(part.thinking) || part.type === 'toolCall' && string(part.id) && string(part.name) && !!part.arguments && typeof part.arguments === 'object' && !Array.isArray(part.arguments));
  });
  if (entry.type === 'message') {
    const m = object(entry.message);
    if (!time(m.timestamp)) throw new Error('Snapshot message timestamp is invalid.');
    let valid = false;
    if (m.role === 'system' || m.role === 'user') valid = string(m.content) || content(m.content);
    if (m.role === 'assistant') valid = content(m.content, true) && string(m.api) && string(m.provider) && string(m.model) && ['stop', 'length', 'toolUse', 'error', 'aborted'].includes(String(m.stopReason)) && !!m.usage && typeof m.usage === 'object';
    if (m.role === 'toolResult') valid = content(m.content) && string(m.toolName) && string(m.toolCallId);
    if (m.role === 'custom') valid = string(m.customType) && (string(m.content) || content(m.content));
    if (m.role === 'bashExecution') valid = string(m.command) && string(m.output);
    if (!valid) {
      const role = ['system','user','assistant','toolResult','custom','bashExecution'].includes(String(m.role)) ? String(m.role) : 'unknown';
      throw new Error(`Snapshot contains an invalid ${role} message (content ${Array.isArray(m.content) ? 'array' : typeof m.content}, API ${typeof m.api}, provider ${typeof m.provider}, model ${typeof m.model}, usage ${typeof m.usage}).`);
    }
  }
  if (entry.type === 'custom_message' && (!string(entry.customType) || !string(entry.content) && !content(entry.content))) throw new Error('Snapshot custom message is invalid.');
  if (entry.type === 'custom' && !string(entry.customType)) throw new Error('Snapshot custom entry is invalid.');
  if (entry.type === 'context_edit' && (!string(entry.targetId) || entry.replacement !== null && !string(object(entry.replacement).content) && !content(object(entry.replacement).content,true))) throw new Error('Snapshot context edit is invalid.');
  if (entry.type === 'compaction' && (!string(entry.summary) || !string(entry.firstKeptEntryId) || !time(entry.tokensBefore))) throw new Error('Snapshot compaction is invalid.');
  if (entry.type === 'branch_summary' && (!string(entry.summary) || !string(entry.fromId))) throw new Error('Snapshot branch summary is invalid.');
  if (entry.type === 'model_change' && (!string(entry.modelId) || !string(entry.provider))) throw new Error('Snapshot model change is invalid.');
  if (entry.type === 'thinking_level_change' && !string(entry.thinkingLevel)) throw new Error('Snapshot thinking level is invalid.');
}

export function prepareBackupContent(directory: string, targetRoot: string, limit = BACKUP_MAX_BYTES): BackupManifest {
  const raw: unknown = JSON.parse(boundedRead(directory, 'manifest.json', 8 * 1024 * 1024).toString()), m = raw as BackupManifest;
  if (!m || m.format !== 'pikins-backup' || m.version !== 1 || !Number.isSafeInteger(m.createdAt) || m.createdAt <= 0 || !Number.isSafeInteger(m.bytes) || m.bytes > limit || m.bytes <= 0 || !Array.isArray(m.files) || m.files.length > BACKUP_MAX_FILES) throw new Error('Unsupported or oversized PiKins snapshot.');
  const names = new Set<string>(); let total = 0;
  for (const f of m.files) {
    if (!f || typeof f.path !== 'string' || !Number.isSafeInteger(f.bytes) || f.bytes < 0 || typeof f.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(f.sha256) || names.has(f.path) || f.path === 'manifest.json') throw new Error('Invalid snapshot manifest.');
    backupRelative(f.path); names.add(f.path); total += f.bytes; if (total > limit) throw new Error('Snapshot exceeds the 500 MB limit.');
    const bytes = boundedRead(directory, f.path, limit); if (bytes.length !== f.bytes || hash(bytes) !== f.sha256) throw new Error('Snapshot file checksum failed.');
  }
  if (!names.has('pikins.json') || !names.has('pi/models.json')) throw new Error('Snapshot is missing its configuration.');
  const data: unknown = JSON.parse(boundedRead(directory, 'pikins.json', limit).toString()); validateData(data);
  const assets = new Map<string, ChatImage>();
  for (const f of m.files.filter(f => /^chat-images\/[a-f0-9]{64}\.json$/.test(f.path))) {
    const ref: unknown = JSON.parse(boundedRead(directory, f.path, 16000).toString());
    if (!validImageRef(ref) || f.path !== `chat-images/${ref.id}.json` || !names.has(`chat-images/${ref.id}.original`)) throw new Error('Snapshot has an invalid image reference.');
    const bytes = boundedRead(directory, `chat-images/${ref.id}.original`, IMAGE_MAX_BYTES), format = imageFormat(bytes);
    if (hash(bytes) !== ref.id || bytes.length !== ref.bytes || format.mimeType !== ref.mimeType || format.width !== ref.width || format.height !== ref.height) throw new Error('Snapshot has a corrupt image.');
    if (names.has(`chat-images/${ref.id}.preview`) && imageFormat(boundedRead(directory, `chat-images/${ref.id}.preview`, IMAGE_MAX_BYTES)).mimeType !== 'image/png') throw new Error('Snapshot image preview is invalid.');
    assets.set(ref.id, ref);
  }
  const fileAssets = new Map<string,ChatFile>();
  for(const item of m.files.filter(file=>/^chat-files\/.+\.json$/.test(file.path))){
    const value:unknown=JSON.parse(boundedRead(directory,item.path,16000).toString('utf8')),owner=item.path.split('/')[1]!;
    if(!validChatFile(value)||item.path!==`chat-files/${owner}/${value.id}.json`||!data.bots.some(bot=>bot.id===owner&&!isDocfoo(bot.id))||!names.has(`chat-files/${owner}/${value.id}.original`))throw new Error('Snapshot has an invalid chat file reference.');
    const bytes=boundedRead(directory,`chat-files/${owner}/${value.id}.original`,attachmentMaxBytes(value.name));
    if(bytes.length!==value.bytes||hash(bytes)!==value.sha256||validateFileBytes(value.name,bytes)!==value.kind)throw new Error('Snapshot contains a corrupt chat file.');
    fileAssets.set(`${owner}/${value.id}`,value);
  }
  const referencedFiles=new Set<string>();
  const referenced = new Set<string>(), restoredMessages = new Map<string, Message[]>();
  const allowed = new Set(['pikins.json', 'pi/models.json']);
  let summaries: MemorySummary[] = [];
  if(names.has('summary-memory.json')){
    const memory=object(JSON.parse(boundedRead(directory,'summary-memory.json',limit).toString('utf8')));
    if(memory.version!==1)throw new Error('Unsupported summary memory snapshot.');
    validateSummaries(memory.summaries,data);summaries=memory.summaries;allowed.add('summary-memory.json');
  }
  for (const id of assets.keys()) for (const suffix of ['json', 'original', 'preview']) { const file = `chat-images/${id}.${suffix}`; if (names.has(file)) allowed.add(file); }
  for(const key of fileAssets.keys()){allowed.add(`chat-files/${key}.json`);allowed.add(`chat-files/${key}.original`);}
  for (const bot of data.bots) {
    bot.workspace = null;
    if (!bot.sessionFile) { bot.sessionFile = null; continue; }
    const rel = `sessions/${bot.id}/current.jsonl`;
    if (isDocfoo(bot.id) || bot.sessionFile !== rel || !names.has(rel)) throw new Error('Snapshot chat path does not match its bot.');
    allowed.add(rel);
    const original = boundedRead(directory, rel), entries: unknown[] = original.toString('utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)), header = object(entries[0]);
    if (header.type !== 'session' || header.version !== 3 || typeof header.id !== 'string' || typeof header.timestamp !== 'string') throw new Error('Snapshot has an invalid session header.');
    header.cwd = path.join(targetRoot, 'agents', bot.id); delete header.parentSession;
    const ids = new Set<string>(),contextTargets=new Set<string>(); let parent: string | null = null;
    for (const rawEntry of entries.slice(1)) {
      const e = object(rawEntry);
      if (typeof e.id !== 'string' || !e.id || ids.has(e.id) || e.parentId !== parent || typeof e.timestamp !== 'string' || !['message', 'custom', 'custom_message', 'thinking_level_change', 'model_change', 'usage', 'compaction', 'branch_summary', 'context_edit', 'label', 'session_info'].includes(String(e.type))) throw new Error('Snapshot has an invalid chat branch.');
      ids.add(e.id); parent = e.id;
      validateSessionEntry(e);
      if(e.type==='context_edit'&&!contextTargets.has(String(e.targetId)))throw new Error('Snapshot context edit refers to a missing or unsupported target.');
      if(e.type==='custom_message'||e.type==='message'&&['user','assistant','toolResult'].includes(String(object(e.message).role)))contextTargets.add(e.id);
    }
    const modelImages = new Set<string>();
    const hydrated = transform(entries, part => {
      if (part.type === 'pikins-backup-image') {
        const id = part.id, ref = typeof id === 'string' ? assets.get(id) : undefined;
        if (!ref || part.mimeType !== ref.mimeType) throw new Error('Snapshot chat refers to a missing image.');
        if(bot.transcript)modelImages.add(ref.id);
        return { type: 'image', mimeType: ref.mimeType, data: boundedRead(directory, `chat-images/${ref.id}.original`, IMAGE_MAX_BYTES).toString('base64') };
      }
      if (part.type === 'image' && ('data' in part || 'mimeType' in part)) throw new Error('Snapshot contains an unexpected inline image payload.');
      if (Array.isArray(part.chatImages) && part.chatImages.some(v => !validImageRef(v) || !assets.has(v.id))) throw new Error('Snapshot gallery refers to a missing image.');
      return undefined;
    }) as unknown[];
    const bytes = Buffer.from(hydrated.map(e => JSON.stringify(e)).join('\n') + '\n'); total += bytes.length - original.length;
    if (total > limit) throw new Error('Restored chat content exceeds the 500 MB limit.');
    const file = path.join(directory, rel); writeFileSync(file, bytes, { mode: 0o600 });
    const manager = SessionManager.open(file);
    if (manager.getBranch().length !== entries.length - 1 || !bot.transcript&&retainedBranch(manager.getBranch()).length !== entries.length - 1) throw new Error('Snapshot contains hidden or incomplete chat turns.');
    manager.buildSessionContext();
    const archived:Message[]=[];
    if(bot.transcript){
      const archiveRel=`sessions/${bot.id}/transcript.jsonl`;
      if(bot.transcript.file!==archiveRel||!names.has(archiveRel)||m.files.find(file=>file.path===archiveRel)?.bytes!==bot.transcript.bytes)throw new Error('Snapshot transcript path does not match its bot.');
      allowed.add(archiveRel);
      for(const record of archivedRecords({...bot.transcript,file:path.join(directory,...archiveRel.split('/'))},bot.id))archived.push(...record.messages);
      bot.transcript.file=path.join(targetRoot,...archiveRel.split('/'));
    }
    const messages = [...archived,...transcriptMessages({ sessionManager: manager }, [], data.handoffs.filter(h => h.toId === bot.id), part => assets.get(createHash('sha256').update(part.data, 'base64').digest('hex')))];
    for(const id of modelImages)referenced.add(id);
    restoredMessages.set(bot.id, messages);
    for (const message of messages) { for (const ref of message.images ?? []) referenced.add(ref.id); for(const ref of message.files??[]){const key=`${bot.id}/${ref.id}`,saved=fileAssets.get(key);if(!saved||saved.sha256!==ref.sha256||saved.name!==ref.name||saved.kind!==ref.kind||saved.bytes!==ref.bytes)throw new Error('Snapshot chat refers to a missing or mismatched file.');referencedFiles.add(key);} }
    bot.sessionFile = path.join(targetRoot, ...rel.split('/')); delete bot.hiddenTurnTimes;
  }
  for (const skill of data.skills ?? []) {
    const rel = `skills/${skill.id}/SKILL.md`; if (!names.has(rel)) throw new Error('Snapshot is missing a skill document.'); allowed.add(rel);
    const doc = skillDocument(boundedRead(directory, rel, 200_000).toString('utf8'));
    if (doc.name !== skill.name || doc.description !== skill.description || doc.manualOnly !== skill.manualOnly) throw new Error('Snapshot skill does not match its catalogue.');
    for(const reference of skill.files??[]){const file=`skills/${skill.id}/${reference}`;if(!names.has(file))throw new Error('Snapshot is missing a skill reference.');boundedRead(directory,file,200000);allowed.add(file);}
  }
  for (const query of data.docfoo?.queries ?? []) if (query.replay) {
    const rel = replayRelative(query.id);
    if (!names.has(rel)) throw new Error('Snapshot is missing a recorded DocFoo replay.');
    verifyReplayBytes(boundedRead(directory,rel,REPLAY_LIMITS.bytes),query); allowed.add(rel);
  }
  if (names.size !== allowed.size || [...names].some(n => !allowed.has(n))) throw new Error('Snapshot contains orphaned chats or unsupported state.');
  for (const query of data.docfoo?.queries ?? []) {
    query.library = ''; delete query.studyCommentId;
    if (query.hidden && !data.handoffs.some(h => h.docfooQueryId === query.id)) throw new Error('Snapshot contains unrelated cleared DocFoo history.');
    const figures = query.result?.figures ?? [], visible = new Set(displayedFigures(query.result?.answer ?? '', figures));
    for (const [botId, messages] of restoredMessages) if (data.handoffs.some(h => (h.fromId === botId || h.reportedToId === botId) && h.docfooQueryId === query.id)) for (const message of messages.filter(m => m.role === 'assistant')) for (const figure of displayedFigures(message.text, figures, true)) visible.add(figure);
    for (const figure of figures) {
      if (!figure.imageId || !assets.has(figure.imageId) || !visible.has(figure)) throw new Error('Snapshot DocFoo answer refers to a missing or undisplayed figure.');
      referenced.add(figure.imageId);
    }
  }
  if(fileAssets.size!==referencedFiles.size||[...fileAssets.keys()].some(key=>!referencedFiles.has(key)))throw new Error('Snapshot contains files not referenced by a current chat.');
  if (assets.size !== referenced.size || [...assets.keys()].some(id => !referenced.has(id))) throw new Error('Snapshot contains images not referenced by a current chat.');
  if (data.docfoo) { data.docfoo.executable = null; data.docfoo.library = null; data.docfoo.scope = null; delete data.docfoo.studyDocuments; }
  for (const routine of data.routines) { routine.enabled = false; routine.running = false; }
  delete data.marimo;for(const skill of data.skills??[])if(skill.plugin)skill.installed=false;
  data.composio = { userId: `pikins-${randomUUID()}`, grants: [], audit: data.composio?.audit ?? [] }; data.approvals = [];
  writeFileSync(path.join(directory, 'pikins.json'), json(data), { mode: 0o600 });
  const models = JSON.parse(boundedRead(directory, 'pi/models.json', 16 * 1024 * 1024).toString());
  if (JSON.stringify(models) !== JSON.stringify(portableModels(models))) throw new Error('Snapshot contains unsupported model configuration.');
  const staged = new Store(directory, { offline: true, archiveLegacy: false }); new Skills(staged, directory);
  if(summaries.length){const db=new ProfileDatabase(staged.file);try{db.commit({put:[],remove:[],summaries},db.revision);}finally{db.close();}}
  for (const dir of ['sessions', 'skills', 'chat-images', 'chat-files', 'docfoo-replays', 'pi']) mkdirSync(path.join(directory, dir), { recursive: true, mode: 0o700 });
  return { ...m, bots: staged.data.bots.length, images: assets.size };
}
