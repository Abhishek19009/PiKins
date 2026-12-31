import type { AgentSession, SessionEntry } from "@earendil-works/pi-coding-agent";
import { legacyPeerQuestion as legacyQuestion, type HistoryTurn } from '../../shared/chat/history.js';
import { redactSecrets } from "../security/redact.js";
import { scheduledRoutineName } from "../agents/routine-prompt.js";
import { completedQna } from "../agents/qna.js";
import type { Handoff, Message } from "../../shared/contracts/ipc.js";
import { PEER_OUTGOING, PEER_REQUEST, PEER_RESULT } from "../agents/collaboration.js";

import { originalSkillQuery } from '../../shared/skills/skill-references.js';
import { browserCommentDisplay } from '../../shared/browser/browser-comment-context.js';
import { PARTIAL_RESPONSE } from '../../shared/chat/responses.js';
import { DELIVERY_CONTEXT, DELIVERY_NOTES, deliveryContext } from '../../shared/chat/delivery-context.js';
import { validImageRef, IMAGE_MAX_COUNT, type ChatImage } from '../../shared/media/media.js';
import { attachmentFiles, validChatFile, type ChatFile } from '../../shared/media/chat-files.js';
import { TRANSCRIPT_BOUNDARY, transcriptBoundary, type TranscriptBoundary } from '../../shared/chat/transcript.js';
import { SUBAGENT_SETUP, parseSubagentSetup } from '../../shared/agents/subagent-setup.js';
import { SUBAGENT_PROGRESS, subagentProgress, mapSubagentText } from '../../shared/agents/subagent-progress.js';
export type ImageResolver=(part:{data:string;mimeType:string})=>ChatImage|undefined;
type Item = AgentSession["messages"][number] & { entryId?: string };

const metadata=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
function body(item: Item): string {
  if (!("content" in item)) return "";
  return typeof item.content === "string" ? item.content : Array.isArray(item.content) ? item.content.filter(part => part.type === "text").map(part => "text" in part ? String(part.text) : "").join("\n") : "";
}
function isPeer(item: Item): boolean { return item.role === "custom" && item.customType === PEER_REQUEST || item.role === "user" && legacyQuestion(body(item)) !== null; }
function project(item: Item, legacy: readonly Handoff[] = [], resolveImage?:ImageResolver): Message[] {
  if(item.role==='custom'&&item.customType===DELIVERY_CONTEXT){
    const context=deliveryContext(item.details);
    return context?[{role:'delivery',text:DELIVERY_NOTES[context.source],time:item.timestamp}]:[];
  }
  if(item.role==='custom'&&item.customType===SUBAGENT_SETUP){
    const setup=parseSubagentSetup(item.details,true);
    return setup?[{role:'subagent_setup',text:'',time:setup.createdAt,subagentSetup:setup}]:[];
  }
  if(item.role==='custom'&&item.customType===SUBAGENT_PROGRESS){
    const progress=subagentProgress(item.details);
    return progress?[{role:'subagent',text:'',time:progress.startedAt,subagent:mapSubagentText(progress,redactSecrets)}]:[];
  }
  if(item.role==='custom'&&item.customType===PARTIAL_RESPONSE){
    const details=metadata(item.details),state=details.state;
    return (state==='failed'||state==='stopped')&&body(item).trim()?[{role:'assistant',text:redactSecrets(body(item)),time:typeof details.time==='number'?details.time:item.timestamp,responseState:state}]:[];
  }
  if (item.role === "custom" && (item.customType === PEER_REQUEST || item.customType === PEER_OUTGOING || item.customType === PEER_RESULT)) {
    const details = item.details as { exchangeId?: string } | undefined;
    if(typeof details?.exchangeId !== 'string')return [];
    const marker:Message={role:'collaboration',text:'',collaborationId:details.exchangeId,time:item.timestamp};
    if(item.customType!==PEER_REQUEST)return [marker];
    const files=attachmentFiles(body(item));
    const images=Array.isArray(item.content)&&resolveImage?item.content.flatMap(part=>part.type==='image'?[resolveImage(part)].filter((image):image is ChatImage=>!!image):[]):[];
    return [marker,...(files.length?[{role:'files' as const,text:'',files,time:item.timestamp}]:[]),...(images.length?[{role:'images' as const,text:'',images,time:item.timestamp}]:[])];
  }
  if (isPeer(item)) {
    const question = legacyQuestion(body(item)), matches = legacy.filter(candidate => candidate.question === question);
    const exchange = matches.length === 1 ? matches[0] : undefined;
    return [{ role: "collaboration", text: "Earlier teammate exchange", collaborationId: exchange?.id, time: item.timestamp }];
  }
  if (item.role === "compactionSummary") return [{ role: "compaction", text: "Chat is compacted", time: item.timestamp }];
  if (item.role === "toolResult") {
    const details=metadata(item.details);
    const qna = item.toolName === "qna" && !item.isError ? completedQna(details.qna) : undefined;
    if (qna) return [{ role: "qna", text: "", time: item.timestamp, qna }];
    const body = item.content.filter(c => c.type === "text").map(c => c.type === "text" ? c.text : "").join("\n");
    const tool:Message={ role: "tool", text: redactSecrets(body).slice(0, 1600), toolName: item.toolName, failed: item.isError, time: item.timestamp };
    const files=!item.isError&&item.toolName==='document_execute'&&Array.isArray(details.chatFiles)?details.chatFiles.filter(validChatFile).slice(0,16):[];
    const images=!item.isError&&['screenshot','share_images','render_pdf_pages','document_execute'].includes(item.toolName)&&Array.isArray(details.chatImages)?details.chatImages.filter(validImageRef).slice(0,IMAGE_MAX_COUNT):[];
    return [tool,...(files.length?[{role:'files' as const,text:'',files,time:item.timestamp}]:[]),...(images.length?[{role:'images' as const,text:'',images,time:item.timestamp}]:[])];
  }
  if (item.role !== "assistant" && item.role !== "user") return [];
  if (item.role === "assistant" && (item.stopReason === "pending" || item.stopReason === "error")) return [];
  const content = item.content;
  let value = typeof content === "string" ? content : Array.isArray(content) ? content.filter(c => c.type === "text").map(c => "text" in c ? String(c.text) : "").join("\n") : "";
  let files: ChatFile[] = [];
  if (item.role === "user") {
    value=browserCommentDisplay(originalSkillQuery(value));
    files=attachmentFiles(value);
    const name = scheduledRoutineName(value);
    if (name) return [{ role: "routine", text: redactSecrets(name).slice(0, 100), time: item.timestamp }];
    value = value.replace(/<user_attachment name="([^"]*)">[\s\S]*?<\/user_attachment>/g, (_match,name:string)=>files.some(file=>file.name===name)?'':`[Attached: ${name}]`);if(files.length)value=value.trimEnd();
  }
  if (!value.trim() && item.role === "user" && Array.isArray(content) && content.some(part => part.type === "image")) value = "[Image attached]";
  if (!value.trim() && !files.length) return [];
  const images=item.role==='user'&&Array.isArray(content)&&resolveImage?content.filter(part=>part.type==='image').map(part=>part.type==='image'?resolveImage(part):undefined).filter((image):image is ChatImage=>!!image).slice(0,IMAGE_MAX_COUNT):[];
  return [{ role: item.role, text: redactSecrets(value), ...(images.length?{images}:{}), ...(files.length?{files}:{}), time: item.timestamp, ...(item.role==='assistant'&&item.stopReason==='aborted'?{responseState:'stopped' as const}:{}) }];
}

export function toMessages(items: Item[], hiddenTurnTimes: readonly number[] = [], legacy: readonly Handoff[] = [], resolveImage?:ImageResolver, context?:HistoryTurn, boundary?:TranscriptBoundary): Message[] {
  const hidden = new Set(hiddenTurnTimes), visible: Message[] = [];
  let turn: Item[] = [];
  const flush = () => {
    if (!turn.length) return;
    const first = turn[0], lastAssistant = [...turn].reverse().find(item => item.role === "assistant");
    const stopReason = context ? context.stopReason : lastAssistant?.role === 'assistant' ? lastAssistant.stopReason : undefined;
    const aborted = stopReason === 'aborted', failed = stopReason === 'error';
    const partials=turn.filter(item=>item.role==='custom'&&item.customType===PARTIAL_RESPONSE),partial=context?.hasPartial??!!partials.length,partialTimes=new Set(context?.partialTimes??partials.map(item=>item.role==='custom'?metadata(item.details).time:undefined));
    const origin = boundary && turn.some(item => item.entryId === boundary.compactionId) ? boundary.turn : undefined;
    const peer = context?.peer ?? origin?.peer ?? (!!first && isPeer(first)), firstRole=context?.firstRole??origin?.firstRole??first?.role, firstCustomType=context?.firstCustomType??origin?.firstCustomType??(first?.role==='custom'?first.customType:undefined), firstTime=context?.firstTime??origin?.firstTime??first?.timestamp;
    const hide = !partial && (firstRole === 'user' || peer || firstRole === 'custom' && firstCustomType === PEER_RESULT) && (hidden.has(firstTime!) && !aborted || failed);
    for (const item of turn) {
      const isLastAssistant=context?item.entryId===context.lastAssistantId:item===lastAssistant;
      if(isLastAssistant&&item.role==='assistant'&&partialTimes.has(item.timestamp))continue;
      const isFirst=context?item.entryId===context.firstId:origin?item.entryId===origin.firstId:item===first;
      const sharedPeerImage=peer&&item.role==='toolResult'&&!item.isError&&['share_images','screenshot','render_pdf_pages','document_execute'].includes(item.toolName)&&(Array.isArray(metadata(item.details).chatImages)||Array.isArray(metadata(item.details).chatFiles));
      if (peer && !sharedPeerImage && item.role !== "compactionSummary" && !(item.role === "custom" && (item.customType === PEER_OUTGOING || item.customType === PEER_REQUEST)) && !isFirst && !(item.role === "toolResult" && item.toolName === "qna") && !(item.role==='custom'&&[SUBAGENT_PROGRESS,SUBAGENT_SETUP,DELIVERY_CONTEXT].includes(item.customType))) continue;
      if (!hide || item.role === "compactionSummary" || peer && isFirst || item.role==='custom'&&[SUBAGENT_PROGRESS,SUBAGENT_SETUP,DELIVERY_CONTEXT].includes(item.customType)) visible.push(...project(item, legacy,resolveImage).filter(message=>!sharedPeerImage||message.role==='images'||message.role==='files').map(message => item.entryId ? { ...message, id: item.entryId+(['images','files'].includes(message.role)?':'+message.role:'') } : message));
    }
    turn = [];
  };
  for (const item of items) {
    if (item.role === "user" || item.role === "custom" && (item.customType === PEER_REQUEST || item.customType === PEER_RESULT)) { flush(); turn = [item]; }
    else turn.push(item);
  }
  flush();
  return visible;
}

export function transcriptMessages(session: Pick<AgentSession, "sessionManager">, hiddenTurnTimes: readonly number[] = [], legacy: readonly Handoff[] = [], resolveImage?:ImageResolver): Message[] {
  const entries = session.sessionManager.getBranch();
  const boundary = entries.flatMap(entry => entry.type === 'custom' && entry.customType === TRANSCRIPT_BOUNDARY ? [transcriptBoundary(entry.data)].filter((v): v is TranscriptBoundary => !!v) : []).at(-1);
  const start = boundary ? entries.findIndex(entry => entry.id === boundary.compactionId) : 0;
  const compacted = entries.map(entry => entry.type).lastIndexOf('compaction'), positions = new Map(entries.map((entry, index) => [entry.id, index]));
  return transcriptEntryMessages(entries, hiddenTurnTimes, legacy, resolveImage, undefined, false, boundary).flatMap(message => {
    const index = positions.get(message.id!) ?? positions.get(message.id?.replace(/:(images|files)$/, '') ?? '') ?? -1;
    return index < Math.max(0, start) ? [] : [{ ...message, ...(index < compacted ? { readOnly: true } : {}) }];
  });
}

export function transcriptEntryMessages(entries: readonly SessionEntry[], hiddenTurnTimes: readonly number[] = [], legacy: readonly Handoff[] = [], resolveImage?:ImageResolver, context?:HistoryTurn, legacyIds=false, boundary?:TranscriptBoundary): Message[] {
  const items: Item[] = entries.flatMap((entry): Item[] => {
    if (entry.type === "message") return [{ ...entry.message, entryId: entry.id }];
    if (entry.type === "custom_message") return [{ role: "custom", customType: entry.customType, content: entry.content, display: entry.display, details: entry.details, timestamp: Date.parse(entry.timestamp), entryId: entry.id }];
    if(entry.type==='custom'&&[SUBAGENT_PROGRESS,SUBAGENT_SETUP].includes(entry.customType))return [{role:'custom',customType:entry.customType,content:'',display:false,details:entry.data,timestamp:Date.parse(entry.timestamp),entryId:entry.id}];
    if(entry.type==='custom'&&entry.customType===PARTIAL_RESPONSE){const data=metadata(entry.data);return [{role:'custom',customType:PARTIAL_RESPONSE,content:typeof data.text==='string'?data.text:'',display:false,details:data,timestamp:Date.parse(entry.timestamp),entryId:entry.id}];}
    if (entry.type === "custom" && entry.customType === PEER_OUTGOING) return [{ role: "custom", customType: PEER_OUTGOING, content: "", display: false, details: entry.data, timestamp: Date.parse(entry.timestamp), entryId: entry.id }];
    if (entry.type === "compaction") return [{ role: "compactionSummary", summary: entry.summary, tokensBefore: entry.tokensBefore, timestamp: Date.parse(entry.timestamp), entryId: entry.id }];
    return [];
  });
  const messages=toMessages(items, hiddenTurnTimes, legacy,resolveImage,context,boundary);
  if(legacyIds)for(const message of messages)delete message.id;
  return messages;
}
