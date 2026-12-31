import { openSync, closeSync, readSync, fstatSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { HISTORY_PAGE_BYTES, HISTORY_PAGE_ENTRIES, legacyPeerQuestion, PEER_REQUEST, PEER_OUTGOING, PEER_RESULT, type HistoryTurn } from '../../../shared/chat/history.js';
import { PARTIAL_RESPONSE } from '../../../shared/chat/responses.js';
import { DELIVERY_CONTEXT, deliveryContext } from '../../../shared/chat/delivery-context.js';
import { SUBAGENT_SETUP, parseSubagentSetup } from '../../../shared/agents/subagent-setup.js';
import { SUBAGENT_PROGRESS, subagentProgress } from '../../../shared/agents/subagent-progress.js';
import type { HistoryPage, HistoryRequest, HistorySlice } from './history-types.js';
import { TRANSCRIPT_BOUNDARY, transcriptBoundary, transcriptRecord, type TranscriptBoundary } from '../../../shared/chat/transcript.js';

const BUFFER_BYTES = 64 * 1024;
const MAX_LINE_BYTES = 128 * 1024 * 1024;
const browserTools = new Set(['get_state','navigate','read_page','list_page_images','wait_for','click','type','key_press','screenshot','scroll','hover','back','forward','reload']);
const imageTools = new Set(['screenshot', 'share_images', 'render_pdf_pages', 'document_execute']);
const record = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
const text = (value: unknown): string => typeof value === 'string' ? value : Array.isArray(value) ? value.filter(part => part?.type === 'text').map(part => String(part.text ?? '')).join('\n') : '';
export interface EntryOffset {
  id: string; parentId: string | null; offset: number; length: number;
  role: string; customType?: string; time?: number; stopReason?: string;
  peer: boolean; startsTurn: boolean; candidate: boolean; browser: boolean;
  artifact: boolean; qna: boolean; partial: boolean; partialTime?: number; history: boolean;
  boundary?: TranscriptBoundary;
}
interface FileIndex {
  entries: Map<string, EntryOffset>; leafId: string | null; offset: number;
  size: number; mtime: number; ctime: number; fileId: string; checkpoint: string;
  identity: string; version: number; header: boolean; archive: boolean; unterminated: boolean; prefix: string; prefixLength: number;
}

export class HistoryIndex {
  private readonly files = new Map<string, FileIndex>();
  private sequence = 0;
  constructor(private readonly fileLimit = 3, private readonly entryLimit = 150_000) {}
  get cachedEntries(): number { return [...this.files.values()].reduce((sum, file) => sum + file.entries.size, 0); }
  get cachedFiles(): number { return this.files.size; }
  private trim(): void {
    while (this.files.size > this.fileLimit || this.cachedEntries > this.entryLimit) this.files.delete(this.files.keys().next().value!);
  }
  private digest(fd: number, end: number): string {
    const size = Math.min(256, end), bytes = Buffer.alloc(size);
    const length = readSync(fd, bytes, 0, size, end - size);
    return createHash('sha256').update(bytes.subarray(0, length)).digest('hex');
  }
  private prefix(fd:number,length:number):string {
    const buffer=Buffer.alloc(length),count=readSync(fd,buffer,0,length,0);
    return createHash('sha256').update(buffer.subarray(0,count)).digest('hex');
  }
  private metadata(value: Record<string, any>, offset: number, length: number, index: FileIndex): EntryOffset | undefined {
    if (value.type === 'session' || value.type === 'transcript_archive') return undefined;
    if (index.archive) {
      if (value.type !== 'transcript' || typeof value.id !== 'string' || !value.id) throw new Error('Invalid transcript archive record.');
      return { id: value.id, parentId: null, offset, length, role: 'archive', peer: false, startsTurn: false, candidate: true, browser: false, artifact: false, qna: false, partial: false, history: true };
    }
    const legacy = index.version < 2;
    const id = legacy ? `legacy:${offset}` : value.id;
    if (typeof id !== 'string' || !id || !legacy && value.parentId !== null && typeof value.parentId !== 'string') return undefined;
    const message = value.type === 'message' ? record(value.message) : value;
    let role = value.type === 'message' ? message.role : value.type === 'custom_message' || value.type === 'custom' ? 'custom' : value.type === 'compaction' ? 'compactionSummary' : '';
    if (role === 'hookMessage') role = 'custom';
    const customType = message.customType;
    const details = record(value.type === 'custom' ? value.data : message.details);
    const body = value.type === 'custom' ? typeof details.text === 'string' ? details.text : '' : text(message.content);
    const peer = role === 'custom' && customType === PEER_REQUEST || role === 'user' && legacyPeerQuestion(body) !== null;
    const artifact = role === 'user' || role === 'custom' && customType === PEER_REQUEST || role === 'toolResult' && !message.isError && imageTools.has(message.toolName) && (Array.isArray(details.chatImages) || Array.isArray(details.chatFiles));
    const qna = role === 'toolResult' && message.toolName === 'qna' && !message.isError;
    const partial = role === 'custom' && customType === PARTIAL_RESPONSE;
    const delivery = role === 'custom' && customType === DELIVERY_CONTEXT && !!deliveryContext(details);
    const candidate = delivery || role === 'user' || role === 'assistant' && message.stopReason !== 'pending' && message.stopReason !== 'error' && !!body.trim() || role === 'compactionSummary' || role === 'custom' && [PEER_REQUEST, PEER_OUTGOING, PEER_RESULT].includes(customType) || partial && ['failed','stopped'].includes(details.state) && !!body.trim() || qna || role === 'toolResult' && artifact || role === 'custom' && customType === SUBAGENT_PROGRESS && !!subagentProgress(value.data) || role === 'custom' && customType === SUBAGENT_SETUP && !!parseSubagentSetup(value.data);
    return { id, parentId: legacy ? index.leafId : value.parentId, offset, length, role, customType,
      time: value.type === 'message' ? message.timestamp : Date.parse(value.timestamp), stopReason: message.stopReason,
      peer, startsTurn: role === 'user' || role === 'custom' && [PEER_REQUEST, PEER_RESULT].includes(customType), candidate,
      browser: role === 'toolResult' && browserTools.has(message.toolName), artifact, qna, partial,
      partialTime: typeof details.time === 'number' ? details.time : undefined, history: ['message','custom_message','compaction'].includes(value.type),
      boundary: value.type === 'custom' && customType === TRANSCRIPT_BOUNDARY ? transcriptBoundary(details) : undefined };
  }
  private parse(bytes: Buffer): Record<string, any> | undefined {
    try { const value: unknown = JSON.parse(bytes.toString('utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : undefined; }
    catch { return undefined; }
  }
  private scan(fd: number, index: FileIndex, size: number): void {
    const buffer = Buffer.allocUnsafe(BUFFER_BYTES);
    let position = index.offset, lineStart = position, chunks: Buffer[] = [], length = 0;
    const accept = (newline: boolean) => {
      const value = this.parse(Buffer.concat(chunks, length));
      if (value) {
        if (!index.header) {
          if (!['session','transcript_archive'].includes(value.type) || typeof value.id !== 'string') throw new Error('Invalid chat session header.');
          index.header = true; index.archive = value.type === 'transcript_archive'; index.version = typeof value.version === 'number' ? value.version : 1;
          if (index.archive && index.version !== 1) throw new Error('Unsupported transcript archive version.');
          if (index.version > 3) throw new Error(`Unsupported chat session version ${index.version}.`);
        } else {
          const entry = this.metadata(value, lineStart, length, index);
          if (entry) { index.entries.set(entry.id, entry); index.leafId = entry.id; }
        }
      }
      if (newline || value) index.offset = lineStart + length + (newline ? 1 : 0);
      index.unterminated = !newline && !!value;
      chunks = []; length = 0;
    };
    while (position < size) {
      const count = readSync(fd, buffer, 0, Math.min(buffer.length, size - position), position);
      if (!count) break;
      let start = 0;
      while (start < count) {
        const newline = buffer.indexOf(10, start), end = newline >= 0 && newline < count ? newline : count;
        const chunk = Buffer.from(buffer.subarray(start, end)); chunks.push(chunk); length += chunk.length;
        if (length > MAX_LINE_BYTES) throw new Error('A chat session record exceeds 128 MB.');
        if (end < count) { accept(true); lineStart = position + end + 1; }
        start = end + 1;
      }
      position += count;
    }
    if (length) accept(false);
    if (!index.header && size) throw new Error('Chat session header is missing.');
    index.checkpoint = this.digest(fd, index.offset);
  }
  private index(fd: number, file: string, committedBytes?: number): FileIndex {
    const stat = fstatSync(fd), fileId = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`, size = committedBytes ?? stat.size;
    if (!Number.isSafeInteger(size) || size < 0 || size > stat.size) throw new Error('Transcript archive is missing its committed prefix.');
    let index = this.files.get(file);
    if (index) {
      const changed = stat.mtimeMs !== index.mtime || stat.ctimeMs !== index.ctime;
      const rewritten = changed && size === index.size && (committedBytes === undefined || stat.size === size);
      const contentChanged = (size === index.size || changed) && (this.prefix(fd,index.prefixLength)!==index.prefix || this.digest(fd,index.offset)!==index.checkpoint);
      if(index.fileId!==fileId||size<index.size||rewritten||contentChanged||index.unterminated&&(size!==index.size||changed))index=undefined;
    }
    if (!index) index = { entries: new Map(), leafId: null, offset: 0, size: 0, mtime: 0, ctime: 0, fileId, checkpoint: '', identity: String(++this.sequence), version: 3, header: false, archive: false, unterminated: false, prefixLength:Math.min(512,size),prefix:this.prefix(fd,Math.min(512,size)) };
    if (size !== index.size || stat.mtimeMs !== index.mtime || stat.ctimeMs !== index.ctime) this.scan(fd, index, size);
    index.size = size; index.mtime = stat.mtimeMs; index.ctime = stat.ctimeMs;
    this.files.delete(file); this.files.set(file, index);
    return index;
  }
  private branch(index: FileIndex, leafId: string | null): EntryOffset[] {
    const branch: EntryOffset[] = [], seen = new Set<string>();
    let current = leafId ? index.entries.get(leafId) : undefined;
    while (current) {
      if (seen.has(current.id)) throw new Error('Chat session contains a parent cycle.');
      seen.add(current.id); branch.push(current); current = current.parentId ? index.entries.get(current.parentId) : undefined;
    }
    return branch.reverse();
  }
  private turns(branch: EntryOffset[], hidden: ReadonlySet<number>): Array<{ entry: EntryOffset; turn: HistoryTurn }> {
    const candidates: Array<{ entry: EntryOffset; turn: HistoryTurn }> = [];
    const boundary = branch.flatMap(entry => entry.boundary ? [entry.boundary] : []).at(-1);
    let start = 0;
    const flush = (end: number) => {
      const entries = branch.slice(start, end), first = entries[0]; if (!first) return;
      const lastAssistant = [...entries].reverse().find(entry => entry.role === 'assistant');
      const partials = entries.filter(entry => entry.partial);
      const turn: HistoryTurn = { firstId: first.id, firstRole: first.role, firstCustomType: first.customType, firstTime: first.time, peer: first.peer,
        lastAssistantId: lastAssistant?.id, lastAssistantTime: lastAssistant?.time, stopReason: lastAssistant?.stopReason,
        hasPartial: !!partials.length, partialTimes: partials.flatMap(entry => entry.partialTime === undefined ? [] : [entry.partialTime]) };
      if (boundary && entries.some(entry => entry.id === boundary.compactionId)) Object.assign(turn, boundary.turn);
      const hide = !turn.hasPartial && (first.role === 'user' || first.peer || first.role === 'custom' && first.customType === PEER_RESULT) && (hidden.has(first.time!) && turn.stopReason !== 'aborted' || turn.stopReason === 'error');
      for (const entry of entries) {
        const subagent=entry.role==='custom'&&[SUBAGENT_PROGRESS,SUBAGENT_SETUP,DELIVERY_CONTEXT].includes(entry.customType!);
        if (hide && entry.role !== 'compactionSummary' && !(turn.peer && entry.id === turn.firstId) && !subagent) continue;
        if (turn.peer && entry.id !== turn.firstId && entry.role !== 'compactionSummary' && !(entry.role === 'custom' && [PEER_REQUEST, PEER_OUTGOING].includes(entry.customType!)) && !entry.qna && !entry.artifact && !subagent) continue;
        if (entry === lastAssistant && turn.partialTimes.includes(entry.time!)) continue;
        if (entry.candidate || end === branch.length && entry.browser && !turn.peer) candidates.push({ entry, turn });
      }
    };
    for (let i = 1; i < branch.length; i++) if (branch[i]!.startsTurn) { flush(i); start = i; }
    flush(branch.length); return candidates;
  }
  private value(fd: number, index: FileIndex, entry: EntryOffset): SessionEntry {
    const buffer = Buffer.allocUnsafe(entry.length);
    if (readSync(fd, buffer, 0, buffer.length, entry.offset) !== buffer.length) throw new Error('Chat file was replaced or truncated during a history read.');
    const value = this.parse(buffer); if (!value) throw new Error('Chat changed during a history read.');
    if (index.version < 2 && !index.archive) { value.id = entry.id; value.parentId = entry.parentId; }
    if (value.type === 'message' && value.message?.role === 'hookMessage') value.message.role = 'custom';
    if (value.id !== entry.id) throw new Error('Chat changed during a history read.');
    return value as SessionEntry;
  }
  inspect<T>(request: Pick<HistoryRequest, 'file' | 'leafId' | 'hiddenTurnTimes'>, visit: (source: { branch: EntryOffset[]; visible: Array<{ entry: EntryOffset; turn: HistoryTurn }>; leafId: string | null; identity: string; version: number; read: (entry: EntryOffset) => SessionEntry }) => T): T {
    const fd = openSync(request.file, 'r');
    try {
      const index = this.index(fd, request.file), leafId = request.leafId === undefined ? index.leafId : request.leafId;
      if (index.archive || leafId && !index.entries.has(leafId)) throw new Error('Chat changed while its history was being read.');
      const branch = this.branch(index, leafId), boundary = branch.flatMap(entry => entry.boundary ? [entry.boundary] : []).at(-1);
      const displayStart = boundary ? branch.findIndex(entry => entry.id === boundary.compactionId) : 0;
      if (boundary && displayStart < 0) throw new Error('Transcript boundary is missing from the active chat.');
      const positions = new Map(branch.map((entry, i) => [entry.id, i]));
      const visible = this.turns(branch, new Set(request.hiddenTurnTimes)).filter(item => positions.get(item.entry.id)! >= displayStart);
      const result = visit({ branch, visible, leafId, identity: index.identity, version: index.version, read: entry => this.value(fd, index, entry) });
      const now = fstatSync(fd), current = statSync(request.file);
      if (`${current.dev}:${current.ino}:${current.birthtimeMs}` !== index.fileId || now.size < index.size || now.size === index.size && (now.mtimeMs !== index.mtime || now.ctimeMs !== index.ctime)) throw new Error('Chat changed during a history read.');
      return result;
    } catch (error) { this.files.delete(request.file); throw error; }
    finally { closeSync(fd); this.trim(); }
  }
  read(request: HistoryRequest): HistoryPage {
    return this.inspect(request, source => {
      let archiveFd: number | undefined;
      try {
        const compacted = source.branch.map(entry => entry.role).lastIndexOf('compactionSummary'), positions = new Map(source.branch.map((entry, i) => [entry.id, i]));
        let archiveIdentity = '';
        let candidates = source.visible.map(item => ({ ...item, archived: false, readOnly: positions.get(item.entry.id)! < compacted, read: () => source.read(item.entry) }));
        if (request.archive) {
          archiveFd = openSync(request.archive.file, 'r');
          const index = this.index(archiveFd, request.archive.file, request.archive.bytes);
          if (!index.archive) throw new Error('Invalid transcript archive header.');
          archiveIdentity = index.identity;
          const turn: HistoryTurn = { firstId: '', firstRole: '', peer: false, hasPartial: false, partialTimes: [] };
          candidates = [...[...index.entries.values()].map(entry => ({ entry, turn, archived: true, readOnly: true, read: () => this.value(archiveFd!, index, entry) })), ...candidates];
        }
        const first = candidates.findIndex(item => item.entry.id === request.firstId), last = candidates.findIndex(item => item.entry.id === request.lastId), overlap = Math.floor(HISTORY_PAGE_ENTRIES / 2);
        let start = 0, end = candidates.length, anchor = Math.max(0, end - 1);
        if (request.direction === 'older' || request.direction === 'newer') {
          anchor = request.direction === 'older' ? first : last;
          if (anchor < 0) throw new Error('This history cursor is no longer on the active branch.');
          if (request.direction === 'older') { start = Math.max(0, anchor - overlap); end = Math.min(candidates.length, start + HISTORY_PAGE_ENTRIES); }
          else { end = Math.min(candidates.length, anchor + overlap + 1); start = Math.max(0, end - HISTORY_PAGE_ENTRIES); }
        } else if (request.direction === 'refresh' && first >= 0) { start = first; end = Math.min(candidates.length, start + HISTORY_PAGE_ENTRIES); anchor = start; }
        else start = Math.max(0, end - HISTORY_PAGE_ENTRIES);
        let bytes = candidates.slice(start, end).reduce((sum, item) => sum + item.entry.length, 0);
        const minStart = request.direction === 'older' ? Math.max(0, anchor - 1) : anchor, minEnd = request.direction === 'newer' ? Math.min(candidates.length, anchor + 2) : anchor + 1;
        while (bytes > HISTORY_PAGE_BYTES && end - start > 1) {
          if (request.direction === 'latest' || start < minStart) bytes -= candidates[start++]!.entry.length;
          else if (end > minEnd) bytes -= candidates[--end]!.entry.length;
          else break;
        }
        const slices: HistorySlice[] = [];
        for (const item of candidates.slice(start, end)) {
          const value = item.read();
          if (item.archived) { slices.push({ entries: [], turn: item.turn, messages: transcriptRecord(value).messages.map(message => ({ ...message, readOnly: true })), readOnly: true }); continue; }
          let slice = slices.at(-1);
          if (!slice || slice.messages || slice.turn !== item.turn || slice.readOnly !== item.readOnly) { slice = { entries: [], turn: item.turn, legacy: source.version < 2, readOnly: item.readOnly }; slices.push(slice); }
          slice.entries.push(value);
        }
        return { slices, leafId: source.leafId, hasHistory: !!request.archive || source.branch.some(entry => entry.history),
          window: { revision: `${request.revision}:${source.identity}${archiveIdentity ? ':' + archiveIdentity : ''}`, generation: request.revision, archiveId: request.archive?.compactionId, firstId: candidates[start]?.entry.id ?? null, lastId: end > start ? candidates[end - 1]!.entry.id : null, hasOlder: start > 0, hasNewer: end < candidates.length } };
      } finally { if (archiveFd !== undefined) closeSync(archiveFd); }
    });
  }
}
