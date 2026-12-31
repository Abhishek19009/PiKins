import type { Message } from '../contracts/ipc.js';
import type { HistoryTurn } from './history.js';
import { validChatFile } from '../media/chat-files.js';
import { validImageRef } from '../media/media.js';
import { parseSubagentSetup } from '../agents/subagent-setup.js';
import { subagentProgress, mapSubagentText } from '../agents/subagent-progress.js';
import { browserCommentDisplay } from '../browser/browser-comment-context.js';
import { deliveryContext, deliverySourceForNote, type DeliveryContext } from './delivery-context.js';

export const TRANSCRIPT_BOUNDARY = 'pikins.transcript-boundary';
export interface TranscriptArchive {
  file: string;
  bytes: number;
  compactionId: string;
  summary?: string;
}
export interface ArchivedUsage { input: number; output: number; cost: number; }
export type TurnOrigin = Pick<HistoryTurn, 'firstId' | 'firstRole' | 'firstCustomType' | 'firstTime' | 'peer'>;
export interface TranscriptBoundary { compactionId: string; turn: TurnOrigin; delivery?: DeliveryContext; }
export interface TranscriptRecord { type: 'transcript'; id: string; messages: Message[]; }
const roles = new Set(['user','assistant','routine','qna','compaction','collaboration','images','files','tool','subagent','subagent_setup','delivery']);
export const browserHistoryTools = new Set(['get_state','navigate','read_page','list_page_images','wait_for','click','type','key_press','screenshot','scroll','hover','back','forward','reload']);
const object = (v: unknown): Record<string, any> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {};
const onlyKeys = (value: object, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key));
export function transcriptBoundary(value: unknown): TranscriptBoundary | undefined {
  const v = object(value), turn = object(v.turn), delivery = deliveryContext(v.delivery);
  if (typeof v.compactionId !== 'string' || !v.compactionId || typeof turn.firstId !== 'string' || typeof turn.firstRole !== 'string' || typeof turn.peer !== 'boolean' || turn.firstTime !== undefined && !Number.isFinite(turn.firstTime)) return;
  return { compactionId: v.compactionId, turn: { firstId: turn.firstId, firstRole: turn.firstRole, firstCustomType: turn.firstCustomType, firstTime: turn.firstTime, peer: turn.peer }, ...(delivery ? { delivery } : {}) };
}
export function archiveMessage(message: Message): Message {
  const pick = (value: any, keys: readonly string[]) => Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, value[key]]));
  const result = pick(message, ['role','id','text','time','toolName','failed','responseState','collaborationId','docfooQueryId']) as Message;
  result.readOnly = true;
  if(message.subagentSetup){const setup=parseSubagentSetup(message.subagentSetup,true);if(!setup)throw new Error('Invalid archived subagent setup.');result.subagentSetup=setup;}
  if(message.subagent){const progress=subagentProgress(message.subagent);if(!progress||progress.state==='running')throw new Error('Invalid archived subagent progress.');result.subagent=mapSubagentText(progress,value=>value);}
  if(message.images)result.images=message.images.map(image=>pick(image,['id','name','mimeType','width','height','bytes','source','capturedAt']) as typeof image);
  if(message.files)result.files=message.files.map(file=>pick(file,['id','name','kind','bytes','sha256']) as typeof file);
  if(message.qna){
    const batch=message.qna;
    result.qna={...pick(batch,['id','botId','createdAt','status','afterMessageTime','turnTime','rootId','taskId']),
      questions:batch.questions.map(question=>({...pick(question,['id','label','prompt','multiple','allowOther','recommended']),options:question.options.map(option=>pick(option,['value','label','description']))})),
      ...(batch.answers?{answers:batch.answers.map(answer=>pick(answer,['questionId','values','custom']))}:{})} as typeof batch;
  }
  return result;
}
export function transcriptRecord(value: unknown): TranscriptRecord {
  const v = object(value);
  if (v.type !== 'transcript' || typeof v.id !== 'string' || !v.id || !Array.isArray(v.messages) || !v.messages.length || v.messages.length > 16) throw new Error('Invalid transcript archive record.');
  for (const raw of v.messages) {
    const m = object(raw);
    if (!roles.has(m.role) || typeof m.text !== 'string' || typeof m.id !== 'string' || m.id !== v.id && m.id !== `${v.id}:images` && m.id !== `${v.id}:files` || m.time !== undefined && !Number.isFinite(m.time)) throw new Error('Invalid archived message.');
    if(m.role==='delivery'&&!deliverySourceForNote(m.text))throw new Error('Invalid archived delivery event.');
    if(m.subagentSetup!==undefined&&(m.role!=='subagent_setup'||!parseSubagentSetup(m.subagentSetup)||m.subagentSetup.status==='pending'))throw new Error('Invalid archived subagent setup.');
    if(m.role==='subagent_setup'&&!m.subagentSetup)throw new Error('Missing archived subagent setup.');
    if(m.subagent!==undefined&&(m.role!=='subagent'||!subagentProgress(m.subagent)||m.subagent.state==='running'))throw new Error('Invalid archived subagent progress.');
    if(m.role==='subagent'&&!m.subagent)throw new Error('Missing archived subagent progress.');
    if (m.role === 'tool' && (!browserHistoryTools.has(m.toolName) || m.text.length > 1600)) throw new Error('Only bounded browser activity is archived.');
    if (m.images !== undefined && (!Array.isArray(m.images) || m.images.length > 8 || !m.images.every((image:unknown)=>validImageRef(image)&&onlyKeys(image,['id','name','mimeType','width','height','bytes','source','capturedAt'])))) throw new Error('Invalid archived image references.');
    if (m.files !== undefined && (!Array.isArray(m.files) || m.files.length > 16 || !m.files.every((file:unknown)=>validChatFile(file)&&onlyKeys(file,['id','name','kind','bytes','sha256'])))) throw new Error('Invalid archived file references.');
    if (m.role === 'qna' && (!m.qna || !['answered','cancelled'].includes(m.qna.status) || !Array.isArray(m.qna.questions) || m.qna.status==='answered'&&!Array.isArray(m.qna.answers))) throw new Error('Invalid archived answers.');
    if(m.qna){
      const q=m.qna;
      if(!onlyKeys(q,['id','botId','createdAt','status','questions','answers','afterMessageTime','turnTime','rootId','taskId'])||typeof q.id!=='string'||typeof q.botId!=='string'||!Number.isFinite(q.createdAt)||q.questions.length<1||q.questions.length>8)throw new Error('Invalid archived question batch.');
      for(const question of q.questions){
        if(!onlyKeys(question,['id','label','prompt','options','multiple','allowOther','recommended'])||typeof question.id!=='string'||typeof question.label!=='string'||typeof question.prompt!=='string'||!Array.isArray(question.options)||question.options.length<2||question.options.length>6)throw new Error('Invalid archived question.');
        for(const option of question.options)if(!onlyKeys(option,['value','label','description'])||typeof option.value!=='string'||typeof option.label!=='string'||option.description!==undefined&&typeof option.description!=='string')throw new Error('Invalid archived choice.');
      }
      for(const answer of q.answers??[])if(!onlyKeys(answer,['questionId','values','custom'])||typeof answer.questionId!=='string'||!Array.isArray(answer.values)||answer.values.some((value:unknown)=>typeof value!=='string')||answer.custom!==undefined&&typeof answer.custom!=='string')throw new Error('Invalid archived answer.');
    }
    if (m.role === 'collaboration' && m.collaborationId !== undefined && typeof m.collaborationId !== 'string') throw new Error('Invalid archived collaboration.');
  }
  const allowed = new Set(['readOnly','role','id','text','time','toolName','failed','responseState','collaborationId','docfooQueryId','images','files','qna','subagent','subagentSetup']);
  if(Object.keys(v).some(key=>!['type','id','messages'].includes(key))||v.messages.some((m:Record<string,unknown>)=>Object.keys(m).some(key=>!allowed.has(key))))throw new Error('Transcript archive contains non-display payloads.');
  return { ...v, messages: v.messages.map((message: Message) => message.role === 'user' ? { ...message, text: browserCommentDisplay(message.text) } : message) } as TranscriptRecord;
}
