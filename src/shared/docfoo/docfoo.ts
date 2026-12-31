import type { Bot } from '../contracts/ipc.js';
import { DEFAULT_ACCESSORIES } from '../avatars/avatar-accessories.js';
import type { DocfooReplayRef } from './docfoo-replay.js';
import { THINKING_LEVELS } from '../agents/bot-selection.js';
import type { DocfooStudyDocument } from './docfoo-comments.js';

export const DOCFOO_SCAN_REASONING_CAPABILITY = 'scan.reasoning/1';
export type DocfooThinking = typeof THINKING_LEVELS[number];
export function docfooThinking(value: unknown): DocfooThinking {
  return THINKING_LEVELS.includes(value as DocfooThinking) ? value as DocfooThinking : 'off';
}
export function docfooThinkingLevels(model?: DocfooModelOption): readonly string[] {
  return ['off', ...(model?.levels ?? []).filter(level => level !== 'off' && THINKING_LEVELS.includes(level as DocfooThinking))];
}

export const DOCFOO_ID = 'builtin-docfoo';
export const DOCFOO_ROLE = 'Knowledge graph retrieval only. Ask one specific question using ask_bot with @docfoo. Uses the graph selected by the user; no browser, routines, or agent tools.';
export const isDocfoo = (id: string): boolean => id === DOCFOO_ID;
export function assertOrdinaryBot(id: string): void {
  if (isDocfoo(id)) throw new Error('DocFoo is a permanent, locked KG-only agent. Install it and choose a knowledge graph in DocFoo’s space.');
}
export function docfooBot(): Bot {
  return { id: DOCFOO_ID, name: 'DocFoo', handle: 'docfoo', color: '#76d9e8', role: 'bot', avatarVariant: 0, accessories: { ...DEFAULT_ACCESSORIES },
    instructions: DOCFOO_ROLE, memory: [], workspace: null, appendPrompt: '', modelKey: null, thinking: null,
    defaultModelKey: null, defaultThinking: null, sessionFile: null, summary: '', updatedAt: Date.now(), browserUrl: 'about:blank' };
}
export interface DocfooCitation { file: string; line_start: number; line_end: number; url?: string; }
export interface DocfooFigure { path: string; markdown?: string; href?: string; url?: string; imageId?: string; }
export interface DocfooEvidence {
  queryId:string; answer:string;
  citations:Array<DocfooCitation & {absolutePath?:string}>;
  figures:Array<DocfooFigure & {absolutePath?:string}>;
}
export interface DocfooTiming { step: 'bm25'|'routing'|'ancestor_voting'|'guided_descent'|'traversal'|'evidence'|'synthesis'; seconds: number; }
export interface DocfooResult { answer: string; citations: DocfooCitation[]; figures: DocfooFigure[]; model: string; seconds?: number; timings?: DocfooTiming[]; }
export type DocfooStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';
export interface DocfooQuery {
  id: string; query: string; library: string; scope: string; createdAt: number; completedAt?: number;
  status: DocfooStatus; partialAnswer?: string; fromId?: string; exchangeId?: string; result?: DocfooResult; error?: string; hidden?: boolean; studyCommentId?: string;
  replay?: DocfooReplayRef; replayError?: string; decisionModel?: string;
}
export interface DocfooInstall {
  status: 'not-installed' | 'installing' | 'installed' | 'failed' | 'interrupted' | 'cancelled';
  phase: string; message: string; percent?: number; version?: string; archiveSha256?: string; error?: string;
}
export interface DocfooCollection { name: string; needsPreparation?: boolean; preparedAt?: number; }
export interface DocfooModelOption { key: string; name: string; provider?: string; vision: boolean; levels?: string[]; offWarning?: string; overridden?: boolean; }
export interface DocfooData {
  decisionModel?: string;
  executable: string | null; library: string | null; scope: string | null; queries: DocfooQuery[]; migrationNotice?: string; studyDocuments?: DocfooStudyDocument[];
  install?: DocfooInstall; collections?: Record<string, DocfooCollection>; answerModelKey?: string | null; readerModelKey?: string | null; answerThinking?: DocfooThinking; readerThinking?: DocfooThinking; scanParallel?: boolean;
}
export interface DocfooJob { id: string; kind: 'query' | 'scan' | 'index' | 'setup' | 'check' | 'install' | 'import'; status: DocfooStatus; label: string; createdAt: number; progress: string; }
export interface DocfooCollectionView { scope: string; name: string; documents: number; searchable: boolean; needsPreparation: boolean; }
export interface DocfooProgress {
  kind:'scan'|'index'; stage:string; current?:number; through?:number; total?:number; cached?:number;
  regions?:number; figures?:number; characters?:number; documents?:number; title?:string; entities?:number; relations?:number;
  added?:number; changed?:number; removed?:number; unchanged?:number; document?:string;
}
export interface DocfooWork { id?: string; importKind?: 'resource'|'kg'; status: DocfooStatus; phase: string; message: string; detail?:string; progress?:DocfooProgress; percent?: number; }
export interface DocfooView {
  graphs: string[]; models: Record<string, string | null>; ready: boolean; missing: string[]; jobs: DocfooJob[]; error?: string;
  installed?: boolean; install?: DocfooInstall; collections?: DocfooCollectionView[]; modelOptions?: DocfooModelOption[];
  answerReady?: boolean; readerReady?: boolean; work?: DocfooWork; scanParallel?: boolean;
  decisionRoutingSupported?: boolean;
  latestVersion?: string; updateAvailable?: boolean; checkingUpdate?: boolean; updateError?: string; parallelSupported?: boolean; replaySupported?: boolean; readerThinkingSupported?: boolean; queryProgressSupported?: boolean; studyConcurrency?: 1 | 3;
}
export function docfooCollectionName(scope: string, collections?: Record<string, DocfooCollection>): string {
  return (collections&&Object.hasOwn(collections,scope)?collections[scope]?.name:undefined) || (scope ? scope.split('/').map(part => part.replace(/[_-]+/g, ' ')).join(' › ') : 'All documents');
}
export interface DocfooDocument { file:string; markdown:string; figures:DocfooFigure[]; studyId?:string; revision?:string; }
export interface DocfooSource extends DocfooDocument { queryId:string; citation:DocfooCitation; }
export type DocfooDocumentNavigation =
  | {kind:'document';document:DocfooDocument;fragment?:string}
  | {kind:'image';file:string;data:string;mimeType:string}
  | {kind:'file';file:string}
  | {kind:'opened'};
export interface DocfooResourceNode { kind:'folder'|'document'; path:string; name:string; children?:DocfooResourceNode[]; }
export interface DocfooLibrary { tree:DocfooResourceNode[]; updating:boolean; }

export function docfooScope(value: unknown): string {
  if (typeof value !== 'string' || value.length > 1000) throw new Error('Invalid DocFoo resource scope.');
  const scope = value.trim().replace(/\/+$/, '');
  if (scope && (/[:\\\x00-\x1f]/.test(scope) || scope.startsWith('/') || scope.split('/').some(part => !part || part === '.' || part === '..')))
    throw new Error('Use a resources-relative folder with forward slashes, without traversal.');
  return scope;
}
