import { parentPort } from 'node:worker_threads';
import { openSync, closeSync, writeSync, fsyncSync, ftruncateSync, fstatSync, existsSync, readFileSync, renameSync, mkdirSync, statSync, lstatSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { SessionManager, type SessionEntry } from '@earendil-works/pi-coding-agent';
import { HistoryIndex } from '../history/history-index.js';
import { transcriptEntryMessages } from '../messages.js';
import { latestDeliveryContext } from '../delivery-context.js';
import { DELIVERY_CONTEXT } from '../../../shared/chat/delivery-context.js';
import { imageFormat } from '../../media/media-format.js';
import { validImageRef, IMAGE_MAX_BYTES, type ChatImage } from '../../../shared/media/media.js';
import { TRANSCRIPT_BOUNDARY, browserHistoryTools, transcriptRecord, archiveMessage, type TurnOrigin } from '../../../shared/chat/transcript.js';
import { ARCHIVE_FILE, archiveJournal, sessionPath, contextDigest, firstRecords, type ArchivePlan, type ArchiveStage, type ArchiveJournal } from './compaction-archive.js';

function writeAll(fd: number, bytes: Buffer, position?: number): void {
  let offset = 0;
  while (offset < bytes.length) { const count = writeSync(fd, bytes, offset, bytes.length - offset, position === undefined ? undefined : position + offset); if (!count) throw new Error('Archive write made no progress.'); offset += count; }
}
function durable(file: string, value: string): void {
  const fd = openSync(file, 'wx', 0o600); try { writeAll(fd, Buffer.from(value)); fsyncSync(fd); } finally { closeSync(fd); }
}
function atomic(file: string, value: string | Buffer): void {
  const temp = `${file}.${randomUUID()}.tmp`, fd = openSync(temp, 'wx', 0o600);
  try { writeAll(fd, typeof value === 'string' ? Buffer.from(value) : value); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, file);
}
export function createArchive(plan: ArchivePlan): ArchiveStage {
  const file = sessionPath(plan.root, plan.botId, plan.file), directory = path.dirname(file);
  if (plan.header.type !== 'session' || plan.header.version !== 3 || !plan.compactionId) throw new Error('Compaction archive requires a current SDK session.');
  const archive = sessionPath(plan.root, plan.botId, path.join(directory, ARCHIVE_FILE));
  if (plan.prior && sessionPath(plan.root, plan.botId, plan.prior.file) !== archive) throw new Error('Transcript archive does not match its bot.');
  if (file === archive || !file.endsWith('.jsonl')) throw new Error('The active session cannot be the transcript archive.');
  if (!plan.prior && existsSync(archive)) throw new Error('An unreferenced transcript archive was preserved; recover it before compacting.');
  if (plan.prior) { const [header] = firstRecords(archive,1); if(header?.type!=='transcript_archive'||header.version!==1||header.id!==plan.header.id||header.botId!==plan.botId)throw new Error('Transcript archive header does not match its conversation.'); }
  const next = sessionPath(plan.root, plan.botId, path.join(directory, `active-${randomUUID()}.jsonl`)), journal = archiveJournal(plan.root, plan.botId);
  if (existsSync(journal)) throw new Error('Recover the previous archive transaction first.');
  const initial = statSync(file);
  if (initial.size !== plan.sourceSize || initial.mtimeMs !== plan.sourceMtime) throw new Error('Session changed before archiving.');
  const priorBytes = plan.prior?.bytes ?? 0;
  let summary = plan.prior?.summary;
  const recovery: ArchiveJournal = { version: 1, source: file, next, priorBytes, compactionId: plan.compactionId, sessionId: plan.header.id };
  durable(journal, JSON.stringify(recovery) + '\n');
  const images = new Map<string, ChatImage>();
  const resolveImage = (part: { data: string; mimeType: string }): ChatImage | undefined => {
    let bytes: Buffer, format: ReturnType<typeof imageFormat>;
    try {
      if (typeof part.data !== 'string' || typeof part.mimeType !== 'string' || part.data.length > Math.ceil(IMAGE_MAX_BYTES * 4 / 3) + 4) return;
      bytes = Buffer.from(part.data, 'base64'); format = imageFormat(bytes);
    } catch { return; }
    const id = createHash('sha256').update(bytes).digest('hex'), folder = path.join(plan.root, 'chat-images');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (lstatSync(folder).isSymbolicLink() || !lstatSync(folder).isDirectory()) throw new Error('Invalid chat image folder.');
    const original = path.join(folder, `${id}.original`), manifest = path.join(folder, `${id}.json`);
    for (const target of [original, manifest]) if (existsSync(target) && (lstatSync(target).isSymbolicLink() || !lstatSync(target).isFile())) throw new Error('Invalid chat image asset.');
    const saved = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : undefined;
    const selected: ChatImage = validImageRef(saved) && saved.id === id ? saved : { id, name: `Attached image.${part.mimeType === 'image/jpeg' ? 'jpg' : part.mimeType.split('/')[1] ?? 'png'}`, ...format, bytes: bytes.length };
    const ref = archiveMessage({ role: 'images', id, text: '', images: [selected] }).images![0]!;
    if (!validImageRef(ref) || ref.bytes !== bytes.length || ref.mimeType !== format.mimeType || ref.width !== format.width || ref.height !== format.height) throw new Error('Invalid archived image.');
    if (!existsSync(original) || createHash('sha256').update(readFileSync(original)).digest('hex') !== id) atomic(original, bytes);
    if (!validImageRef(saved) || saved.id !== id || !(saved as ChatImage & { persisted?: boolean }).persisted) atomic(manifest, JSON.stringify({ ...ref, persisted: true }));
    images.set(id, ref); return ref;
  };
  const index = new HistoryIndex();
  const entries = index.inspect({ file, leafId: plan.leafId, hiddenTurnTimes: plan.hiddenTurnTimes }, source => {
    const cutoff = source.branch.findIndex(entry => entry.id === plan.compactionId);
    if (cutoff < 0 || source.branch[cutoff]!.role !== 'compactionSummary') throw new Error('Successful compaction boundary is missing.');
    const markerTurn = source.visible.find(item => item.entry.id === plan.compactionId)?.turn;
    if (!markerTurn) throw new Error('Compaction turn visibility is missing.');
    const { firstId, firstRole, firstCustomType, firstTime, peer } = markerTurn;
    const turn: TurnOrigin = { firstId, firstRole, firstCustomType, firstTime, peer };
    const positions = new Map(source.branch.map((entry, i) => [entry.id, i])), keep = new Set(plan.keepIds);
    const fd = openSync(archive, existsSync(archive) ? 'r+' : 'wx', 0o600);
    try {
      if (fstatSync(fd).size < priorBytes) throw new Error('Archive lost its committed prefix.');
      ftruncateSync(fd, priorBytes);
      let offset = priorBytes;
      const append = (value: unknown) => { const bytes = Buffer.from(JSON.stringify(value) + '\n'); writeAll(fd, bytes, offset); offset += bytes.length; };
      if (!priorBytes) append({ type: 'transcript_archive', version: 1, id: plan.header.id, botId: plan.botId });
      for (const { entry, turn } of source.visible) {
        if (positions.get(entry.id)! >= cutoff) continue;
        const messages = transcriptEntryMessages([source.read(entry)], plan.hiddenTurnTimes, plan.legacy, resolveImage, turn).filter(message => (message.role !== 'tool' || browserHistoryTools.has(message.toolName ?? '')) && (message.role !== 'qna' || message.qna?.botId === plan.botId)).map(archiveMessage);
        if (messages.length) {
          append(transcriptRecord({ type: 'transcript', id: entry.id, messages }));
          for (const message of messages) if (message.role === 'assistant') summary = message.text.slice(0, 240);
        }
      }
      fsyncSync(fd);
      const delivery = latestDeliveryContext(source.branch.filter(entry => entry.customType === DELIVERY_CONTEXT || entry.boundary).map(entry => source.read(entry)));
      const prelude: SessionEntry[] = [{ type: 'custom', id: randomUUID(), parentId: null, timestamp: new Date().toISOString(), customType: TRANSCRIPT_BOUNDARY, data: { compactionId: plan.compactionId, turn, ...(delivery ? { delivery } : {}) } }];
      if (plan.contextModel) prelude.push({ type: 'model_change', id: randomUUID(), parentId: null, timestamp: new Date().toISOString(), provider: plan.contextModel.provider, modelId: plan.contextModel.modelId });
      prelude.push({ type: 'thinking_level_change', id: randomUUID(), parentId: null, timestamp: new Date().toISOString(), thinkingLevel: plan.thinkingLevel });
      const kept = source.branch.filter(entry => keep.has(entry.id)).map(entry => source.read(entry)).filter(entry => !(entry.type === 'custom' && entry.customType === TRANSCRIPT_BOUNDARY) && !(entry.type === 'context_edit' && !keep.has(entry.targetId)) && !(entry.type === 'label' && !keep.has(entry.targetId)));
      const all = [...prelude, ...kept];
      for (let i = 0; i < all.length; i++) all[i]!.parentId = i ? all[i - 1]!.id : null;
      const header = { ...plan.header }; delete header.parentSession;
      durable(next, [header, ...all].map(value => JSON.stringify(value)).join('\n') + '\n');
      return { all, bytes: offset };
    } finally { closeSync(fd); }
  });
  const final = statSync(file);
  if (final.size !== plan.sourceSize || final.mtimeMs !== plan.sourceMtime) throw new Error('Session changed during archiving.');
  const manager = SessionManager.open(next);
  if (contextDigest(manager.buildSessionContext()) !== plan.contextHash) throw new Error('Archive would change the model context; the original session was preserved.');
  const local = { input: 0, output: 0, cost: 0 };
  for (const entry of entries.all) {
    const usage = entry.type === 'usage' || entry.type === 'compaction' || entry.type === 'branch_summary' ? entry.usage : entry.type === 'message' && (entry.message.role === 'assistant' || entry.message.role === 'toolResult') ? entry.message.usage : undefined;
    if (usage) { local.input += usage.input; local.output += usage.output; local.cost += usage.cost.total; }
  }
  return { file: next, transcript: { file: archive, bytes: entries.bytes, compactionId: plan.compactionId, summary }, archivedUsage: { input: Math.max(0, plan.totals.input - local.input), output: Math.max(0, plan.totals.output - local.output), cost: Math.max(0, plan.totals.cost - local.cost) }, images: [...images.values()] };
}
parentPort?.once('message', (plan: ArchivePlan) => {
  try { parentPort!.postMessage({ stage: createArchive(plan) }); }
  catch (error) { parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
});
